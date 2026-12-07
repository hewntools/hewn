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
 * A process that got less CPU than this share of its silence, while the machine was busy, is starved, not stuck: it's
 * waited for (up to BACKOFF_MAX_MS without an answer), not restarted. Stuck code burns CPU and answers nothing.
 */
export const STARVED_SHARE = 0.1;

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
  /** The process's own CPU time so far, in ms (undefined when it can't be read): to tell a starved process from a stuck one. */
  cpu?: () => Promise<number | undefined>;
  /** Whether the machine is short of CPU (default: its load at or above its CPUs). */
  busy?: () => boolean;
  /** Once a silence is found starved (how long, and the CPU it got, in ms): it's waited for, not restarted. */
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
  /** Since the silence began: when, and the process's CPU time then; and whether it was said to be starved. */
  let silence: { at: number; cpu: number | undefined; starved: boolean } | null = null;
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
        silence ??= { at: now(), cpu: await o.cpu?.().catch(() => undefined), starved: false };
        const allowed = o.backoff ? allowedStall(o.stallMs, strikes) : o.stallMs;
        if (now() - lastOk > allowed && !(await starved())) {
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
  /** The silence so far is the machine's, not the process's: it got next to no CPU while the machine was busy. */
  const starved = async () => {
    if (!o.cpu || !silence || silence.cpu === undefined || now() - lastOk > BACKOFF_MAX_MS) return false;
    const cpu = await o.cpu().catch(() => undefined);
    if (cpu === undefined) return false;
    const used = cpu - silence.cpu;
    if (used >= (now() - silence.at) * STARVED_SHARE || !busy()) return false;
    if (!silence.starved) o.onStarved?.(Math.round((now() - lastOk) / 1000), used);
    silence.starved = true;
    return true;
  };
  t.unref();
  return t;
}

/** The machine is short of CPU: its load over the last minute at or above its CPUs. */
export const machineBusy = () => loadavg()[0] >= availableParallelism();

/**
 * The CPU time so far (user and system, in ms) of a process and every process under it: workerd runs under a sandbox
 * (bwrap on Linux), whose own time is next to none. From /proc on Linux (clock ticks, 100 a second), else from `ps`.
 * Undefined when it can't be read (the process is gone).
 */
export async function cpuTimeMs(pid: number | undefined): Promise<number | undefined> {
  if (!pid) return undefined;
  const all = process.platform === "linux" ? await procTimes() : await psTimes();
  if (!all.has(pid)) return undefined;
  let total = 0;
  const seen = new Set<number>();
  const add = (p: number) => {
    if (seen.has(p)) return;
    seen.add(p);
    total += all.get(p)?.ms ?? 0;
    for (const [child, x] of all) if (x.ppid === p) add(child);
  };
  add(pid);
  return total;
}

type Times = Map<number, { ppid: number; ms: number }>;

async function procTimes(): Promise<Times> {
  const out: Times = new Map();
  const pids = (await readdir("/proc").catch(() => [] as string[])).filter((d) => /^\d+$/.test(d));
  await Promise.all(
    pids.map(async (d) => {
      const stat = await readFile(`/proc/${d}/stat`, "utf8").catch(() => "");
      if (!stat) return;
      // After the command's name in parentheses (which may hold spaces): state, ppid …, utime and stime (fields 14, 15).
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(f[11]) + Number(f[12]);
      if (Number.isFinite(ticks)) out.set(Number(d), { ppid: Number(f[1]), ms: ticks * 10 });
    }),
  );
  return out;
}

async function psTimes(): Promise<Times> {
  const text = await new Promise<string>((resolve) => execFile("ps", ["-A", "-o", "pid=,ppid=,time="], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 }, (e, so) => resolve(e ? "" : so)));
  const out: Times = new Map();
  for (const line of text.split("\n")) {
    const [pid, ppid, time] = line.trim().split(/\s+/);
    const ms = parseCpuTime(time ?? "");
    if (pid && ms !== undefined) out.set(Number(pid), { ppid: Number(ppid), ms });
  }
  return out;
}

/** `ps`'s CPU time ("1:02.34", "01:02:03", "2-01:02:03"), in ms. */
export function parseCpuTime(text: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!m) return undefined;
  const [, days = "0", hours = "0", minutes, seconds] = m;
  return Math.round(((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}
