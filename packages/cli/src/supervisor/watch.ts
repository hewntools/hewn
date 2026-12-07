// SPDX-License-Identifier: AGPL-3.0-or-later
// The watchdog's loop: a health check every `intervalMs`, and `onStall` once a process hasn't answered for longer
// than it's allowed. With `backoff`, each restart doubles the time the next stall is allowed (up to 2 minutes), until
// the process has answered for a minute without a break: a restart doesn't help a process that gets no CPU (a
// throttled shared CPU), and each one costs CPU it doesn't have.

import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";

/** How long a process must answer without a break before its restarts are forgotten, and the most a stall is allowed. */
export const BACKOFF_WINDOW_MS = 60_000;
export const BACKOFF_MAX_MS = 120_000;

/**
 * A silence is the machine's (starved), not the process's (stuck), when over the last `stallMs` it got less CPU than this
 * share of the time, it wasn't held back by its own CPU quota, and it was runnable and waiting for a CPU for at least
 * RUNQUEUE_SHARE of the time (Linux's schedstat; elsewhere, runnable now and before while the machine's load is at its
 * CPUs). Such a silence is waited for, up to BACKOFF_MAX_MS without an answer; a restart wouldn't help. Stuck code burns
 * CPU (or its quota); a deadlocked process waits on nothing runnable.
 */
export const STARVED_SHARE = 0.1;
export const RUNQUEUE_SHARE = 0.5;

/** What the watchdog reads of a process and those under it, to tell a starved one from a stuck one. */
export interface ProcSample {
  /** CPU time used so far (user and system), ms. */
  cpuMs: number;
  /** Time spent runnable and waiting for a CPU so far, ms, over all its threads (Linux's schedstat). */
  waitMs?: number;
  /** Whether one of them is runnable now (state R). */
  runnable: boolean;
  /** Its cgroup's CPU throttling so far, µs (cpu.stat, its own and its parents'), where it has one. */
  throttledUs?: number;
}

/** Whether the time from `a` to `b` (`ms`) was a starved one (see STARVED_SHARE). */
export function starvedBetween(a: ProcSample, b: ProcSample, ms: number, busy: () => boolean): boolean {
  if (b.cpuMs - a.cpuMs >= ms * STARVED_SHARE) return false;
  // It used what its quota lets it: its own doing.
  if (a.throttledUs !== undefined && b.throttledUs !== undefined && b.throttledUs > a.throttledUs) return false;
  if (a.waitMs !== undefined && b.waitMs !== undefined) return b.waitMs - a.waitMs >= ms * RUNQUEUE_SHARE;
  return a.runnable && b.runnable && busy();
}

/** How long a process may go without answering after `strikes` restarts it hasn't yet answered a minute since. */
export const allowedStall = (stallMs: number, strikes: number) => Math.min(BACKOFF_MAX_MS, stallMs * 2 ** strikes);

export function watchHealth(o: {
  intervalMs: number;
  stallMs: number;
  check: (timeoutMs: number) => Promise<boolean>;
  /**
   * Called with how long it went without an answer, how long the next stall may last before it's called again, and
   * whether it was restarted before (and hasn't answered for a minute since).
   */
  onStall: (seconds: number, nextAllowedMs: number, again: boolean) => Promise<void> | void;
  backoff?: boolean;
  /** While false, a silence isn't counted (the process is starting: it hasn't answered since it started). */
  ready?: () => boolean;
  /** The process and those under it, read each look while it's silent (undefined when it can't be read). */
  sample?: () => Promise<ProcSample | undefined>;
  /** Whether the machine is short of CPU, where no run-queue wait can be read (default: its load at or above its CPUs). */
  busy?: () => boolean;
  /** Once a silence is found starved (how long, and the CPU it got over the last stallMs, in ms): waited for, not restarted. */
  onStarved?: (seconds: number, cpuMs: number) => void;
  now?: () => number;
}): ReturnType<typeof setInterval> {
  const now = o.now ?? Date.now;
  let lastOk = now();
  /** Restarts since it last answered for a minute without a break; and since when it has answered without a break. */
  let strikes = 0;
  let okSince = now();
  let failing = false;
  let checking = false;
  /** The silence's samples (the last stallMs and one before), and whether it was said to be starved. */
  let silence: { samples: { at: number; s: ProcSample }[]; starved: boolean } | null = null;
  const busy = o.busy ?? machineBusy;
  const t = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      // A ping that timed out may have been this process's own pause (a long synchronous step, a laptop
      // waking), not workerd's: one more, with a fresh timeout, before it counts.
      if ((await o.check(o.intervalMs)) || (await o.check(o.intervalMs))) {
        if (failing) okSince = now();
        failing = false;
        silence = null;
        lastOk = now();
        if (strikes && now() - okSince >= BACKOFF_WINDOW_MS) strikes = 0;
      } else if (o.ready && !o.ready()) {
        lastOk = now();
        silence = null;
      } else {
        failing = true;
        silence ??= { samples: [], starved: false };
        // Each look adds one; one that can't be read is tried again at the next.
        const s = await o.sample?.().catch(() => undefined);
        if (s) silence.samples.push({ at: now(), s });
        const allowed = o.backoff ? allowedStall(o.stallMs, strikes) : o.stallMs;
        if (now() - lastOk > allowed && !starved(allowed)) {
          const seconds = Math.round((now() - lastOk) / 1000);
          const again = strikes > 0;
          if (o.backoff) strikes++;
          lastOk = now() + 5000;
          silence = null;
          await o.onStall(seconds, o.backoff ? allowedStall(o.stallMs, strikes) : o.stallMs, again);
        }
      }
    } finally {
      checking = false;
    }
  }, o.intervalMs);
  /**
   * The last stallMs of the silence was the machine's, not the process's (STARVED_SHARE), and it's been silent under 2
   * minutes. Samples that came in too late to span half of stallMs (the first reads failed) get up to that much more.
   */
  const starved = (allowed: number) => {
    if (!silence || now() - lastOk > BACKOFF_MAX_MS) return false;
    const { samples } = silence;
    const latest = samples.at(-1);
    // The window: from the newest sample at least stallMs old (the older ones go), else the first.
    while (samples.length > 2 && now() - samples[1].at >= o.stallMs) samples.shift();
    const first = samples[0];
    if (!latest || !first) return false;
    if (latest.at - first.at < o.stallMs / 2) return now() - lastOk <= allowed + o.stallMs / 2 && now() - latest.at < 2 * o.intervalMs + 2000;
    if (!starvedBetween(first.s, latest.s, latest.at - first.at, busy)) return false;
    if (!silence.starved) o.onStarved?.(Math.round((now() - lastOk) / 1000), latest.s.cpuMs - first.s.cpuMs);
    silence.starved = true;
    return true;
  };
  t.unref();
  return t;
}

