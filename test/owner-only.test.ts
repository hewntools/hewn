// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's files on disk are its owner's alone: the home, what `hewn serve` and its workerds make, the backups.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { backupNow } from "@hewntools/cli/backup.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { keepToOwner } from "@hewntools/cli/owner-only.ts";
import { startTestHost } from "./workerd-helpers.ts";

const mode = (p: string) => statSync(p).mode & 0o777;
/** A folder of `files` (relative paths), each folder 0755 and each file 0644, as an earlier version left them. */
const open = (root: string, files: string[]) => {
  for (const f of files) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), "x", { mode: 0o644 });
    chmodSync(join(root, f), 0o644);
  }
  for (const d of [root, ...files.map((f) => join(root, f, ".."))]) chmodSync(d, 0o755);
};

test("a new home is its owner's alone; serve closes one an earlier version left open, all in it, and what it starts makes 0600", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-owner-")));
  const umask = process.umask();
  try {
    assert.equal(mode(openHome(join(dir, "new")).root), 0o700);
    const old = join(dir, "old");
    open(old, ["workerd/do/hewn-owner/x.sqlite", "builds/b-1/log.txt", "capabilities/notes/state.db"]);
    // A link in it to a file elsewhere: not followed.
    writeFileSync(join(dir, "elsewhere"), "x", { mode: 0o644 });
    chmodSync(join(dir, "elsewhere"), 0o644);
    symlinkSync(join(dir, "elsewhere"), join(old, "builds", "link"));
    keepToOwner(old);
    for (const d of ["", "workerd", "workerd/do", "workerd/do/hewn-owner", "builds", "builds/b-1", "capabilities"]) assert.equal(mode(join(old, d)), 0o700, d);
    for (const f of ["workerd/do/hewn-owner/x.sqlite", "builds/b-1/log.txt", "capabilities/notes/state.db"]) assert.equal(mode(join(old, f)), 0o600, f);
    assert.equal(mode(join(dir, "elsewhere")), 0o644);
    spawnSync("/bin/sh", ["-c", "echo x > made.sqlite && mkdir made"], { cwd: join(old, "workerd") });
    assert.equal(mode(join(old, "workerd", "made.sqlite")), 0o600);
    assert.equal(mode(join(old, "workerd", "made")), 0o700);
    // Its data folder, where it's a link to another disk.
    const disk = join(dir, "disk");
    open(disk, ["do/y.sqlite"]);
    keepToOwner(old, disk);
    assert.deepEqual([mode(disk), mode(join(disk, "do", "y.sqlite"))], [0o700, 0o600]);
  } finally {
    process.umask(umask);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("serve never closes the user's own home folder, nor one that holds it, and starts with no home folder at all", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-owner-home-")));
  const umask = process.umask();
  const home = process.env.HOME;
  try {
    open(dir, ["user/notes.txt", "hewn/platform.json"]);
    // The home is the user's home folder; then one that holds it.
    for (const [root, user] of [
      [join(dir, "user"), join(dir, "user")],
      [dir, join(dir, "user")],
    ]) {
      process.env.HOME = user;
      keepToOwner(root);
      assert.equal(mode(root), 0o755, root);
      assert.equal(mode(join(dir, "user", "notes.txt")), 0o644);
    }
    process.env.HOME = join(dir, "gone");
    keepToOwner(join(dir, "hewn"));
    assert.equal(mode(join(dir, "hewn")), 0o700);
  } finally {
    process.env.HOME = home;
    process.umask(umask);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backups are their owner's alone, in every folder that holds them, a home set aside by a restore too; a link isn't followed, and one it can't change doesn't stop a backup", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-owner-backups-")));
  const umask = process.umask();
  try {
    const home = openHome(join(dir, "home"));
    const backups = join(dir, "home-backups");
    open(backups, ["hewn-backup-2026-01-01.zip", "notes.txt"]);
    writeFileSync(join(dir, "elsewhere.zip"), "x", { mode: 0o644 });
    chmodSync(join(dir, "elsewhere.zip"), 0o644);
    symlinkSync(join(dir, "elsewhere.zip"), join(backups, "hewn-backup-2026-01-02.zip"));
    open(join(dir, "home.before-restore-20260101-000000"), ["workerd/do/z.sqlite"]);
    keepToOwner(home.root);
    process.umask(umask);
    assert.equal(mode(join(backups, "hewn-backup-2026-01-01.zip")), 0o600);
    assert.equal(mode(join(backups, "notes.txt")), 0o644, "only Hewn's backups");
    assert.equal(mode(join(dir, "elsewhere.zip")), 0o644, "a link isn't followed");
    assert.equal(mode(join(dir, "home.before-restore-20260101-000000", "workerd", "do", "z.sqlite")), 0o600);
    // An older one it can't change (immutable here), and a partial an interrupted write left: today's is written 0600.
    const older = join(backups, "hewn-backup-2026-01-03.zip");
    writeFileSync(older, "", { mode: 0o644 });
    chmodSync(older, 0o644);
    const locked = platform() === "darwin" && spawnSync("chflags", ["uchg", older]).status === 0;
    const today = new Date();
    const name = `hewn-backup-${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}.zip`;
    writeFileSync(join(backups, `.${name}.partial`), "", { mode: 0o644 });
    chmodSync(join(backups, `.${name}.partial`), 0o644);
    try {
      const made = backupNow(home, backups, today);
      assert.equal(mode(made.file), 0o600);
      if (locked) assert.equal(mode(older), 0o644);
    } finally {
      if (locked) spawnSync("chflags", ["nouchg", older]);
    }
  } finally {
    process.umask(umask);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hewn serve closes a home an earlier version left open: its data's files 0600, the home 0700", async () => {
  const umask = process.umask();
  const h = await startTestHost({ prepare: (root) => open(root, ["workerd/do/hewn-owner/old.sqlite"]) });
  try {
    assert.equal(mode(h.root), 0o700);
    assert.equal(mode(join(h.root, "workerd", "do", "hewn-owner", "old.sqlite")), 0o600);
  } finally {
    await h.stop();
    process.umask(umask);
  }
});
