// SPDX-License-Identifier: AGPL-3.0-or-later
// A workerd's process is signalled as its process group (supervisor/group.ts), so what it started goes with it: on
// Linux the tools' sandbox is two bwrap processes, and a SIGKILL to the outer one left the inner one and its workerd
// running under init, one more for every restart of the tools.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isLeftover, processes, signalChild, stopLeftover } from "@hewntools/cli/supervisor/group.ts";
import { sandboxed } from "@hewntools/cli/supervisor/index.ts";
import { withSystemPath } from "./system-path.ts";

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const exited = (c: ChildProcess) => new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once("exit", () => r())));
async function gone(find: () => number[], ms = 3000) {
  const until = Date.now() + ms;
  while (find().length && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return find();
}
/** Processes whose command line is `sleep <marker>` (seen from here, whatever PID namespace they're in). */
const sleepers = (marker: string) => {
  if (platform() === "linux") {
    return readdirSync("/proc").filter((d) => /^\d+$/.test(d)).filter((d) => {
      try { return readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0").join(" ").trim() === `sleep ${marker}`; } catch { return false; }
    }).map(Number);
  }
  return spawnSync("pgrep", ["-f", `^sleep ${marker}$`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
};
const marker = () => `${300 + Math.floor(Math.random() * 1000)}.${process.pid}`;

test("a signal to the process alone leaves what it started; to its group, nothing", async () => {
  const m1 = marker();
  // A process that starts another and waits, as bwrap does: started detached, like the supervisor's workerds.
  const lone = spawn("sh", ["-c", `sleep ${m1} & wait`], { detached: true, stdio: "ignore" });
  await gone(() => (sleepers(m1).length ? [] : [0]));
  const [left] = sleepers(m1);
  assert.ok(left, "the inner process started");
  lone.kill("SIGKILL");
  await exited(lone);
  assert.ok(alive(left), "the old way: the inner process outlives its parent");
  process.kill(left, "SIGKILL");

  const m2 = marker();
  const group = spawn("sh", ["-c", `sleep ${m2} & wait`], { detached: true, stdio: "ignore" });
  await gone(() => (sleepers(m2).length ? [] : [0]));
  assert.equal(sleepers(m2).length, 1);
  signalChild(group, "SIGKILL");
  await exited(group);
  assert.deepEqual(await gone(() => sleepers(m2)), []);
});

const bwrap = platform() === "linux" && ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"].some(existsSync);
test("Linux: a SIGKILL to the tools' bwrap sandbox as a group leaves no process inside it", { skip: !bwrap && "bubblewrap on Linux" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-group-"));
  const command = (m: string) => sandboxed(["sh", "-c", `sleep ${m} & wait`], { readable: [], writable: [dir] });
  // The bug: the outer bwrap killed alone, the inner one keeps the command running (under init).
  const m1 = marker();
  const [c1, ...a1] = command(m1);
  const lone = spawn(c1, a1, { detached: true, stdio: "ignore", env: withSystemPath() });
  await gone(() => (sleepers(m1).length ? [] : [0]), 5000);
  assert.equal(sleepers(m1).length, 1, "the command runs in the sandbox");
  lone.kill("SIGKILL");
  await exited(lone);
  await new Promise((r) => setTimeout(r, 500));
  const leftOver = sleepers(m1);
  for (const pid of leftOver) process.kill(pid, "SIGKILL");
  // The fix: the group.
  const m2 = marker();
  const [c2, ...a2] = command(m2);
  const group = spawn(c2, a2, { detached: true, stdio: "ignore", env: withSystemPath() });
  await gone(() => (sleepers(m2).length ? [] : [0]), 5000);
  assert.equal(sleepers(m2).length, 1, "the command runs in the sandbox");
  signalChild(group, "SIGKILL");
  await exited(group);
  assert.deepEqual(await gone(() => sleepers(m2)), []);
  // Recorded, not required: whether this bwrap leaves the inner process behind on its own (it did on the machine
  // the fix came from; --die-with-parent covers some kernels and bwrap versions, not all).
  t.diagnostic(`outer bwrap killed alone left ${leftOver.length} process(es) behind`);
});

test("a previous run's leftover: its group goes even when its leader is already gone (an outer bwrap killed alone)", async () => {
  const m = marker();
  const leader = spawn("sh", ["-c", `sleep ${m} & wait`], { detached: true, stdio: "ignore" });
  await gone(() => (sleepers(m).length ? [] : [0]));
  const [inner] = sleepers(m);
  // The leader goes, the process it started stays: the group (its pid recorded in the pid file) still has it.
  leader.kill("SIGKILL");
  await exited(leader);
  assert.ok(alive(inner));
  // hewn doctor asks the same of it, without the stop: still this home's, though the recorded pid itself is gone (#334).
  assert.equal(isLeftover(leader.pid!, `sleep ${m}`), true);
  assert.equal(stopLeftover(leader.pid!, `sleep ${m}`), true);
  assert.deepEqual(await gone(() => sleepers(m)), []);
  // Nothing of it left: nothing to stop. A pid that isn't one (nothing matches): left alone.
  assert.equal(stopLeftover(leader.pid!, `sleep ${m}`), false);
  assert.equal(stopLeftover(process.pid, "no-such-command-line"), false);
  assert.ok(alive(process.pid));
});

test("a previous run's leftover: only this home's (its own config on the command line), never another Hewn's group", async () => {
  const m = marker();
  const home = (h: string) => join(tmpdir(), `hewn-${h}-${process.pid}`, "data", "tools.capnp");
  // Like a sandbox's leader, the group's leader carries the config it runs (sh's $0 here), its child doesn't.
  const other = spawn("sh", ["-c", `sleep ${m} & wait`, home("b")], { detached: true, stdio: "ignore" });
  await gone(() => (sleepers(m).length ? [] : [0]));
  // A recorded pid that is now another Hewn's group: left alone, by its group and as a process.
  assert.equal(stopLeftover(other.pid!, home("a")), false);
  assert.equal(stopLeftover(other.pid!, home("b").replace("tools.capnp", "tools")), false, "nor a path that is only the start of its own");
  assert.ok(alive(other.pid!));
  assert.equal(sleepers(m).length, 1);
  // Its own home's config: stopped, the whole group.
  assert.equal(stopLeftover(other.pid!, home("b")), true);
  await exited(other);
  assert.deepEqual(await gone(() => sleepers(m)), []);
});

test("a previous run's leftover with no `ps` on the PATH (a Linux without procps): found from /proc on Linux; elsewhere nothing found, never a throw", async () => {
  const m = marker();
  const config = join(tmpdir(), `hewn-noprocps-${process.pid}`, "data", "tools.capnp");
  const leftover = spawn("sh", ["-c", `sleep ${m} & wait`, config], { detached: true, stdio: "ignore" });
  await gone(() => (sleepers(m).length ? [] : [0]));
  const path = process.env.PATH;
  process.env.PATH = mkdtempSync(join(tmpdir(), "hewn-nops-")); // an empty directory: no ps, no anything
  let stopped: boolean;
  try {
    stopped = stopLeftover(leftover.pid!, config);
  } finally {
    process.env.PATH = path;
  }
  if (platform() === "linux") {
    assert.equal(stopped, true, "read from /proc, no ps needed");
    await exited(leftover);
    assert.deepEqual(await gone(() => sleepers(m)), []);
  } else {
    assert.equal(stopped, false, "no ps: nothing found");
    signalChild(leftover, "SIGKILL");
    await exited(leftover);
  }
});

test("a stale pid file whose pid is gone: nothing found, never a throw", async () => {
  const dead = spawn("sh", ["-c", "exit 0"], { stdio: "ignore" });
  await exited(dead);
  assert.equal(stopLeftover(dead.pid!, join(tmpdir(), "hewn-x", "data", "tools.capnp")), false);
  assert.equal(stopLeftover(0, "x"), false);
});

test("the processes listed are all of them, also when their command lines come to more than 1 MB (macOS reads them from `ps`, whose output Node cut there)", async () => {
  // Twenty shells that wait, each with 60 KB on its command line: 1.2 MB of command lines, whatever else runs.
  const tag = `hewn-listed-${marker()}-`;
  const waiting = Array.from({ length: 20 }, () => spawn("/bin/sh", ["-c", "read line", "sh", tag + "x".repeat(60_000)], { stdio: ["pipe", "ignore", "ignore"] }));
  try {
    const listed = () => processes().filter(([, command]) => command.includes(tag)).length;
    // Until a child has exec'd, its command line is still the forked runner's.
    for (const until = Date.now() + 5000; listed() < waiting.length && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(listed(), waiting.length);
  } finally {
    for (const c of waiting) c.kill("SIGKILL");
    await Promise.all(waiting.map(exited));
  }
});

test("a `ps` that fails gives no list, not the part it printed (macOS; Linux reads /proc)", { skip: existsSync("/proc/self/stat") && "the processes are read from /proc here" }, () => {
  const bin = mkdtempSync(join(tmpdir(), "hewn-fake-ps-"));
  writeFileSync(join(bin, "ps"), "#!/bin/sh\necho '    1 /sbin/launchd'\nexit 1\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    assert.deepEqual(processes(), []);
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
});
