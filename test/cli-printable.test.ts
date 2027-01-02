// SPDX-License-Identifier: AGPL-3.0-or-later
// Text that an agent or an app wrote, as the terminal shows it: without control or format characters, on the line Hewn
// put it on. The helper, then `hewn grants`, `hewn logs` and `hewn agents pending` as typed: the real CLI against a
// stand-in for the running Hewn's admin channel (`hewn review` is in cli-review.test.ts).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { printable, printableStream } from "@hewntools/cli/printable.ts";
import { answerProof } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
/** Escape sequences, a carriage return, a line break and a right-to-left mark. */
const CONTROLS = "\x1b[1A\x1b[2K\r\n    \u202e";
/** Anything the terminal acts on, apart from the line breaks Hewn prints itself. */
const hidden = (out: string) => out.replace(/\n/g, "").match(/[\p{Cc}\p{Cf}]/gu) ?? [];

type Run = { out: string; err: string; code: number; calls: { method: string; args: unknown[] }[] };

/** The CLI against the stand-in; `input` is typed once it prints a prompt that `asks` matches. */
async function hewn(results: Record<string, unknown>, args: string[], o: { input?: string; asks?: RegExp } = {}): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-printable-"));
  const calls: Run["calls"] = [];
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method, args } = JSON.parse(body);
      calls.push({ method, args });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: results[method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    return await new Promise<Run>((resolve) => {
      const p = execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { env: { ...process.env, HEWN_HOME: home } }, (e, out, err) => resolve({ out, err, code: e ? Number((e as { code?: number }).code ?? 1) : 0, calls }));
      if (o.input === undefined) return void p.stdin!.end();
      // Answered once it asks; a prompt that never comes ends the run in seconds.
      let seen = "";
      const kill = setTimeout(() => p.kill(), 10_000);
      p.on("exit", () => clearTimeout(kill));
      p.stdout!.on("data", (d) => o.asks!.test((seen += String(d))) && p.stdin!.end(o.input));
    });
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
}

async function run(results: Record<string, unknown>, args: string[]): Promise<string> {
  const r = await hewn(results, args);
  assert.equal(r.code, 0, r.err || r.out);
  return r.out;
}

test("printable: no control or format characters, a line break becomes one space, a tab too unless kept", () => {
  assert.equal(printable("a\x1b[2Kb\r\nc\u202ed\u200be\x07f\x9bg\x7fh\ti"), "a[2Kb cdefgh i");
  assert.equal(printable("one\rtwo\vthree\fand\u2028four\u0085five"), "one two three and four five");
  assert.equal(printable("one\r\ntwo\rthree\n\x1b[31m", { lines: true }), "one\ntwo\nthree\n[31m", "lines kept, each break as \\n");
  assert.equal(printable("time\tline\x1b", { tabs: true }), "time\tline");
  assert.equal(printable("café ✔ 🚲 — Lagom"), "café ✔ 🚲 — Lagom", "letters and symbols stay");
  assert.equal(printable("👩\u200d💻 می\u200cخواهم"), "👩\u200d💻 می\u200cخواهم", "the two joiners stay: an emoji sequence, a word with a non-joiner");
  assert.equal(printable("🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"), "🏴", "tag characters go");
  assert.equal(printable(undefined), "undefined", "as a template literal shows it");
  assert.equal(printable(3), "3");
});

test("printableStream: a character or a CR LF cut between two reads comes out whole, lines and tabs kept", () => {
  const s = printableStream();
  const bytes = new TextEncoder().encode("a\tb\r\nc\x1b[0m é");
  const cut = bytes.length - 1;
  assert.equal(s.write(bytes.subarray(0, 4)) + s.write(bytes.subarray(4, cut)) + s.write(bytes.subarray(cut)) + s.end(), "a\tb\nc[0m é");
  const t = printableStream();
  assert.equal(t.write(new TextEncoder().encode("end\r")) + t.end(), "end\n", "a CR held back comes out at the end");
});

