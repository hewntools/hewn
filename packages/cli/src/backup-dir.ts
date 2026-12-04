// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/** Where backups go by default: next to the home (`<home>-backups`; `backups` beside a checkout's data/). */
export const defaultBackupDir = (root: string) => join(dirname(root), basename(root) === "data" ? "backups" : `${basename(root)}-backups`);

/**
 * Every folder a Hewn home's backups may be in: the default, and the one platform.json names (Settings, `hewn backup
 * dir`). Closed to the builders wherever they are: a backup holds all of the home.
 */
export function backupDirs(root: string): string[] {
  let configured: unknown;
  try {
    configured = JSON.parse(readFileSync(join(root, "platform.json"), "utf8")).backupDir;
  } catch {
    // No config yet, or unreadable: the default only.
  }
  return [defaultBackupDir(root), ...(typeof configured === "string" && isAbsolute(configured) ? [configured] : [])];
}
