// SPDX-License-Identifier: AGPL-3.0-or-later
// Whether a process Hewn wrote down is still there, for hewn doctor: `kill 0` sends nothing, it only asks.
import { existsSync, readFileSync } from "node:fs";

/** The pid when that process is gone (ESRCH); undefined when it's there (EPERM: someone's), or isn't a pid at all. */
export function deadPid(pid: unknown): number | undefined {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return undefined;
  try {
    process.kill(pid as number, 0);
    return undefined;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH" ? (pid as number) : undefined;
  }
}

/** The pid in a pid file when that process is still there; undefined when there's no file, or it's gone. */
export function livePid(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  const pid = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 && deadPid(pid) === undefined ? pid : undefined;
}