test("hewn grants <id>: an app's labels, settings and their descriptions show without control characters, each on its own line", async () => {
  const out = await run(
    {
      list: [{ id: "habits" }],
      get: { name: `Habits${CONTROLS}`, status: { ready: false, missingSecrets: [], missingDependencies: [] } },
      authorization: {
        items: [{ grant: "host:api.example.com", kind: "host", approved: false, label: `reach api.example.com${CONTROLS}and more` }],
        config: [{ name: "FEED", value: null, suggested: `https://feed.example.com${CONTROLS}`, description: `The feed${CONTROLS}` }],
      },
    },
    ["grants", "habits"],
  );
  assert.deepEqual(hidden(out), []);
  assert.match(out, /^Habits\[1A\[2K {6}\(habits\): NOT READY$/m);
  assert.match(out, /^ {2}· reach api\.example\.com\[1A\[2K {5}and more {2}\[not allowed yet\]$/m, "the label stays on its line");
  assert.match(out, /^ {2}· config FEED: \(not set; suggested: https:\/\/feed\.example\.com\[1A\[2K {5}\) {2}The feed\[1A\[2K {5}$/m);
  assert.equal(out.split("\n").filter(Boolean).length, 3, "three lines, as Hewn prints them");
});

test("hewn logs: an app's log lines show without control characters; a tab stays", async () => {
  const out = await run({ logLines: ["12:00\tcheck_in ok", "\x1b[2J\x1b[Hstarted\r", "bidi \u202eword\u200b"] }, ["logs", "habits"]);
  assert.equal(out, "12:00\tcheck_in ok\n[2J[Hstarted \nbidi word\n", "a carriage return is a space, as a line break is");
});

test("hewn agents pending: the name an agent gives itself shows without control characters, on its line", async () => {
  const out = await run(
    { pendingAgents: [{ id: "p1", userCode: "ABCD-1234", clientName: `Claude${CONTROLS}`, redirectHost: "claude.ai\x1b[8m", requested: ["discover"], suggested: ["discover"], via: "tunnel", reconnects: null }] },
    ["agents", "pending"],
  );
  assert.deepEqual(hidden(out), []);
  assert.match(out, /^ABCD-1234 {2}Claude\[1A\[2K {6}\(tunnel, returns to claude\.ai\[8m\)$/m);
  assert.match(out, /^ {11}asks to: see your apps$/m);
});

test("hewn config: a suggested value with characters the terminal can't show isn't offered, a line says so, and Enter stores nothing", async () => {
  const results = {
    list: [{ id: "reviews" }],
    authorization: { items: [], config: [{ name: "REPO", description: "The repository", value: null, suggested: "hewntools/hewn\x1b[8m\u202e" }] },
  };
  const r = await hewn(results, ["config", "reviews", "REPO"], { input: "\n", asks: /REPO for reviews: $/ });
  assert.equal(r.code, 1);
  assert.match(r.out, /^The suggested value for REPO holds characters the terminal can't show, so it has to be typed\.\nREPO for reviews: $/m);
  assert.doesNotMatch(r.out, /\[hewntools/, "not offered in the prompt");
  assert.match(r.err, /empty value, nothing stored/);
  assert.ok(!r.calls.some((c) => c.method === "setConfig"), "nothing stored");
  const typed = await hewn(results, ["config", "reviews", "REPO"], { input: "hewntools/hewn\n", asks: /REPO for reviews: $/ });
  assert.deepEqual(typed.calls.find((c) => c.method === "setConfig")?.args, ["reviews", "REPO", "hewntools/hewn"], "a typed value is stored");
});

test("hewn review approve: what Allow gives and the result show without control characters, each on its line", async () => {
  const op = "capability:feed/list_posts@1";
  const held = [
    {
      buildId: "b-1",
      kind: "modify",
      capabilityId: "habits",
      requestedBy: "claude-code",
      request: { request: "Read the feed" },
      review: { newOperations: [], allow: { grants: [op], keys: [], settings: [], waiting: [], ops: { [op]: `lists posts${CONTROLS}second line` } } },
    },
  ];
  const r = await hewn(
    { buildsInReview: held, approveBuild: { status: "failed", failure: { title: `Didn't pass${CONTROLS}second line` }, log: ["first", `last${CONTROLS}second line`] } },
    ["review", "approve", "b-1"],
    { input: "y\n", asks: /Allow\? \[y\/N\] $/ },
  );
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(hidden(r.out), []);
  assert.match(r.out, /^Allowing it also lets it: use feed\/list_posts@1 \(lists posts\[1A\[2K {5}second line\)\nAllow\? \[y\/N\] /m);
  // The answer isn't echoed here, so the result follows the question on its line.
  assert.match(r.out, /\[y\/N\] ✖ Didn't pass\[1A\[2K {5}second line\n {4}last\[1A\[2K {5}second line\n$/);
  assert.deepEqual(r.calls.find((c) => c.method === "approveBuild")?.args, ["b-1", { waiting: [] }]);
});
