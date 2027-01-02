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

async function run(results: Record<string, unknown>, args: string[]): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-printable-"));
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: results[JSON.parse(body).method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    return await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { env: { ...process.env, HEWN_HOME: home } }, (e, o, err) => (e ? reject(new Error(err || o)) : resolve(o))),
    );
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test("printable: no control or format characters, a line break becomes one space, a tab too unless kept", () => {
  assert.equal(printable("a\x1b[2Kb\r\nc\u202ed\u200be\x07f\x9bg\x7fh\ti"), "a[2Kb cdefgh i");
  assert.equal(printable("one\rtwo\vthree\fand\u2028four\u0085five"), "one two three and four five");
  assert.equal(printable("one\r\ntwo\rthree\n\x1b[31m", { lines: true }), "one\ntwo\nthree\n[31m", "lines kept, each break as \\n");
  assert.equal(printable("time\tline\x1b", { tabs: true }), "time\tline");
  assert.equal(printable("café ✔ 🚲 — Lagom"), "café ✔ 🚲 — Lagom", "letters and symbols stay");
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
