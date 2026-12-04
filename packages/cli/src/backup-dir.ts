// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/** Where backups go by default: next to the home (`<home>-backups`; `backups` beside a checkout's data/). */
export const defaultBackupDir = (root: string) => join(dirname(root), basename(root) === "data" ? "backups" : `${basename(root)}-backups`);

/**
 * Every folder outside a Hewn home that holds a copy of it: the backups' default folder, the one platform.json names
 * (Settings, `hewn backup dir`), every one it named before that is still there (`pastBackupDirs`: their backups stay),
 * and the home a restore set aside beside it (`<home>.before-restore-<time>`). Closed to the builders wherever they
 * are.
 */
export function backupDirs(root: string): string[] {
  let config: { backupDir?: unknown; pastBackupDirs?: unknown } = {};
  try {
    config = JSON.parse(readFileSync(join(root, "platform.json"), "utf8")) ?? {};
  } catch {
    // No config yet, or unreadable: the default only.
  }
  const past = (Array.isArray(config.pastBackupDirs) ? config.pastBackupDirs : []).filter((d) => typeof d === "string" && isAbsolute(d) && existsSync(d));
  const named = [config.backupDir, ...past].filter((d): d is string => typeof d === "string" && isAbsolute(d));
  let asides: string[] = [];
  try {
    asides = readdirSync(dirname(root))
      .filter((n) => n.startsWith(`${basename(root)}.before-restore-`))
      .map((n) => join(dirname(root), n));
  } catch {
    // The folder above the home can't be listed: none known.
  }
  return [...new Set([defaultBackupDir(root), ...named, ...asides])];
}
