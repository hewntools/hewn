// SPDX-License-Identifier: AGPL-3.0-or-later
// What the HTTP surface (web client, capability UIs, MCP) needs from its host, beyond the core.
// Node implements these in-process; the workerd host forwards the machine-bound ones
// (intake, connecting local agents, backups) to the supervisor.
import { EFFORT, MODEL_NAME } from "@hewntools/core/build-models.ts";
import type { HostAllowance } from "@hewntools/core/models.ts";
import { type Pass, PASSES } from "@hewntools/core/passes.ts";
import type { ShelfTool } from "@hewntools/core/bundle.ts";
import type { IntakeReply, IntakeRequest } from "./intake-types.ts";
import { localeOf } from "@hewntools/core/local.ts";

export interface Settings {
  builder: string;
  maxBuildAttempts: number;
  sandbox: boolean;
  intake: string;
  backupDir?: string;
  /** The owner finished (or skipped) the first run. */
  firstRunDone?: boolean;
  /** Days to keep capability call logs; 0 = forever. */
  logRetentionDays: number;
  /** The owner's time zone (IANA), the default for new schedules. Unset: the machine's. */
  timeZone?: string;
  /** The owner's language (BCP 47), for dates in what tools write (ctx.locale, ABI 2.9). Unset: the machine's. */
  locale?: string;
  /** Hewn's jobs the owner has picked an agent for ("builder", "intake"); first run asks until both are. */
  jobsChosen?: string[];
  /**
   * The model and effort for each job, remembered per agent, so switching back restores them:
   * `jobModels.builder.claude = { model: "fable", effort: "high" }`. Unset: the agent's default.
   */
  jobModels?: { builder?: Record<string, JobModel>; intake?: Record<string, JobModel> };
  /** Model names agents may ask a build to use, per builder agent. Unset: DEFAULT_AGENT_MODELS (the web client shows what the server resolves). */
  agentModels?: Record<string, string[]>;
  /** The passes a new tool's build runs once its candidate validates ("critique", "craft"); [] for none. */
  buildPasses: Pass[];
  /**
   * How big each app's data may grow, in MB (each of its states: its data, and the copies Hewn makes to test a build or
   * before an upgrade). `toolDataLimitMB` before 0.5.0, still read (old-names.ts): REMOVED IN 0.6.0.
   */
  appDataLimitMB: number;
  /** One app's own limit instead, in MB, by app id: `{ "plant-log": 500 }`. `toolDataLimitsMB` before 0.5.0. */
  appDataLimitsMB?: Record<string, number>;
  /**
   * When the reader reads code: "always" (the default), an agent's submission and a tool installed from a file or
   * a link, each by itself; "asked", only when the owner asks (*Check it yourself*). Each read is a model call.
   */
  codeReading?: "always" | "asked";
  /**
   * The choice an agent's approval sheet starts from for its new tools and changes, once a style in Get started set it
   * through Hewn's Allow (#506): "wait" (Checking required) or "live" (Auto Mode). Unset: the sheet doesn't ask, and a new
   * agent starts as Checking required. Nothing is set for an agent until the owner approves it.
   */
  agentApprovalMode?: "wait" | "live";
  /**
   * Whether Hewn checks for a newer release (at most twice a day: npm or a checkout's remote for the versions, the
   * changelog on GitHub once one is out). Unset: on. Off: neither request is made; About can't say an update is out.
   */
  releaseCheck?: boolean;
  /**
   * Whether Hewn sends its usage counts to hewn.tools once a day (docs/what-hewn-sends.md): numbers only, never a name
   * or a text. Unset: not answered, so nothing is sent, as with false. A hosted Hewn never sends and can't be set.
   */
  usageCounts?: boolean;
  /**
   * How long an open Home nobody touches (no pointer, key, touch or scroll in its tab) keeps asking for changes, in
   * minutes; then it stops all its own requests until its toast (Tap or Click to refresh) is pressed. Unset or 0: no limit. Hosted: always
   * HOSTED_HOME_IDLE_MINUTES, and a change is refused (the host manages it).
   */
  homeIdleMinutes?: HomeIdleMinutes;
  /**
   * Which login Hewn starts Claude Code with for a build on this machine, yours or an agent's: its sign-in on this
   * Hewn, or your Anthropic API key from Models ("key"; the sign-in while there's none). Unset: "sign-in".
   */
  claudeRunsOn?: RunsOn;
}

