// SPDX-License-Identifier: AGPL-3.0-or-later
// Stalls: tool code that kept Hewn's tools from responding. Code that never yields can't be stopped
// from inside the host (one thread runs every tool): the host's watchdog restarts the tools. To say
// which tool did it, whatever runs tool code (a call, a build's tests) is written down while it runs;
// when the tools stop responding, what's written down is running then. A tool whose code may have held
// them (the host rules out what was waiting, when it can) is told so in its log and in Activity, and one
// that does it 3 times within an hour is suspended until the owner resumes it. A build whose own code
// did it fails, and isn't retried.
import { type Agent, requireOwner } from "../auth.ts";
import { agentHand } from "./hands.ts";
import { PlatformError } from "../errors.ts";
import { Domain } from "./context.ts";
import type { CodeRef } from "../ports.ts";
import { Sha256 } from "../sha256.ts";

/** The rule: a call may not work longer than this without a pause. The host's watchdog restarts the tools after it. */
export const STALL_MS = 10_000;
/**
 * The stall rule broken, in words: the operation (`what`, "load" for loading the code) and, where validation said it
 * (`caller` "on test '…'", "in the visual check"), what it ran on.
 */
export function stallLine(what: string, caller: string): string {
  const rule = `worked for more than ${STALL_MS / 1000} seconds without a pause`;
  if (what === "load") return `Its code ${rule} while loading`;
  return `${what} ${rule}${/^(on|in) /.test(caller) ? `, ${caller}` : ""}`;
}
/** Who ran it, for hewn.log: a caller, or what validation ran it on. */
const ranBy = (caller: string) => (/^(on|in) /.test(caller) ? caller : `called by ${caller}`);

/** Stalls within STALL_WINDOW_MS that suspend a tool. */
export const STALLS_TO_SUSPEND = 3;
export const STALL_WINDOW_MS = 3600_000;

/** Why a tool can't run until the owner resumes it. */
export interface Suspension {
  at: string;
  reason: string;
}

/** A stall a tool was in: when, and which of its operations was running. */
type Stall = { at: string; what?: string };
/**
 * The stalls a tool was in (within the window), and its suspension. Records written before 0.4.12 have `at` only
 * (the times): read as stalls without `what`.
 */
type StallRecord = { stalls?: Stall[]; at?: string[]; suspended?: Suspension };
const stallsOf = (rec: StallRecord): Stall[] => rec.stalls ?? (rec.at ?? []).map((at) => ({ at }));

/** What a call was doing when the tools stopped responding, as far as the host can see. */
export type Doing = "running" | "waiting on a fetch" | "waiting on Hewn" | "queued";

/**
 * The host's word on a piece of tool code that was running when the tools stopped responding: what it was doing, and
 * whether it may be what held them (`caused`; every one is, when the host can't tell).
 */
export type StallRole = (running: { capabilityId: string; state: string }) => { caused: boolean; doing: Doing };

/** The last stall told (not under `stalls:`, where a tool's id could be "last"). */
const LAST_STALL = "stall:last";
const key = (capabilityId: string) => `stalls:${capabilityId}`;
/**
 * What the no-loss check passes as its calls' `via` (validation's reads on a copy): the version a build replaces
 * (`NO_LOSS_BASE_VIA`, not the candidate's code), and the candidate's own reads after its migrations (`NO_LOSS_VIA`).
 */
export const NO_LOSS_VIA = "in the no-loss check";
export const NO_LOSS_BASE_VIA = "in the no-loss check, on the version it replaces";
/** What the schema fuzz's calls of an operation a widgets build didn't add start their `via` with (excused as above). */
export const FUZZ_OLD_VIA = "in the schema fuzz, on an operation that went live before";
/**
 * A tool's operations that stalled, each with the code it stalled in (its hash), kept past the stall window: validation
 * (the no-loss check's reads, the sample calls that fill its copy, the schema fuzz) doesn't call them in that code again.
 */
const stalledOpsKey = (capabilityId: string) => `stalled-ops:${capabilityId}`;
/** `live`: it stalled in the tool's live version (a call of its own, or the no-loss check's read of the version a build replaces). */
type StalledOp = { op: string; hash: string; live?: true };
/** At most this many of candidates' code are kept per tool, the newest: the rest are of code long gone. */
const STALLED_OPS_KEPT = 20;
const codeKeys = new Map<string, string>();
/**
 * The hash of a version's code alone (its bundle), what a stalled operation is kept with: a change that adds only a
 * migration or a test runs the same code, and leaves the stalled operation out as before; one that changes the code
 * (and may have fixed it) has it called again. Worked out once per version.
 */
export function codeKey(code: CodeRef): string {
  let k = codeKeys.get(code.hash);
  if (!k) {
    k = new Sha256().update(code.js).hex();
    if (codeKeys.size >= 200) codeKeys.delete(codeKeys.keys().next().value!);
    codeKeys.set(code.hash, k);
  }
  return k;
}

/** The build a scratch state is for ("test:<build>", "sample:<build>" …). */
const BUILD_STATE = /^(?:test|visual|dryrun|sample|real):(.+)$/;

