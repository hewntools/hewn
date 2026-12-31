// SPDX-License-Identifier: AGPL-3.0-or-later
// Try it: a held build's screen in the owner's hands before they decide, on the candidate's own sample data (owner,
// 0.4.13: "Sample data"), never the owner's. Its state is a scratch state of the tool (`try:<build>`), filled as
// validation fills its sample state (the sample calls replayed with nothing granted), read-write, and its calls get
// exactly what validation gives the candidate (no hosts, no stored secrets or settings, no other tools, no model), so
// nothing it does reaches anything else; no schedule ever runs on it (schedules run on the live state only). A tool with
// no sample data starts empty, and says so. It goes when the owner decides (approve, turn down, a fix replacing the
// build, a stop) or an hour after it was opened, by the wall clock, so a Hewn suspended past the hour drops it before
// serving anything from it.
import { type Agent, requireOwner } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import { manifestOf, withOldNames } from "../manifest-names.ts";
import { type CapabilityManifest, opKey } from "../manifest.ts";
import { readSample } from "../bundle.ts";
import { Deadline } from "../deadline.ts";
import { migrationsOf } from "../migrations.ts";
import type { CodeRef, Files, StateRef } from "../ports.ts";
import { randomToken, sha256 } from "../sha256.ts";
import { breather, Domain, type Shared } from "./context.ts";
import { resolveOperation } from "./invocation.ts";
import { readCases, refusedModel, standIns } from "./validation.ts";

/** How long a Try it lasts, by the wall clock. */
export const TRY_MS = 3600_000;
/**
 * The open Try its, by build: when each ends, the key of its address, and its own tickets (hash → when it expires)
 * and sessions (hashes). Not the tools' UI sessions: one of those opens the live tool, and a Try it's must not.
 * An entry is written before its state is made (`ready` once it is) and goes only once its state is dropped, so no state
 * is ever left without one.
 */
const OPEN = "try:open";
/** `sample`: whether it started with the candidate's sample data (else empty: it has none). */
type OneTry = { capabilityId: string; startedAt: number; endsAt: number; key: string; tickets: Record<string, number>; sessions: string[]; sample?: boolean; ready?: boolean };
type Open = Record<string, OneTry>;
/** How long its sample data may take to replay, all its calls together (inside the owner's click). */
export const TRY_REPLAY_MS = 60_000;
/** A Try it's tickets last two minutes; its sessions as long as it does. */
const TICKET_MS = 120_000;
const stateOf = (capabilityId: string, buildId: string): StateRef => ({ capabilityId, scratch: `try:${buildId}` });
type Candidate = { hash: string; files: Files; manifest: CapabilityManifest; code: CodeRef };
/** An open Try it, as its opener gets it: a ticket (used once) for its address's session, its key, when it ends, and whether it holds sample data. */
export type TryOpened = { ticket: string; key: string; endsAt: number; sample: boolean };

export class Trying extends Domain {
  /** A start in flight, by build: a second (another tab) waits for it, then shares its state. */
  private starting = new Map<string, Promise<OneTry>>();
  /** The candidates of open Try its, read once (by build). */
  private candidates = new Map<string, Candidate>();
  /** The host's alarm covers the earliest end too (nextEndAt), so an untouched Try it goes on time. */
  private onAlarm: () => void;

  constructor(s: Shared, onAlarm?: () => void) {
    super(s);
    this.onAlarm = onAlarm ?? (() => {});
  }

  private open(): Open {
    return this.registry.getKv<Open>(OPEN) ?? {};
  }

  private save(buildId: string, t: OneTry) {
    this.registry.setKv(OPEN, { ...this.open(), [buildId]: t });
  }

  /**
   * Change a Try it's entry as it is now (read and written with nothing in between): skipped when it's gone or is
   * another Try it (its key changed), so a change worked out before an await never brings back what an end removed.
   */
  private update(buildId: string, key: string, change: (t: OneTry) => OneTry): OneTry | undefined {
    const t = this.open()[buildId];
    if (!t || t.key !== key) return undefined;
    const next = change(t);
    this.save(buildId, next);
    return next;
  }

  /**
   * The Try it of a build, if it's open, its state made and within its hour, and the build still waits for the owner.
   * One past its hour, or whose build was decided some other way, ends here, before anything is served from it.
   */
  private async alive(buildId: string, now = Date.now()): Promise<OneTry | undefined> {
    const t = this.open()[buildId];
    if (!t) return undefined;
    if (!t.ready) {
      // Its state is being made; or Hewn stopped while it was, and nothing will finish it.
      if (!this.starting.has(buildId)) await this.end(buildId, "its state wasn't finished");
      return undefined;
    }
    if (now >= t.endsAt) {
      await this.end(buildId, "its hour was up");
      return undefined;
    }
    if (this.registry.getBuild(buildId)?.status !== "review") {
      await this.end(buildId, "the build isn't waiting for you any more");
      return undefined;
    }
    return t;
  }

