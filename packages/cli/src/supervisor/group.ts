// SPDX-License-Identifier: AGPL-3.0-or-later
// A workerd is started as the leader of a process group of its own (spawn's `detached`), and signalled as that group:
// on Linux its sandbox is two bwrap processes, and a signal to the outer one alone left the inner one, and the
// workerd in it, running under init (one more for every SIGKILL restart, until a reboot). The group is everything the
// command started, in the sandbox's PID namespace too (bwrap keeps the group unless told to start a new session).
import { execFile, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

/**
 * Signal the process group `pid` leads; when there's no such group, the process alone, unless `groupOnly` (after the
 * leader has exited, when its pid may already be another process's).
 */
export function signalGroup(pid: number, signal: NodeJS.Signals, groupOnly = false): void {
  try {
    process.kill(-pid, signal);
  } catch {
    if (groupOnly) return;
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

/** Signal a child started with `detached: true` and everything it started. */
export function signalChild(child: ChildProcess | undefined, signal: NodeJS.Signals): void {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  signalGroup(child.pid, signal);
}

/**
 * The processes running, as [process group, command line]. On Linux from /proc, so it needs no `ps` (a Linux without
 * procps has none); a process gone between the listing and its reads is left out. Elsewhere (macOS) from `ps`: the
 * whole list, however long (Node keeps 1 MB of a command's output unless told otherwise, and a Mac's command lines
 * can be more), or nothing. What can't be read is nothing found, never an error.
 */
export function processes(): [number, string][] {
  if (existsSync("/proc/self/stat")) {
    const out: [number, string][] = [];
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const entry = procEntry(readFileSync(`/proc/${d}/stat`, "utf8"), readFileSync(`/proc/${d}/cmdline`, "utf8"));
        if (entry) out.push(entry);
      } catch {
        // gone meanwhile
      }
    }
    return out;
  }
  const r = spawnSync("ps", PS_ARGS, { encoding: "utf8", maxBuffer: PS_MAX });
  // A list cut short would leave processes out: none of it then.
  if (r.error || r.status !== 0) return [];
  return psList(r.stdout ?? "");
}

/** `processes()`, without holding up this process while the list is read: for a wait that repeats it (#445). */
export async function processesAsync(): Promise<[number, string][]> {
  if (existsSync("/proc/self/stat")) {
    const out: [number, string][] = [];
    for (const d of await readdir("/proc").catch(() => [] as string[])) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const entry = procEntry(await readFile(`/proc/${d}/stat`, "utf8"), await readFile(`/proc/${d}/cmdline`, "utf8"));
        if (entry) out.push(entry);
      } catch {
        // gone meanwhile
      }
    }
    return out;
  }
  // A list cut short would leave processes out: none of it then.
  return new Promise((done) => execFile("ps", PS_ARGS, { encoding: "utf8", maxBuffer: PS_MAX }, (err, stdout) => done(err ? [] : psList(stdout))));
}

const PS_ARGS = ["-A", "-o", "pgid=,command="];
const PS_MAX = 64 << 20;

/** One process from /proc: "pid (comm) state ppid pgrp …" (comm may hold spaces and parentheses, so count from its last ")"), and its command line. */
function procEntry(stat: string, cmdline: string): [number, string] | undefined {
  const pgrp = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
  return Number.isInteger(pgrp) ? [pgrp, cmdline.split("\0").filter(Boolean).join(" ")] : undefined;
}

/** `ps -o pgid=,command=`'s lines, as [process group, command line]. */
function psList(stdout: string): [number, string][] {
  return stdout.split("\n").flatMap((l): [number, string][] => {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    return m ? [[Number(m[1]), m[2]]] : [];
  });
}

/** One process's command line ("" when it's gone, or can't be read). */
function commandOf(pid: number): string {
  if (existsSync("/proc/self/stat")) {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
    } catch {
      return "";
    }
  }
  return spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout ?? "";
}

/** Whether a command line has `path` as one of its arguments (paths may have spaces: macOS's Application Support). */
const hasArg = (command: string, path: string) => command.trimEnd().endsWith(path) || command.includes(`${path} `);

/** How `pid` is a workerd of this home's (`config`, its capnp path): its process group, the process alone, or not at all. */
function leftover(pid: number, config: string): "group" | "process" | undefined {
  if (!pid) return undefined;
  if (processes().some(([group, command]) => group === pid && hasArg(command, config))) return "group";
  return hasArg(commandOf(pid), config) ? "process" : undefined;
}

/** Whether `pid` is still a workerd running this home's config (hewn doctor's question; stopLeftover's, without the stop). */
export const isLeftover = (pid: number, config: string) => leftover(pid, config) !== undefined;

/**
 * A workerd a previous run of this Hewn left (its supervisor died), by the pid it recorded: the whole process group,
 * when anything in it runs this home's own config (`config`: its capnp path; the leader, an outer bwrap, may be gone
 * and its inner one not); or, from a version that didn't start it in a group of its own, the process alone. Nothing
 * of another Hewn on the machine: a recorded pid may be another Hewn's group by now. Says whether it stopped one.
 */
export function stopLeftover(pid: number, config: string): boolean {
  const which = leftover(pid, config);
  if (which === "group") {
    signalGroup(pid, "SIGKILL");
    return true;
  }
  if (which === "process") {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      // already gone
    }
  }
  return false;
}
