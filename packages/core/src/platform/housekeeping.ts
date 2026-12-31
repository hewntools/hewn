// SPDX-License-Identifier: AGPL-3.0-or-later
// Housekeeping: the cleanup run at start and daily, and the aggregates for a host's metrics endpoint.
import { explainFailure } from "../failure.ts";
import { type Agent, GET_STARTED, requireOwner, USER } from "../auth.ts";
import { STORE_CREATED } from "../registry.ts";
import { Domain } from "./context.ts";

/** Who calls a tool directly, by kind: how the metrics count calls, never by a tool's or an agent's name. */
export const CALLER_KINDS = ["user", "agent", "ui", "widget", "schedule", "capability"] as const;
export type CallerKind = (typeof CALLER_KINDS)[number];

/** Capability call logs older than this are pruned (owner setting; 0 keeps them forever). */
export const LOG_RETENTION_DAYS = 14;

/** platform_kv: the usage counts' random install ID (docs/what-hewn-sends.md), made the first time the counts are taken. */
export const USAGE_ID = "usage:id";
/**
 * platform_kv: when this Hewn first ran, for the counts' age in weeks. A store made since STORE_CREATED was kept has
 * that; an older one is dated by the first thing it recorded (a tool, a build or an agent), and the date is kept.
 */
export const USAGE_FIRST_RUN = "usage:first-run";

/** The counts of the daily usage report, in the order docs/what-hewn-sends.md lists them (the ID, version and how it runs come with them). */
export interface UsageCounts {
  id: string;
  ageWeeks: number;
  /** Apps it has (`tools` before 0.5.0). */
  apps: number;
  /** Builds by who built: a builder ran it, an agent handed its files in, an install or update, a quick change (no builder). */
  builderBuilds: number;
  agentBuilds: number;
  installs: number;
  quickChanges: number;
  agents: number;
  agentsActive7d: number;
  personCalls24h: number;
  personCalls7d: number;
  agentCalls24h: number;
  agentCalls7d: number;
}

/**
 * A call-log entry: "<iso> <caller[ → caller…]> <operation> <ok | ERROR …> <n>ms". The first caller is the origin;
 * one followed by "→" called through another tool.
 */
function parseEntry(e: string) {
  const rest = e.slice(e.indexOf(" ") + 1);
  const words = rest.split(" ");
  return { agent: words[0] || "unknown", viaTool: words[1] === "→", ok: !/ ERROR /.test(` ${rest} `) };
}

/**
 * The kind of whoever called a tool directly: the owner ("user", or "web" from the web client), a connected
 * agent (logged by the name it was given), a tool's own page ("ui:<tool>"), a widget, a schedule, or another tool.
 */
function callerKind(agent: string, viaTool: boolean): CallerKind {
  if (viaTool) return "capability";
  if (agent === "user" || agent === "web") return "user";
  const prefix = agent.split(":")[0];
  return prefix === "ui" || prefix === "widget" || prefix === "schedule" ? prefix : "agent";
}

/** Calls by the kind of caller and how they went. */
function tally(rows: { entry: string }[]) {
  const byKind = Object.fromEntries(CALLER_KINDS.map((k) => [k, { ok: 0, error: 0 }])) as Record<CallerKind, { ok: number; error: number }>;
  for (const { entry } of rows) {
    const { agent, viaTool, ok } = parseEntry(entry);
    const t = byKind[callerKind(agent, viaTool)];
    ok ? t.ok++ : t.error++;
  }
  return byKind;
}

/**
 * Calls that count as use (release-0.5 Q10): by a person, the owner ("user") or a tool's own screen ("ui"), and by
 * agents. A schedule's run, a widget's own read and one tool calling another count for no one. A call that failed
 * is still a use.
 */
const uses = (t: Record<CallerKind, { ok: number; error: number }>) => {
  const n = (k: CallerKind) => t[k].ok + t[k].error;
  return { person: n("user") + n("ui"), agent: n("agent") };
};

