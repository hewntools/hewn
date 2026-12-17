// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { claudeActivity, codexActivity, USED_TOOL } from "@hewntools/cli/builders/activity.ts";
import { claudeSessionsDir, claudeSignInHome } from "@hewntools/cli/builders/sign-in.ts";
import { builderPrompt, claudeArgs, OPENCODE_BUILDER_RULES, opencodeHome, codexArgs, codexBuildHome, codexBuilder, forgetSession, noteSession, resumePrompt, runCli, sessionOf, signInStopped, withResume, writtenSince } from "@hewntools/cli/builders/cli.ts";
import { builderTools } from "@hewntools/cli/builders/sandbox.ts";
import type { BuildJob } from "@hewntools/cli/builders/types.ts";
import { readConfig } from "@hewntools/cli/config.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { localWorkbench } from "@hewntools/cli/workbench.ts";

const job = (extra: Partial<BuildJob> = {}): BuildJob => ({ buildId: "b-9", capabilityId: "notes", kind: "create", workspace: "/tmp/ws", attempt: 1, logPath: "/tmp/b-9.log", platformRoot: "/tmp/home", ...extra });

describe("a later attempt resumes the builder's session", () => {
  test("sessions are per builder and build, for later attempts only, until forgotten", () => {
    assert.equal(sessionOf("claude", job({ attempt: 2 })), undefined);
    noteSession("claude", "b-9", "s-claude");
    noteSession("codex", "b-9", "t-codex");
    assert.equal(sessionOf("claude", job({ attempt: 1 })), undefined, "the first attempt never resumes");
    assert.equal(sessionOf("claude", job({ attempt: 2 })), "s-claude");
    assert.equal(sessionOf("codex", job({ attempt: 3 })), "t-codex");
    assert.equal(sessionOf("claude", job({ buildId: "b-other", attempt: 2 })), undefined);
    forgetSession("b-9");
    assert.equal(sessionOf("claude", job({ attempt: 2 })), undefined);
  });

  test("Claude Code: a session id of its own on the first attempt, --resume with the failure after; --restricted besides the file tools", () => {
    const first = claudeArgs(job(), { id: "11111111-1111-4111-8111-111111111111", resume: false });
    assert.equal(first[0], "-p");
    assert.match(first[1], /Read BUILDER\.md, the request, then BRIEF\.md, all of it \(in parts, if your reader cuts it short\), before you write anything: it is the implementation contract/);
    assert.match(first[1], /After reading BUILDER\.md, BRIEF\.md, and any OWNERS_WORDS\.md and OTHER_TOOLS\.md, write ui\/icon\.svg[^]*as your first implementation changes \(see "Icon" in BRIEF\.md\)/);
    assert.deepEqual(first.slice(2, 4), ["--session-id", "11111111-1111-4111-8111-111111111111"]);
    assert.ok(first.includes("--restricted"));
    assert.ok(first.includes("--disallowedTools") && first[first.indexOf("--disallowedTools") + 1] === "Bash");
    const again = claudeArgs(job({ attempt: 2, feedback: "test 'x' failed" }), { id: "11111111-1111-4111-8111-111111111111", resume: true });
    assert.deepEqual(again.slice(2, 4), ["--resume", "11111111-1111-4111-8111-111111111111"]);
    assert.equal(again[1], resumePrompt(job({ attempt: 2, feedback: "test 'x' failed" })));
    assert.match(again[1], /Attempt 2\. The platform validated your candidate and it FAILED:\n\ntest 'x' failed\n\nFix the candidate in place/);
    assert.doesNotMatch(again[1], /Read BUILDER\.md, the request/);
    assert.match(again[1], /with the request in BUILDER\.md and the contract in BRIEF\.md\. If you haven't read all of BRIEF\.md, read it before you change anything\./, "where they still are, and to read the brief now if it skipped it");
    assert.match(resumePrompt(job({ attempt: 2 })), /^Attempt 2\. Your previous run stopped before it finished\.[^]*with the request in BUILDER\.md and the contract in BRIEF\.md/);
    assert.ok(!again.includes("--session-id"));
  });

  test("Codex: exec's own options before `resume`, the shared ones after; no --ephemeral, so the thread is on disk", () => {
    const first = codexArgs(job());
    assert.equal(first[0], "exec");
    assert.ok(!first.includes("--ephemeral"));
    assert.ok(!first.includes("resume"));
    assert.deepEqual(first.slice(-7), ["-c", 'project_root_markers=["BUILDER.md"]', "-c", "features.unified_exec_tty=false", "-C", "/tmp/ws", first.at(-1)]);
    assert.match(first.at(-1)!, /Read BUILDER\.md/);
    const again = codexArgs(job({ attempt: 2, feedback: "nope" }), "01a15811-9c22-7611-80b3-3a87c3622bfd");
    const at = again.indexOf("resume");
    assert.ok(at > 0);
    assert.deepEqual(again.slice(1, at), ["--sandbox", "danger-full-access", "-c", 'project_root_markers=["BUILDER.md"]', "-c", "features.unified_exec_tty=false", "-C", "/tmp/ws"]);
    assert.deepEqual(again.slice(at + 1, at + 4), ["--ignore-user-config", "--skip-git-repo-check", "--json"]);
    assert.deepEqual(again.slice(-2), ["01a15811-9c22-7611-80b3-3a87c3622bfd", resumePrompt(job({ attempt: 2, feedback: "nope" }))]);
  });

  test("what counts as having used a tool: Claude Code's tool calls, Codex's commands and file changes", () => {
    assert.ok(USED_TOOL.test(claudeActivity({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/tmp/ws/a.ts" } }] } }, "/tmp/ws")!));
    assert.ok(USED_TOOL.test(codexActivity({ type: "item.started", item: { type: "command_execution", command: "npm test" } }, "/tmp/ws")!));
    assert.ok(USED_TOOL.test(codexActivity({ type: "item.completed", item: { type: "file_change", changes: [{ kind: "update", path: "/tmp/ws/a.ts" }] } }, "/tmp/ws")!));
    for (const line of ["💬 hello", "… thinking", "✖ thread not found", "✔ builder finished its turn", "☐ plan: x"]) assert.ok(!USED_TOOL.test(line), line);
  });

  test("a resume starts over only when it failed before any tool use; never when cancelled, logged out or the model refused", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "hewn-wr-")), "b-8.log");
    writeFileSync(log, "");
    const j = job({ buildId: "b-8", attempt: 2, feedback: "nope", logPath: log });
    const runs: (string | undefined)[] = [];
    noteSession("claude", "b-8", "s-1");
    // After a tool call: a failed attempt, the session kept for the next one.
    await assert.rejects(
      withResume("claude", j, async (r) => {
        runs.push(r);
        throw Object.assign(new Error("claude exited with 1"), { usedTools: true });
      }),
      /exited with 1/,
    );
    assert.deepEqual([...runs], ["s-1"]);
    assert.equal(sessionOf("claude", j), "s-1");
    // Before: fresh in the same attempt, the old session forgotten.
    await withResume("claude", j, async (r) => {
      runs.push(r);
      if (r) throw Object.assign(new Error("claude exited with 1"), { usedTools: false });
    });
    assert.deepEqual([...runs], ["s-1", "s-1", undefined]);
    assert.equal(sessionOf("claude", j), undefined);
    assert.match(readFileSync(log, "utf8"), /couldn't resume the earlier session; starting over/);
    for (const flag of ["cancelled", "unavailable", "modelRejected"]) {
      noteSession("claude", "b-8", "s-2");
      await assert.rejects(
        withResume("claude", j, async () => {
          throw Object.assign(new Error(flag), { usedTools: false, [flag]: true });
        }),
        new RegExp(flag),
      );
      assert.equal(sessionOf("claude", j), "s-2", `${flag}: no restart`);
    }
    forgetSession("b-8");
  });

  test("Codex, through its CLI: a resume that fails after a command or edit is a failed attempt; one that fails before starts over", async () => {
    const home = mkdtempSync(join(tmpdir(), "hewn-resume-"));
    const fake = fakeCli("codex", {
      worked: '{"type":"item.completed","item":{"type":"file_change","changes":[{"kind":"update","path":"/tmp/ws/src/index.ts"}]}}',
      gone: '{"type":"error","message":"thread not found"}',
      started: '{"type":"thread.started","thread_id":"t-new"}',
      done: '{"type":"turn.completed"}',
    });
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    process.env.PATH = `${fake.bin}:${process.env.PATH}`;
    process.env.HOME = home;
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "auth.json"), '{"OPENAI_API_KEY":"yours"}');
    try {
      const ws = join(home, "ws");
      const logPath = join(home, "builds", "b-7.log");
      mkdirSync(ws);
      mkdirSync(dirname(logPath));
      const j = job({ buildId: "b-7", workspace: ws, logPath, platformRoot: undefined, attempt: 2, feedback: "nope" });
      noteSession("codex", "b-7", "t-old");
      fake.mode("after");
      await assert.rejects(codexBuilder.build(j), /codex exited with 1/);
      assert.equal(fake.calls().length, 1, "no restart on a half-changed workspace");
      assert.match(fake.calls()[0], /resume .*t-old/);
      assert.equal(sessionOf("codex", j), "t-old", "the thread stays for the next attempt");
      fake.mode("before");
      await codexBuilder.build(j);
      assert.deepEqual(fake.calls().slice(1).map((c) => c.includes(" resume ")), [true, false], "resumed, then fresh");
      assert.match(readFileSync(logPath, "utf8"), /couldn't resume the earlier session; starting over/);
      assert.equal(sessionOf("codex", j), "t-new", "the fresh run's thread is the one to resume next");
      // Its home is the build's own; the login is there for a run only.
      const own = codexBuildHome(home, "b-7");
      assert.ok(existsSync(join(own, ".codex")));
      assert.ok(!existsSync(join(own, ".codex", "auth.json")));
      assert.equal(readFileSync(join(home, ".codex", "auth.json"), "utf8"), '{"OPENAI_API_KEY":"yours"}');
    } finally {
      Object.assign(process.env, env);
      forgetSession("b-7");
    }
  });

  test("the workbench removes what a build's builder kept: its sessions in Claude Code's home, Codex's home per build", async () => {
    const home = mkdtempSync(join(tmpdir(), "hewn-wb-"));
    const wb = localWorkbench({ root: join(home, "builds"), builders: {} });
    for (const b of ["b-1", "b-2"]) mkdirSync(join(home, "builds", b), { recursive: true });
    const claude = claudeSessionsDir(claudeSignInHome(home), join(home, "builds", "b-1"));
    const claudeOther = claudeSessionsDir(claudeSignInHome(home), join(home, "builds", "b-2"));
    const codex = codexBuildHome(home, "b-1");
    const other = codexBuildHome(home, "b-2");
    for (const d of [claude, claudeOther, join(codex, ".codex", "sessions"), join(other, ".codex")]) mkdirSync(d, { recursive: true });
    noteSession("claude", "b-1", "s");
    await wb.remove("b-1");
    assert.ok(!existsSync(claude) && !existsSync(codex), "the build's go");
    assert.ok(existsSync(other) && existsSync(claudeOther), "another build's stay");
    assert.equal(sessionOf("claude", job({ buildId: "b-1", attempt: 2 })), undefined);
  });
});

/** A builder CLI on PATH that records its calls: resuming fails (before or after a tool, per `mode`), a fresh run finishes. */
function fakeCli(name: string, lines: { worked: string; gone: string; started: string; done: string }) {
  const bin = mkdtempSync(join(tmpdir(), "hewn-fake-"));
  writeFileSync(
    join(bin, name),
    `#!/bin/sh
d=$(dirname "$0")
printf '%s' "$*" | tr '\\n' ' ' >> "$d/calls"; echo >> "$d/calls"
case " $* " in *" resume "*|*" --resume "*) resuming=1;; esac
if [ -n "$resuming" ]; then
  if [ "$(cat "$d/mode")" = after ]; then echo '${lines.worked}'; exit 1; fi
  echo '${lines.gone}'; exit 1
fi
echo '${lines.started}'
echo '${lines.done}'
`,
    { mode: 0o755 },
  );
  return {
    bin,
    mode: (m: "before" | "after") => writeFileSync(join(bin, "mode"), m),
    calls: () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n") : []),
  };
}

describe("a builder is stopped only when it does nothing (no time limit)", () => {
  const node = (code: string) => [process.execPath, ["-e", code]] as const;
  // A shell script: it starts in milliseconds even on a loaded machine, where node's own start-up can take longer
  // than a 400 ms idle time before its first line (hewn #329).
  const sh = (script: string) => ["/bin/sh", ["-c", script]] as const;
  const quiet = (code: string, idleMs: number, run: (code: string) => readonly [string, readonly string[]] = node) => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-idle-"));
    const ws = join(dir, "ws");
    mkdirSync(ws);
    const j = job({ buildId: "b-idle", workspace: ws, logPath: join(dir, "b-idle.log") });
    writeFileSync(j.logPath, "");
    const [cmd, args] = run(code);
    j.idleMs = idleMs;
    return { j, run: () => runCli(cmd, [...args], j, (e) => (e && typeof e === "object" ? "worked" : null), { ownState: [], denyKeychain: false, ...builderTools(undefined) }, process.env) };
  };
  const failure = (p: Promise<unknown>) => p.then(() => ({}) as any, (e) => e);

  test("a run whose copy of your sign-in stops working: renewed since, it says it carries on; else it says what happened, not 'log in'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-signin-"));
    try {
      const j = job({ buildId: "b-s", workspace: dir, logPath: join(dir, "b-s.log") });
      j.builderName = "Claude Code";
      writeFileSync(j.logPath, "");
      const said = (line: string) => node(`console.error(${JSON.stringify(line)}); process.exit(1)`);
      const ran = (line: string, confine: { signInUntil?: number; signInRenewed?: () => boolean } = {}) => {
        const [cmd, args] = said(line);
        return failure(runCli(cmd, [...args], j, () => null, { ownState: [], denyKeychain: false, ...confine, ...builderTools(undefined) }, process.env));
      };
      const revoked = "Failed to authenticate. API Error: 401 OAuth token revoked. Please log in again";
      const renewed = await ran(revoked, { signInRenewed: () => true });
      assert.ok(renewed.signIn && renewed.signInRenewed, renewed.message);
      assert.match(renewed.message, /^Claude Code's sign-in was renewed while this build ran, so the copy it had stopped working; carrying on with the current one$/);
      // Not renewed (or it ran out with yours): it ends, saying what happened and what to do.
      for (const out of [await ran(revoked, { signInRenewed: () => false }), await ran("API Error: 401 OAuth token has expired", { signInUntil: Date.now() - 1000 })]) {
        assert.ok(out.signIn && !out.signInRenewed, out.message);
        assert.match(out.message, /^Claude Code's sign-in was renewed or ended while this build ran, and Hewn couldn't get a fresh copy: use Claude Code once to sign in, then retry the build$/);
      }
      // Something else that retrying won't help: as before.
      const limited = (await ran("Claude AI usage limit reached")).message;
      // Who builds is chosen in Settings › AI; platform.json's "builder" isn't read (#312).
      assert.match(limited, /log in to Claude Code, or choose another builder in Settings › AI/);
      assert.doesNotMatch(limited, /platform\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a build whose sign-in was renewed meanwhile carries on in its own session with a fresh copy, twice at most, not an attempt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-renewed-"));
    try {
      const j = job({ buildId: "b-renewed", workspace: dir, logPath: join(dir, "b-renewed.log") });
      j.builderName = "Claude Code";
      writeFileSync(j.logPath, "");
      // Renewed once mid-run: the next run resumes its session (and makes a fresh copy, as every run does).
      const resumes: (string | undefined)[] = [];
      await withResume("claude", j, async (resume) => {
        resumes.push(resume);
        noteSession("claude", j.buildId, "session-1");
        if (resumes.length === 1) throw signInStopped("Claude Code", { signInRenewed: () => true });
      });
      assert.deepEqual(resumes, [undefined, "session-1"]);
      assert.match(readFileSync(j.logPath, "utf8"), /Claude Code's sign-in was renewed while this build ran, so the copy it had stopped working; carrying on with the current one/);
      // Renewed again and again: it stops after two fresh copies, saying so.
      forgetSession(j.buildId);
      let runs = 0;
      const out = await failure(withResume("claude", j, async () => {
        runs++;
        throw signInStopped("Claude Code", { signInRenewed: () => true });
      }));
      assert.equal(runs, 3);
      assert.ok(out.signIn && !out.signInRenewed, out.message);
      assert.match(out.message, /kept being renewed while this build ran: retry the build/);
      // Not renewed: no second run.
      runs = 0;
      const plain = await failure(withResume("claude", j, async () => {
        runs++;
        throw signInStopped("Claude Code", { signInRenewed: () => false });
      }));
      assert.equal(runs, 1);
      assert.match(plain.message, /couldn't get a fresh copy/);
    } finally {
      forgetSession("b-renewed");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a CLI whose sign-in is revoked once, yours renewed meanwhile, carries on and finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-revoked-"));
    try {
      const j = job({ buildId: "b-revoked", workspace: dir, logPath: join(dir, "b-revoked.log") });
      j.builderName = "Claude Code";
      writeFileSync(j.logPath, "");
      // Your sign-in as Hewn reads it, renewed by another Claude Code of yours while the first run goes (which revokes the
      // run's copy).
      const yours = join(dir, "your-sign-in");
      writeFileSync(yours, "access-1");
      const flag = join(dir, "ran-once");
      const [cmd, args] = node(`const fs = require("fs"); if (!fs.existsSync(${JSON.stringify(flag)})) { fs.writeFileSync(${JSON.stringify(flag)}, ""); fs.writeFileSync(${JSON.stringify(yours)}, "access-2"); console.error("Failed to authenticate. API Error: 401 OAuth token revoked"); process.exit(1); } console.log("{}")`);
      let runs = 0;
      await withResume("claude", j, async () => {
        runs++;
        const gave = readFileSync(yours, "utf8");
        await runCli(cmd, [...args], j, (e) => (e && typeof e === "object" ? "worked" : null), { ownState: [], denyKeychain: false, signInRenewed: () => readFileSync(yours, "utf8") !== gave, ...builderTools(undefined) }, process.env);
      });
      assert.equal(runs, 2);
      // Unchanged (renewed by no one): it ends with what to do.
      rmSync(flag);
      const out = await failure(runCli(cmd, [...args], j, () => null, { ownState: [], denyKeychain: false, signInRenewed: () => false, ...builderTools(undefined) }, process.env));
      assert.match(out.message, /couldn't get a fresh copy: use Claude Code once to sign in, then retry the build/);
    } finally {
      forgetSession("b-revoked");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the model's own words about a 401 aren't the sign-in stopping: a run that then fails for another reason fails as that", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-not-signin-"));
    try {
      const j = job({ buildId: "b-529", workspace: dir, logPath: join(dir, "b-529.log") });
      j.builderName = "Claude Code";
      writeFileSync(j.logPath, "");
      const events = [
        { type: "assistant", message: { content: [{ type: "text", text: "The API answers 401 Unauthorized when the key is wrong." }] } },
        { type: "result", is_error: true, result: "API Error: 529 Overloaded" },
      ];
      const [cmd, args] = node(`for (const e of ${JSON.stringify(events)}) console.log(JSON.stringify(e)); process.exit(1)`);
      const out = await failure(runCli(cmd, [...args], j, claudeActivity, { ownState: [], denyKeychain: false, signInRenewed: () => true, ...builderTools(undefined) }, process.env));
      assert.ok(!out.signIn && !out.signInRenewed, out.message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("OpenCode's home: renewed means a sign-in the run got now has another token; not Copilot's, not signing out, never a throw", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-oc-renewed-"));
    try {
      const yours = { config: join(dir, "yours", "config"), data: join(dir, "yours", "data"), cache: join(dir, "yours", "cache") };
      for (const d of Object.values(yours)) mkdirSync(d, { recursive: true });
      const auth = join(yours.data, "auth.json");
      const logins = (anthropic: string | undefined, copilot: string) =>
        writeFileSync(auth, JSON.stringify({ ...(anthropic ? { anthropic: { type: "oauth", access: anthropic, refresh: "r", expires: Date.now() + 3600_000 } } : {}), "github-copilot": { type: "oauth", access: copilot, refresh: "gh", expires: 0 } }));
      logins("a-1", "c-1");
      const home = await opencodeHome(join(dir, "run"), { rules: OPENCODE_BUILDER_RULES, yours, providers: () => undefined });
      logins("a-1", "c-2");
      assert.equal(home.renewed(), false, "Copilot's token turned over");
      logins(undefined, "c-1");
      assert.equal(home.renewed(), false, "signed out of anthropic");
      logins("a-2", "c-1");
      assert.equal(home.renewed(), true, "anthropic renewed");
      rmSync(auth);
      mkdirSync(auth);
      assert.equal(home.renewed(), false, "unreadable: no throw");
      home.done();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a sandboxed run gets a temp folder of its own, in its own state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-tmpdir-"));
    const ws = join(dir, "home", "builds", "b-t");
    const own = join(dir, "home", "builder-home", "codex", "b-t");
    mkdirSync(ws, { recursive: true });
    mkdirSync(own, { recursive: true });
    const j = job({ buildId: "b-t", workspace: ws, logPath: join(dir, "b-t.log"), platformRoot: join(dir, "home") });
    writeFileSync(j.logPath, "");
    await runCli(process.execPath, ["-e", "require('fs').writeFileSync('tmp.txt', require('os').tmpdir()); console.log('{}')"], j, () => null, { ownState: [own], denyKeychain: true, ...builderTools(undefined) }, { PATH: process.env.PATH });
    assert.equal(readFileSync(join(ws, "tmp.txt"), "utf8"), join(own, "tmp"));
    assert.ok(!existsSync(join(own, "tmp")), "emptied after the run");
    rmSync(dir, { recursive: true, force: true });
  });

  test("what a run leaves running in the background ends with it", async () => {
    const leaves = quiet("const c = require('child_process').spawn('sleep', ['30'], { stdio: 'ignore' }); c.unref(); require('fs').writeFileSync('left', String(c.pid)); console.log('{}');", 5_000);
    await leaves.run();
    const pid = Number(readFileSync(join(leaves.j.workspace, "left"), "utf8"));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 20 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(), false);
  });

  test("a run that talks, or changes files, goes on past the idle time; one that falls silent is stopped, saying so", async () => {
    // 1.2 s of work against a 400 ms idle time: a line every 150 ms, then files every 150 ms.
    const talks = quiet(`for n in 1 2 3 4 5 6 7 8; do echo '{"n":'$n'}'; sleep 0.15; done`, 400, sh);
    await talks.run();
    // Hewn itself busy past the idle time (a loaded machine) while the run talks on: when it wakes, the idle stop is
    // overdue and the run's lines are waiting. They're read first, and it goes on.
    const late = quiet(`for n in 1 2 3 4 5 6 7 8; do echo '{"n":'$n'}'; sleep 0.15; done`, 400, sh);
    const going = late.run();
    await new Promise((r) => setTimeout(r, 200));
    // Busy after the loop's timers, so it wakes to timers first: as Hewn would, busy elsewhere.
    await new Promise((r) => setImmediate(r));
    const until = Date.now() + 700;
    while (Date.now() < until);
    await going;
    const writes = quiet("for n in 1 2 3 4 5 6 7 8; do echo x > f$n.txt; sleep 0.15; done", 400, sh);
    await writes.run();
    // Into a folder it made after it started: watched on macOS, not elsewhere, where only the idle stop's look sees it.
    const inNew = quiet("mkdir -p src/new; for n in 1 2 3 4 5 6 7 8; do echo x > src/new/f$n.ts; sleep 0.15; done", 400, sh);
    await inNew.run();
    // Talks, then hangs: stopped, and it had done something (so it resumes).
    const hangs = quiet("console.log('{}'); setTimeout(() => {}, 60_000);", 400);
    const e = await failure(hangs.run());
    assert.equal(e.message, "no activity for 1 minute");
    assert.equal(e.idle, true);
    assert.equal(e.active, true);
    // Never did anything: hung from the start.
    const dead = await failure(quiet("setTimeout(() => {}, 60_000);", 300).run());
    assert.equal(dead.idle, true);
    assert.equal(dead.active, false);
    // Files Hewn wrote just before the run (BUILDER.md, the brief) aren't the run's work: still hung from the start.
    const briefed = quiet("setTimeout(() => {}, 60_000);", 300);
    writeFileSync(join(briefed.j.workspace, "BUILDER.md"), "x");
    const unbriefed = await failure(briefed.run());
    assert.equal(unbriefed.idle, true);
    assert.equal(unbriefed.active, false, "Hewn's own files don't count as work");
    // Its timer a moment early by the clock it measures quiet on: the stop isn't quiet that long yet, waits out the
    // rest, and stops. The lag starts once its one line is in the log, so that last sign of life is on the real clock.
    const realNow = performance.now.bind(performance);
    const early = quiet("echo '{}'; sleep 5", 1_000, sh);
    let over = false;
    const ran = failure(early.run()).finally(() => (over = true));
    // A run stopped before its line (it shouldn't be) fails at once, rather than waiting here.
    while (!/worked/.test(readFileSync(early.j.logPath, "utf8"))) {
      assert.equal(over, false, "stopped before its line");
      await new Promise((r) => setTimeout(r, 10));
    }
    performance.now = () => realNow() - 150;
    try {
      const e = await ran;
      assert.equal(e.idle, true, "stopped, not left to run out");
    } finally {
      performance.now = realNow;
    }
    // Start-up events alone (a line its formatter shows nothing for) aren't work done: hung all the same.
    const started = await failure(quiet(`console.log('"init"'); setTimeout(() => {}, 60_000);`, 300).run());
    assert.equal(started.idle, true);
    assert.equal(started.active, false);
    // Stopped by the owner before a run (between an idle stop and its resume): it doesn't start.
    const stopped = quiet("console.log('{}')", 300);
    const abort = new AbortController();
    abort.abort();
    stopped.j.signal = abort.signal;
    assert.equal((await failure(stopped.run())).cancelled, true);
  });

  test("the idle stop's last look: a file written since the last sign of life, in the workspace's own folders, puts it off", () => {
    // A watch can tell of a write late (macOS under load), or not at all (a folder made after the run started, elsewhere).
    const ws = mkdtempSync(join(tmpdir(), "hewn-written-"));
    try {
      const since = Date.now() - 5_000;
      const at = (path: string, ms: number) => (mkdirSync(join(ws, path, ".."), { recursive: true }), writeFileSync(join(ws, path), "x"), utimesSync(join(ws, path), ms / 1000, ms / 1000));
      at("old.txt", since - 60_000);
      assert.equal(writtenSince(ws, since), false);
      at("src/new/deep.ts", Date.now() - 1_000);
      assert.equal(writtenSince(ws, since), true, "a folder made since, two down");
      rmSync(join(ws, "src"), { recursive: true });
      at("node_modules/x/index.js", Date.now() - 1_000);
      at(".git/index", Date.now() - 1_000);
      assert.equal(writtenSince(ws, since), false, "not in what a build never keeps");
      at("just-before.txt", since - 1_000);
      assert.equal(writtenSince(ws, since), false, "a write before the last sign of life was counted then");
      const elsewhere = mkdtempSync(join(tmpdir(), "hewn-elsewhere-"));
      writeFileSync(join(elsewhere, "fresh.txt"), "x");
      symlinkSync(elsewhere, join(ws, "linked"));
      assert.equal(writtenSince(ws, since), false, "not through a link");
      rmSync(elsewhere, { recursive: true, force: true });
      at("ahead.txt", Date.now() + 3_600_000);
      assert.equal(writtenSince(ws, since), false, "a time ahead of now isn't a write");
      at(".env", Date.now() - 1_000);
      assert.equal(writtenSince(ws, since), true, "a dot file counts, as the watch's do");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("a run stopped for no activity resumes its session in the same attempt, as many times as it works on; a hung one is a failed attempt", async () => {
    const log = join(mkdtempSync(join(tmpdir(), "hewn-wr-")), "b-7.log");
    writeFileSync(log, "");
    const j = job({ buildId: "b-7", attempt: 1, logPath: log, idleMs: 15 * 60_000 });
    const runs: { resume?: string; resumed?: boolean; feedback?: string }[] = [];
    const lines: string[] = [];
    let n = 0;
    await withResume("claude", { ...j, onActivity: (l) => lines.push(l) }, async (resume, attempt) => {
      runs.push({ resume, resumed: attempt.resumedAfterIdle, feedback: attempt.feedback });
      noteSession("claude", "b-7", "s-7");
      if (++n < 3) throw Object.assign(new Error("no activity for 15 minutes"), { idle: true, active: true, usedTools: true });
    });
    assert.deepEqual(runs, [
      { resume: undefined, resumed: undefined, feedback: undefined },
      { resume: "s-7", resumed: true, feedback: undefined },
      { resume: "s-7", resumed: true, feedback: undefined },
    ]);
    assert.deepEqual(lines, ["no activity for 15 minutes; resuming", "no activity for 15 minutes; resuming"]);
    assert.equal(readFileSync(log, "utf8").match(/no activity for 15 minutes; resuming/g)?.length, 2);
    assert.match(resumePrompt({ ...j, attempt: 2, feedback: "test 'x' failed", resumedAfterIdle: true }), /^Hewn stopped your previous run after 15 minutes with no activity, before it finished\. Carry on in place/, "not the failure it was already given");
    // Quiet from the start: no resume, the attempt fails.
    await assert.rejects(
      withResume("claude", j, async () => {
        throw Object.assign(new Error("no activity for 15 minutes"), { idle: true, active: false, usedTools: false });
      }),
      /^Error: no activity for 15 minutes$/,
    );
    forgetSession("b-7");
  });
});

test("the idle time is platform.json's builderIdleMinutes when it's a whole number of minutes from 1 (else unset: 15); the workbench passes it to each build", async () => {
  const home = openHome(mkdtempSync(join(tmpdir(), "hewn-idle-cfg-")));
  const write = (v: unknown) => writeFileSync(join(home.root, "platform.json"), JSON.stringify({ builderIdleMinutes: v }));
  assert.equal(readConfig(home).builderIdleMinutes, undefined);
  for (const [v, want] of [[30, 30], [1, 1], [0, undefined], [2.5, undefined], ["30", undefined], [-5, undefined]] as const) {
    write(v);
    assert.equal(readConfig(home).builderIdleMinutes, want, JSON.stringify(v));
  }
  const seen: (number | undefined)[] = [];
  const wb = localWorkbench({ root: join(home.root, "builds"), builders: { probe: { name: "probe", build: async (j) => void seen.push(j.idleMs) } }, builderIdleMs: () => 7 * 60_000 });
  await wb.open("b-1", {});
  await wb.build({ buildId: "b-1", capabilityId: "x", kind: "create", builder: "probe", attempt: 1 } as any, { signal: new AbortController().signal, onActivity: () => {} });
  assert.deepEqual(seen, [7 * 60_000]);
  rmSync(home.root, { recursive: true, force: true });
});

test("a retry carries on from the failed build's workspace, the new request over it; not its builder's session, which names the old workspace's paths", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-carry-"));
  const root = join(home, "builds");
  const wb = localWorkbench({ root, builders: {} });
  await wb.open("b-old", { "src/half.ts": new TextEncoder().encode("half"), "BUILDER.md": new TextEncoder().encode("old request") });
  mkdirSync(claudeSessionsDir(claudeSignInHome(home), join(root, "b-old")), { recursive: true });
  noteSession("claude", "b-old", "s-old");
  assert.equal(await wb.carryOver("b-old", "b-new", { "BUILDER.md": new TextEncoder().encode("new request") }), true);
  assert.equal(readFileSync(join(root, "b-new", "src", "half.ts"), "utf8"), "half");
  assert.equal(readFileSync(join(root, "b-new", "BUILDER.md"), "utf8"), "new request");
  assert.ok(!existsSync(claudeSessionsDir(claudeSignInHome(home), join(root, "b-new"))), "no sessions carried");
  assert.equal(sessionOf("claude", job({ buildId: "b-new", attempt: 2 })), undefined, "nor its session");
  assert.match(builderPrompt(job({ buildId: "b-new", attempt: 1, carriesOn: "stopped" })), /an earlier build of the same request that the owner stopped before it finished: the workspace holds its work/);
  assert.match(builderPrompt(job({ buildId: "b-new", attempt: 1, carriesOn: "failed" })), /\nThis build carries on from an earlier build of the same request that didn't finish: the workspace holds its work\. Look at what's there before you write anything/);
  assert.doesNotMatch(builderPrompt(job({ buildId: "b-new", attempt: 2, carriesOn: "failed" })), /carries on from an earlier build/, "its first attempt only");
  // A create on a held new tool ("Ask builder to fix" on its warnings): its icon is there already.
  const onHeld = builderPrompt(job({ buildId: "b-new", attempt: 1, carriesOn: "held" }));
  assert.match(onHeld, /\nThis build carries on from work that waits for the owner's review: the workspace holds it, its icon and hue too\./);
  assert.doesNotMatch(onHeld, /write ui\/icon\.svg and set "hue"/, "not told to start with the icon");
  assert.match(builderPrompt(job({ buildId: "b-new", attempt: 1 })), /write ui\/icon\.svg and set "hue"/, "a fresh create still is");
  // Nothing kept (the workspace cleaned up after a day): the retry opens afresh.
  assert.equal(await wb.carryOver("b-gone", "b-other", {}), false);
  for (const b of ["b-old", "b-new"]) await wb.remove(b);
});

