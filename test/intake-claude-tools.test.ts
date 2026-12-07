// SPDX-License-Identifier: AGPL-3.0-or-later
// A talk with Claude Code has the tools Hewn names and no other, checked at its start, and its web reaches public
// addresses only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { builderSandboxAvailable, runEgress, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";
import { startGate, unexpectedTools } from "@hewntools/cli/builders/tool-gate.ts";
import { claudeIntakeArgs, claudeIntakeSandbox, claudeIntakeTools, claudeTalk } from "@hewntools/cli/intake.ts";

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

test("Claude Code's talk: --tools names the web tools alone (a reading: none), under --restricted, and they're used without asking", () => {
  const talk = claudeIntakeArgs({}, false);
  assert.equal(flag(talk, "--tools"), "WebFetch,WebSearch");
  assert.ok(talk.includes("--restricted"));
  // Without asking (no one is there to answer): the same two, no more.
  assert.deepEqual(talk.slice(talk.indexOf("--allowedTools") + 1, talk.indexOf("--disallowedTools")), ["WebFetch", "WebSearch"]);
  assert.deepEqual(talk.slice(talk.indexOf("--disallowedTools") + 1), ["Bash", "Edit", "Write", "Task"]);
  const reading = claudeIntakeArgs({}, true);
  assert.equal(flag(reading, "--tools"), "");
  assert.ok(!reading.includes("--allowedTools"));
  assert.equal(flag(reading, "--max-turns"), "2");
});

test("the tools Claude Code says it has at its start: one beyond those given stops the run, one missing doesn't", () => {
  assert.deepEqual(unexpectedTools(["WebFetch", "WebSearch"], claudeIntakeTools(false)), []);
  // Its own flags can hide WebFetch: a talk that can only search goes on.
  assert.deepEqual(unexpectedTools(["WebSearch"], claudeIntakeTools(false)), []);
  assert.deepEqual(unexpectedTools(["WebFetch", "Read", "Glob"], claudeIntakeTools(false)), ["Read", "Glob"]);
  assert.deepEqual(unexpectedTools(["WebFetch"], claudeIntakeTools(true)), ["WebFetch"]);
  assert.deepEqual(unexpectedTools([], claudeIntakeTools(true)), []);
  assert.deepEqual(unexpectedTools(undefined, claudeIntakeTools(false)), ["(no list of its tools)"]);
});

test("the start check: refused for good once refused, before init for anything it does, and at the end for a run that never said", () => {
  let stops = 0;
  const g = startGate(["WebSearch"], () => stops++);
  assert.equal(g.event({ type: "system", subtype: "hook_started" }), true, "its own start-up lines before init are fine");
  assert.equal(g.event({ type: "system", subtype: "init", tools: ["WebSearch", "Read"] }), false);
  assert.equal(g.event({ type: "system", subtype: "init", tools: ["WebSearch"] }), false, "a later clean init doesn't undo it");
  assert.equal(g.event({ type: "stream_event" }), false);
  assert.deepEqual(g.verdict(), ["Read"]);
  assert.equal(stops, 1);
  const early = startGate(["WebSearch"], () => stops++);
  assert.equal(early.event({ type: "stream_event" }), false, "nothing before it says its tools");
  assert.deepEqual(early.verdict(), ["(no list of its tools)"]);
  assert.deepEqual(startGate([], () => {}).verdict(), ["(no list of its tools)"], "a run that ended without saying");
  assert.equal(startGate([], () => {}).stopped(), false, "…which the check didn't stop: its end says whether it failed");
  const fine = startGate(["WebSearch"], () => stops++);
  assert.equal(fine.event({ type: "system", subtype: "init", tools: ["WebSearch"] }), true);
  assert.equal(fine.event({ type: "result", result: "ok" }), true);
  assert.deepEqual(fine.verdict(), []);
  assert.equal(stops, 2);
});