/** The times Settings offers for an untouched Home (0: no limit). */
export const HOME_IDLE_MINUTES = [0, 10, 30, 60] as const;
export type HomeIdleMinutes = (typeof HOME_IDLE_MINUTES)[number];
/** A hosted Hewn's: Hewn's own quiet time before it says it's idle, so an open Home doesn't keep a cell awake. */
export const HOSTED_HOME_IDLE_MINUTES = 10;

/** Which login a build on this machine starts Claude Code with (Settings › AI: Runs on). */
export const RUNS_ON = ["sign-in", "key"] as const;
export type RunsOn = (typeof RUNS_ON)[number];

/** Each tool's data limit unless the owner changes it, in MB. */
export const TOOL_DATA_LIMIT_MB = 100;
/** The most a tool's data limit may be, in MB (about a terabyte). */
const MAX_TOOL_DATA_MB = 1_000_000;

/** The limit for one app's data, in MB: its own if it has one, else everyone's. */
export const appDataLimitMB = (s: Pick<Settings, "appDataLimitMB" | "appDataLimitsMB">, capabilityId: string): number => s.appDataLimitsMB?.[capabilityId] ?? s.appDataLimitMB ?? TOOL_DATA_LIMIT_MB;


/** What one job runs on with one agent: a model name the agent's CLI takes, and an effort. */
export interface JobModel {
  model?: string;
  effort?: string;
}

/** Hewn's two jobs; the owner sees one ("Builds tools"): one agent, the builder, does both. */
export const JOBS = ["builder", "intake"] as const;
export type Job = (typeof JOBS)[number];

/** The agents that can do Hewn's jobs: the CLIs on this machine, and the host's builder when it offers one. */
export const jobAgents = (remote: boolean) => ["claude", "codex", "opencode", ...(remote ? ["remote"] : [])];

/** Models agents may ask for until the owner changes it: the default and Claude Code's families (they follow the newest). */
export const DEFAULT_AGENT_MODELS: Record<string, string[]> = { claude: ["default", "fable", "opus", "sonnet", "haiku"], codex: ["default"], opencode: ["default"], remote: ["default"] };

/** The owner's model and effort for `job` on `agent`. */
export const jobModel = (s: Pick<Settings, "jobModels">, job: Job, agent: string): JobModel => s.jobModels?.[job]?.[agent] ?? {};

/**
 * Who runs the intake, and on what: the builder's agent (one agent builds tools, so an older split
 * setting can't send the intake elsewhere), on its intake model, else its model for building.
 */
export const intakeJob = (s: Pick<Settings, "builder" | "jobModels">): { agent: string; run: JobModel } => ({ agent: s.builder, run: s.jobModels?.intake?.[s.builder] ?? jobModel(s, "builder", s.builder) });

/** Model names agents may pass for builds by `agent`. */
export const agentModels = (s: Pick<Settings, "agentModels">, agent: string): string[] => s.agentModels?.[agent] ?? DEFAULT_AGENT_MODELS[agent] ?? ["default"];

/** One option in an agent's model list (Settings › AI, the model menu in the intake's chat box). */
export interface ModelChoice {
  /** What Hewn passes to the CLI: "default" (nothing), an alias ("fable"), or a full name. */
  id: string;
  label: string;
  /** default: the CLI decides; family: the newest of it; pinned: exactly this one. */
  kind: "default" | "family" | "pinned";
  description?: string;
  /** Effort levels it takes; empty when it has none. */
  efforts: string[];
  defaultEffort?: string;
  /** A pinned model's successor, when its CLI names one (Codex's catalog). */
  upgrade?: string;
  /** It wouldn't run lately (within the hour): when, and the CLI's reason. A list can't tell that on its own. */
  failed?: { at: string; reason: string };
}

