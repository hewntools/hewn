// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

test("a backup folder that can't be written to is refused in whole sentences, with Node's own error kept apart for the log", (t) => {
  const top = mkdtempSync(join(tmpdir(), "hewn-backup-words-"));
  try {
    const home = openHome(join(top, "home"));
    const refusal = (dir: string) => {
      try {
        writeConfig(home, { backupDir: dir });
      } catch (e) {
        return e as Error & { details?: { raw?: string } };
      }
      assert.fail(`${dir} was saved`);
    };
    // Part of the path is a file: not a folder.
    writeFileSync(join(top, "a-file"), "");
    const notDir = refusal(join(top, "a-file", "backups"));
    assert.match(notDir.message, /^The backup folder .* can't be made: part of the path isn't there, or isn't a folder\./);
    assert.doesNotMatch(notDir.message, /ENOTDIR|ENOENT/);
    assert.match(notDir.details?.raw ?? "", /ENOTDIR|ENOENT/);
    // A folder the account may not write to (root writes anywhere, so not as root).
    if (process.getuid?.() === 0) t.diagnostic("running as root: the not-allowed case is skipped");
    else {
      mkdirSync(join(top, "locked"));
      chmodSync(join(top, "locked"), 0o500);
      try {
        const locked = refusal(join(top, "locked", "backups"));
        assert.match(locked.message, /^The backup folder .* can't be written to: the account Hewn runs as isn't allowed to write there\.$/);
        assert.match(locked.details?.raw ?? "", /EACCES|EPERM/);
      } finally {
        chmodSync(join(top, "locked"), 0o700);
      }
    }
    // A save leaves no temp file beside platform.json.
    writeConfig(home, { backupDir: join(top, "fine") });
    assert.deepEqual(readdirSync(home.root).filter((f) => f.startsWith("platform.json.")), []);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
