// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/** Where backups go by default: next to the home (`<home>-backups`; `backups` beside a checkout's data/). */
export const defaultBackupDir = (root: string) => join(dirname(root), basename(root) === "data" ? "backups" : `${basename(root)}-backups`);

/**
 * Every folder a Hewn home's backups may be in: the default, the one platform.json names (Settings, `hewn backup dir`)
 * and every one it named before (`pastBackupDirs`: their backups stay). Closed to the builders wherever they are: a
 * backup holds all of the home.
 */
export function backupDirs(root: string): string[] {
  let config: { backupDir?: unknown; pastBackupDirs?: unknown } = {};
  try {
    config = JSON.parse(readFileSync(join(root, "platform.json"), "utf8")) ?? {};
  } catch {
    // No config yet, or unreadable: the default only.
  }
  const named = [config.backupDir, ...(Array.isArray(config.pastBackupDirs) ? config.pastBackupDirs : [])];
  return [...new Set([defaultBackupDir(root), ...named.filter((d): d is string => typeof d === "string" && isAbsolute(d))])];
}
