// SPDX-License-Identifier: AGPL-3.0-or-later
// Finding a program on PATH, as `command -v` does, from the folders themselves.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { test } from "node:test";
import { onPath, whereOnPath } from "@hewntools/cli/on-path.ts";

test("a program is found on PATH as `command -v` finds it: a file it may run, by a bare name; any other name finds nothing and runs nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-path-"));
  try {
    writeFileSync(join(dir, "runs"), "#!/bin/sh\n");
    chmodSync(join(dir, "runs"), 0o755);
    writeFileSync(join(dir, "plain"), "");
    chmodSync(join(dir, "plain"), 0o644);
    const path = ["/nonexistent", dir].join(delimiter);
    assert.equal(whereOnPath("runs", path), join(dir, "runs"));
    assert.equal(whereOnPath("plain", path), undefined, "not one it may run");
    assert.equal(whereOnPath(".", path), undefined, "a folder");
    assert.equal(whereOnPath(`../${basename(dir)}/runs`, path), undefined, "a path, not a name");
    assert.equal(whereOnPath("", path), undefined);
    assert.equal(onPath("sh"), true);
    const ran = join(dir, "ran");
    for (const name of [`x;touch ${ran};:`, `$(touch ${ran})`, `\`touch ${ran}\``, `x || touch ${ran}`]) assert.equal(onPath(name), false, name);
    assert.equal(existsSync(ran), false);
    // A "." or empty entry is the current folder, said as a full path; with no PATH at all, a shell's own.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      assert.equal(whereOnPath("runs", "."), join(realpathSync(dir), "runs"));
      assert.equal(whereOnPath("runs", ""), join(realpathSync(dir), "runs"));
    } finally {
      process.chdir(cwd);
    }
    const path0 = process.env.PATH;
    delete process.env.PATH;
    try {
      // The shell's default PATH has /usr/bin first: where /bin is merged into it (most Linux), sh is found there.
      assert.equal(whereOnPath("sh"), existsSync("/usr/bin/sh") ? "/usr/bin/sh" : "/bin/sh");
      assert.equal(whereOnPath("runs"), undefined);
    } finally {
      process.env.PATH = path0;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
