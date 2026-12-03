// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { claudeActivity, codexActivity, USED_TOOL } from "@hewntools/cli/builders/activity.ts";
import { builderPrompt, claudeArgs, codexArgs, codexBuilder, forgetSession, noteSession, resumePrompt, runCli, sessionOf, withResume } from "@hewntools/cli/builders/cli.ts";
import { builderHome } from "@hewntools/cli/builders/sign-in.ts";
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
    // Its file tools stay out of its builder home (every build's transcripts, its settings) and /proc.
    const inHome = claudeArgs(job(), { id: "s", resume: false }, undefined, "/hewn/builder-home/claude");
    const denied = inHome.slice(inHome.indexOf("--disallowedTools") + 1);
    for (const rule of ["Bash", "Read(//hewn/builder-home/claude/**)", "Edit(//hewn/builder-home/claude/**)", "Write(//hewn/builder-home/claude/**)", "Read(//proc/**)"]) assert.ok(denied.includes(rule), rule);
  });

  test("Codex: always a fresh thread, keeping no session (--ephemeral), its state database and logs in its runs folder", () => {
    const first = codexArgs(job(), "/tmp/home/runs");
    assert.equal(first[0], "exec");
    assert.ok(first.includes("--ephemeral"));
    assert.ok(first.includes('sqlite_home="/tmp/home/runs"') && first.includes('log_dir="/tmp/home/runs"'));
    assert.deepEqual(first.slice(-7), ["-c", 'project_root_markers=["BUILDER.md"]', "-c", 'cli_auth_credentials_store="file"', "-C", "/tmp/ws", first.at(-1)]);
    assert.match(first.at(-1)!, /Read BUILDER\.md/);
    const again = codexArgs(job({ attempt: 2, feedback: "nope" }), "/tmp/home/runs");
    assert.ok(!again.includes("resume"));
    assert.equal(again.at(-1), builderPrompt(job({ attempt: 2, feedback: "nope" })));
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

  test("Codex, through its CLI: every attempt a fresh thread that keeps nothing, its runs folder emptied, the logins untouched", async () => {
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
    writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":"yours"}');
    // Signed in on this Hewn (its builder home), by Codex's own login.
    const own = builderHome(home, "codex");
    mkdirSync(join(own, ".codex"), { recursive: true });
    writeFileSync(join(own, ".codex", "auth.json"), '{"tokens":"the builder\'s"}');
    // What an earlier run left behind (a crash): gone before this one starts.
    mkdirSync(join(own, "runs"));
    writeFileSync(join(own, "runs", "state_5.sqlite"), "old");
    try {
      const ws = join(home, "ws");
      const logPath = join(home, "builds", "b-7.log");
      mkdirSync(ws);
      mkdirSync(dirname(logPath));
      const j = job({ buildId: "b-7", workspace: ws, logPath, platformRoot: undefined, attempt: 2, feedback: "nope" });
      noteSession("codex", "b-7", "t-old");
      await codexBuilder.build(j);
      assert.equal(fake.calls().length, 1);
      assert.doesNotMatch(fake.calls()[0], / resume /, "never resumes, even with a thread from before");
      assert.match(fake.calls()[0], /--ephemeral/);
      assert.ok(fake.calls()[0].includes(`sqlite_home="${join(own, "runs")}"`));
      assert.ok(!existsSync(join(own, "runs")), "its runs folder is emptied after the run");
      // Its builder home's login, kept in its file; neither it nor yours read, copied or written.
      assert.ok(fake.calls().every((c) => c.includes('cli_auth_credentials_store="file"')));
      assert.equal(readFileSync(join(own, ".codex", "auth.json"), "utf8"), '{"tokens":"the builder\'s"}');
      assert.equal(readFileSync(join(home, ".codex", "auth.json"), "utf8"), '{"tokens":"yours"}');
    } finally {
      Object.assign(process.env, env);
      forgetSession("b-7");
    }
  });

  test("Codex's home holds its login only, before and after each run: what a run leaves goes, and a link in place of .codex goes as a link, never followed", async () => {
    const home = mkdtempSync(join(tmpdir(), "hewn-codex-home-"));
    const own = builderHome(home, "codex");
    // Yours (or a repo): what a planted link would point Hewn's clearing at.
    const victim = join(home, "victim");
    mkdirSync(join(victim, "skills", "yours"), { recursive: true });
    writeFileSync(join(victim, "skills", "yours", "SKILL.md"), "keep");
    // What an earlier run left: instructions, skills, config, shell and git startup files.
    mkdirSync(join(own, ".codex", "skills", "s"), { recursive: true });
    mkdirSync(join(own, ".agents", "skills"), { recursive: true });
    writeFileSync(join(own, ".codex", "auth.json"), '{"tokens":"the builder\'s"}');
    for (const f of [".codex/AGENTS.md", ".codex/config.toml", ".zshenv", ".profile", ".gitconfig", ".npmrc"]) writeFileSync(join(own, f), "planted");
    // This run plants a link in place of .codex, pointing at yours.
    const bin = mkdtempSync(join(tmpdir(), "hewn-fake-"));
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nd=$(dirname "$0")\nls -A "$HOME" "$HOME/.codex" > "$d/seen"\nmv "$HOME/.codex" "$HOME/.codex-old"\nln -s ${JSON.stringify(victim)} "$HOME/.codex"\necho '{"type":"turn.completed"}'\n`, { mode: 0o755 });
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.HOME = home;
    try {
      const ws = join(home, "ws");
      mkdirSync(ws);
      mkdirSync(join(home, "builds"));
      await codexBuilder.build(job({ buildId: "b-9", workspace: ws, logPath: join(home, "builds", "b-9.log"), platformRoot: undefined }));
      assert.equal(readFileSync(join(bin, "seen"), "utf8"), `${own}:\n.codex\nruns\n\n${own}/.codex:\nauth.json\n`, "the run found its login and its runs folder only");
      assert.equal(readFileSync(join(victim, "skills", "yours", "SKILL.md"), "utf8"), "keep", "the link's target is untouched");
      assert.deepEqual(readdirSync(own), [".codex"]);
      assert.ok(lstatSync(join(own, ".codex")).isDirectory(), "a real folder again, in place of the link");
      assert.deepEqual(readdirSync(join(own, ".codex")), [], "the run gave up its own login with the folder");
    } finally {
      Object.assign(process.env, env);
    }
  });

  test("Codex builds take turns: the second waits for the first, saying so; one cancelled while it waits never starts", async () => {
    const home = mkdtempSync(join(tmpdir(), "hewn-turns-"));
    const bin = mkdtempSync(join(tmpdir(), "hewn-fake-"));
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nd=$(dirname "$0")\necho start >> "$d/calls"\nsleep 0.3\necho end >> "$d/calls"\necho '{"type":"turn.completed"}'\n`, { mode: 0o755 });
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.HOME = home;
    mkdirSync(join(builderHome(home, "codex"), ".codex"), { recursive: true });
    try {
      const make = (id: string, signal?: AbortSignal) => {
        const ws = join(home, id);
        mkdirSync(ws);
        // The platform's home is where its builds folder is: the logs' parent's parent.
        mkdirSync(join(home, "builds"), { recursive: true });
        return job({ buildId: id, workspace: ws, logPath: join(home, "builds", `${id}.log`), platformRoot: undefined, ...(signal ? { signal } : {}) });
      };
      const abort = new AbortController();
      const [a, b, c] = [make("b-a"), make("b-b"), make("b-c", abort.signal)];
      const runs = [codexBuilder.build(a), codexBuilder.build(b), codexBuilder.build(c).then(() => "ran", (e) => (e.cancelled ? "cancelled" : e.message))];
      abort.abort();
      const [, , third] = await Promise.all(runs);
      assert.equal(third, "cancelled");
      const calls = readFileSync(join(bin, "calls"), "utf8").trim().split("\n").map((l) => l.split(" ")[0]);
      assert.deepEqual(calls, ["start", "end", "start", "end"], "one at a time, and the cancelled one never ran");
      assert.match(readFileSync(b.logPath, "utf8"), /waiting for another Codex build to finish/);
      assert.doesNotMatch(existsSync(a.logPath) ? readFileSync(a.logPath, "utf8") : "", /waiting/);
    } finally {
      Object.assign(process.env, env);
    }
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
  const quiet = (code: string, idleMs: number) => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-idle-"));
    const ws = join(dir, "ws");
    mkdirSync(ws);
    const j = job({ buildId: "b-idle", workspace: ws, logPath: join(dir, "b-idle.log") });
    writeFileSync(j.logPath, "");
    const [cmd, args] = node(code);
    j.idleMs = idleMs;
    return { j, run: () => runCli(cmd, [...args], j, (e) => (e && typeof e === "object" ? "worked" : null), { ownState: [], denyKeychain: false }, process.env) };
  };
  const failure = (p: Promise<unknown>) => p.then(() => ({}) as any, (e) => e);

  test("a run that talks, or changes files, goes on past the idle time; one that falls silent is stopped, saying so", async () => {
    // 1.2 s of work against a 400 ms idle time: a line every 150 ms, then files every 150 ms.
    const talks = quiet("let n = 0; const t = setInterval(() => { console.log(JSON.stringify({ n })); if (++n === 8) clearInterval(t); }, 150);", 400);
    await talks.run();
    const writes = quiet("const fs = require('fs'); let n = 0; const t = setInterval(() => { fs.writeFileSync('f' + n + '.txt', 'x'); if (++n === 8) clearInterval(t); }, 150);", 400);
    await writes.run();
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
  noteSession("claude", "b-old", "s-old");
  assert.equal(await wb.carryOver("b-old", "b-new", { "BUILDER.md": new TextEncoder().encode("new request") }), true);
  assert.equal(readFileSync(join(root, "b-new", "src", "half.ts"), "utf8"), "half");
  assert.equal(readFileSync(join(root, "b-new", "BUILDER.md"), "utf8"), "new request");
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

