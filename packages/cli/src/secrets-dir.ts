// SPDX-License-Identifier: AGPL-3.0-or-later
// Where workerd's short-lived secret files go (the secrets key among them): off the data disk where there's a choice.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/**
 * The folder for workerd's secret files, or undefined for the data dir: `HEWN_SECRETS_DIR`, else on Linux the runtime
 * folder ($XDG_RUNTIME_DIR, else /run/user/<uid>; in memory on most systems) when it's there and yours alone. Always a
 * folder of Hewn's own in it, one per home (`hewn-<hash>`), never the folder itself: that may be a mount point, which
 * can't be removed and made again. Makes nothing (`makeSecretsFolder` does).
 */
export function secretsFolder(root: string, env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform(), uid = process.getuid?.()): string | undefined {
  const own = (dir: string) => join(dir, `hewn-${createHash("sha256").update(realOr(root)).digest("hex").slice(0, 12)}`);
  const chosen = env.HEWN_SECRETS_DIR;
  if (chosen) {
    if (!isAbsolute(chosen)) throw new Error(`HEWN_SECRETS_DIR (${chosen}) must be an absolute path`);
    // workerd's config names the files in a quoted string.
    if (/["\\\n\r\0]/.test(chosen)) throw new Error(`HEWN_SECRETS_DIR (${chosen}) can't hold a quote, a backslash or a line break`);
    return own(realOr(chosen));
  }
  if (os !== "linux" || uid === undefined) return undefined;
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  const st = statSync(runtime, { throwIfNoEntry: false });
  return st?.isDirectory() && st.uid === uid && !(st.mode & 0o077) && !/["\\\n\r\0]/.test(runtime) ? own(realOr(runtime)) : undefined;
}

/**
 * Makes Hewn's folder for the secret files (0700) and checks it, before every start: a folder of this user's that
 * nobody else can open, and every folder above it this user's or the system's, none that another user may rename
 * things in (writable by others without the sticky bit, as /tmp and /dev/shm have). Refused otherwise. Its real path.
 */
export function makeSecretsFolder(dir: string, uid = process.getuid?.()): string {
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const parent = realpathSync(dirname(dir));
  for (let p = parent; ; p = dirname(p)) {
    const st = statSync(p);
    if (uid !== undefined && st.uid !== uid && st.uid !== 0)
      throw new Error(`${p} (above Hewn's folder for workerd's secret files) belongs to another user: choose a folder of your own (HEWN_SECRETS_DIR)`);
    if (st.mode & 0o022 && !(st.mode & 0o1000))
      throw new Error(`${p} (above Hewn's folder for workerd's secret files) can be written by others: chmod go-w it, or choose another folder (HEWN_SECRETS_DIR)`);
    if (p === dirname(p)) break;
  }
  const own = join(parent, dir.slice(dirname(dir).length + 1));
  try {
    mkdirSync(own, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const st = lstatSync(own);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid))
    throw new Error(`${own} (for workerd's secret files) isn't a folder of yours: choose a folder of your own (HEWN_SECRETS_DIR)`);
  if (st.mode & 0o077) throw new Error(`${own} (for workerd's secret files) can be opened by others: chmod 700 it, or remove it`);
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