/** An agent's model list, read from its CLI (or the host's builder). `other`: full names beyond the list are accepted. */
export interface ModelCatalog {
  agent: string;
  models: ModelChoice[];
  other?: boolean;
  /** An example of a full name for "Other…" (Claude Code: "claude-fable-5-1"; OpenCode: "provider/model"). */
  otherHint?: string;
  /** The host's builder: what each tier runs on for tools' model calls (labels, e.g. "Haiku 5.5"). */
  tiers?: Partial<Record<"light" | "standard" | "strong" | "max", string>>;
}

export interface HarnessStatus {
  agentId: string;
  label: string;
  found: boolean;
  connected: boolean;
  /** A desktop app that shares another harness's MCP settings (Codex Desktop → codex): connecting that connects both. */
  via?: string;
  /** A desktop app whose connectors are cloud-side (Claude Desktop): it connects through the tunnel, like claude.ai. */
  cloud?: boolean;
}

export interface TunnelStatus {
  /** cloudflared quick/named tunnel, or Tailscale Funnel; null when not configured. */
  kind: "quick" | "cloudflared" | "tailscale" | null;
  state: "off" | "starting" | "up" | "failed";
  /** e.g. https://hewn.example.com (MCP is at <url>/mcp). */
  url: string | null;
  error?: string;
}

/** Hosted mode (HEWN_HOSTED): `signInUrl` is where the host signs the owner in (HEWN_HOST_SIGNIN_URL). */
export interface Hosted {
  signInUrl?: string;
}

