// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's thread: the owner's turns with the intake, the builds started from them and the versions they made, in
// order, kept in this Hewn for the tool's life (hewn #482): its newest MAX_THREAD_ENTRIES. Delete (archive) keeps it, so
// Restore brings it back; Delete forever removes it. Never part of a version, so never in a shared file.
import { type Agent, requireOwner } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import type { BuildTurn, RecentEntry, ThreadEntry } from "../registry.ts";
import { ownersAsk } from "./hands.ts";
import type { BuildView } from "./builds.ts";
import { Domain } from "./context.ts";

/** A build in the thread, as the drawer draws it: what it is, how it ended or where it is, and what carries it on. */
export type ThreadBuild = Pick<BuildView, "buildId" | "kind" | "status" | "request" | "requestedBy" | "createdAt" | "updatedAt" | "resultVersion" | "previewVersion" | "retriedAs" | "continuedAs">;

export interface ThreadView {
  entries: ThreadEntry[];
  /** The builds the entries name, by id. */
  builds: Record<string, ThreadBuild>;
  /** The tool's live version. */
  live: number | null;
}

/** The newest turns a thread keeps: older ones go once it has more. */
export const MAX_THREAD_ENTRIES = 1000;

/**
 * How much of the thread a build gets (hewn #495): its last 20 entries before the build, the build's own conversation
 * left out (that's OWNERS_WORDS.md). A change takes about 2 to 6 turns and a line for its build, so 20 is the last
 * three to five changes: enough for "like the one before" and for what an agent asked meanwhile, while the whole
 * thread (up to MAX_THREAD_ENTRIES) would bury the request in old talk.
 */
export const RECENT_THREAD_ENTRIES = 20;
/** The most of one entry's text a build gets: an intake's draft runs long, and its first part says what it was. */
const RECENT_ENTRY_CHARS = 2000;

export class Threads extends Domain {
  /** The capability, for the owner only. */
  private mustTool(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    const cap = this.registry.getCapability(capabilityId);
    if (!cap) throw new PlatformError("not_found", `no capability ${capabilityId}`);
    return cap;
  }

  /** A tool's whole thread, with the builds it names. */
  thread(owner: Agent, capabilityId: string): ThreadView {
    const cap = this.mustTool(owner, capabilityId);
    const entries = this.registry.threadEntries(capabilityId);
    const builds: Record<string, ThreadBuild> = {};
    for (const e of entries) {
      if (e.kind !== "build" || builds[e.buildId]) continue;
      try {
        const b = this.platform.getBuild(owner, e.buildId);
        builds[e.buildId] = {
          buildId: b.buildId,
          kind: b.kind,
          status: b.status,
          request: b.request,
          requestedBy: b.requestedBy,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
          ...(b.resultVersion ? { resultVersion: b.resultVersion } : {}),
          ...(b.previewVersion ? { previewVersion: b.previewVersion } : {}),
          ...(b.retriedAs ? { retriedAs: b.retriedAs } : {}),
          ...(b.continuedAs ? { continuedAs: b.continuedAs } : {}),
        };
      } catch {
        // A build cleaned up since: its line goes.
      }
    }
    return { entries, builds, live: cap.activeVersion };
  }

  /** The conversation going on now: the turns since the thread's last build (or note), past any set aside in it. */
  openTurns(capabilityId: string): BuildTurn[] {
    const entries = this.registry.threadEntries(capabilityId);
    const from = entries.findLastIndex((e) => (e.kind === "build" || e.kind === "note") && !e.aside);
    return entries.slice(from + 1).flatMap((e) => ((e.kind === "user" || e.kind === "intake") && !e.aside ? [e.turn] : []));
  }

  /**
   * What came before the conversation going on, as the intake reads it (hewn #495, the owner's ruling): the same
   * entries a build gets in THREAD.md, with the same cut (the last `RECENT_THREAD_ENTRIES`).
   */
  recentBefore(capabilityId: string): RecentEntry[] {
    return this.recent(this.besideOpen(this.registry.threadEntries(capabilityId)));
  }

