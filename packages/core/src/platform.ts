// SPDX-License-Identifier: AGPL-3.0-or-later
// Platform: the one object every surface calls. A facade: each method hands its call to one of the
// domains in ./platform/ (builds, models, grants …; context.ts says what they share).
import { withOldNames } from "./manifest-names.ts";
import { AgentStore, type AgentDetails, type ApprovalMode, type PendingRequest } from "./agents.ts";
import type { Agent, Scope } from "./auth.ts";
import type { Cells } from "./glyph.ts";
import type { Deadline } from "./deadline.ts";
import type { CapabilityManifest, ModelRequirement, WidgetManifest } from "./manifest.ts";
import type { HostModels, ModelSettings } from "./models.ts";
import type { Blobs, CapabilityRuntime, Files, SecretStore, Sql, Workbench } from "./ports.ts";
import { type AttachmentRef, type BuildContext, type BuildFeedback, type BuildKind, type BuildReading, type BuildRow, type BuildTurn, type Confirmation, type RecentEntry, Registry, type ShareLink } from "./registry.ts";
import type { AssertionResponse, RegistrationResponse } from "./webauthn.ts";
import { type Schedule, ScheduleStore } from "./schedules.ts";
import { Discovery, type CapabilitySummary } from "./platform/discovery.ts";
import { Presentation } from "./platform/presentation.ts";
import { Data, type DataSummary, type ExportedData } from "./platform/data.ts";
import { Sessions } from "./platform/sessions.ts";
import { Attachments, type AttachmentWithData } from "./platform/attachments.ts";
import { Instructions, type Instruction } from "./platform/instructions.ts";
import { Grants, type Readiness } from "./platform/grants.ts";
import { Connections, type ConnectionHealth } from "./platform/connections.ts";
import { MODEL_KEYS, Models } from "./platform/models.ts";
import { CHECK_BUDGET, Invocation, type InvokeRequest } from "./platform/invocation.ts";
import { Schedules, type ApprovedSchedule } from "./platform/schedules.ts";
import type { BundleSummary, ShelfTool } from "./bundle.ts";
import { type BundleOrigin, type BundlePreview, type HubCard, type HubDetail, type HubUpdate, Sharing, type ShareCheck, type ShareLicense } from "./platform/sharing.ts";
import { Builds, BUILDS_PER_HOUR, type BuildView, type BuildStepState, MAX_RUNNING_BUILDS, type ModelAsk, READ_MS, type BuildReport, type SubmitEntry } from "./platform/builds.ts";
import { CHECKS_PER_HOUR, type ClientCheck, type Pack, PACK_LINK_MS, PACK_PAGE_BYTES, Submissions } from "./platform/submissions.ts";
import type { CodeFile, CodeText } from "./code.ts";
import { Validation } from "./platform/validation.ts";
import { Widgets, type HomeEntryView, type HomeFolder, type HomeRefresh, type WidgetResult } from "./platform/widgets.ts";
import { Housekeeping, LOG_RETENTION_DAYS, type UsageCounts } from "./platform/housekeeping.ts";
import { Activity, type ActivityView } from "./platform/activity.ts";
import { Changes, type ChangesView } from "./platform/changes.ts";
import { type StallRole, Stalls, type Suspension } from "./platform/stalls.ts";
import { type TryOpened, Trying } from "./platform/trying.ts";
import { type ThreadView, Threads } from "./platform/threads.ts";
import { type Pass, passesIn } from "./passes.ts";
import { Events, type Shared, type Domains, type LoadedVersion, nextLabel, shownNumber, shownWords, type VersionLabel, versionLabels } from "./platform/context.ts";

// What the domains define, importable from here as before.
export { type CapabilitySummary } from "./platform/discovery.ts";
export { type DataSummary, type ExportedData } from "./platform/data.ts";
export { MAX_SATURATION } from "./platform/presentation.ts";
export { type Readiness, hostOf, hostWords, resolveHosts } from "./platform/grants.ts";
export { WEB_SESSION_MS, normalizePublicUrl } from "./platform/sessions.ts";
export { MODEL_KEYS } from "./platform/models.ts";
export { type ConnectionHealth, HEALTH_DEADLINE_MS, HEALTH_CACHE_MS } from "./platform/connections.ts";
export { type InvokeRequest, maskInput, CALL_DEADLINE_MS, MAX_CALL_DEPTH, type CallLogEntry } from "./platform/invocation.ts";
export { WIDGET_DEADLINE_MS, type HomeEntry, type HomeEntryView, type HomeFolder, type WidgetResult } from "./platform/widgets.ts";
export { LOG_RETENTION_DAYS, type UsageCounts } from "./platform/housekeeping.ts";
export { type ApprovedSchedule } from "./platform/schedules.ts";
export { type Suspension, STALL_MS, STALLS_TO_SUSPEND, STALL_WINDOW_MS } from "./platform/stalls.ts";
export { type SummaryInput } from "./platform/sharing.ts";
import type { SummaryInput } from "./platform/sharing.ts";
export { type BuildView, type BuildProgress, type BuildStep, type BuildStepState, MAX_RUNNING_BUILDS, type ModelAsk, type BuildReportRow, type BuildReport, slugify, RESERVED_IDS, type SubmitEntry } from "./platform/builds.ts";
export { CHECKS_PER_HOUR, type ClientCheck, type FileEntry, type Pack, candidateFiles, PACK_PATH } from "./platform/submissions.ts";
export { matches } from "./platform/validation.ts";
export { ATTACHMENT_LIMITS, type AttachmentWithData, attachmentRefs } from "./platform/attachments.ts";
export { type InstructionScope, type Instruction } from "./platform/instructions.ts";
export { type CodeFile, type CodeText, codeFiles, codeText } from "./code.ts";

