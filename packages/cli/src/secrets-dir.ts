// SPDX-License-Identifier: AGPL-3.0-or-later
// Where workerd's short-lived secret files go (the secrets key among them): off the data disk where there's a choice.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

/** What workerd's config can't hold in the quoted path it embeds them by. */
const UNQUOTABLE = /["\\\n\r\0]/;

/** The name of a home's own folder for them (`hewn-<12 hex of the home's real path>`), one per home. */
export function secretsFolderName(root: string): string {
  return `hewn-${createHash("sha256").update(realOr(root)).digest("hex").slice(0, 12)}`;
}

/**
 * The folder for workerd's secret files, or undefined for the data dir: `HEWN_SECRETS_DIR`, else on Linux the runtime
 * folder ($XDG_RUNTIME_DIR, else /run/user/<uid>; in memory on most systems) when it's there and yours alone. Always a
 * folder of Hewn's own in it (`secretsFolderName`), never the folder itself: that may be a mount point, which can't be
 * removed and made again. Makes nothing (`makeSecretsFolder` does).
 */
export function secretsFolder(root: string, env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform(), uid = process.getuid?.()): string | undefined {
  const own = (dir: string) => join(dir, secretsFolderName(root));
  const chosen = env.HEWN_SECRETS_DIR;
  if (chosen) {
    if (!isAbsolute(chosen)) throw new Error(`HEWN_SECRETS_DIR (${chosen}) must be an absolute path`);
    if (UNQUOTABLE.test(chosen)) throw new Error(`HEWN_SECRETS_DIR (${chosen}) can't hold a quote, a backslash or a line break`);
    if (existsSync(chosen) && !statSync(chosen).isDirectory()) throw new Error(`HEWN_SECRETS_DIR (${chosen}) isn't a folder`);
    return own(realOr(chosen));
  }
  if (os !== "linux" || uid === undefined) return undefined;
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  const st = statSync(runtime, { throwIfNoEntry: false });
  return st?.isDirectory() && st.uid === uid && !(st.mode & 0o077) && !UNQUOTABLE.test(realOr(runtime)) ? own(realOr(runtime)) : undefined;
}

/**
 * Makes Hewn's folder for the secret files (0700) and checks it, before every start (`checkSecretsFolder`). Nothing is
 * made under a folder that fails the checks: those above the first missing one are checked before anything is. Its
 * real path.
 */
export function makeSecretsFolder(dir: string, uid = process.getuid?.()): string {
  let existing = dirname(dir);
  while (!existsSync(existing)) existing = dirname(existing);
  if (!statSync(existing).isDirectory()) throw new Error(`${existing} (for workerd's secret files) isn't a folder`);
  checkAbove(realpathSync(existing), uid);
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const own = join(realpathSync(dirname(dir)), basename(dir));
  checkAbove(dirname(own), uid);
  try {
    mkdirSync(own, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return checkOwn(own, uid);
}

/**
 * What `makeSecretsFolder` checks, making nothing (for `hewn doctor`): a folder of this user's that nobody else can
 * open, and every folder above it this user's or the system's, none that another user may rename things in (writable
 * by others without the sticky bit, as /tmp and /dev/shm have). Throws what's wrong. Its real path, when it's there.
 */
export function checkSecretsFolder(dir: string, uid = process.getuid?.()): string | undefined {
  let existing = dirname(dir);
  while (!existsSync(existing)) existing = dirname(existing);
  if (!statSync(existing).isDirectory()) throw new Error(`${existing} (for workerd's secret files) isn't a folder`);
  checkAbove(realpathSync(existing), uid);
  return existsSync(dir) || lstatSync(dir, { throwIfNoEntry: false }) ? checkOwn(join(realpathSync(dirname(dir)), basename(dir)), uid) : undefined;
}

/** `p` and every folder above it: this user's or root's, and not writable by others without the sticky bit. */
function checkAbove(p: string, uid: number | undefined) {
  for (; ; p = dirname(p)) {
    const st = statSync(p);
    if (uid !== undefined && st.uid !== uid && st.uid !== 0)
      throw new Error(`${p} (above Hewn's folder for workerd's secret files) belongs to another user: choose a folder of your own (HEWN_SECRETS_DIR)`);
    if (st.mode & 0o022 && !(st.mode & 0o1000))
      throw new Error(`${p} (above Hewn's folder for workerd's secret files) can be written by others: chmod go-w it, or choose another folder (HEWN_SECRETS_DIR)`);
    if (p === dirname(p)) return;
  }
}

/** Hewn's folder itself: a folder (not a link) of this user's, closed to others, with a path workerd's config can hold. */
function checkOwn(own: string, uid: number | undefined): string {
  const st = lstatSync(own);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid))
    throw new Error(`${own} (for workerd's secret files) isn't a folder of yours: choose a folder of your own (HEWN_SECRETS_DIR)`);
  if (st.mode & 0o077) throw new Error(`${own} (for workerd's secret files) can be opened by others: chmod 700 it, or remove it`);
  if (UNQUOTABLE.test(own)) throw new Error(`${own} (for workerd's secret files) can't hold a quote, a backslash or a line break`);
  return own;
}

/** The real path, or the path as it is when there's nothing there yet. */
function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}
