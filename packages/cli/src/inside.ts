// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading a builder's files from outside its sandbox: Hewn runs unconfined, so what it reads in a workspace it
// reads as itself. Nothing on the way may be a link, and only a regular file is read.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

/** The most a file read this way may hold. */
export const INSIDE_MAX_BYTES = 64 << 20;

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
    fd = openSync(join(root, ...parts), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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

