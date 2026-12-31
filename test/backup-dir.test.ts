// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { backupDirs, defaultBackupDir } from "@hewntools/cli/backup-dir.ts";
import { backupLocation } from "@hewntools/cli/backup.ts";
import { unwritable, writeConfig } from "@hewntools/cli/config.ts";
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
    for (const bad of ["/", home.root, dirname(home.root)]) assert.throws(() => writeConfig(home, { backupDir: bad }), /The backup folder can't be \/ or a folder that holds the Hewn home\./, bad);
    // A system or tool folder, or one holding one: it would be closed to every build.
    for (const bad of ["/usr/local", "/usr", "/opt/homebrew"]) assert.throws(() => writeConfig(home, { backupDir: bad }), /The backup folder can't be (a system or tool folder|\/ or a folder that holds the Hewn home)/, bad);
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
    // A file where the folder would be: its own sentence.
    const file = refusal(join(top, "a-file"));
    assert.match(file.message, /^The backup folder .* can't be made: there's a file at that path, not a folder\. Pick another folder, or move the file\.$/);
    assert.match(file.details?.raw ?? "", /EEXIST/);
    // A save leaves no temp file beside platform.json.
    writeConfig(home, { backupDir: join(top, "fine") });
    assert.deepEqual(readdirSync(home.root).filter((f) => f.startsWith("platform.json.")), []);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test("a Mac's own reasons a backup folder can't be written to: a disk not connected, a folder its privacy settings keep", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  // A disk that isn't connected: its /Volumes path is root's (EACCES).
  assert.equal(unwritable("/Volumes/Backup/hewn", err("EACCES"), "darwin"), "The backup folder /Volumes/Backup/hewn can't be written to: the account Hewn runs as isn't allowed to write there. If it's on another disk, check that the disk is connected.");
  assert.doesNotMatch(unwritable("/srv/hewn", err("EACCES"), "linux"), /disk/);
  // iCloud Drive, Documents, Desktop: macOS's privacy settings (EPERM), with where to allow it.
  assert.match(unwritable("/Users/me/Library/Mobile Documents/com~apple~CloudDocs/hewn", err("EPERM"), "darwin"), /: macOS keeps that folder private\. Allow it in System Settings › Privacy & Security, under Files and Folders or Full Disk Access, for the app Hewn runs in, such as your terminal\.$/);
  assert.match(unwritable("/srv/hewn", err("EPERM"), "linux"), /isn't allowed to write there\.$/);
});

test("hewn backup dir: a folder that can't be used is said in words, and Node's own error on the next line", async () => {
  const CLI = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
  const top = mkdtempSync(join(tmpdir(), "hewn-backup-cli-"));
  try {
    writeFileSync(join(top, "a-file"), "");
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((done) => {
      const p = execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "backup", "dir", join(top, "a-file")], { env: { ...process.env, HEWN_HOME: join(top, "home") } }, (_e, _out, stderr) => done({ code: p.exitCode, stderr }));
    });
    const lines = stderr.trim().split("\n");
    assert.equal(code, 1);
    assert.match(lines[0], /^The backup folder .* can't be made: there's a file at that path, not a folder\./);
    assert.match(lines[1] ?? "", /EEXIST/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