describe("a talk with a CLI whose start isn't what Hewn gave it is refused, and says nothing to you", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-talk-start-"));
  const init = (tools: string[]) => JSON.stringify({ type: "system", subtype: "init", tools });
  const reply = [JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "{\"kind\"" } } }), JSON.stringify({ type: "result", result: "{}" })];
  /** A stand-in for Claude Code: prints these lines, then waits a minute (or ends) as told. */
  const talk = (lines: string[], hang = true) => {
    const progress: unknown[] = [];
    const started = Date.now();
    const code = `for (const l of ${JSON.stringify(lines)}) console.log(l); ${hang ? "setTimeout(() => {}, 60_000)" : ""}`;
    const p = claudeTalk(process.execPath, ["-e", code], dir, process.env, "", ["WebFetch", "WebSearch"], (x) => progress.push(x), undefined, (e) => e);
    return { p, progress, started };
  };
  const refused = (re: RegExp) => (e: any) => e.toolsRefused === true && e.unavailable === true && re.test(e.message) && /Check for a Hewn update, or pick another builder under Settings › AI\.$/.test(e.message);

  test("a tool beyond those given: stopped at once", async () => {
    const t = talk([init(["WebFetch", "WebSearch", "Read"]), ...reply]);
    await assert.rejects(t.p, refused(/^Claude Code started with tools Hewn doesn't give it \(Read\), so Hewn stopped it before it did anything\./));
    assert.ok(Date.now() - t.started < 30_000);
    assert.deepEqual(t.progress, [], "nothing it said after reached you");
  });
  test("no init at all, or one that doesn't parse: stopped at its first event", async () => {
    for (const lines of [reply, ["{\"type\":\"system\",\"subtype\":\"init\",\"tools\":[", ...reply]]) {
      const t = talk(lines);
      await assert.rejects(t.p, refused(/^Claude Code didn't say which tools it has/));
      assert.deepEqual(t.progress, []);
    }
  });
  test("a run that ends without saying its tools: refused, not its reply", async () => {
    await assert.rejects(talk([], false).p, refused(/didn't say which tools it has/));
  });
  test("one that fails before it says its tools: its own failure (Claude Code missing, say)", async () => {
    await assert.rejects(claudeTalk(join(dir, "no-such-claude"), [], dir, process.env, "", ["WebSearch"], undefined, undefined, (e) => e), (e: any) => !e.toolsRefused && e.code === "ENOENT");
    await assert.rejects(claudeTalk(process.execPath, ["-e", "process.exit(3)"], dir, process.env, "", ["WebSearch"], undefined, undefined, (e) => e), (e: any) => !e.toolsRefused && /exited 3/.test(e.message));
  });
  test("two inits, the first refused: refused, never a plain stop", async () => {
    await assert.rejects(talk([init(["Read"]), init(["WebSearch"]), ...reply]).p, refused(/\(Read\)/));
  });
  test("a clean start: its reply", async () => {
    const t = talk([init(["WebSearch"]), ...reply], false);
    assert.equal(await t.p, "{}");
    assert.equal(t.progress.length, 1);
    rmSync(dir, { recursive: true, force: true });
  });
});

const claude = spawnSync("claude", ["--version"], { encoding: "utf8" });

/**
 * The tools the installed Claude Code reports at its start with these arguments. It can't reach a model: no login (a
 * home of its own, no keys in its environment) and a proxy that leads nowhere; killed at its start either way.
 */
async function reportedTools(args: string[]): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "hewn-cc-tools-"));
  const dead = "http://127.0.0.1:9";
  const c = spawn("claude", args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "cfg"), HTTPS_PROXY: dead, HTTP_PROXY: dead, https_proxy: dead, http_proxy: dead, NO_PROXY: "" }, stdio: ["pipe", "pipe", "ignore"] });
  try {
    c.stdin.on("error", () => {}).end(`${JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })}\n`);
    let out = "";
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no init event in 60 s")), 60_000);
      c.stdout.on("data", (d) => {
        out += d;
        for (const line of out.split("\n").slice(0, -1)) {
          try {
            const j = JSON.parse(line);
            if (j.type === "system" && j.subtype === "init") return (clearTimeout(timer), resolve(j.tools));
          } catch {
            // Not an event.
          }
        }
      });
      c.once("close", () => (clearTimeout(timer), reject(new Error(`claude exited before its init event: ${out.slice(0, 300)}`))));
    });
  } finally {
    c.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}

