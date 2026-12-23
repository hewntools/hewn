// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { backupDirs, defaultBackupDir } from "@hewntools/cli/backup-dir.ts";
import { backupLocation } from "@hewntools/cli/backup.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { openHome } from "@hewntools/cli/home.ts";

test("every folder Hewn's backups went to is remembered, so it stays closed to builds; a folder holding the home is refused", () => {
  const top = mkdtempSync(join(tmpdir(), "hewn-backup-dirs-"));
  try {
    const home = openHome(join(top, "home"));
    const [a, b] = [join(top, "a"), join(top, "b")];
    writeConfig(home, { backupDir: a });
    writeConfig(home, { backupDir: b });
    writeConfig(home, { backupDir: null });
    assert.deepEqual(backupDirs(home.root).sort(), [defaultBackupDir(home.root), a, b].sort());
    for (const bad of ["/", home.root, dirname(home.root)]) assert.throws(() => writeConfig(home, { backupDir: bad }), /The backup folder can't be \/ or a folder Hewn's home is in\./, bad);
    // A system or tool folder, or one holding one: it would be closed to every build.
    for (const bad of ["/usr/local", "/usr", "/opt/homebrew"]) assert.throws(() => writeConfig(home, { backupDir: bad }), /The backup folder can't be (a system or tool folder|\/ or a folder Hewn's home is in)/, bad);
    // A past folder gone since is no longer listed.
    rmSync(a, { recursive: true, force: true });
    writeConfig(home, { backupDir: join(top, "c") });
    writeConfig(home, { backupDir: null });
    assert.deepEqual(backupDirs(home.root).sort(), [defaultBackupDir(home.root), b, join(top, "c")].sort());
    // A relative one (a hand-edited platform.json) isn't used: the default, as the sandbox reads it.
    assert.equal(backupLocation(home, "relative/backups").dir, defaultBackupDir(home.root));
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