export interface SurfaceHost {
  /** Port the browser uses (the web client is http://hewn.localhost:<port>). */
  port: number;
  log(line: string): void;
  /** Static files: web client (`web/<path>`), the design system (`platform-ui/<name>`), and Hewn's docs (`docs/<page>.md`, `spec/<page>.md`). */
  asset(path: string): Promise<Uint8Array | undefined>;
  settings: {
    read(): Promise<Settings>;
    write(change: Record<string, unknown>): Promise<Settings>;
  };
  /** Turns rough owner intent into a create/modify draft. Absent: intake unavailable. */
  intake?: (req: IntakeRequest, onProgress?: (p: unknown) => void, signal?: AbortSignal) => Promise<IntakeReply>;
  /** The owner's intake conversations, kept for their own reference. */
  intakeLog?(entry: unknown): Promise<void>;
  /** Connecting local agent harnesses (Claude Code, Codex …). Absent: CLI only. */
  setup?: {
    list(): Promise<HarnessStatus[]>;
    /** Register Hewn with the harness and start its OAuth login; `event` streams plan/step/login/done. */
    connect(agentId: string, mcpUrl: string, event: (name: string, data: unknown) => void): Promise<void>;
  };
  /** Builder / intake CLIs on this machine: installed, signed in (first run, Settings). */
  tools?: () => Promise<{ name: string; label: string; found: boolean; loggedIn?: boolean; fix?: string; command?: string; remote?: boolean; fetchable?: true; fetching?: true; fetchFailed?: string; signInWaits?: true; image?: true }[]>;
  /** Hewn's Docker image: download a builder the owner picked into the builders' volume (it answers at once; `tools` says how it goes). */
  fetchBuilder?: (name: string) => Promise<unknown>;
  /** The command that signs Claude Code in for this Hewn, as Hewn makes it (none hosted): the only command the web takes out of an error's words. */
  signInCommand?: () => Promise<string | undefined>;
  /** The models an agent offers (its CLI's list, or the host's builder's). Absent: only Default. */
  /** `fresh`: read the agent's CLI now instead of the kept list (the sheet in Settings › AI). */
  modelCatalog?: (agent: string, fresh?: boolean) => Promise<ModelCatalog>;
  /** Hosted: the owner's allowance as the host's builder states it (kept 10 minutes; `fresh` asks now). Null: none. */
  allowance?: (fresh?: boolean) => Promise<HostAllowance | null>;
  /** The version of Hewn this runs, alone: no update check, no backup listing (the Inbox's notice after an upgrade). */
  version?: () => Promise<string>;
  /** Backup and version status (Settings). */
  status?: () => Promise<{ machine?: string; docker?: boolean; background?: boolean; mac?: boolean; secretsKey?: "keychain" | "libsecret" | "file" | "given"; usualService?: boolean; version: string; dataFormat: number; lastBackup: string | null; backupDir: string; latest?: string | null; newerLine?: string | null; notes?: { version: string; date?: string; items: (string | { text: string; sub: string[] })[] }[] }>;
  /**
   * Hosted (HEWN_HOSTED): a host runs this Hewn for its owner, who has no terminal. The web client
   * and signed-out pages send the owner to the host instead of to a command; `signInUrl` is where
   * the host signs the owner in (HEWN_HOST_SIGNIN_URL). Absent: self-hosted.
   */
  hosted?: Hosted;
  /** How Hewn fetches a tool's file from a link (install from a link). Absent: fetch. */
  fetch?: typeof fetch;
  /** The public address agents in the cloud use (hewn tunnel). Absent: no tunnel support here. */
  tunnel?: () => Promise<TunnelStatus>;
  /** Official Tools, as this release ships them. Absent: an empty shelf. */
  shelf?: {
    tools(): Promise<{ tools: ShelfTool[] }>;
    image(id: string, name: string): Promise<Uint8Array | undefined>;
  };
  backups?: {
    location(): Promise<string>;
    list(): Promise<unknown[]>;
    now(): Promise<{ file: string; bytes: number }>;
    /** Whether the backup folder is on the same disk as the data (null: can't tell). */
    sameDisk?(): Promise<boolean | null>;
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Every setting's problems, for both settings stores (the workerd host's and platform.json).
 * `remote`: the host offers its own builder ("remote").
 */
export function settingsProblems(next: Record<string, unknown>, opts: { remote?: boolean; changed?: string[] } = {}): string[] {
  const agents = jobAgents(!!opts.remote);
  const bad: string[] = [];
  // Only what changes: a saved "remote" stays valid if the host stops offering it (it fails at build time instead).
  const checks = (k: string) => !opts.changed || opts.changed.includes(k);
  if (checks("builder") && !agents.includes(next.builder as string)) bad.push(`builder must be ${agents.join(", ")}`);
  if (checks("intake") && !agents.includes(next.intake as string)) bad.push(`intake must be ${agents.join(", ")}`);
  const n = next.maxBuildAttempts as number;
  if (!Number.isInteger(n) || n < 1 || n > 5) bad.push("maxBuildAttempts must be 1–5");
  if (typeof next.sandbox !== "boolean") bad.push("sandbox must be true or false");
  if (next.buildPasses !== undefined && (!Array.isArray(next.buildPasses) || next.buildPasses.some((p) => !(PASSES as readonly unknown[]).includes(p)))) bad.push(`buildPasses must be a list of ${PASSES.map((p) => `"${p}"`).join(" and ")}, or [] for none`);
  if (next.claudeRunsOn !== undefined && !(RUNS_ON as readonly unknown[]).includes(next.claudeRunsOn)) bad.push(`claudeRunsOn must be ${RUNS_ON.map((r) => `"${r}"`).join(" or ")}`);
  if (next.firstRunDone !== undefined && typeof next.firstRunDone !== "boolean") bad.push("firstRunDone must be true or false");
  if (next.codeReading !== undefined && next.codeReading !== "always" && next.codeReading !== "asked") bad.push('codeReading must be "always" or "asked"');
  if (next.agentApprovalMode !== undefined && next.agentApprovalMode !== "wait" && next.agentApprovalMode !== "live") bad.push('agentApprovalMode must be "wait" or "live"');
  if (next.releaseCheck !== undefined && typeof next.releaseCheck !== "boolean") bad.push("releaseCheck must be true or false");
  if (next.usageCounts !== undefined && typeof next.usageCounts !== "boolean") bad.push("usageCounts must be true or false");
  if (next.homeIdleMinutes !== undefined && !(HOME_IDLE_MINUTES as readonly unknown[]).includes(next.homeIdleMinutes)) bad.push(`homeIdleMinutes must be ${HOME_IDLE_MINUTES.join(", ")} (0: no limit)`);
  const days = next.logRetentionDays as number;
  if (!Number.isInteger(days) || days < 0 || days > 3650) bad.push("logRetentionDays must be 0 (forever) to 3650");
  const dataMB = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_TOOL_DATA_MB;
  if (next.appDataLimitMB !== undefined && !dataMB(next.appDataLimitMB)) bad.push(`appDataLimitMB must be a whole number of MB from 1 to ${MAX_TOOL_DATA_MB}`);
  if (next.appDataLimitsMB !== undefined && !(isObj(next.appDataLimitsMB) && Object.entries(next.appDataLimitsMB).every(([id, n]) => /^[a-z0-9][a-z0-9-]*$/.test(id) && dataMB(n))))
    bad.push(`appDataLimitsMB must look like { "plant-log": 500 }: an app's id and a whole number of MB from 1 to ${MAX_TOOL_DATA_MB}`);
  bad.push(...ownerPrefProblems(next), ...modelPrefProblems(next));
  return bad;
}

/** Problems with the owner's model choices (jobModels, agentModels). */
export function modelPrefProblems(s: { jobModels?: unknown; agentModels?: unknown }): string[] {
  const bad: string[] = [];
  if (s.jobModels !== undefined) {
    const ok =
      isObj(s.jobModels) &&
      Object.entries(s.jobModels).every(
        ([job, perAgent]) =>
          (JOBS as readonly string[]).includes(job) &&
          isObj(perAgent) &&
          Object.values(perAgent).every((m) => isObj(m) && Object.keys(m).every((k) => k === "model" || k === "effort") && (m.model === undefined || (typeof m.model === "string" && MODEL_NAME.test(m.model))) && (m.effort === undefined || (typeof m.effort === "string" && EFFORT.test(m.effort)))),
      );
    if (!ok) bad.push('jobModels must look like { "builder": { "claude": { "model": "fable", "effort": "high" } } }');
  }
  if (s.agentModels !== undefined) {
    const ok = isObj(s.agentModels) && Object.values(s.agentModels).every((list) => Array.isArray(list) && list.length <= 50 && list.every((m) => typeof m === "string" && MODEL_NAME.test(m)));
    if (!ok) bad.push('agentModels must look like { "claude": ["default", "fable"] }');
  }
  return bad;
}

/** Problems with the owner's time zone, language and chosen jobs, for both settings stores. */
export function ownerPrefProblems(s: { timeZone?: unknown; locale?: unknown; jobsChosen?: unknown }): string[] {
  const bad: string[] = [];
  if (s.timeZone !== undefined) {
    try {
      if (typeof s.timeZone !== "string" || !s.timeZone) throw new Error();
      new Intl.DateTimeFormat("en-US", { timeZone: s.timeZone });
    } catch {
      bad.push("timeZone must be an IANA time zone, like Europe/Stockholm");
    }
  }
  if (s.locale !== undefined && (typeof s.locale !== "string" || localeOf(s.locale) !== s.locale)) bad.push("locale must be a language tag in its canonical form, like en-GB");
  if (s.jobsChosen !== undefined && (!Array.isArray(s.jobsChosen) || !s.jobsChosen.every((j) => j === "builder" || j === "intake"))) bad.push('jobsChosen must list "builder" and/or "intake"');
  return bad;
}