export class Housekeeping extends Domain {
  /**
   * Aggregates for a host's metrics endpoint (HEWN_METRICS_PORT): counts and sums only, by fixed categories,
   * never what's in the tools nor the name of a tool, widget or agent. Calls come from the call logs, so they
   * reach back as far as those are kept (14 days by default).
   */
  metrics(owner: Agent, { leaveOut = "" }: { leaveOut?: string } = {}) {
    requireOwner(owner);
    const now = Date.now();
    const iso = (ms: number) => new Date(now - ms).toISOString();
    const snap = this.registry.metricsSnapshot(iso(86_400_000), iso(7 * 86_400_000), new Date(now).toISOString().slice(0, 7), leaveOut);
    // How many different tools each kind of caller called: counts only, never which tools.
    const toolsUsed = (rows: { capability_id: string; entry: string }[]) => {
      const seen = Object.fromEntries(CALLER_KINDS.map((k) => [k, new Set<string>()])) as Record<CallerKind, Set<string>>;
      for (const { capability_id, entry } of rows) {
        const { agent, viaTool } = parseEntry(entry);
        seen[callerKind(agent, viaTool)].add(capability_id);
      }
      return Object.fromEntries(CALLER_KINDS.map((k) => [k, seen[k].size])) as Record<CallerKind, number>;
    };
    const agents = this.agentStore.list();
    const weekAgo = iso(7 * 86_400_000);
    const schedules = this.platform.listSchedules(owner);
    return {
      tools: { active: snap.tools.active ?? 0, archived: snap.tools.archived ?? 0, unversioned: snap.tools.unversioned ?? 0 },
      builds: Object.fromEntries(snap.builds.map((b) => [b.status, b.n])),
      buildSeconds7d: { count: snap.buildTime.n, sum: Math.round(snap.buildTime.seconds ?? 0) },
      // How often Hewn's checks on a copy stopped a build for the tool's data: the copy saving the owner's data.
      buildsCaught: snap.failedLogs.filter((log) => explainFailure(log).caught).length,
      calls24h: tally(snap.calls24h),
      calls7d: tally(snap.calls7d),
      toolsUsed24h: toolsUsed(snap.calls24h),
      model: { month: new Date(now).toISOString().slice(0, 7), usd: snap.model.usd ?? 0, inputTokens: snap.model.input ?? 0, outputTokens: snap.model.output ?? 0, calls: snap.model.calls },
      agents: { connected: agents.length, active7d: agents.filter((a) => a.lastUsedAt && a.lastUsedAt >= weekAgo).length },
      schedules: schedules.reduce<Record<string, number>>((m, x) => ((m[x.status] = (m[x.status] ?? 0) + 1), m), {}),
      schedulesFailing: schedules.filter((x) => (x.failures ?? 0) > 0).length,
    };
  }

  /**
   * The counts of the daily usage report, sent only after the owner's yes (docs/what-hewn-sends.md): numbers only,
   * never a name or a text. The ID and the first run's date are made here the first time and kept in the store, so
   * a restored home keeps them. Calls come from the call logs, like the metrics'. Get started never counts: it isn't a
   * tool here, its install isn't a build, and using it isn't use (#492).
   */
  usageCounts(owner: Agent, now = Date.now()): UsageCounts {
    requireOwner(owner);
    const m = this.metrics(owner, { leaveOut: GET_STARTED });
    const calls24h = uses(m.calls24h);
    const calls7d = uses(m.calls7d);
    // Get started's own builds never count (#492).
    const { builder, agent, installs, quick } = this.registry.buildsByWho(GET_STARTED);
    const byWho = { builderBuilds: builder, agentBuilds: agent, installs, quickChanges: quick };
    return {
      id: this.installId(),
      ageWeeks: Math.max(0, Math.floor((now - Date.parse(this.firstRun(now))) / (7 * 86_400_000))),
      apps: m.tools.active,
      // Builds run, finished or not, by who built: all Hewn keeps but those still waiting for another build to start.
      ...byWho,
      agents: m.agents.connected,
      agentsActive7d: m.agents.active7d,
      personCalls24h: calls24h.person,
      personCalls7d: calls7d.person,
      agentCalls24h: calls24h.agent,
      agentCalls7d: calls7d.agent,
    };
  }

  /** The random install ID, made once (a lower-case UUID v4). */
  private installId(): string {
    const kept = this.registry.getKv<string>(USAGE_ID);
    if (typeof kept === "string" && kept) return kept;
    const id = crypto.randomUUID();
    this.registry.setKv(USAGE_ID, id);
    return id;
  }

