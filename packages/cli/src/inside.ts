// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading a builder's files from outside its sandbox: Hewn runs unconfined, so what it reads in a workspace it
// reads as itself. Nothing on the way may be a link, and only a regular file is read.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * How a file a builder can reach is opened: on macOS with no link anywhere on its path (O_NOFOLLOW_ANY, checked by
 * the system as it opens, so a folder swapped for a link between Hewn's checks and the open still isn't followed;
 * the path's root must be its real path); elsewhere, no link at the file itself.
 */
const NO_LINK = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;
export const noLinkOpen = (file: string, flags: number, mode?: number) => openSync(file, flags | NO_LINK, mode);

/** The most a file read this way may hold. */
export const INSIDE_MAX_BYTES = 64 << 20;
/** The most a login, or a CLI's reply file, read back from a builder's run may hold. */
export const LOGIN_MAX_BYTES = 1 << 20;

/**
 * A file inside `root` (`rel`, relative), read without following a link: `root` and every folder on the way must be
 * real folders and the file a regular file (never a link, a pipe or a device), at most `max` bytes. Undefined when
 * it isn't one, or isn't there.
 */
export function readInside(root: string, rel: string, max = INSIDE_MAX_BYTES): Buffer | undefined {
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
  if (!parts.length || parts.includes("..")) return undefined;
  const folder = (d: string) => lstatSync(d, { throwIfNoEntry: false })?.isDirectory() === true;
  let dir = root;
  if (!folder(dir)) return undefined;
  for (const p of parts.slice(0, -1)) if (!folder((dir = join(dir, p)))) return undefined;
  let fd: number;
  try {
    fd = noLinkOpen(join(realpathSync(root), ...parts), constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return undefined;
    const out = Buffer.alloc(st.size);
    let at = 0;
    while (at < st.size) {
      const n = readSync(fd, out, at, st.size - at, at);
      if (!n) break;
      at += n;
    }
    return out.subarray(0, at);
  } finally {
    closeSync(fd);
  }
}


/**
 * Write a file a builder's run can reach, as a new file: whatever was there (a link included) is removed, never
 * followed, and the file is created afresh (no link followed on the way: its folder must be a real one).
 */
export function writeNew(file: string, data: string | Uint8Array, mode = 0o600) {
  if (!lstatSync(dirname(file), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${dirname(file)} isn't a folder`);
  rmSync(file, { force: true, recursive: true });
  const fd = noLinkOpen(join(realpathSync(dirname(file)), basename(file)), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode);
  try {
    writeSync(fd, typeof data === "string" ? Buffer.from(data) : data);
  } finally {
    closeSync(fd);
  }
}

/** When a builder's file was last changed, if it is a regular file (a link isn't followed): else undefined. */
export const changedAt = (file: string) => {
  const st = lstatSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? st.mtimeMs : undefined;
};

/**
 * Folders inside `root` (a builder's home), made where missing, each a real folder: a link or a file a run left in one's
 * place is removed, never followed. Their paths.
 */
export function realFolders(root: string, ...rels: string[]): string[] {
  return rels.map((rel) => {
    let dir = root;
    for (const part of rel.split(/[\\/]+/).filter((p) => p && p !== ".")) {
      if (part === "..") throw new Error(`bad path ${rel}`);
      dir = join(dir, part);
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (st && !st.isDirectory()) rmSync(dir, { force: true });
      if (!st?.isDirectory()) mkdirSync(dir, { mode: 0o700 });
    }
    return dir;
  });
}

/** Replace one of your own files whole (a refreshed login): written beside it, then renamed over it. */
export function replaceFile(file: string, data: Uint8Array, mode = 0o600) {
  const tmp = `${file}.hewn-${process.pid}-${Date.now()}`;
  writeNew(tmp, data, mode);
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
