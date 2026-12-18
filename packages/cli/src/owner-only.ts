// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's files on disk are its owner's alone: the home, what `hewn serve` and its workerds make, the backups.
import { chmodSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { BACKUP_NAME } from "./backup.ts";
import { backupDirs } from "./backup-dir.ts";

/**
 * What `hewn serve` makes is its owner's alone: files 0600 and folders 0700 (umask 077, for the workerds and all else it
 * starts too). A home an earlier version left open to other users is closed, everything in it, once: at the first start
 * that finds it so (closeTree); so is its data folder where that's a link elsewhere, and the homes a restore set aside.
 * The backups in every folder that holds them are made the owner's (closeBackups). Never the user's own home folder,
 * nor one that holds it. Best effort: what can't be changed is left as it is.
 */
export function keepToOwner(root: string, data?: string) {
  process.umask(0o077);
  const home = (() => {
    try {
      return realpathSync(homedir());
    } catch {
      return undefined;
    }
  })();
  const holdsHome = (at: string) => {
    if (!home) return false;
    const rel = relative(at, home);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const close = (at: string) => {
    if (!holdsHome(at) && isOpen(at)) closeTree(at);
  };
  close(realpathSync(root));
  if (data) close(data);
  for (const dir of backupDirs(root)) {
    if (basename(dir).startsWith(`${basename(root)}.before-restore-`)) close(dir);
    else closeBackups(dir);
  }
}

/** Whether `path` is a folder or file other users may reach (group or other bits set), not a link. */
const isOpen = (path: string) => {
  try {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && (st.mode & 0o077) !== 0;
  } catch {
    return false;
  }
};

/** Takes group's and others' access off `path` and all in it, as `chmod -R go-rwx` does; a link is left, never followed. */
export function closeTree(path: string) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  if (st.mode & 0o077) {
    try {
      chmodSync(path, st.mode & 0o7700);
    } catch {
      // Not the owner's to change: left.
    }
  }
  if (!st.isDirectory()) return;
  let names: string[];
  try {
    names = readdirSync(path);
  } catch {
    return;
  }
  for (const name of names) closeTree(join(path, name));
}

/** The backups in `dir` (regular files with a backup's name; no link followed) made 0600, but `except`. Best effort. */
export function closeBackups(dir: string, except?: string) {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === except || !BACKUP_NAME.test(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (st.isFile() && st.mode & 0o077) chmodSync(join(dir, name), 0o600);
    } catch {
      // Gone, or not the owner's to change: left.
    }
  }
}