export interface PlatformOptions {
  /** Platform metadata (registry, agents in the workerd host). */
  sql: Sql;
  /** Versions, owner icons, screenshots. */
  blobs: Blobs;
  runtime: CapabilityRuntime;
  /** Where workspaces live and builders run. */
  workbench: Workbench;
  /** In-memory unless the host provides a real store. */
  secrets?: SecretStore;
  /** The builder brief (spec/builder-brief.md), with a {{SUBMIT}} slot. */
  brief: string;
  /** The design system (platform-ui/ui.css): copied into each workspace for the builder to read. */
  designSystem?: () => Promise<string | undefined>;
  /** Platform lifecycle events (build steps, promotions). Silent by default. */
  logger?: (message: string) => void;
  /** Builder for new builds, resolved per build (e.g. "claude", "codex"). */
  builder?: () => string | undefined;
  /** The owner's model and effort for builds by this builder (Settings › AI). Unset: the builder's default. */
  buildModel?: (builder: string) => { model?: string; effort?: string };
  /** Model names an agent may ask a build by this builder to use (the owner ticks them; "default" is the builder's default). */
  agentBuildModels?: (builder: string) => string[];
  /** The effort levels a model takes on this builder (its model list). Undefined or empty: not known, so not checked. */
  modelEfforts?: (builder: string, model: string) => Promise<string[] | undefined>;
  /** Builds that may run at once (the rest wait their turn). Default 5. */
  maxRunningBuilds?: number;
  maxBuildAttempts?: () => number;
  /** The passes a new tool's build runs once it validates (Settings: buildPasses), in the order they run. Default: none. */
  buildPasses?: () => Pass[];
  /** Which login a Claude Code build on this machine starts with (Settings: claudeRunsOn): its sign-in, or the owner's Anthropic key. Default: the sign-in. */
  claudeRunsOn?: () => "sign-in" | "key";
  /** The owner's timezone (IANA name) for schedules, and ctx.timeZone (ABI 2.9). Default UTC. */
  timezone?: () => string;
  /** The owner's language (a BCP 47 tag) for ctx.locale (ABI 2.9). Default en-US. */
  locale?: () => string;
  /** Called when the next schedule time may have changed (the host re-arms its timer). */
  onSchedulesChanged?: () => void;
  /**
   * No schedule runs, however it's set (HEWN_SCHEDULES=off): a copy of someone's Hewn (a restore drill, a smoke run)
   * must never act for them. Nothing is due, and Run now is refused. Default: schedules run.
   */
  schedulesOff?: boolean;
  /** Days to keep capability call logs (owner setting, read at each cleanup). 0 = forever. Default 14. */
  logRetentionDays?: () => number;
  /** How long an agent's destructive call waits for the owner's confirmation before it returns "awaiting_confirmation". */
  confirmWaitMs?: number;
  /** HTTP for the model port (provider calls, the model catalog). Absent: models can't run on this host. */
  modelFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Hosted (HEWN_HOSTED): the host runs tools' model calls on its own keys. Then no provider or key
   * is needed, the host decides what a tier runs on, and it charges in its own unit (no USD caps).
   */
  hostModels?: HostModels;
  /** This Hewn's version (a shared tool's file says which Hewn made it). */
  version?: string;
  /** `apps_check` calls a client may make in an hour. Default 30. */
  checksPerHour?: number;
  /** How much a call, or a read of a log, checks for stored secrets (invocation.ts CHECK_BUDGET unless said). */
  checkBudget?: number;
  /**
   * The reader: the owner's builder reading a tool's code (the intake's "summarize"), to say what it does
   * with the owner's data and what it found. Throws when the read is refused or fails. Absent: nothing reads code here.
   */
  readCode?: (input: SummaryInput, signal: AbortSignal) => Promise<BundleSummary>;
  /** Whether Hewn reads code by itself (Settings › AI: every time, the default) or only when the owner asks. */
  readsCode?: () => boolean;
  /** Who reads it now (the agent the reader runs on), kept with each reading. */
  reader?: () => string | undefined;
}

/** Secrets kept in memory (tests, and until the host provides a store). */
export class MemorySecretStore implements SecretStore {
  private values = new Map<string, string>();
  get(capabilityId: string, name: string) {
    return this.values.get(`${capabilityId}/${name}`);
  }
  set(capabilityId: string, name: string, value: string) {
    this.values.set(`${capabilityId}/${name}`, value);
  }
  delete(capabilityId: string, name: string) {
    this.values.delete(`${capabilityId}/${name}`);
  }
  names(capabilityId: string) {
    return [...this.values.keys()].filter((k) => k.startsWith(`${capabilityId}/`)).map((k) => k.slice(capabilityId.length + 1));
  }
}

export class Platform {
  registry: Registry;
  blobs: Blobs;
  runtime: CapabilityRuntime;
  workbench: Workbench;
  agentStore: AgentStore;
  logger: (message: string) => void;
  builderFor: () => string | undefined;
  /** Builds that may run at once; the rest wait their turn. */
  maxRunningBuilds: number;
  maxBuildAttempts: () => number;
  buildPasses: () => Pass[];
  claudeRunsOn: () => "sign-in" | "key";
  secrets: SecretStore;
  schedules: ScheduleStore;
  timezone: () => string;
  locale: () => string;
  confirmWaitMs: number;
  logRetentionDays: () => number;
  modelFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Hosted: the host runs tools' model calls (PlatformOptions.hostModels). */
  hostModels?: HostModels;
  version?: string;
  /** How much a call, or a read of a log, checks for stored secrets (PlatformOptions.checkBudget). */
  checkBudget: number;
  /** `apps_check` calls a client may make in an hour (PlatformOptions.checksPerHour). */
  checksPerHour: number;
  /** The reader, whether it reads by itself, and who it is (PlatformOptions.readCode, readsCode, reader). */
  readCode?: (input: SummaryInput, signal: AbortSignal) => Promise<BundleSummary>;
  readsCode: () => boolean;
  reader?: () => string | undefined;
  /** The most of the pack's files one `apps_pack` call sends, in bytes (tests make it small). */
  packPageBytes = PACK_PAGE_BYTES;
  /** How long a pack's download link works (once). */
  packLinkMs = PACK_LINK_MS;
  /** The most a submission's read may take (tests make it short). */
  readMs = READ_MS;
  /** The most builds and submissions an agent may start in an hour (tests make it small). */
  buildsPerHour = BUILDS_PER_HOUR;
  /** Heartbeat interval for builder liveness logging. */
  heartbeatMs = 10_000;
  /** How long a build waits after losing its builder connection before counting the attempt. */
  interruptWaitMs = 10_000;
  /** The longest a build waits before its next try after a passing fault that says when it clears (`retryAfterMs`). */
  maxRetryWaitMs = 120_000;
  /** What the owner and their agents are doing, for a host's idle report (platform/activity.ts). */
  activity: Activity;
  /** What changed in tools' data and in the tool list, for an open Home's question (platform/changes.ts). */
  readonly changes = new Changes();
  /** Per-build live events: `${buildId}` → line; `${buildId}:done` → final view. */
  private events = new Events();
  /** The domains (platform/) the methods below hand their calls to. */
  private d: Domains;

