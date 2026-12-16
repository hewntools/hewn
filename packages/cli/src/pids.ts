// SPDX-License-Identifier: AGPL-3.0-or-later
// Whether a process Hewn wrote down is still there, for hewn doctor: `kill 0` sends nothing, it only asks.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isLeftover } from "./supervisor/group.ts";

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

/** The pid a pid file holds, whether or not that process is still there; undefined for no file or no pid. */
function recordedPid(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  const pid = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/**
 * A process's start as the system keeps it, to tell it from a later process with the same pid: Linux, its start in clock
 * ticks since boot (/proc/<pid>/stat field 22); macOS, ps's lstart. Neither moves when the wall clock steps. Undefined
 * when it can't be read (gone, or no ps).
 */
export function startMark(pid: number): string | undefined {
  if (existsSync("/proc/self/stat")) {
    try {
      // After the command in parentheses, which may itself hold ") ": from the last one, as group.ts reads it.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || undefined;
    } catch {
      return undefined;
    }
  }
  // lstart is written for the locale and time zone: C and UTC, so the writer and the reader get the same string.
  return spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout?.trim() || undefined;
}

/**
 * The pid in supervisor.json when it isn't the supervisor that wrote the file: gone, or a process with another start
 * mark than the one the file recorded (a pid used again after a crash or a reboot). Undefined when it may still be that
 * supervisor, or the file has no mark (an older Hewn's).
 */
export function staleSupervisor(pid: unknown, mark: unknown): number | undefined {
  const dead = deadPid(pid);
  if (dead !== undefined || typeof mark !== "string" || !Number.isInteger(pid) || (pid as number) <= 0) return dead;
  const now = startMark(pid as number);
  return now !== undefined && now !== mark ? (pid as number) : undefined;
}

/**
 * This home's platform workerd from an earlier run, still there: the recorded pid when it, or what's left of its group
 * (an outer bwrap gone, the workerd inside not), runs this home's own config, as stopLeftover checks. A reused pid is
 * someone else's: no. Undefined too when the home's workerd folder can't be read.
 */
export function leftoverWorkerd(homeRoot: string): number | undefined {
  try {
    const data = realpathSync(join(homeRoot, "workerd"));
    const pid = recordedPid(join(data, "workerd.pid"));
    return pid !== undefined && isLeftover(pid, join(data, "config.capnp")) ? pid : undefined;
  } catch {
    return undefined;
  }
}
