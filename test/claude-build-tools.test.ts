// SPDX-License-Identifier: AGPL-3.0-or-later
// A Claude Code build has the tools Hewn names and no other, checked at its start.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { claudeArgs, claudeBuildTools, runCli } from "@hewntools/cli/builders/cli.ts";
import { unexpectedTools } from "@hewntools/cli/builders/tool-gate.ts";

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];
const job = (workspace = "/ws") => ({ buildId: "b-1", capabilityId: "x", kind: "create" as const, workspace, attempt: 1, logPath: join(workspace, "b-1.log") });

test("Claude Code's build: --tools names the file tools alone, under --restricted; those and the check's run without asking", () => {
  const plain = claudeArgs(job(), { id: "s", resume: false });
  assert.equal(flag(plain, "--tools"), "Read,Edit,Write,Glob,Grep");
  assert.ok(plain.includes("--restricted"));
  assert.deepEqual(plain.slice(plain.indexOf("--allowedTools") + 1, plain.indexOf("--disallowedTools")), ["Read", "Edit", "Write", "Glob", "Grep"]);
  const server = { command: "/usr/bin/node", args: ["/ws/.hewn-check/shim.mjs"] };
  const checked = claudeArgs(job(), { id: "s", resume: false }, server);
  // The check is an MCP tool: --tools names built-in ones only, and the start check allows it by name.
  assert.equal(flag(checked, "--tools"), "Read,Edit,Write,Glob,Grep");
  assert.deepEqual(claudeBuildTools(server), ["Read", "Edit", "Write", "Glob", "Grep", "mcp__hewn__check"]);
});

describe("a build whose CLI starts with a tool it wasn't given, or doesn't say, is stopped there; retrying won't help", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-start-tools-"));
  const init = (tools: string[]) => JSON.stringify({ type: "system", subtype: "init", tools });
  const work = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
  /** A stand-in for Claude Code: prints these lines in one write (a stop after the first can't come before the rest), then works on for a minute (or ends) as told. */
  const build = (lines: string[], o: { hang?: boolean; exit?: number } = {}) => {
    const j = job(dir);
    writeFileSync(j.logPath, "");
    const activity: string[] = [];
    const code = `process.stdout.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(""))}); ${o.hang ? "setTimeout(() => {}, 60_000)" : `process.exitCode = ${o.exit ?? 0}`}`;
    const started = Date.now();
    const p = runCli(process.execPath, ["-e", code], { ...j, onActivity: (a: string) => activity.push(a) }, (e) => (e?.type === "assistant" ? "worked" : null), { ownState: [], denyKeychain: false, startTools: claudeBuildTools() }, process.env);
    return { p, activity, started };
  };
  const refused = (re: RegExp) => (e: any) => e.toolsRefused === true && e.unavailable === true && re.test(e.message) && /Check for a Hewn update, or pick another builder under Settings › AI\.$/.test(e.message);

  test("a tool beyond those given: stopped at once, nothing after it counts", async () => {
    const b = build([init(["Read", "Bash", "Edit"]), work], { hang: true });
    await assert.rejects(b.p, refused(/started with tools Hewn doesn't give it \(Bash\)/));
    assert.ok(Date.now() - b.started < 30_000);
    assert.deepEqual(b.activity, []);
  });
  test("no init, or one that doesn't parse: stopped at its first event", async () => {
    for (const lines of [[work], ['{"type":"system","subtype":"init","tools":[', work]]) {
      const b = build(lines, { hang: true });
      await assert.rejects(b.p, refused(/didn't say which tools it has/));
      assert.deepEqual(b.activity, []);
    }
  });
  test("two inits, the first refused: refused, never a plain stop or a pass", async () => {
    await assert.rejects(build([init(["Bash"]), init(["Read"]), work]).p, refused(/\(Bash\)/));
  });
  test("one that ends well without saying its tools: refused; one that fails first, or whose first event is its own error: its own failure", async () => {
    await assert.rejects(build([]).p, refused(/didn't say which tools it has/));
    await assert.rejects(build([], { exit: 3 }).p, (e: any) => !e.toolsRefused && /exited with 3/.test(e.message));
    // Its own error as its first event (it couldn't start): its failure, its words in the log.
    const start = JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, errors: ["it couldn't start"] });
    for (const exit of [1, 0]) await assert.rejects(build([start], { exit }).p, (e: any) => !e.toolsRefused && /couldn't start: it couldn't start$/.test(e.message), `exit ${exit}`);
    // Stopped there, not left to go on; an init after it is refused.
    const b = build([start], { hang: true });
    await assert.rejects(b.p, (e: any) => !e.toolsRefused && /couldn't start/.test(e.message));
    assert.ok(Date.now() - b.started < 30_000);
    await assert.rejects(build([start, init(["Read", "Edit", "Write", "Glob", "Grep"]), work], { hang: true }).p, refused(/didn't say which tools it has/));
  });
  test("a clean start: it runs", async () => {
    const b = build([init(["Read", "Edit", "Write", "Glob", "Grep"]), work]);
    await b.p;
    assert.deepEqual(b.activity, ["worked"]);
    rmSync(dir, { recursive: true, force: true });
  });
});

const claude = spawnSync("claude", ["--version"], { encoding: "utf8" });

/**
 * The tools the installed Claude Code reports at its start with a build's arguments. It can't reach a model: no login
 * (a home of its own, no keys in its environment) and a proxy that leads nowhere; killed at its start either way.
 */
async function reportedTools(args: string[]): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "hewn-cc-tools-"));
  const dead = "http://127.0.0.1:9";
  const c = spawn("claude", args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "cfg"), HTTPS_PROXY: dead, HTTP_PROXY: dead, https_proxy: dead, http_proxy: dead, NO_PROXY: "" }, stdio: ["ignore", "pipe", "ignore"] });
  try {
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
test(`the installed Claude Code (${claude.stdout?.trim() || "none"}) starts a build with the file tools and no other`, { skip: claude.status !== 0 && "Claude Code isn't installed", timeout: 100_000 }, async () => {
  const args = claudeArgs(job(), { id: "11111111-1111-4111-8111-111111111111", resume: false });
  assert.deepEqual(((await reportedTools(args)) as string[]).sort(), ["Edit", "Glob", "Grep", "Read", "Write"]);
});

/** A stand-in for Hewn's check: an MCP server on stdin and stdout with one tool, `check`. */
const CHECK_STANDIN = `
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id === undefined) continue;
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "hewn", version: "0" } } });
    else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "check", description: "Hewn's check", inputSchema: { type: "object", properties: {} } }] } });
    else send({ jsonrpc: "2.0", id: m.id, result: {} });
  }
});`;

test(`the installed Claude Code (${claude.stdout?.trim() || "none"}) starts a build with a check with the file tools and the check, no other`, { skip: claude.status !== 0 && "Claude Code isn't installed", timeout: 100_000 }, async () => {
  const server = { command: process.execPath, args: ["-e", CHECK_STANDIN] };
  const args = claudeArgs(job(), { id: "11111111-1111-4111-8111-111111111112", resume: false }, server);
  const tools = ((await reportedTools(args)) as string[]).sort();
  assert.deepEqual(tools, ["Edit", "Glob", "Grep", "Read", "Write", "mcp__hewn__check"]);
  assert.deepEqual(unexpectedTools(tools, claudeBuildTools(server)), []);
});