  constructor(opts: PlatformOptions) {
    this.registry = new Registry(opts.sql, opts.version);
    this.blobs = opts.blobs;
    this.runtime = opts.runtime;
    this.workbench = opts.workbench;
    this.agentStore = new AgentStore(opts.sql);
    this.activity = new Activity(this.registry);
    this.agentStore.onChange = () => this.events.emit("changed");
    // What may change what agents see may change Home's tool list too.
    this.events.on("changed", () => this.changes.list());
    // Everything worth a log line may change what agents see (catalog, readiness): open MCP
    // sessions re-check their tool lists (debounced, and only notified when it differs).
    const log = opts.logger ?? (() => {});
    this.logger = (m) => (log(m), this.events.emit("changed"));
    this.builderFor = opts.builder ?? (() => undefined);
    this.maxRunningBuilds = opts.maxRunningBuilds ?? MAX_RUNNING_BUILDS;
    this.maxBuildAttempts = opts.maxBuildAttempts ?? (() => 3);
    this.buildPasses = () => passesIn(opts.buildPasses?.());
    this.claudeRunsOn = () => (opts.claudeRunsOn?.() === "key" ? "key" : "sign-in");
    this.secrets = opts.secrets ?? new MemorySecretStore();
    this.schedules = new ScheduleStore(opts.sql);
    this.timezone = opts.timezone ?? (() => "UTC");
    this.locale = opts.locale ?? (() => "en-US");
    this.confirmWaitMs = opts.confirmWaitMs ?? 60_000;
    this.logRetentionDays = opts.logRetentionDays ?? (() => LOG_RETENTION_DAYS);
    this.modelFetch = opts.modelFetch;
    this.hostModels = opts.hostModels;
    this.version = opts.version;
    this.checksPerHour = opts.checksPerHour ?? CHECKS_PER_HOUR;
    this.checkBudget = opts.checkBudget ?? CHECK_BUDGET;
    this.readCode = opts.readCode;
    this.readsCode = opts.readsCode ?? (() => true);
    this.reader = opts.reader;
    // The domains share the facade, the ports and the event bus, and reach each other through `d`.
    const d = (this.d = {} as Domains);
    const s: Shared = { platform: this, events: this.events, loaded: new Map(), d };
    d.attachments = new Attachments(s);
    d.builds = new Builds(s, opts);
    d.connections = new Connections(s);
    d.data = new Data(s);
    d.discovery = new Discovery(s);
    d.grants = new Grants(s);
    d.housekeeping = new Housekeeping(s);
    d.instructions = new Instructions(s);
    d.invocation = new Invocation(s);
    d.models = new Models(s);
    d.presentation = new Presentation(s);
    d.schedules = new Schedules(s, opts);
    d.sharing = new Sharing(s);
    d.sessions = new Sessions(s);
    d.submissions = new Submissions(s);
    d.stalls = new Stalls(s);
    d.threads = new Threads(s);
    d.trying = new Trying(s, opts.onSchedulesChanged);
    d.validation = new Validation(s);
    d.widgets = new Widgets(s);
  }

  close() {
    this.registry.close();
  }

  /** Called when something agents can see may have changed. Returns an unsubscribe. */
  onChange(fn: () => void): () => void {
    this.events.on("changed", fn);
    return () => this.events.off("changed", fn);
  }

  // ---------- discovery (platform/discovery.ts) ----------

  list(agent: Agent, filter?: { name?: string; operation?: string; tag?: string }): CapabilitySummary[] { return this.d.discovery.list(agent, filter); }
  get(agent: Agent, capabilityId: string): CapabilityManifest & { status: Readiness } { return this.d.discovery.get(agent, capabilityId); }
  // The lookups every domain shares (platform/context.ts).
  loadVersion(capabilityId: string, version: number): Promise<LoadedVersion> { return this.d.discovery.loadVersion(capabilityId, version); }
  // Handed out with the old names beside the new through 0.5.x (manifest-names.ts; REMOVED IN 0.6.0: withOldNames, and the line stays without it).
  activeManifest(capabilityId: string): CapabilityManifest { return withOldNames(this.d.discovery.activeManifest(capabilityId)); }

  // ---------- owner presentation (platform/presentation.ts) ----------

  rename(owner: Agent, capabilityId: string, name: string) { return this.d.presentation.rename(owner, capabilityId, name); }
  setIcon(owner: Agent, capabilityId: string, icon: { glyph: Cells } | { type: string; data: Uint8Array } | null) { return this.d.presentation.setIcon(owner, capabilityId, icon); }
  setHue(owner: Agent, capabilityId: string, hue: number | null) { return this.d.presentation.setHue(owner, capabilityId, hue); }
  hueOf(capabilityId: string): number | null { return this.d.presentation.hueOf(capabilityId); }
  setSaturation(owner: Agent, capabilityId: string, saturation: number | null) { return this.d.presentation.setSaturation(owner, capabilityId, saturation); }
  saturationOf(capabilityId: string): number | null { return this.d.presentation.saturationOf(capabilityId); }
  iconKind(capabilityId: string, opts?: { keep?: boolean }): Promise<"glyph" | "image" | null> { return this.d.presentation.iconKind(capabilityId, opts); }
  icon(capabilityId: string, opts?: { owner?: boolean; keep?: boolean }): Promise<{ data: Uint8Array; type: string; glyph: boolean } | undefined> { return this.d.presentation.icon(capabilityId, opts); }

  // ---------- data: archive, restore, rollback, purge, export, import (platform/data.ts) ----------

  archive(owner: Agent, capabilityId: string) { return this.d.data.archive(owner, capabilityId); }
  rollback(owner: Agent, capabilityId: string, version?: number): Promise<{ from: number; to: number; words: string }> { return this.d.data.rollback(owner, capabilityId, version); }
  purge(owner: Agent, capabilityId: string, confirm: string) { return this.d.data.purge(owner, capabilityId, confirm); }
  exportData(owner: Agent, capabilityId: string): Promise<ExportedData> { return this.d.data.exportData(owner, capabilityId); }
  versionCode(owner: Agent, capabilityId: string, version: number) { return this.d.data.versionCode(owner, capabilityId, version); }
  versionFile(owner: Agent, capabilityId: string, version: number, path: string) { return this.d.data.versionFile(owner, capabilityId, version, path); }
  startOver(owner: Agent, capabilityId: string, req: { confirm: string; sample?: boolean }) { return this.d.data.startOver(owner, capabilityId, req); }
  dataSummary(owner: Agent, capabilityId: string): Promise<DataSummary> { return this.d.data.dataSummary(owner, capabilityId); }
  removeSample(owner: Agent, capabilityId: string) { return this.d.data.removeSample(owner, capabilityId); }
  importData(owner: Agent, capabilityId: string, tables: Record<string, Record<string, unknown>[]>): Promise<{ rows: number }> { return this.d.data.importData(owner, capabilityId, tables); }
  archived(owner: Agent): { id: string; name: string; archivedAt: string }[] { return this.d.data.archived(owner); }
  restore(owner: Agent, capabilityId: string) { return this.d.data.restore(owner, capabilityId); }

  // ---------- sharing: a tool as a file, sample data (platform/sharing.ts) ----------

