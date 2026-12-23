// SPDX-License-Identifier: AGPL-3.0-or-later
// The intake role's request/reply shapes (shared by the surface on every host; the CLI
// implementation lives in src/intake.ts).
import type { BundleSummary } from "@hewntools/core/bundle.ts";
import type { CapabilityManifest } from "@hewntools/core/manifest.ts";
import type { SummaryInput } from "@hewntools/core/platform.ts";
import type { RecentEntry } from "@hewntools/core/registry.ts";

/**
 * An image or text file the owner attached with a message: a ref into the owner's attachments
 * (the web client uploads each as it's added); the platform adds `data` (base64) for the intake.
 */
export interface IntakeAttachment {
  ref: string;
  kind: "image" | "file";
  name: string;
  mediaType: string;
  bytes?: number;
  width?: number;
  height?: number;
  data?: string;
}

export interface IntakeMessage {
  role: "user" | "intake";
  content: string;
  attachments?: IntakeAttachment[];
  /** The intake's structured reply, which the web client keeps with the build; the intake reads only `content`. */
  reply?: unknown;
}

export interface IntakeRequest {
  /**
   * "modify" also covers widgets: the reply may propose widgets-only builds instead of a draft.
   * "summarize": read a tool someone shared (`bundle`) and say what it does with the owner's data,
   * before it's installed; no conversation, no docs and no web, the reply is kind "summary".
   */
  mode: "create" | "modify" | "summarize";
  capabilityId?: string;
  /** Modifying with one of its widgets in mind (its name): opened from that widget's Change…. */
  widget?: string;
  /** Modifying as a Polish (opened from the tool's Polish…): the reply is a Polish to build, its note in the owner's terms. */
  polish?: boolean;
  messages: IntakeMessage[];
  /**
   * From the web client: a turn of the tool's thread (#482). `turn` is the owner's new message; the platform puts it
   * in the thread and fills `messages` in from the conversation going on there.
   */
  thread?: boolean;
  turn?: { content: string; attachments?: unknown };
  /** Filled in by the platform: the owner's capabilities, and the current manifest when modifying. */
  catalog?: { id: string; name: string; purpose: string; operations: string[]; kind?: "connection" }[];
  /** Filled in by the platform: Official Tools the owner hasn't installed, offered instead of drafting them again. */
  official?: { id: string; name: string; purpose: string; operations: string[]; kind?: "connection" }[];
  current?: CapabilityManifest;
  /** Filled in by the platform when modifying: the requests of its changes not live yet (queued or building), oldest first. */
  coming?: string[];
  /** One id per conversation, so a host that runs the intake can keep one session for all its turns. */
  session?: string;
  /**
   * Continue from an earlier build's conversation ("Continue from here" on a version): the client
   * names the build; the platform fills in the version it made and its turns.
   */
  earlier?: { buildId: string; version?: number; messages?: IntakeMessage[]; asked?: { by: string; text: string } };
  /**
   * A turn of a tool's thread: what came before the conversation going on, filled in by the platform. The same entries
   * a build gets in THREAD.md, with the same cut (its last 20), oldest first.
   */
  threadBefore?: RecentEntry[];
  /** The owner's standing rules for building (the platform fills these in): for every tool, and for this one when modifying. */
  instructions?: { global: string[]; tool?: string[] };
  /** Summarizing: the tool's manifest and its text files (each line numbered), cut to a size; `cut` names what was left out or shortened. */
  bundle?: SummaryInput;
}

/** A standing rule the intake remembers (or drops) for the owner: for every tool, or for this one. */
export interface IntakeInstruction {
  scope: "global" | "tool";
  text: string;
}

/**
 * What a reply asks to remember or drop, and, filled in by the platform, what it proposes of that: each with an id
 * the owner keeps it by (nothing is saved until they do).
 */
export interface IntakeMemory {
  /**
   * Official Tools that cover the request, by id (from `official` in the request): the owner installs one from its
   * page in Official Tools, and the client draws each as its name with its glyph, linked there. Hewn keeps only ids
   * of tools that ship with it.
   */
  official?: string[];
  remember?: IntakeInstruction[];
  forget?: IntakeInstruction[];
  proposed?: { remember: (IntakeInstruction & { id: string })[]; forget: (IntakeInstruction & { id: string })[] };
}

/**
 * The draft at a glance, for the owner's spec card ("Will build"): presentation only. The builder
 * works from `requirements` / `request`; the platform enforces what the built manifest declares.
 */