export class Stalls extends Domain {
  /** Validation runs whose own code stalled, with the line saying so: a check's copy isn't a build in the registry. */
  private runs = new Map<string, string>();

  /** The stall line of a validation run (a build's, a check's copy) whose code stalled, until it's forgotten. */
  stalledRun(buildId: string): string | undefined {
    return this.runs.get(buildId);
  }

  forgetRun(buildId: string) {
    this.runs.delete(buildId);
  }

  /**
   * A tool's operations ("spin@1") that stalled in the code with this hash: in a call of the tool's own, in the no-loss
   * check's read of the version a build replaces, or in the schema fuzz's call of one a widgets build didn't add.
   * Validation skips these in that code (`codeKey`), so a read that loops restarts Hewn's tools once at most; other
   * code (a change that may have fixed it) is called again. One rule for the no-loss check and the fuzz.
   */
  stalledOps(capabilityId: string, hash: string): Set<string> {
    return new Set(this.stalledOpsOf(capabilityId).filter((s) => s.hash === hash).map((s) => s.op));
  }

  private stalledOpsOf(capabilityId: string): StalledOp[] {
    const kept = this.registry.getKv<unknown[]>(stalledOpsKey(capabilityId)) ?? [];
    // Before 0.4.14 an entry was the operation alone, without its code: those go.
    return kept.filter((s): s is StalledOp => !!s && typeof s === "object" && typeof (s as StalledOp).op === "string" && typeof (s as StalledOp).hash === "string");
  }

  /**
   * `what` stalled in the code with `hash` (`codeKey`); `live`, in the tool's live version. The live version's entries
   * are never pushed out by candidates' (each build's no-loss check reads that version): only a later live version's
   * replace them. Of candidates' code, the newest STALLED_OPS_KEPT are kept.
   */
  private noteStalledOp(capabilityId: string, what: string, hash: string | undefined, live: boolean) {
    if (!hash) return;
    const ops = [...this.stalledOpsOf(capabilityId).filter((s) => !(s.op === what && s.hash === hash)), { op: what, hash, ...(live ? { live: true as const } : {}) }];
    const lives = ops.filter((s) => s.live && (!live || s.hash === hash));
    const others = ops.filter((s) => !s.live).slice(-STALLED_OPS_KEPT);
    this.registry.setKv(stalledOpsKey(capabilityId), [...lives, ...others]);
  }

  /** Run tool code, written down while it runs. `state`: "" for the tool's own data, else the scratch state's name. */
  async running<T>(c: { capabilityId: string; state: string; what: string; caller: string; hash?: string }, run: () => Promise<T>): Promise<T> {
    let id: string | undefined;
    try {
      id = this.registry.codeStarted(c);
    } catch {
      // never stops the code from running
    }
    try {
      return await run();
    } finally {
      if (id)
        try {
          this.registry.codeEnded(id);
        } catch {
          // as above
        }
    }
  }

  /**
   * `stalledAt`: when the host's watchdog found the tools not responding, before it restarts them; what is
   * running is told so, or only what `caused` says may have held them (the rest was waiting, and fails as it
   * goes). Unset: once at start, before interrupted builds are retried; what was written down only goes.
   */
  recover(stalledAt?: string, role?: StallRole): { tools: string[]; suspended: string[]; builds: string[] } {
    const left = this.registry.takeRunningCode();
    const out = { tools: [] as string[], suspended: [] as string[], builds: [] as string[] };
    // A restart of a restart (or the platform started again in the same process) says the same stall again.
    if (!stalledAt || this.registry.getKv<string>(LAST_STALL) === stalledAt) return out;
    this.registry.setKv(LAST_STALL, stalledAt);
    if (!left.length) this.logger(`Hewn's tools stopped responding and were restarted (${stalledAt}); no tool code was running`);
    // Each tool counts the stall once, however many of its calls were running: what of it is named.
    const struck = new Map<string, { what: string; hash?: string }>();
    for (const r of left) {
      const part = role?.(r);
      // Activity names every tool there, with what it was doing ("spin@1 — waiting on a fetch"), so a pattern can be seen.
      const detail = part && part.doing !== "running" ? `${r.what} — ${part.doing}` : r.what;
      if (part && !part.caused) {
        this.logger(`${r.capabilityId} (${r.what}, ${ranBy(r.caller)}) was ${part.doing} when Hewn's tools stopped responding: not the cause`);
        if (!r.state && this.registry.getCapability(r.capabilityId)) this.registry.addLifecycleEvent(r.capabilityId, "held-up", detail, "hewn");
        continue;
      }
      // A held build's Try it (try:<build>): it ends, its card says so, and the tool isn't struck for it.
      const tried = /^try:(.+)$/.exec(r.state)?.[1];
      if (tried) {
        this.d.trying.stalled(tried, stallLine(r.what, r.caller));
        continue;
      }
      const build = BUILD_STATE.exec(r.state)?.[1];
      // The no-loss check's read of the version the build replaces stalled, or the schema fuzz's call of an operation a
      // widgets build didn't add: not this build's work, so it goes on without it, and not the live tool's call, so no
      // strike. That operation isn't called there again while its code stays the same.
      if (build && (r.caller === NO_LOSS_BASE_VIA || r.caller.startsWith(FUZZ_OLD_VIA))) {
        this.noteStalledOp(r.capabilityId, r.what, r.hash, r.caller === NO_LOSS_BASE_VIA);
        this.logger(`${r.capabilityId} (${r.what}, ${ranBy(r.caller)}) was running when Hewn's tools stopped responding: the check leaves it out from now on`);
        continue;
      }
      if (build) {
        // Which of its reads stalled on the owner's data is the owner's to know: an agent's build, whose reads they are,
        // is told only that one did (the owner's build log has which).
        const row = this.registry.getBuild(build);
        const hide = r.caller === NO_LOSS_VIA && !!row && agentHand(this.d.builds.behind(row));
        if (hide) void this.workbench.note(build, `${new Date().toTimeString().slice(0, 8)} [platform] ${stallLine(r.what, r.caller)}`).catch(() => {});
        const line = stallLine(hide ? "a read of it" : r.what, r.caller);
        this.runs.set(build, line);
        this.stalledBuild(build, line);
        if (!out.builds.includes(build)) out.builds.push(build);
      } else if (!r.state && this.registry.getCapability(r.capabilityId)) {
        // Its call's entry in the tool's log, as an ended call's would be.
        const ms = Math.max(0, Date.parse(stalledAt) - Date.parse(r.startedAt));
        this.registry.addCapabilityLog(r.capabilityId, r.startedAt, `${r.startedAt} ${r.caller} ${r.what} ERROR stalled: Hewn's tools stopped responding while this ran and were restarted ${ms}ms`, []);
        this.registry.addLifecycleEvent(r.capabilityId, "stalled", detail, "hewn");
        this.logger(`${r.capabilityId} (${r.what}, called by ${r.caller}) was running when Hewn's tools stopped responding`);
        if (!out.tools.includes(r.capabilityId)) out.tools.push(r.capabilityId);
        if (!struck.has(r.capabilityId)) struck.set(r.capabilityId, r);
      }
    }
    for (const [id, r] of struck) if (this.strike(id, stalledAt, r.what, r.hash)) out.suspended.push(id);
    return out;
  }

