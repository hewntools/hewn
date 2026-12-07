// SPDX-License-Identifier: AGPL-3.0-or-later
// A talk with Claude Code has the web tools and nothing else, and its web reaches public addresses only.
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
import { claudeIntakeArgs, claudeIntakeSandbox, claudeIntakeTools, unexpectedTools } from "@hewntools/cli/intake.ts";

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

test("the tools Claude Code says it has at its start: anything beyond those given stops the run", () => {
  assert.deepEqual(unexpectedTools(["WebFetch", "WebSearch"], claudeIntakeTools(false)), []);
  assert.deepEqual(unexpectedTools(["WebSearch"], claudeIntakeTools(false)), []);
  assert.deepEqual(unexpectedTools(["WebFetch", "Read", "Glob"], claudeIntakeTools(false)), ["Read", "Glob"]);
  assert.deepEqual(unexpectedTools(["WebFetch"], claudeIntakeTools(true)), ["WebFetch"]);
  assert.deepEqual(unexpectedTools([], claudeIntakeTools(true)), []);
  assert.deepEqual(unexpectedTools(undefined, claudeIntakeTools(false)), ["(no list of its tools)"]);
});

const claude = spawnSync("claude", ["--version"], { encoding: "utf8" });

/** The tools the installed Claude Code reports at its start with the talk's arguments: no login, no settings, killed after. */
async function reportedTools(summarize: boolean): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "hewn-cc-tools-"));
  try {
    const c = spawn("claude", claudeIntakeArgs({}, summarize), { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "cfg") }, stdio: ["pipe", "pipe", "ignore"] });
    c.stdin.on("error", () => {}).end(`${JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })}\n`);
    let out = "";
    const tools = await new Promise<unknown>((resolve, reject) => {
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
    c.kill("SIGKILL");
    return tools;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test(`the installed Claude Code (${claude.stdout?.trim() || "none"}) starts a talk with the web tools and no other, a reading with none`, { skip: claude.status !== 0 && "Claude Code isn't installed", timeout: 150_000 }, async () => {
  assert.deepEqual(((await reportedTools(false)) as string[]).sort(), ["WebFetch", "WebSearch"]);
  assert.deepEqual(await reportedTools(true), []);
});

const sb = builderSandboxAvailable();

describe("Claude Code's talk reaches public addresses only", { skip: !sb.ok && `${sb.how} isn't installed` }, () => {
  test("not Hewn on this machine (127.0.0.1, localhost), its LAN address or link-local: through Hewn's proxy or around it", async () => {
    const root = mkdtempSync(join(tmpdir(), "hewn-cc-reach-"));
    // Stands for Hewn's own port, and for a device on the LAN (this machine's LAN address, where it has one).
    let hits = 0;
    const hewn = createServer((_q, res) => (hits++, res.end("hewn")));
    await once(hewn.listen(0, "0.0.0.0"), "listening");
    const port = (hewn.address() as AddressInfo).port;
    const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address;
    const ws = join(root, "intake", "w-1");
    const own = join(root, "builder-home", "intake-claude", "w-1");
    for (const d of [ws, own]) mkdirSync(d, { recursive: true });
    const net = await runEgress({ ownState: [own] });
    try {
      const o = claudeIntakeSandbox(root, ws, own, net.egress);
      const curl = (...a: string[]) =>
        new Promise<{ status: number | null; stdout: string }>((resolve) => {
          const w = wrapBuilder("/usr/bin/curl", ["-s", "--max-time", "3", ...a], o);
          const c = spawn(w.command, w.args);
          let stdout = "";
          c.stdout.on("data", (d) => (stdout += d));
          c.once("close", (status) => resolve({ status, stdout }));
        });
      const urls = [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, "http://169.254.169.254/", "http://[::1]/", ...(lan ? [`http://${lan}:${port}/`] : [])];
      for (const url of urls) {
        assert.match((await curl(url)).stdout, /public addresses only/, url);
        assert.notEqual((await curl("--noproxy", "*", url)).status, 0, `${url} without the proxy`);
      }
      // https goes by CONNECT: refused the same way.
      assert.notEqual((await curl("-k", `https://127.0.0.1:${port}/`)).status, 0);
      assert.equal(hits, 0);
    } finally {
      net.done();
      hewn.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