  /**
   * The thread without the conversation going on: everything up to its last build or note, and what was set aside
   * since (a change an agent asked for meanwhile), in order.
   */
  private besideOpen(entries: ThreadEntry[]): ThreadEntry[] {
    const from = entries.findLastIndex((e) => (e.kind === "build" || e.kind === "note") && !e.aside) + 1;
    return entries.filter((e, i) => i < from || e.aside);
  }

  /** The thread's last build, if it has one. */
  lastBuild(capabilityId: string): string | undefined {
    const last = this.registry.threadEntries(capabilityId).findLast((e) => e.kind === "build");
    return last?.kind === "build" ? last.buildId : undefined;
  }

  /** Add one of the owner's turns, or the intake's reply, to the thread; returns its seq. */
  addTurn(owner: Agent, capabilityId: string, turn: BuildTurn): number {
    this.mustTool(owner, capabilityId);
    // Checked as a build's conversation is: what's attached comes from the store, a reply within reason.
    const [checked] = this.d.builds.checkConversation(owner, [turn])!;
    const seq = this.registry.appendThread(capabilityId, { kind: checked.role, turn: checked });
    this.trim(capabilityId);
    return seq;
  }

  /** Take a turn back out: the owner's message the intake never answered (stopped, or it failed). */
  dropTurn(owner: Agent, capabilityId: string, seq: number) {
    this.mustTool(owner, capabilityId);
    this.registry.dropThreadEntry(capabilityId, seq);
  }

  /**
   * Start a build from the thread: `start` gets the conversation going on now (it's kept with the build, as the
   * web client's was), and the build joins the thread, which ends that conversation.
   */
  async buildFrom(owner: Agent, capabilityId: string, start: (conversation: BuildTurn[] | undefined) => Promise<BuildView>): Promise<BuildView> {
    this.mustTool(owner, capabilityId);
    const turns = this.openTurns(capabilityId);
    const b = await start(turns.length ? turns : undefined);
    // It joined as it started (`joined`); a build that didn't (a retry) joins here.
    this.joined(capabilityId, b.buildId, turns);
    return b;
  }

  /**
   * A build that changes a tool joins its thread as it starts, whichever way it was asked for (hewn #494): the Change
   * drawer, an agent over MCP, a fix from a build's page. The conversation that asked for it comes first when
   * it isn't the thread's own (a fix's, in its panel); an agent's request is its card, which names the
   * agent. Once per build. Such a build while the owner is in a conversation in the thread is set aside: it doesn't end
   * that conversation, which goes on past it, nor do its turns join it.
   */
  joined(capabilityId: string, buildId: string, conversation: BuildTurn[] | undefined) {
    const entries = this.registry.threadEntries(capabilityId);
    if (entries.some((e) => e.kind === "build" && e.buildId === buildId)) return;
    const open = this.openTurns(capabilityId);
    const theThreads = !!conversation && conversation.length === open.length && conversation.every((t, i) => t.role === open[i].role && t.content === open[i].content);
    const aside = !theThreads && open.length > 0 ? { aside: true as const } : {};
    // What was said and asked before it, without its own conversation: the thread's, when it's that one.
    const recent = this.recent(theThreads ? this.besideOpen(entries) : entries);
    this.registry.transaction(() => {
      // A conversation from outside the thread (a fix's or held work's panel, one picked up from a version):
      // `apart`, as the intake there may have read an agent's words (its request, as the agent's).
      if (conversation?.length && !theThreads) for (const turn of conversation) this.registry.appendThread(capabilityId, { kind: turn.role, turn, ...(turn.role === "intake" ? { apart: true as const } : {}), ...aside });
      this.registry.appendThread(capabilityId, { kind: "build", buildId, ...aside });
      // Only an owner's build gets them: an agent's has none of the owner's words (no OWNERS_WORDS.md either).
      const build = this.registry.getBuild(buildId);
      if (recent.length && build && ownersAsk(build, (id) => this.registry.getBuild(id))) this.registry.setBuildContext(buildId, { ...this.registry.buildContext(buildId), thread: recent });
    });
    this.trim(capabilityId);
  }

