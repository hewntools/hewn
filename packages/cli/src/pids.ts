// SPDX-License-Identifier: AGPL-3.0-or-later
// Whether a process Hewn wrote down is still there, for hewn doctor: `kill 0` sends nothing, it only asks.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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

/** When a process started (ms since the epoch); undefined when that can't be told (it's gone, or no ps). */
export function startedAt(pid: number): number | undefined {
  if (existsSync("/proc/self/stat")) {
    try {
      // Field 22 of /proc/<pid>/stat (after the command in parentheses): clock ticks since boot.
      const ticks = Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[19]);
      const boot = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
      const hz = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout) || 100;
      return Number.isFinite(ticks) && boot ? boot * 1000 + (ticks / hz) * 1000 : undefined;
    } catch {
      return undefined;
    }
  }
  const t = Date.parse(spawnSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).stdout?.trim() ?? "");
  return Number.isFinite(t) ? t : undefined;
}

/**
 * The pid in supervisor.json when it isn't the supervisor that wrote the file: gone, or a process that started after
 * the file was written (a pid used again after a crash or a reboot; the supervisor writes it once it's up). Undefined
 * when it may still be that supervisor.
 */
export function staleSupervisor(file: string, pid: unknown): number | undefined {
  const dead = deadPid(pid);
  if (dead !== undefined || !Number.isInteger(pid) || (pid as number) <= 0) return dead;
  const started = startedAt(pid as number);
  try {
    // ps gives whole seconds: a second's slack.
    return started !== undefined && started > statSync(file).mtimeMs + 1000 ? (pid as number) : undefined;
  } catch {
    return undefined;
  }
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