  /** One more stall for a tool (`what` of it was running): true when that suspends it. */
  private strike(capabilityId: string, at: string, what: string, hash: string | undefined): boolean {
    this.noteStalledOp(capabilityId, what, hash, true);
    const old = this.registry.getKv<StallRecord>(key(capabilityId)) ?? {};
    const since = Date.parse(at) - STALL_WINDOW_MS;
    const stalls = [...stallsOf(old).filter((s) => Date.parse(s.at) > since), { at, what }];
    const rec: StallRecord = { stalls, ...(old.suspended ? { suspended: old.suspended } : {}) };
    const suspend = !rec.suspended && stalls.length >= STALLS_TO_SUSPEND;
    if (suspend) {
      // Which stalls: the owner can see whether it was the same code each time.
      const which = stalls.map((s) => `${s.what ? `${s.what} at ` : ""}${this.clock(s.at)}`).join(", ");
      rec.suspended = { at, reason: `it worked for more than ${STALL_MS / 1000} seconds without a pause ${stalls.length} times within an hour (${which})` };
      this.registry.addLifecycleEvent(capabilityId, "suspend", rec.suspended.reason, "hewn");
      this.logger(`${capabilityId} suspended: ${rec.suspended.reason}; its calls, schedules and widgets are refused until the owner resumes it`);
    }
    this.registry.setKv(key(capabilityId), rec);
    return suspend;
  }

  /** "14:05", in the owner's time zone. */
  private clock(iso: string): string {
    try {
      return new Intl.DateTimeFormat("en-GB", { timeZone: this.platform.timezone(), hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
    } catch {
      return iso.slice(11, 16);
    }
  }

  /** A build's own code was running when Hewn stalled (`line`, the rule broken): it fails as it is (no retry, which would only do it again). */
  private stalledBuild(buildId: string, line: string) {
    const b = this.registry.getBuild(buildId);
    if (!b || !["building", "validating"].includes(b.status)) return;
    this.registry.updateBuild(buildId, { status: "failed", log: [...b.log, `FAILED: ${line}, so Hewn's tools were restarted; not retried`] });
    this.logger(`build ${buildId} failed: ${line}`);
    // What's left of its run (the rest of its tests, another attempt) stops here.
    this.d.builds.stopStalled(buildId);
  }

  /** Set while the tool is suspended. */
  suspension(capabilityId: string): Suspension | undefined {
    return this.registry.getKv<StallRecord>(key(capabilityId))?.suspended;
  }

  /** The owner lets a suspended tool run again; its count of stalls starts over. */
  resume(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    if (!this.suspension(capabilityId)) throw new PlatformError("conflict", `${capabilityId} isn't suspended`);
    this.registry.setKv(key(capabilityId), { stalls: [] });
    this.registry.addLifecycleEvent(capabilityId, "resume", "", owner.id);
    this.logger(`${capabilityId} resumed by ${owner.id}`);
  }
}