  shareCheck(owner: Agent, capabilityId: string, version?: number): Promise<ShareCheck> { return this.d.sharing.shareCheck(owner, capabilityId, version); }
  shareBundle(owner: Agent, capabilityId: string, version?: number): Promise<{ name: string; bundle: Uint8Array }> { return this.d.sharing.shareBundle(owner, capabilityId, version); }
  createShareLink(owner: Agent, capabilityId: string, req: { version?: number; expires?: string }): Promise<{ token: string; link: ShareLink }> { return this.d.sharing.createShareLink(owner, capabilityId, req); }
  setShareLicense(owner: Agent, capabilityId: string, req: { license?: string; holder?: string | null; version?: number }): Promise<ShareLicense> { return this.d.sharing.setShareLicense(owner, capabilityId, req); }
  shareLinks(owner: Agent, capabilityId: string): ShareLink[] { return this.d.sharing.shareLinks(owner, capabilityId); }
  revokeShareLink(owner: Agent, capabilityId: string, id: string) { return this.d.sharing.revokeShareLink(owner, capabilityId, id); }
  shareLinkWorks(token: string): boolean { return this.d.sharing.shareLinkWorks(token); }
  sharedBundle(token: string): Promise<{ name: string; bundle: Uint8Array }> { return this.d.sharing.sharedBundle(token); }
  stageBundle(owner: Agent, zip: Uint8Array, origin?: BundleOrigin): Promise<BundlePreview> { return this.d.sharing.stageBundle(owner, zip, origin); }
  stagedBundle(owner: Agent, token: string): Promise<BundlePreview> { return this.d.sharing.stagedBundle(owner, token); }
  bundleCode(owner: Agent, token: string) { return this.d.sharing.bundleCode(owner, token); }
  bundleFile(owner: Agent, token: string, path: string) { return this.d.sharing.bundleFile(owner, token, path); }
  dropStaged(owner: Agent, token: string) { return this.d.sharing.dropStaged(owner, token); }
  summaryInput(owner: Agent, token: string) { return this.d.sharing.summaryInput(owner, token); }
  keepSummary(owner: Agent, token: string, summary: BundleSummary) { return this.d.sharing.keepSummary(owner, token, summary); }
  installBundle(owner: Agent, token: string, req: { name: string; sample?: boolean; schedules?: string[] }): Promise<BuildView> { return this.d.sharing.installBundle(owner, token, req); }
  setSample(owner: Agent, capabilityId: string, json: string): Promise<BuildView> { return this.d.sharing.setSample(owner, capabilityId, json); }
  hubCards(owner: Agent, shelf: ShelfTool[]): HubCard[] { return this.d.sharing.hubCards(owner, shelf); }
  officialForIntake(owner: Agent, shelf: ShelfTool[]) { return this.d.sharing.officialForIntake(owner, shelf); }
  hubDetail(owner: Agent, shelf: ShelfTool[], id: string): HubDetail { return this.d.sharing.hubDetail(owner, shelf, id); }
  hubCode(owner: Agent, shelf: ShelfTool[], id: string) { return this.d.sharing.hubCode(owner, shelf, id); }
  hubFile(owner: Agent, shelf: ShelfTool[], id: string, path: string) { return this.d.sharing.hubFile(owner, shelf, id, path); }
  hubImage(owner: Agent, shelf: ShelfTool[], id: string, name: string): { id: string; name: string } { return this.d.sharing.hubImage(owner, shelf, id, name); }
  hubStage(owner: Agent, shelf: ShelfTool[], id: string): Promise<BundlePreview> { return this.d.sharing.hubStage(owner, shelf, id); }
  hubUpdates(owner: Agent, shelf: ShelfTool[]): HubUpdate[] { return this.d.sharing.hubUpdates(owner, shelf); }
  hubUpdate(owner: Agent, shelf: ShelfTool[], capabilityId: string, after?: string): Promise<BuildView> { return this.d.sharing.hubUpdate(owner, shelf, capabilityId, after); }
  hubUpdateNotNow(owner: Agent, shelf: ShelfTool[], capabilityId: string): void { this.d.sharing.hubUpdateNotNow(owner, shelf, capabilityId); }
  setHubUpdatesOffered(owner: Agent, capabilityId: string, offered: boolean): void { this.d.sharing.setHubUpdatesOffered(owner, capabilityId, offered); }
  /** The Official tool `capabilityId` is, as Official Tools made it (installed or updated from them, unchanged since); null otherwise. */
  madeByOfficialTools(capabilityId: string): string | null { return this.d.sharing.madeByOfficialTools(capabilityId); }
  /** #672, #731 The numbers the owner sees for an installed tool's versions ("4", a fork's "1"), each with its fork's base: versionLabels. */
  versionLabels(capabilityId: string): Map<number, VersionLabel> | null { return versionLabels(this.registry, capabilityId); }
  /** A version's number as the owner sees it (#784): its label's, else Hewn's own. */
  shownNumber(capabilityId: string, version: number): number { return shownNumber(this.versionLabels(capabilityId), version); }
  /** A version as Activity names it (#791): "v1", or "v1 from Official Apps" for one installed or updated from somewhere. */
  shownWords(capabilityId: string, version: number): string { return shownWords(this.versionLabels(capabilityId), version); }
  /** #731 The number the next change of an installed tool would get (its live version's fork, counted on): nextLabel. */
  nextLabel(capabilityId: string): string | null { return nextLabel(this.versionLabels(capabilityId), this.registry.getCapability(capabilityId)?.activeVersion); }

  // ---------- one version going live at a time, per tool ----------

  /** Per tool, the promotion making a version live now (Validation.promote and promoteVersion). */
  private promoting = new Map<string, { run: Promise<unknown>; what: string }>();
  /**
   * Run `fn` holding the tool's promotion lock: promotions of one tool take turns, and a rollback, an import or a start
   * over waits for it (a delete or a restore is refused meanwhile, saying what holds it: `promoting`). `what`: that, in
   * words ("Running Log is being started over"). In memory: one process runs a Hewn's promotions.
   */
  async promotionLock<T>(capabilityId: string, fn: () => Promise<T>, what = `a version of ${capabilityId} is going live`): Promise<T> {
    while (this.promoting.has(capabilityId)) await this.promoting.get(capabilityId)!.run.catch(() => {});
    const run = fn();
    this.promoting.set(capabilityId, { run, what });
    try {
      return await run;
    } finally {
      if (this.promoting.get(capabilityId)?.run === run) this.promoting.delete(capabilityId);
    }
  }
  /** What holds the tool's promotion lock now, in words, if anything does. */
  promotingNow(capabilityId: string): string | undefined {
    return this.promoting.get(capabilityId)?.what;
  }

  /**
   * The key a Claude Code run on this machine, a build or a talk with the intake, starts with: the owner's Anthropic
   * key when Runs on is "key" and one is set; else none (its sign-in).
   */
  runsOnKey(agent: string): string | undefined {
    return agent === "claude" && this.claudeRunsOn() === "key" ? this.secrets.get(MODEL_KEYS, "anthropic") : undefined;
  }
  /** Whether Claude Code's runs start with the owner's key (yes or no, never the key): its sign-in isn't needed then. */
  claudeOnKey(): boolean {
    return this.runsOnKey("claude") !== undefined;
  }