  /**
   * The last `RECENT_THREAD_ENTRIES` of these, as a build and the chat get them: each build as who asked, what, and how
   * it went. An agent's words never go: its change is a line naming it (they'd reach the owner's build as the owner's,
   * past its approval mode: security-and-authority.md).
   */
  private recent(entries: ThreadEntry[]): RecentEntry[] {
    const cut = (s: string) => (s.length > RECENT_ENTRY_CHARS ? `${s.slice(0, RECENT_ENTRY_CHARS)}…` : s);
    return entries.slice(-RECENT_THREAD_ENTRIES).flatMap((e): RecentEntry[] => {
      if (e.kind === "note") return [{ at: e.at, kind: "note", text: e.text }];
      // A turn as OWNERS_WORDS.md has it (a draft down to its name); the intake's words from a conversation apart from the
      // thread not at all (they may carry an agent's).
      if (e.kind === "intake" && e.apart) return [{ at: e.at, kind: "intake" }];
      if (e.kind !== "build") return [{ at: e.at, kind: e.kind, content: cut(this.d.builds.turnSaid(e.turn)) }];
      const b = this.registry.getBuild(e.buildId);
      if (!b) return [];
      const r = b.request as { request?: string; note?: string; polish?: boolean; purpose?: string };
      // A Polish from before Polish was removed (#692) reads as one.
      const request = r.polish ? `Polish${r.note ? `: ${r.note}` : ""}` : String(r.request ?? r.purpose ?? "");
      const outcome = b.resultVersion ? `v${b.resultVersion}` : b.status;
      // Its words only when the owner alone asked: an owner's fix of an agent's change carries the agent's request (the
      // owner's own fix text is in the thread as their turn).
      const owners = ownersAsk(b, (id) => this.registry.getBuild(id));
      return [{ at: e.at, kind: "build", by: b.requestedBy, ...(owners ? { request: cut(request) } : {}), outcome }];
    });
  }

  /**
   * A new tool's thread starts with the conversation that made it, and its first build. A create that never went live
   * (it failed or was stopped) leaves its thread, and a new create of the same name takes its id over: that one's
   * conversation and build go on in the same thread.
   */
  startWith(owner: Agent, b: BuildView & { widgetsBuildId?: string }) {
    requireOwner(owner);
    const entries = this.registry.threadEntries(b.capabilityId);
    if (entries.some((e) => e.kind === "build" && e.buildId === b.buildId)) return;
    if (entries.length && this.registry.getCapability(b.capabilityId)?.activeVersion) return;
    const conversation = this.registry.buildContext(b.buildId)?.conversation ?? [];
    this.registry.transaction(() => {
      // A fix of an agent's new tool (held or failed): its intake read the agent's request.
      const row = this.registry.getBuild(b.buildId);
      const apart = row && ownersAsk(row, (id) => this.registry.getBuild(id)) ? {} : { apart: true as const };
      for (const turn of conversation) this.registry.appendThread(b.capabilityId, { kind: turn.role, turn, ...(turn.role === "intake" ? apart : {}) });
      this.registry.appendThread(b.capabilityId, { kind: "build", buildId: b.buildId });
      // Its widgets are a build of their own, after it.
      if (b.widgetsBuildId) this.registry.appendThread(b.capabilityId, { kind: "build", buildId: b.widgetsBuildId });
    });
  }

  /** A line that ends the conversation going on without a build (schedules set from it). */
  note(owner: Agent, capabilityId: string, text: unknown) {
    this.mustTool(owner, capabilityId);
    if (typeof text !== "string" || !text.trim() || text.length > 500) throw new PlatformError("invalid_request", "a note: text of at most 500 characters");
    this.registry.appendThread(capabilityId, { kind: "note", text: text.trim() });
  }

  /** The oldest entries go once a thread has more than it keeps. */
  private trim(capabilityId: string) {
    this.registry.trimThread(capabilityId, MAX_THREAD_ENTRIES);
  }
}
