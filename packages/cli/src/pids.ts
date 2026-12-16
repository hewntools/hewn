// SPDX-License-Identifier: AGPL-3.0-or-later
// Whether a process Hewn wrote down is still there, for hewn doctor: `kill 0` sends nothing, it only asks.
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

/** The pid in a pid file when that process is still there; undefined when there's no file, or it's gone. */
export function livePid(file: string): number | undefined {
  const pid = recordedPid(file);
  return pid !== undefined && deadPid(pid) === undefined ? pid : undefined;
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