  // ---------- grants, secrets, config, agents, confirmations (platform/grants.ts) ----------

  readiness(capabilityId: string, viewer?: Agent): Readiness { return this.d.grants.readiness(capabilityId, viewer); }
  usedBy(capabilityId: string): { id: string; name: string; operations: string[] }[] { return this.d.grants.usedBy(capabilityId); }
  /** What a tool is allowed: a grant to call another tool only while the tool it was approved for answers (Grants.granted). */
  granted(capabilityId: string): Set<string> { return this.d.grants.granted(capabilityId); }
  authorization(capabilityId: string) { return this.d.grants.authorization(capabilityId); }
  requestAccess(agent: Agent, capabilityId: string, note: string) { return this.d.grants.requestAccess(agent, capabilityId, note); }
  approveGrants(owner: Agent, capabilityId: string, shown?: unknown): string[] { return this.d.grants.approveGrants(owner, capabilityId, shown); }
  /** After an Allow of everything: what it asks that could be allowed now and wasn't given, since it wasn't shown. */
  leftAsked(capabilityId: string): string[] { return this.d.grants.leftAsked(capabilityId); }
  approveGrant(owner: Agent, capabilityId: string, grant: string) { return this.d.grants.approveGrant(owner, capabilityId, grant); }
  revokeGrant(owner: Agent, capabilityId: string, grant: string) { return this.d.grants.revokeGrant(owner, capabilityId, grant); }
  noteBlockedSite(capabilityId: string, host: string) { return this.d.grants.noteBlockedSite(capabilityId, host); }
  blockedSites(owner: Agent, capabilityId: string) { return this.d.grants.blockedSites(owner, capabilityId); }
  allowSite(owner: Agent, capabilityId: string, host: string): Promise<BuildView> { return this.d.grants.allowSite(owner, capabilityId, host); }
  ignoreSite(owner: Agent, capabilityId: string, host: string) { return this.d.grants.ignoreSite(owner, capabilityId, host); }
  declineGrant(owner: Agent, capabilityId: string, grant: string) { return this.d.grants.declineGrant(owner, capabilityId, grant); }
  deleteSecret(owner: Agent, capabilityId: string, name: string) { return this.d.grants.deleteSecret(owner, capabilityId, name); }
  agents(owner: Agent): AgentDetails[] { return this.d.grants.agents(owner); }
  updateAgent(owner: Agent, id: string, change: { scopes?: Scope[]; capabilities?: "*" | string[]; approvalMode?: ApprovalMode } | "revoke") { return this.d.grants.updateAgent(owner, id, change); }
  pendingAgents(owner: Agent): PendingRequest[] { return this.d.grants.pendingAgents(owner); }
  decideAgent(owner: Agent, requestId: string, d: { approve: false } | { approve: true; name?: string; scopes?: Scope[]; capabilities?: "*" | string[]; approvalMode?: ApprovalMode }): { agentId?: string } { return this.d.grants.decideAgent(owner, requestId, d); }
  capabilityAgents(owner: Agent, capabilityId: string) { return this.d.grants.capabilityAgents(owner, capabilityId); }
  setCapabilityAgent(owner: Agent, capabilityId: string, agentId: string, canUse: boolean) { return this.d.grants.setCapabilityAgent(owner, capabilityId, agentId, canUse); }
  unreadableSecrets(owner: Agent): { capabilityId: string; name: string }[] { return this.d.grants.unreadableSecrets(owner); }
  setSecret(owner: Agent, capabilityId: string, name: string, value: string) { return this.d.grants.setSecret(owner, capabilityId, name, value); }
  setConfig(owner: Agent, capabilityId: string, name: string, value: string) { return this.d.grants.setConfig(owner, capabilityId, name, value); }
  confirmations(owner: Agent): ReturnType<Grants["confirmations"]> { return this.d.grants.confirmations(owner); }
  decideConfirmation(owner: Agent, id: string, approve: boolean) { return this.d.grants.decideConfirmation(owner, id, approve); }
  approveConfirmations(owner: Agent, ids: string[]) { return this.d.grants.approveConfirmations(owner, ids); }

  // ---------- tool UIs, web sessions, the public URL, passkeys (platform/sessions.ts) ----------

  createUiTicket(capabilityId: string): string { return this.d.sessions.createUiTicket(capabilityId); }
  redeemUiTicket(ticket: string, capabilityId: string): string | undefined { return this.d.sessions.redeemUiTicket(ticket, capabilityId); }
  createUiRenewal(capabilityId: string): string { return this.d.sessions.createUiRenewal(capabilityId); }
  redeemUiRenewal(renewal: string, capabilityId: string): string | undefined { return this.d.sessions.redeemUiRenewal(renewal, capabilityId); }
  uiAgent(session: string | undefined, capabilityId: string): Agent | undefined { return this.d.sessions.uiAgent(session, capabilityId); }
  createWebTicket(owner: Agent): string { return this.d.sessions.createWebTicket(owner); }