  /** The held build and its candidate: what Try it runs (read once per Try it). */
  private async candidate(buildId: string) {
    const b = this.mustBuild(buildId);
    if (b.status !== "review" || !b.review) throw new PlatformError("conflict", `build ${buildId} isn't waiting for your review`);
    let c = this.candidates.get(buildId);
    if (c?.hash !== b.review.contentHash) {
      const v = await this.d.builds.loadCandidate(b.review.contentHash);
      const manifest = manifestOf(v.files);
      c = { hash: b.review.contentHash, files: v.files, manifest, code: { hash: b.review.contentHash, js: v.bundle } };
      this.candidates.set(buildId, c);
    }
    return { ...c, b };
  }

  /**
   * Open (or go on with) a held build's Try it: a state of its own with the candidate's migrations and its sample data
   * (none, if it has none). Returns a one-time ticket for its address and when it ends. `reopen`: only one
   * already open (a reload of its page), else `{ open: false }`; only the owner's Try it button makes a new one.
   */
  async start(owner: Agent, buildId: string, opts: { reopen?: boolean } = {}): Promise<TryOpened | { open: false }> {
    requireOwner(owner);
    let t: OneTry | undefined;
    if (opts.reopen) {
      await this.starting.get(buildId)?.catch(() => {});
      t = await this.alive(buildId);
      if (!t) return { open: false };
    } else {
      // One start at a time per build: a second waits for the first's state and gets a ticket for it.
      const mine = (this.starting.get(buildId) ?? Promise.resolve()).catch(() => {}).then(() => this.made(buildId));
      this.starting.set(buildId, mine);
      try {
        t = await mine;
      } finally {
        if (this.starting.get(buildId) === mine) this.starting.delete(buildId);
      }
    }
    const ticket = randomToken();
    const now = Date.now();
    // Tickets not used in time go as the next one is made.
    const fresh = (all: Record<string, number>) => Object.fromEntries(Object.entries(all).filter(([, until]) => until > now));
    if (!this.update(buildId, t.key, (cur) => ({ ...cur, tickets: { ...fresh(cur.tickets), [sha256(ticket)]: now + TICKET_MS } }))) throw new PlatformError("not_found", "this preview has ended");
    return { ticket, key: t.key, endsAt: t.endsAt, sample: !!t.sample };
  }

  /** The build's open Try it, or a new one: its entry first, then its state (the sample data); one that fails goes, entry and all. */
  private async made(buildId: string): Promise<OneTry> {
    const { b, manifest, files, code } = await this.candidate(buildId);
    if (!manifest.ui?.available) {
      this.candidates.delete(buildId);
      throw new PlatformError("conflict", "it has no screen to try");
    }
    const open = await this.alive(buildId);
    if (open) return open;
    const now = Date.now();
    const t: OneTry = { capabilityId: b.capabilityId, startedAt: now, endsAt: now + TRY_MS, key: randomToken(16), tickets: {}, sessions: [] };
    this.save(buildId, t);
    const state = stateOf(b.capabilityId, buildId);
    let sample: ReturnType<typeof readSample> = null;
    try {
      await this.runtime.dropState(state);
      await this.runtime.migrate(state, migrationsOf(files), code);
      // The sample calls, as validation and an install replay them: nothing granted (no settings, secrets, hosts, other
      // tools or model), all of them within one deadline, a breath between them, stopping once its Try it has ended
      // (a stall in one ends it).
      sample = readSample(files);
      const deadline = new Deadline(Date.now() + TRY_REPLAY_MS, 0);
      const target = { capabilityId: b.capabilityId, code, state, secrets: {}, config: {}, caller: { kind: "test" as const, id: "try-it sample" }, deadline };
      const breathe = breather();
      for (const [i, c] of (sample ?? []).entries()) {
        await breathe();
        if (!this.making(buildId, t.key)) throw new PlatformError("conflict", "its preview ended while its sample data was set up");
        if (deadline.remaining() <= 0) throw new PlatformError("operation_failed", `its sample data took longer than ${TRY_REPLAY_MS / 1000} seconds to set up`);
        await this.d.validation.replayCall(manifest, target, c, `on sample call ${i + 1}, in a preview`, true);
      }
    } catch (e) {
      await this.giveUp(buildId, t, `its sample data couldn't be set up: ${(e as Error).message}`);
      // Decided meanwhile (its state dropped under the replay): that's what went wrong.
      if (this.registry.getBuild(buildId)?.status !== "review") throw new PlatformError("conflict", `build ${buildId} isn't waiting for your review`);
      throw e;
    }
    // Ended while its state was made (the owner decided, the build was stopped, the start's sweep): the state goes again.
    // Its hour starts now, with its state ready.
    const at = Date.now();
    const ready = this.registry.getBuild(buildId)?.status === "review" && this.making(buildId, t.key) ? this.update(buildId, t.key, (cur) => ({ ...cur, startedAt: at, endsAt: at + TRY_MS, sample: !!sample?.length, ready: true })) : undefined;
    if (!ready) {
      await this.giveUp(buildId, t, "the build was decided while its state was made");
      throw new PlatformError("conflict", `build ${buildId} isn't waiting for your review`);
    }
    this.logger(`build ${buildId}: Try it opened on ${sample?.length ? `its sample data (${sample.length} calls)` : "an empty app (it has no sample data)"}, until ${new Date(ready.endsAt).toISOString()}`);
    this.onAlarm();
    return ready;
  }