export interface DraftSpec {
  operations: { name: string; sideEffect: "read" | "write" | "destructive" }[];
  /** Titles of the widgets it adds or changes. */
  widgets?: string[];
  /** The model tier it asks Hewn to run (requires.model), if any. */
  model?: "light" | "standard" | "strong" | "max";
  /** Capability ids it will call. */
  uses: string[];
  hosts: string[];
  secrets: string[];
}

/**
 * A connection to build or change first: the draft's capability calls it (only connections hold
 * credentials). The client builds it, then the draft with `after` set to that build.
 */
export type ConnectionStep = { mode: "create"; name: string; purpose: string; requirements: string } | { mode: "modify"; capabilityId: string; request: string };

/**
 * A widget the existing capability can already make: what it shows, in which sizes (a widgets
 * build makes the ones the owner keeps). Widgets that need the capability changed come as a
 * modify draft instead.
 */
export interface WidgetProposal {
  title: string;
  /** One sentence in the owner's words: what it shows and why it's worth a glance. */
  shows: string;
  /** Only for a plain card the owner asked for: its template. Without it, the tool draws the widget in its own look. */
  template?: "stat" | "list" | "chart" | "progress" | "text";
  /** "strip" only for a widget the tool draws. */
  sizes: ("strip" | "small" | "medium" | "large")[];
  /** The existing widget (name) this one replaces, when it changes a widget rather than adding one. */
  replaces?: string;
}

/**
 * An operation to run on a timetable, suggested by the intake: the owner approves it on the card
 * (with a build, it's set up once the build promotes).
 */
export interface ScheduleSuggestion {
  /** Operation name (no version). */
  operation: string;
  /** "hourly", "daily 07:00", "weekly mon 07:00" or cron. */
  cadence: string;
  /** A few words for the owner: why it runs on its own. */
  why: string;
}

/** A new capability, ready to build: a create draft, or one of several ideas the owner ticks. */
export interface CreateDraft {
  name: string;
  purpose: string;
  requirements: string;
  spec?: DraftSpec;
  connection?: ConnectionStep;
  schedules?: ScheduleSuggestion[];
}

/** The most ideas one reply offers (each one ticked is a build, so this also bounds a batch). */
export const MAX_IDEAS = 5;

/** `message`: what the intake wants to say first (findings, assumptions, caveats); may be empty. */
export type IntakeReply = (
  | { kind: "questions"; message: string; questions: string[] }
  /** A question about Hewn itself, answered (from its docs): nothing to build. */
  | { kind: "answer"; message: string }
  | { kind: "widgets"; message: string; proposals: WidgetProposal[] }
  /** Modifying as a Polish: the passes on the tool as it is, with a note for the builder (what to focus on; "" for none). */
  | { kind: "polish"; message: string; polish: { note: string } }
  /** Creating: several separate new capabilities, each a full draft; the owner ticks which to build (in parallel). */
  | { kind: "ideas"; message: string; ideas: CreateDraft[] }
  /** Modifying: a separate new tool the change needs, which only New tool builds (the owner starts it there, with this draft in the box). */
  | { kind: "new_tool"; message: string; draft: CreateDraft }
  /** Modifying: nothing to build, only existing operations to run on a timetable. */
  | { kind: "schedules"; message: string; schedules: ScheduleSuggestion[] }
  | { kind: "draft"; message: string; draft: CreateDraft }
  | { kind: "draft"; message: string; draft: { request: string; spec?: DraftSpec; connection?: ConnectionStep; schedules?: ScheduleSuggestion[] } }
  /** Summarizing: what the tool does, what it keeps, where data goes, and what the owner should know. */
  | ({ kind: "summary" } & Required<BundleSummary>)
) &
  IntakeMemory;

/** What the intake has said so far while it is still answering (streamed to the owner). */
export interface IntakeProgress {
  message?: string;
  questions?: string[];
  /** What it is doing right now, e.g. "Looking up goodreads.com". */
  activity?: string;
  /** What the host charged for this turn (its intake), in its own unit: recorded, not shown in the chat. */
  charge?: { amount: number; unit: string };
}
/** `signal`: the owner stopped it (the CLI is stopped too). */
export type Intake = (req: IntakeRequest, onProgress?: (p: IntakeProgress) => void, signal?: AbortSignal) => Promise<IntakeReply>;