  // ---------- Try it on a held build (platform/trying.ts) ----------
  tryBuild(owner: Agent, buildId: string, opts?: { reopen?: boolean }): Promise<TryOpened | { open: false }> { return this.d.trying.start(owner, buildId, opts); }
  redeemTryTicket(ticket: string, buildId: string): Promise<string | undefined> { return this.d.trying.redeem(ticket, buildId); }
  tryKey(buildId: string): Promise<string | undefined> { return this.d.trying.key(buildId); }
  trySignedIn(session: string | undefined, buildId: string): Promise<boolean> { return this.d.trying.signedIn(session, buildId); }
  tryFile(buildId: string, path: string): Promise<{ path: string; data: Uint8Array } | undefined> { return this.d.trying.file(buildId, path); }
  tryManifest(buildId: string): Promise<CapabilityManifest> { return this.d.trying.manifest(buildId); }
  tryInvoke(buildId: string, req: { operation: string; operationVersion?: number; input?: unknown }) { return this.d.trying.invoke(buildId, req); }
  /** Try its past their hour end (at start, after a resume, with each alarm). */
  sweepTries(now?: number): Promise<void> { return this.d.trying.sweep(now); }
  /** When the next Try it ends (the host's alarm covers it as well as the next schedule). */
  nextTryEndAt(): number | null { return this.d.trying.nextEndAt(); }
  redeemWebTicket(ticket: string, userAgent?: string): string | undefined { return this.d.sessions.redeemWebTicket(ticket, userAgent); }
  webPrincipal(session: string | undefined): Agent | undefined { return this.d.sessions.webPrincipal(session); }
  webSessions(owner: Agent, currentSession?: string) { return this.d.sessions.webSessions(owner, currentSession); }
  revokeWebSession(owner: Agent, id: string) { return this.d.sessions.revokeWebSession(owner, id); }
  signOut(session: string) { return this.d.sessions.signOut(session); }
  publicUrl(): string | undefined { return this.d.sessions.publicUrl(); }
  setPublicUrl(owner: Agent, url: string | null): { url: string | null; passkeysElsewhere: number } { return this.d.sessions.setPublicUrl(owner, url); }
  passkeyChallenge(kind: "create" | "get"): string { return this.d.sessions.passkeyChallenge(kind); }
  passkeyCreateOptions(owner: Agent, rpId: string) { return this.d.sessions.passkeyCreateOptions(owner, rpId); }
  addPasskey(owner: Agent, site: { origin: string; rpId: string }, body: { challenge: string; response: RegistrationResponse; name?: string }) { return this.d.sessions.addPasskey(owner, site, body); }
  hasPasskeys(rpId: string): boolean { return this.d.sessions.hasPasskeys(rpId); }
  passkeyGetOptions(rpId: string) { return this.d.sessions.passkeyGetOptions(rpId); }
  passkeySignIn(site: { origin: string; rpId: string }, body: { challenge: string; response: AssertionResponse }, userAgent?: string): Promise<string> { return this.d.sessions.passkeySignIn(site, body, userAgent); }
  passkeys(owner: Agent) { return this.d.sessions.passkeys(owner); }
  removePasskey(owner: Agent, id: string) { return this.d.sessions.removePasskey(owner, id); }
  uiFile(capabilityId: string, path: string): Promise<{ path: string; data: Uint8Array } | undefined> { return this.d.sessions.uiFile(capabilityId, path); }
  uiKey(capabilityId: string): string | undefined { return this.d.sessions.uiKey(capabilityId); }

  // ---------- models: providers, tiers, budget, the model port (platform/models.ts) ----------

  modelSettings_(): ModelSettings { return this.d.models.modelSettings_(); }
  modelProblem(r: ModelRequirement): string | undefined { return this.d.models.modelProblem(r); }
  models(owner: Agent) { return this.d.models.models(owner); }
  setModelSettings(owner: Agent, change: { provider?: string; tiers?: Record<string, Record<string, string | null>>; monthlyCapUsd?: unknown; capabilityCapsUsd?: Record<string, unknown>; capabilityCapsHost?: Record<string, unknown>; prices?: Record<string, unknown> }) { return this.d.models.setModelSettings(owner, change); }
  setModelKey(owner: Agent, provider: string, key: string | null, o?: { expiresOn?: string | null }) { return this.d.models.setModelKey(owner, provider, key, o); }
  setModelKeyExpiry(owner: Agent, provider: string, expiresOn: string | null) { return this.d.models.setModelKeyExpiry(owner, provider, expiresOn); }
  keyExpiries(owner: Agent) { return this.d.models.keyExpiries(owner); }
  retiredModel(model: string): { successor?: string } | undefined { return this.d.models.retiredModel(model); }
  setCapabilityModel(owner: Agent, capabilityId: string, to: { tier?: string; model?: string }): Promise<BuildView> { return this.d.models.setCapabilityModel(owner, capabilityId, to); }
  replacePinnedModel(owner: Agent, capabilityId: string, model: string): Promise<BuildView> { return this.d.models.replacePinnedModel(owner, capabilityId, model); }
  checkModelProvider(owner: Agent, provider: string) { return this.d.models.checkModelProvider(owner, provider); }
  refreshModelCatalog(): Promise<{ models: number } | { error: string }> { return this.d.models.refreshModelCatalog(); }
  hostCharges(owner: Agent, month?: string) { return this.d.models.hostCharges(owner, month); }
  hostCapUse(capabilityId: string, month?: string): { spent: number; unit: string } { return this.d.models.hostCapUse(capabilityId, month); }
  recordHostCharge(owner: Agent, kind: "intake", c: unknown) { return this.d.models.recordHostCharge(owner, kind, c); }
  modelSpend(owner: Agent, month?: string) { return this.d.models.modelSpend(owner, month); }

  // ---------- Accounts: connections and their health (platform/connections.ts) ----------

  connect(owner: Agent, capabilityId: string, input: Record<string, unknown>) { return this.d.connections.connect(owner, capabilityId, input); }
  connectionHealth(owner: Agent, capabilityId: string, o?: { cached?: boolean }): Promise<ConnectionHealth> { return this.d.connections.connectionHealth(owner, capabilityId, o); }
  accounts(owner: Agent) { return this.d.connections.accounts(owner); }

  // ---------- invocation (platform/invocation.ts) ----------

  invoke(agent: Agent, req: InvokeRequest, trace?: string[], within?: Deadline | number, opts?: { record?: boolean; readOnly?: boolean; readChain?: boolean; origin?: Agent }) { return this.d.invocation.invoke(agent, req, trace, within, opts); }
  recentFailures(owner: Agent, capabilityId: string) { return this.d.invocation.recentFailures(owner, capabilityId); }
  logLines(capabilityId: string, n: number): string[] { return this.d.invocation.logLines(capabilityId, n); }
  callLog(agent: Agent, capabilityId: string, o?: { n?: number; operation?: string; confirmationId?: string }) { return this.d.invocation.callLog(agent, capabilityId, o); }
  callLogHeadsFor(owner: Agent, capabilityId: string, n: number) { return this.d.invocation.callLogHeadsFor(owner, capabilityId, n); }
  callLogEntryFor(owner: Agent, capabilityId: string, id: number) { return this.d.invocation.callLogEntryFor(owner, capabilityId, id); }

  // ---------- stalls: what was running when Hewn stopped responding, suspended tools (platform/stalls.ts) ----------

  /**
   * What was running when the host found the tools not responding (`stalledAt`, before it restarts them), or once at start
   * (unset). `role`: what each piece was doing, and whether it may have held them (unset: every one may have).
   */
  recoverStall(stalledAt?: string, role?: StallRole): { tools: string[]; suspended: string[]; builds: string[] } { return this.d.stalls.recover(stalledAt, role); }
  suspension(capabilityId: string): Suspension | undefined { return this.d.stalls.suspension(capabilityId); }
  resume(owner: Agent, capabilityId: string) { return this.d.stalls.resume(owner, capabilityId); }

  // ---------- widgets and Home (platform/widgets.ts) ----------

