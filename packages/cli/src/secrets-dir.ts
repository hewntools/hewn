// SPDX-License-Identifier: AGPL-3.0-or-later
// Where workerd's short-lived secret files go (the secrets key among them): off the data disk where there's a choice.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { platform } from "node:os";
import { isAbsolute, join } from "node:path";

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
    return own(realOr(chosen));
  }
  if (os !== "linux" || uid === undefined) return undefined;
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  const st = statSync(runtime, { throwIfNoEntry: false });
  return st?.isDirectory() && st.uid === uid && !(st.mode & 0o077) ? own(realOr(runtime)) : undefined;
}

/**
 * Makes Hewn's folder for the secret files (0700) and checks it: a folder of this user's that nobody else can open, in
 * a folder nobody else can swap it in (yours, or the system's and closed to others or sticky, as /dev/shm and /tmp).
 * Refused otherwise. Its real path.
 */
export function makeSecretsFolder(dir: string, uid = process.getuid?.()): string {
  const parent = join(dir, "..");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const p = statSync(parent);
  if (uid !== undefined && p.uid !== uid && !(p.uid === 0 && (!(p.mode & 0o022) || p.mode & 0o1000)))
    throw new Error(`${parent} (for workerd's secret files) can be changed by another user: choose a folder of yours (HEWN_SECRETS_DIR)`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || st.mode & 0o077)
    throw new Error(`${dir} (for workerd's secret files) must be a folder of yours that only you can open: chmod 700 it, or remove it`);
  return realpathSync(dir);
}

/** The real path, or the path as it is when there's nothing there yet. */
function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}