  /** Whether the Try it being made (`key`) is still going: its entry is there and hasn't been ended. */
  private making(buildId: string, key: string): boolean {
    const cur = this.open()[buildId];
    return cur?.key === key && cur.endsAt !== 0;
  }

  /**
   * A start that didn't finish: its state goes, whatever became of its entry (ended meanwhile, a replay that made the
   * state again), then the entry. If the drop fails, an ended entry stays (or is written again) for the sweep.
   */
  private async giveUp(buildId: string, t: OneTry, why: string) {
    this.candidates.delete(buildId);
    const dropped = await this.runtime.dropState(stateOf(t.capabilityId, buildId)).then(
      () => true,
      () => false,
    );
    const cur = this.open()[buildId];
    if (cur?.key === t.key) await this.end(buildId, why);
    else if (!dropped && !cur) this.save(buildId, { ...t, endsAt: 0, tickets: {}, sessions: [] });
  }

  /** Whether a Try it (`key`) is open: there, its state ready, within its hour. */
  private isOpen(buildId: string, key: string): boolean {
    const cur = this.open()[buildId];
    return cur?.key === key && !!cur.ready && Date.now() < cur.endsAt;
  }

  /** The page's way in: a ticket (used once) for a session as long as the Try it. */
  async redeem(ticket: string, buildId: string): Promise<string | undefined> {
    const t = await this.alive(buildId);
    if (!t) return undefined;
    const hash = sha256(ticket);
    const session = randomToken();
    // The ticket as the entry holds it now: one used meanwhile (another tab's redeem) doesn't count again.
    const done = this.update(buildId, t.key, (cur) => {
      if (!((cur.tickets[hash] ?? 0) > Date.now())) return cur;
      const { [hash]: _used, ...tickets } = cur.tickets;
      return { ...cur, tickets, sessions: [...cur.sessions, sha256(session)] };
    });
    return done?.sessions.includes(sha256(session)) ? session : undefined;
  }

  /** The key of an open Try it's address (`/try/<build>/~<key>/`). */
  async key(buildId: string): Promise<string | undefined> {
    return (await this.alive(buildId))?.key;
  }

  /** Whether a session is this Try it's. */
  async signedIn(session: string | undefined, buildId: string): Promise<boolean> {
    const t = session ? await this.alive(buildId) : undefined;
    return !!t && t.sessions.includes(sha256(session!));
  }

  /** One of the candidate's screen files. */
  async file(buildId: string, path: string): Promise<{ path: string; data: Uint8Array } | undefined> {
    if (!(await this.alive(buildId))) return undefined;
    const rel = path === "/" || path === "" ? "index.html" : path.replace(/^\/+/, "");
    if (rel.split("/").some((part) => part === ".." || part === "." || part === "")) return undefined;
    const data = (await this.candidate(buildId).catch(() => undefined))?.files[`ui/${rel}`];
    return data ? { path: rel, data } : undefined;
  }

  /** The candidate's manifest, as the screen asks for it. */
  async manifest(buildId: string): Promise<CapabilityManifest> {
    if (!(await this.alive(buildId))) throw new PlatformError("not_found", "this preview has ended");
    // As the live page's: the old names beside the new through 0.5.x (manifest-names.ts; REMOVED IN 0.6.0: withOldNames, and the line stays without it).
    return withOldNames((await this.candidate(buildId)).manifest);
  }