  widget(agent: Agent, capabilityId: string, name: string, input?: Record<string, unknown>): Promise<WidgetResult> { return this.d.widgets.widget(agent, capabilityId, name, input); }
  cachedWidget(owner: Agent, capabilityId: string, name: string, input?: Record<string, unknown>) { return this.d.widgets.cachedWidget(owner, capabilityId, name, input); }
  widgetGallery(agent: Agent): { capabilityId: string; name: string; widgets: (WidgetManifest & { inputSchema: Record<string, unknown> })[] }[] { return this.d.widgets.widgetGallery(agent); }
  homeLayout(owner: Agent): HomeEntryView[] { return this.d.widgets.homeLayout(owner); }
  homeFolders(owner: Agent): HomeFolder[] { return this.d.widgets.homeFolders(owner); }
  homeHidden(owner: Agent): string[] { return this.d.widgets.homeHidden(owner); }
  showOnHome(owner: Agent, id: string, shown: boolean): void { this.d.widgets.showOnHome(owner, id, shown); }
  setHomeLayout(owner: Agent, entries: unknown, sort?: unknown, density?: unknown): HomeEntryView[] { return this.d.widgets.setHomeLayout(owner, entries, sort, density); }
  homeSort(owner: Agent): "az" | null { return this.d.widgets.homeSort(owner); }
  homeDensity(owner: Agent): "spacious" | "between" | "compact" { return this.d.widgets.homeDensity(owner); }
  placeWidget(owner: Agent, entry: { id: string; widget: string; size: string; input?: Record<string, unknown> }): HomeEntryView[] { return this.d.widgets.placeWidget(owner, entry); }
  removeWidget(owner: Agent, capabilityId: string, name: string): Promise<BuildView> { return this.d.widgets.removeWidget(owner, capabilityId, name); }
  refreshHomeWidget(owner: Agent, key: string): Promise<HomeRefresh> { return this.d.widgets.refreshHomeWidget(owner, key); }
  pressHomeWidget(owner: Agent, key: string, press: { operation?: string; input?: unknown; tap?: string }, confirmed?: boolean): Promise<HomeRefresh | { confirm: true }> { return this.d.widgets.pressHomeWidget(owner, key, press, confirmed); }
  homeChanges(owner: Agent, since: string | null): ChangesView { return this.d.widgets.homeChanges(owner, since); }

  // ---------- housekeeping (platform/housekeeping.ts) ----------

  metrics(owner: Agent) { return this.d.housekeeping.metrics(owner); }
  /** The daily usage report's counts (docs/what-hewn-sends.md); the host sends them only after the owner's yes. */
  usageCounts(owner: Agent, now?: number): UsageCounts { return this.d.housekeeping.usageCounts(owner, now); }
  /** For the host's idle report: activity times, whether a build runs, and the next schedule's time. */
  idleActivity(): ActivityView { return this.activity.view({ building: this.d.builds.busy(), nextAlarmAt: this.nextScheduleAt() }); }
  cleanup(now?: number): Promise<{ workspaces: number; transcripts: number; releasedIds: string[]; logs: number }> { return this.d.housekeeping.cleanup(now); }

  // ---------- schedules (platform/schedules.ts) ----------

  listSchedules(agent: Agent, capabilityId?: string): Schedule[] { return this.d.schedules.listSchedules(agent, capabilityId); }
  /** Whether a tool's scheduled runs are skipped while it waits for the owner's approval (see `runDueSchedules`). */
  scheduleWaitsForApproval(capabilityId: string): boolean { return this.d.schedules.waitsForApproval(capabilityId); }
  createSchedule(owner: Agent, req: { capabilityId: string; operation: string; operationVersion?: number; input?: unknown; cadence: string }): Schedule { return this.d.schedules.createSchedule(owner, req); }
  proposeSchedule(agent: Agent, req: { capabilityId: string; operation: string; operationVersion?: number; input?: unknown; cadence: string; note?: string }): Schedule { return this.d.schedules.proposeSchedule(agent, req); }
  updateSchedule(owner: Agent, id: string, change: { status?: "active" | "paused"; cadence?: string; input?: unknown }): Schedule { return this.d.schedules.updateSchedule(owner, id, change); }
  deleteSchedule(owner: Agent, id: string) { return this.d.schedules.deleteSchedule(owner, id); }
  runScheduleNow(owner: Agent, id: string): Promise<{ ok: boolean; outcome: string }> { return this.d.schedules.runScheduleNow(owner, id); }
  nextScheduleAt(): number | null { return this.d.schedules.nextScheduleAt(); }
  runDueSchedules(now?: number): Promise<{ id: string; ok: boolean; what: string }[]> { return this.d.schedules.runDueSchedules(now); }

  // ---------- builds (platform/builds.ts) ----------