/** The machine is short of CPU: its load over the last minute at or above its CPUs. */
export const machineBusy = () => loadavg()[0] >= availableParallelism();

/**
 * A process and every process under it (workerd runs under its sandbox, bwrap on Linux), read for the watchdog: from
 * /proc on Linux (only that tree, its threads' schedstat and its cgroup's cpu.stat), else from `ps` on its process
 * group (it's started as a group of its own). Undefined when it can't be read (the process is gone).
 */
export async function sampleProcess(pid: number | undefined): Promise<ProcSample | undefined> {
  if (!pid) return undefined;
  return process.platform === "linux" ? linuxSample(pid) : psSample(pid);
}

const read = (path: string) => readFile(path, "utf8").catch(() => "");

async function linuxSample(root: number): Promise<ProcSample | undefined> {
  const out: ProcSample = { cpuMs: 0, waitMs: 0, runnable: false };
  const seen = new Set<number>();
  const visit = async (pid: number): Promise<boolean> => {
    if (seen.has(pid)) return true;
    seen.add(pid);
    const stat = await read(`/proc/${pid}/stat`);
    if (!stat) return false;
    // After the command's name in parentheses (which may hold spaces): state, ppid …, utime and stime (fields 14, 15).
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    out.cpuMs += (Number(f[11]) + Number(f[12])) * 10;
    if (f[0] === "R") out.runnable = true;
    const tasks = await readdir(`/proc/${pid}/task`).catch(() => [] as string[]);
    for (const tid of tasks) {
      // schedstat: time on a CPU, time runnable and waiting for one (ns), timeslices.
      const wait = Number((await read(`/proc/${pid}/task/${tid}/schedstat`)).split(" ")[1]);
      if (Number.isFinite(wait)) out.waitMs! += wait / 1e6;
      else out.waitMs = undefined;
      for (const child of (await read(`/proc/${pid}/task/${tid}/children`)).split(" ").filter(Boolean)) await visit(Number(child));
    }
    return true;
  };
  if (!(await visit(root)) || !Number.isFinite(out.cpuMs)) return undefined;
  if (out.waitMs !== undefined && !Number.isFinite(out.waitMs)) out.waitMs = undefined;
  const throttled = await cgroupThrottledUs(root);
  return throttled === undefined ? out : { ...out, throttledUs: throttled };
}

/** The CPU throttling of a process's cgroup and its parents, µs (cgroup v2 throttled_usec; v1 throttled_time, ns). */
async function cgroupThrottledUs(pid: number): Promise<number | undefined> {
  let total: number | undefined;
  for (const line of (await read(`/proc/${pid}/cgroup`)).split("\n")) {
    const [, controllers, path] = line.split(":");
    if (path === undefined) continue;
    const v2 = controllers === "";
    if (!v2 && !controllers.split(",").includes("cpu")) continue;
    const base = v2 ? "/sys/fs/cgroup" : `/sys/fs/cgroup/${controllers}`;
    const parts = path.split("/").filter(Boolean);
    for (let i = parts.length; i >= 0; i--) {
      const stat = await read(`${base}/${parts.slice(0, i).join("/")}/cpu.stat`.replace(/\/+/g, "/"));
      const m = (v2 ? /^throttled_usec (\d+)$/m : /^throttled_time (\d+)$/m).exec(stat);
      if (m) total = (total ?? 0) + (v2 ? Number(m[1]) : Number(m[1]) / 1000);
    }
  }
  return total;
}

async function psSample(pid: number): Promise<ProcSample | undefined> {
  const run = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 2000 }, (e, so) => resolve(e ? "" : so)));
  // Its process group (it's started detached, a group of its own); the process alone if pgrep can't say.
  const group = (await run("pgrep", ["-g", String(pid)])).split(/\s+/).filter(Boolean);
  const pids = group.includes(String(pid)) ? group : [String(pid), ...group];
  const text = await run("ps", ["-o", "time=,state=", "-p", pids.join(",")]);
  const rows = text.split("\n").map((l) => l.trim().split(/\s+/)).filter((r) => r.length === 2);
  if (!rows.length) return undefined;
  let cpuMs = 0;
  for (const [time] of rows) cpuMs += parseCpuTime(time) ?? 0;
  return { cpuMs, runnable: rows.some(([, state]) => state.startsWith("R")) };
}

/** `ps`'s CPU time ("1:02.34", "01:02:03", "2-01:02:03"), in ms. */
export function parseCpuTime(text: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!m) return undefined;
  const [, days = "0", hours = "0", minutes, seconds] = m;
  return Math.round(((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}