// CI doesn't install Claude Code: there this skips, and the arguments and the start check above stand for it.
test(`the installed Claude Code (${claude.stdout?.trim() || "none"}) starts a talk with the web tools and no other, a reading with none`, { skip: claude.status !== 0 && "Claude Code isn't installed", timeout: 150_000 }, async () => {
  assert.deepEqual(((await reportedTools(claudeIntakeArgs({}, false))) as string[]).sort(), ["WebFetch", "WebSearch"]);
  assert.deepEqual(await reportedTools(claudeIntakeArgs({}, true)), []);
});

const sb = builderSandboxAvailable();

describe("Claude Code's talk reaches public addresses only", { skip: !sb.ok && `${sb.how} isn't installed` }, () => {
  test("not Hewn on this machine (127.0.0.1, localhost, ::1, ::ffff:127.0.0.1), its LAN address or link-local: through Hewn's proxy or around it", async () => {
    const root = mkdtempSync(join(tmpdir(), "hewn-cc-reach-"));
    // Stands for Hewn's own port and for a device on the LAN, on IPv4 and IPv6 alike.
    let hits = 0;
    const hewn = createServer((_q, res) => (hits++, res.end("hewn")));
    await once(hewn.listen(0, "::"), "listening");
    const port = (hewn.address() as AddressInfo).port;
    const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address;
    const ws = join(root, "intake", "w-1");
    const own = join(root, "builder-home", "intake-claude", "w-1");
    for (const d of [ws, own]) mkdirSync(d, { recursive: true });
    const net = await runEgress({ ownState: [own] });
    try {
      const o = claudeIntakeSandbox(root, ws, own, net.egress);
      const curl = (sandboxed: boolean, ...a: string[]) =>
        new Promise<{ status: number | null; stdout: string }>((resolve) => {
          const args = ["-s", "--max-time", "3", ...a];
          const w = sandboxed ? wrapBuilder("/usr/bin/curl", args, o) : { command: "/usr/bin/curl", args };
          const c = spawn(w.command, w.args);
          let stdout = "";
          c.stdout.on("data", (d) => (stdout += d));
          c.once("close", (status) => resolve({ status, stdout }));
        });
      const local = [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, ...(lan ? [`http://${lan}:${port}/`] : [])];
      for (const url of local) {
        // Outside the sandbox it answers (where a firewall lets it): so a refusal inside is the sandbox's.
        const before = hits;
        const reachable = (await curl(false, "--noproxy", "*", url)).stdout === "hewn";
        assert.ok(reachable || url.includes(lan ?? "\0"), `${url} answers outside the sandbox`);
        const around = await curl(true, "--noproxy", "*", url);
        assert.notEqual(around.status, 0, `${url} around the proxy`);
        assert.match((await curl(true, url)).stdout, /public addresses only/, url);
        assert.equal(hits, before + (reachable ? 1 : 0), `${url}: only the probe from outside reached it`);
      }
      // Link-local (a cloud's metadata service): the proxy refuses it.
      assert.match((await curl(true, "http://169.254.169.254/")).stdout, /public addresses only/);
      // https goes by CONNECT: the proxy answers 403.
      for (const url of [`https://127.0.0.1:${port}/`, `https://[::1]:${port}/`]) assert.equal((await curl(true, "-k", "-o", "/dev/null", "-w", "%{http_connect}", url)).stdout, "403", url);
    } finally {
      net.done();
      hewn.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