  /**
   * A call from the screen, on its state, with what validation gives the candidate: its test cases' settings and
   * secrets or placeholders, nothing reaching out (no hosts, other tools or model). It counts as the owner's activity
   * while it runs; it never asks for a backup (its state isn't kept).
   */
  async invoke(buildId: string, req: { operation: string; operationVersion?: number; input?: unknown }) {
    const t = await this.alive(buildId);
    if (!t) throw new PlatformError("not_found", "this preview has ended");
    const { manifest, code, files, b } = await this.candidate(buildId);
    const op = resolveOperation(manifest, req.operation, req.operationVersion);
    let cases: ReturnType<typeof readCases> = [];
    try {
      cases = readCases(files);
    } catch {
      // as validation: placeholders
    }
    const { secrets, config } = standIns(manifest, cases, "try-it");
    // Ended while the candidate was read: nothing may make its state again.
    if (!(await this.alive(buildId))) throw new PlatformError("not_found", "this preview has ended");
    const state = stateOf(b.capabilityId, buildId);
    const end = this.platform.activity.call();
    try {
      const out = await this.d.invocation.execute(
        manifest,
        { capabilityId: b.capabilityId, code, state, secrets, config, caller: { kind: "ui", id: "try-it" } },
        { capabilityId: b.capabilityId, operation: op.name, operationVersion: op.version, input: req.input ?? {} },
        async (call) => {
          throw new PlatformError("operation_failed", `calls to ${call.capabilityId} aren't available in a preview`);
        },
        refusedModel(manifest, "the model isn't available in a preview"),
        `try-it ${opKey(op.name, op.version)}`,
      );
      // What a tool's own screen gets back from a call (secret updates are dropped: its state has none).
      return { capabilityId: out.capabilityId, operation: out.operation, result: out.result };
    } finally {
      end();
      // It ended while this call ran (its entry gone, or marked ended while its state is dropped): the call may have
      // made its state again.
      if (!this.isOpen(buildId, t.key)) await this.runtime.dropState(state).catch(() => {});
    }
  }

  /**
   * Its state goes: the owner decided, the build was stopped, or its hour was up. Its entry goes once the state has;
   * if the drop fails, the entry stays, ended, and the next look or sweep tries again.
   */
  async end(buildId: string, why: string) {
    this.candidates.delete(buildId);
    // Only a build that was tried: every state has an entry until it's dropped (a decision asks for every build).
    const t = this.open()[buildId];
    if (!t) return;
    // Ended before its state is dropped: nothing is served from it meanwhile, and a call running across the drop
    // sees it ended and drops what it made.
    this.update(buildId, t.key, (cur) => ({ ...cur, endsAt: 0, tickets: {}, sessions: [] }));
    try {
      await this.runtime.dropState(stateOf(t.capabilityId, buildId));
    } catch (e) {
      this.logger(`build ${buildId}: Try it ended (${why}), but its state couldn't be dropped yet: ${(e as Error).message}`);
      return;
    }
    if (this.open()[buildId]?.key !== t.key) return;
    const { [buildId]: _gone, ...rest } = this.open();
    this.registry.setKv(OPEN, rest);
    this.logger(`build ${buildId}: Try it ended (${why}); its state is gone`);
    this.onAlarm();
  }

  /** Every Try it that is over ends (past its hour, its build decided, its state never finished): at start, with each alarm or resume, at each cleanup. */
  async sweep(now = Date.now()) {
    for (const buildId of Object.keys(this.open())) await this.alive(buildId, now);
  }

  /** Whether the state `try:<build>` is one an open Try it uses (the start's sweep keeps it). */
  keeps(buildId: string): boolean {
    // One being made (a click just after start, while the sweep runs) is kept too.
    if (this.starting.has(buildId)) return true;
    const t = this.open()[buildId];
    return !!t?.ready && Date.now() < t.endsAt && this.registry.getBuild(buildId)?.status === "review";
  }

  /** The tools with a Try it entry (the start's sweep looks at their scratch states too). */
  tools(): string[] {
    return [...new Set(Object.values(this.open()).map((t) => t.capabilityId))];
  }

  /** When the next Try it ends, for the host's alarm. */
  nextEndAt(): number | null {
    const ends = Object.values(this.open()).map((t) => t.endsAt);
    return ends.length ? Math.min(...ends) : null;
  }

  /** Its candidate's code held Hewn's tools (a stall): the Try it ends, and the review card's log says why. No strike on the tool. */
  stalled(buildId: string, line: string) {
    const b = this.registry.getBuild(buildId);
    if (b) this.registry.updateBuild(buildId, { log: [...b.log, `Preview: ${line}, so Hewn's apps were restarted and the preview ended`] });
    this.logger(`build ${buildId}: Try it stopped Hewn's apps: ${line}`);
    void this.end(buildId, "its code held Hewn's apps").catch(() => {});
  }
}
