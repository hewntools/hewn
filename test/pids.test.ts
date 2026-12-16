// SPDX-License-Identifier: AGPL-3.0-or-later
// hewn doctor's probe of the processes Hewn wrote down (#334): gone, there (someone's), or not a pid at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deadPid, livePid } from "@hewntools/cli/pids.ts";

test("deadPid: a process that has exited is gone; this one, and another user's (EPERM), are there; no pid is no answer", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  assert.equal(deadPid(gone), gone);
  assert.equal(deadPid(process.pid), undefined);
  // pid 1 is root's: kill 0 is refused (EPERM) for a user, so it counts as there.
  if (process.getuid?.() !== 0) assert.equal(deadPid(1), undefined);
  for (const none of [undefined, null, 0, -1, "12", 1.5]) assert.equal(deadPid(none), undefined, String(none));
});

test("livePid: the pid file's process when it's still there; nothing for no file, a gone process or junk", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-pids-"));
  try {
    const file = join(dir, "workerd.pid");
    assert.equal(livePid(file), undefined, "no file");
    writeFileSync(file, `${process.pid}\n`);
    assert.equal(livePid(file), process.pid);
    writeFileSync(file, String(spawnSync(process.execPath, ["-e", ""]).pid));
    assert.equal(livePid(file), undefined, "gone");
    writeFileSync(file, "not a pid");
    assert.equal(livePid(file), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
