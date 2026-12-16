// SPDX-License-Identifier: AGPL-3.0-or-later
// hewn doctor's probe of the processes Hewn wrote down (#334): gone, there (someone's), or not a pid at all.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deadPid, leftoverWorkerd, staleSupervisor, startedAt } from "@hewntools/cli/pids.ts";
import { isLeftover } from "@hewntools/cli/supervisor/group.ts";

// Until the child has exec'd, its command line is still the forked runner's.
async function until(ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("deadPid: a process that has exited is gone; this one, and another user's (EPERM), are there; no pid is no answer", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  assert.equal(deadPid(gone), gone);
  assert.equal(deadPid(process.pid), undefined);
  // pid 1 is root's: kill 0 is refused (EPERM) for a user, so it counts as there.
  if (process.getuid?.() !== 0) assert.equal(deadPid(1), undefined);
  for (const none of [undefined, null, 0, -1, "12", 1.5]) assert.equal(deadPid(none), undefined, String(none));
});

test("staleSupervisor: the pid in supervisor.json counts as gone when it's gone, or started after the file was written (used again)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-pids-"));
  const file = join(dir, "supervisor.json");
  writeFileSync(file, "{}");
  // Started after the file: a reused pid (ps tells start times to the second).
  await new Promise((r) => setTimeout(r, 2100));
  const later = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: "ignore" });
  try {
    await until(() => startedAt(later.pid!) !== undefined);
    assert.equal(staleSupervisor(file, later.pid), later.pid, "started after the file");
    assert.equal(staleSupervisor(file, process.pid), undefined, "this process started before the file: may be the one");
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
    assert.equal(staleSupervisor(file, gone), gone);
    assert.equal(staleSupervisor(file, undefined), undefined, "an older Hewn's file with no pid");
  } finally {
    later.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});


test("isLeftover: a live pid counts as this home's workerd only when it runs this home's config (a reused pid doesn't)", async () => {
  const config = join(tmpdir(), "hewn-pids-home", "workerd", "config.capnp");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", config], { detached: true, stdio: "ignore" });
  try {
    await until(() => isLeftover(child.pid!, config));
    assert.equal(isLeftover(child.pid!, join(tmpdir(), "another-home", "workerd", "config.capnp")), false, "another home's config");
    assert.equal(isLeftover(process.pid, config), false, "a live process that isn't a workerd of this home");
  } finally {
    child.kill("SIGKILL");
  }
});

test("leftoverWorkerd: from a real home, the recorded pid when it runs that home's config; nothing for no folder or someone else's pid", async () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-pids-home-"));
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", join(realpathSync(root), "workerd", "config.capnp")], { detached: true, stdio: "ignore" });
  try {
    assert.equal(leftoverWorkerd(root), undefined, "no workerd folder");
    mkdirSync(join(root, "workerd"));
    writeFileSync(join(root, "workerd", "workerd.pid"), String(child.pid));
    await until(() => leftoverWorkerd(root) === child.pid);
    writeFileSync(join(root, "workerd", "workerd.pid"), String(process.pid));
    assert.equal(leftoverWorkerd(root), undefined, "a pid that isn't this home's workerd");
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});