  recoverInterruptedBuilds(): Promise<string[]> { return this.d.builds.recoverInterruptedBuilds(); }
  waitForBuild(agent: Agent, buildId: string, opts: { timeoutMs: number; onEvent?: (line: string) => void; onStep?: (step: BuildStepState) => void; signal?: AbortSignal }): Promise<BuildView & { waitTimedOut?: boolean }> { return this.d.builds.waitForBuild(agent, buildId, opts); }
  drain(): Promise<void> { return this.d.builds.drain(); }
  settle(buildId: string): Promise<BuildView> { return this.d.builds.settle(buildId); }
  isRunning(buildId: string): boolean { return this.d.builds.isRunning(buildId); }
  stepState(buildId: string): BuildStepState | undefined { return this.d.builds.stepState(buildId); }
  buildGlyph(buildId: string, held?: string): Promise<{ svg: string; hue: number | null; saturation: number | null } | undefined> { return this.d.builds.buildGlyph(buildId, held); }
  activeBuilds(): { buildId: string; capabilityId: string; kind: BuildKind; name: string; purpose: string; connection: boolean; state: BuildStepState }[] { return this.d.builds.activeBuilds(); }
  create(agent: Agent, req: { name: string; purpose: string; requirements: string; kind?: "app" | "capability" | "connection"; after?: string; widgets?: boolean; schedules?: ApprovedSchedule[]; conversation?: BuildTurn[]; held?: string; failed?: string } & ModelAsk): Promise<BuildView & { widgetsBuildId?: string }> { return this.d.builds.create(agent, req); }
  agentModelChoices(builder?: string): string[] { return this.d.builds.agentModelChoices(builder); }
  install(owner: Agent, req: { name: string; purpose: string; builder: string; id?: string; seed?: Files; requirements?: string }): Promise<BuildView> { return this.d.builds.install(owner, req); }
  modify(agent: Agent, req: { capabilityId: string; request: string; after?: string; schedules?: ApprovedSchedule[]; conversation?: BuildTurn[]; held?: string; failed?: string } & ModelAsk): Promise<BuildView> { return this.d.builds.modify(agent, req); }
  addWidgets(agent: Agent, req: { capabilityId: string; request?: string; after?: string; conversation?: BuildTurn[] } & ModelAsk): Promise<BuildView> { return this.d.builds.addWidgets(agent, req); }
  changesComing(agent: Agent, capabilityId: string): { buildId: string; kind: BuildKind; status: BuildRow["status"]; request: string; requestedBy: string; ownersAsk: boolean; agent?: string }[] { return this.d.builds.changesComing(agent, capabilityId); }
  retryBuild(agent: Agent, buildId: string, opts?: { fix?: boolean; auto?: boolean }): Promise<BuildView> { return this.d.builds.retryBuild(agent, buildId, opts); }
  cancelBuild(agent: Agent, buildId: string): BuildView { return this.d.builds.cancelBuild(agent, buildId); }
  discardBuild(owner: Agent, buildId: string): Promise<BuildView> { return this.d.builds.discardBuild(owner, buildId); }
  getBuild(agent: Agent, buildId: string): BuildView { return this.d.builds.getBuild(agent, buildId); }
  buildContext(owner: Agent, buildId: string): BuildContext & { feedback?: BuildFeedback } { return this.d.builds.buildContext(owner, buildId); }
  thread(owner: Agent, capabilityId: string): ThreadView { return this.d.threads.thread(owner, capabilityId); }
  threadTurns(capabilityId: string): BuildTurn[] { return this.d.threads.openTurns(capabilityId); }
  threadLastBuild(capabilityId: string): string | undefined { return this.d.threads.lastBuild(capabilityId); }
  threadRecent(capabilityId: string): RecentEntry[] { return this.d.threads.recentBefore(capabilityId); }
  addThreadTurn(owner: Agent, capabilityId: string, turn: BuildTurn): number { return this.d.threads.addTurn(owner, capabilityId, turn); }
  dropThreadTurn(owner: Agent, capabilityId: string, seq: number) { return this.d.threads.dropTurn(owner, capabilityId, seq); }
  buildFromThread(owner: Agent, capabilityId: string, start: (conversation: BuildTurn[] | undefined) => Promise<BuildView>): Promise<BuildView> { return this.d.threads.buildFrom(owner, capabilityId, start); }
  startThread(owner: Agent, b: BuildView & { widgetsBuildId?: string }) { return this.d.threads.startWith(owner, b); }
  threadNote(owner: Agent, capabilityId: string, text: unknown) { return this.d.threads.note(owner, capabilityId, text); }
  setBuildFeedback(owner: Agent, buildId: string, f: { score?: unknown; note?: unknown }): BuildFeedback { return this.d.builds.setBuildFeedback(owner, buildId, f); }
  buildReport(owner: Agent, opts?: { days?: number }): BuildReport { return this.d.builds.buildReport(owner, opts); }
  buildTranscript(owner: Agent, buildId: string): Promise<string | undefined> { return this.d.builds.buildTranscript(owner, buildId); }
  buildsInReview(owner: Agent): BuildView[] { return this.d.builds.buildsInReview(owner); }
  readBuildCode(owner: Agent, buildId: string): Promise<BuildReading> { return this.d.builds.readBuildCode(owner, buildId); }
  keyLocks(owner: Agent) { return this.d.builds.keyLocksFor(owner); }
  acknowledgeKeyLock(owner: Agent, agentId: string) { return this.d.builds.acknowledgeKeyLock(owner, agentId); }
  approveBuild(owner: Agent, buildId: string, values?: { settings?: Record<string, unknown>; keys?: Record<string, unknown>; declined?: unknown; waiting?: unknown }): Promise<BuildView> { return this.d.builds.approveBuild(owner, buildId, values); }
  rejectBuild(owner: Agent, buildId: string): Promise<BuildView> { return this.d.builds.rejectBuild(owner, buildId); }
  reviewCode(owner: Agent, buildId: string): Promise<{ version: number; base: number | null; files: CodeFile[] }> { return this.d.builds.reviewCode(owner, buildId); }
  reviewFile(owner: Agent, buildId: string, path: string): Promise<CodeText> { return this.d.builds.reviewFile(owner, buildId, path); }
  reviewShot(owner: Agent, buildId: string, name: string): Promise<Uint8Array> { return this.d.builds.reviewShot(owner, buildId, name); }
  /** The one gate for a candidate handed over ready-made (a client's submission, an install): see SubmitEntry. */
  submit(actor: Agent, entry: SubmitEntry): Promise<BuildView> { return this.d.builds.submit(actor, entry); }
  /** The Agent Skill "build a Hewn app" (SKILL.md), from this Hewn's brief. */
  skill(): string { return this.d.builds.skill(); }

  // ---------- builds from anywhere: pack, check, submit for a client (platform/submissions.ts) ----------

  pack(agent: Agent, req: { kind?: unknown; capabilityId?: unknown; paths?: unknown }): Promise<Pack> { return this.d.submissions.pack(agent, req); }
  /** The pack a download link (`Pack.download`) was minted for, as a zip, once; undefined otherwise. */
  packDownload(token: string): Promise<Uint8Array | undefined> { return this.d.submissions.packDownload(token); }
  checkFiles(agent: Agent, req: { files?: unknown; capabilityId?: unknown; screenshots?: unknown }): Promise<ClientCheck> { return this.d.submissions.check(agent, req); }
  submitFiles(agent: Agent, req: { files?: unknown; capabilityId?: unknown; request?: unknown; baseVersion?: unknown }): Promise<BuildView> { return this.d.submissions.submit(agent, req); }

  // ---------- attachments (platform/attachments.ts) ----------

  addAttachment(owner: Agent, a: { session?: unknown; kind?: unknown; name?: unknown; mediaType?: unknown; data?: unknown }): Promise<AttachmentRef> { return this.d.attachments.addAttachment(owner, a); }
  attachmentBytes(owner: Agent, ref: string): Promise<{ meta: AttachmentRef; bytes: Uint8Array }> { return this.d.attachments.attachmentBytes(owner, ref); }
  attachmentsWithData(owner: Agent, refs: unknown): Promise<AttachmentWithData[]> { return this.d.attachments.attachmentsWithData(owner, refs); }

  // ---------- instructions (platform/instructions.ts) ----------

  instructions(owner: Agent, capabilityId?: string): string[] { return this.d.instructions.instructions(owner, capabilityId); }
  setInstructions(owner: Agent, capabilityId: string | undefined, lines: unknown): string[] { return this.d.instructions.setInstructions(owner, capabilityId, lines); }
  proposeIntakeMemory(owner: Agent, capabilityId: string | undefined, remember: unknown, forget: unknown): { remember: Instruction[]; forget: Instruction[] } { return this.d.instructions.proposeIntakeMemory(owner, capabilityId, remember, forget); }
  applyIntakeMemory(owner: Agent, capabilityId: string | undefined, remember: unknown, forget: unknown): { remember: Instruction[]; forget: Instruction[] } { return this.d.instructions.applyIntakeMemory(owner, capabilityId, remember, forget); }
}