  /** When this Hewn first ran (see USAGE_FIRST_RUN), dated once and kept. */
  private firstRun(now: number): string {
    const kept = this.registry.getKv<string>(USAGE_FIRST_RUN);
    if (typeof kept === "string" && !Number.isNaN(Date.parse(kept))) return kept;
    const at = this.registry.getKv<string>(STORE_CREATED) ?? this.registry.firstRecordedAt() ?? new Date(now).toISOString();
    this.registry.setKv(USAGE_FIRST_RUN, at);
    return at;
  }

  /**
   * Remove what abandoned builds leave behind: workspaces of finished builds (after a day, so a
   * failure can still be looked at), transcripts (after 30 days), and capability ids that never got
   * a version (after 7 days with no build running). Also: capability call logs after the owner's
   * retention (14 days by default), and
   * confirmations after a day. Call at start and daily.
   */
  async cleanup(now = Date.now()): Promise<{ workspaces: number; transcripts: number; releasedIds: string[]; logs: number }> {
    const iso = (days: number) => new Date(now - days * 86400_000).toISOString();
    // A Try it past its hour (Hewn was down or suspended through it) goes first.
    await this.d.trying.sweep(now);
    let workspaces = 0;
    let transcripts = 0;
    for (const b of this.registry.finishedBuildsBefore(iso(1))) {
      if (this.platform.isRunning(b.id)) continue;
      await this.workbench.remove(b.id).catch(() => {});
      workspaces++;
    }
    // Attachments of conversations that never led to a build.
    for (const ref of this.registry.staleAttachments(iso(1))) {
      await this.blobs.delete(`attachments/${ref}`);
      this.registry.deleteAttachment(ref);
    }
    for (const b of this.registry.finishedBuildsBefore(iso(30))) {
      // Kept with the build before the workbench's copy goes (builds from before 0.4.6 are kept now too).
      const key = `transcripts/${b.id}.log`;
      const left = await this.workbench.transcript(b.id).catch(() => undefined);
      if (left && !(await this.blobs.get(key))) await this.blobs.put(key, left);
      await this.workbench.removeTranscript(b.id).catch(() => {});
      transcripts++;
    }
    const releasedIds: string[] = [];
    const stale = iso(7);
    for (const id of this.registry.unpromotedCapabilities()) {
      const builds = this.registry.buildIdsFor(id).map((b) => this.registry.getBuild(b)!);
      if (builds.some((b) => this.platform.isRunning(b.id) || !["failed", "cancelled"].includes(b.status) || b.updatedAt >= stale)) continue;
      // Released before anything is awaited: a new create of the name in between would take the id
      // over (createBuild) and go with it, mid-build. One after it reserves the id afresh.
      this.registry.purgeCapability(id);
      releasedIds.push(id);
      for (const b of builds) {
        await this.workbench.remove(b.id).catch(() => {});
        await this.workbench.removeTranscript(b.id).catch(() => {});
        await this.blobs.delete(`transcripts/${b.id}.log`);
      }
    }
    if (releasedIds.length) this.logger(`cleanup: released ids that never got a version: ${releasedIds.join(", ")}`);
    this.agentStore.cleanup();
    // Reservations a crash left open (an hour is far past any call's deadline).
    this.registry.settleStaleModelSpend(new Date(now - 3600_000).toISOString());
    // The model catalog: refreshed at start and daily; not awaited (a slow list never holds cleanup).
    const fetched = this.registry.getKv<{ fetchedAt: string }>("models.catalog")?.fetchedAt;
    if (this.platform.modelFetch && (!fetched || now - Date.parse(fetched) > 20 * 3600_000)) void this.platform.refreshModelCatalog();
    // And what the active provider's key can use (models come and go).
    const active = this.platform.modelSettings_().provider;
    const listed = active ? this.d.models.providerList(active)?.checkedAt : undefined;
    if (this.platform.modelFetch && active && (!listed || now - Date.parse(listed) > 20 * 3600_000)) void this.platform.checkModelProvider(USER, active).catch(() => {});
    const keep = this.platform.logRetentionDays();
    const logs = keep > 0 ? this.registry.pruneCapabilityLogs(iso(keep)) : 0;
    this.registry.expireConfirmations(iso(1));
    return { workspaces, transcripts, releasedIds, logs };
  }
}
