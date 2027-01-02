// SPDX-License-Identifier: AGPL-3.0-or-later
import type { BundleSummary } from "./bundle.ts";
import { normaliseManifest } from "./manifest-names.ts";
import { type CapabilityManifest, type ModelRequirement, type ToolSource } from "./manifest.ts";
import type { CheckWarning, Sql } from "./ports.ts";

/** platform_kv: when this store was made, set once by a store made from scratch (none on stores made before it was). */
export const STORE_CREATED = "store:created";
/** platform_kv: the version of Hewn that made this store, set with STORE_CREATED when the version is known (none on stores made before it was). */
export const STORE_MADE_BY = "store:made-by";


export interface CapabilityRow {
  id: string;
  name: string;
  purpose: string;
  activeVersion: number | null;
  /** Owner overrides: presentation only, never identity. */
  displayName: string | null;
  /** "glyph" = an owner-set 5×5 glyph; otherwise an uploaded image's MIME type. */
  iconType: string | null;
  /** Owner's tile hue (overrides the manifest's). */
  hue: number | null;
  /** Owner's tile saturation in percent (overrides the manifest's). */
  saturation: number | null;
  /** Owner's position on Home (null: after the ordered ones, by name). */
  homeOrder: number | null;
  /** Where it came from, when it was installed from outside (the record the manifest's `source` is stamped from). */
  source: ToolSource | null;
  archivedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface VersionRow {
  capabilityId: string;
  version: number;
  manifest: CapabilityManifest;
  contentHash: string;
  buildId: string;
  createdAt: string;
  /**
   * It went live with the owner's OK (#869): the owner's own install, update or change, or a version the owner approved
   * on review. Still kept as a version goes live, but nothing reads it for a call: the page of an app always counts as
   * the owner (#845).
   */
  ownerOk: boolean;
}

/** "widgets": a follow-up build that adds or changes widgets only (the core stays as it is). */
export type BuildKind = "create" | "modify" | "widgets";
export type GrantKind = "secret" | "host" | "capability" | "model";
export type GrantAction = "approve" | "revoke" | "decline" | "request";
/** "waiting": a dependent build that starts once the build it depends on promotes. */
export type BuildStatus = "waiting" | "open" | "building" | "validating" | "review" | "failed" | "promoted" | "cancelled";

/**
 * An agent's change that passed validation and waits for the owner before it goes live: what it
 * would add, and the candidate (stored by content hash) that approving promotes.
 */
export interface BuildReview {
  contentHash: string;
  /** The capability is a connection (it holds the owner's credentials). */
  connection: boolean;
  /** Operations (or operation versions) the active version doesn't have. */
  newOperations: {
    key: string;
    description: string;
    sideEffect: string;
    /** It acts in the owner's name outside Hewn (ABI 2.9): it waits for the owner unless they start it. */
    hitl?: true;
    /** Its input fields (none: it takes no input). */
    inputs?: string[];
    /** What it returned in its first passing test case, as JSON (shortened). */
    example?: string;
  }[];
  /** Everything else that differs from the active version (absent on reviews from before 2026-10-17). */
  changes?: {
    /** Files under ui/ differ. */
    ui: boolean;
    /** New migrations (the data's shape changes). */
    migrations: string[];
    /** Authority it asks for that the active version doesn't. */
    newGrants: string[];
    /** Existing operations whose contract (description, input or output) differs, compatibly. */
    changedOperations: string[];
    /** Operations it no longer has (deprecated ones nothing uses). */
    removedOperations: string[];
  };
  /** Held because the agent is on Checking required (its approval mode): its new tools and changes wait for the owner's approval, whatever they add. */
  approval?: "wait";
  /** Held in Auto Mode because it asks for what the live version doesn't (a new tool: all it asks for): grants (a host, a key, another tool's operations, a model) and settings (new, or a setting's or key's words changed). */
  asks?: { grants: string[]; settings: string[] };
  /** Held in Auto Mode because the tool's live version moved while this was built on it (a rollback, another change). */
  moved?: true;
  /**
   * Held in Auto Mode because the tool acts in the owner's name (#845): "has" when it has a hitl operation (live, or in
   * this change), "uses" when it may call another tool's (it asks for that, or holds a grant to it). Its page counts as
   * the owner, so its code is the owner's, Official, or reviewed by the owner.
   */
  hitl?: "has" | "uses";
  /** Held in Auto Mode because the tool is a connection, live or with this change (a new one too): an agent's change to one always waits for the owner. */
  connectionHeld?: true;
  /**
   * The operations this change takes HITL off (their names): one the live version marks hitl that the new version has
   * without the mark. The owner's card names each one, and Approve works as on any review.
   */
  hitlRemoved?: string[];
  /**
   * Held for the owner's review of all of the tool (listed as a new tool's), whoever asked: this change makes it act in
   * the owner's name for the first time ("has": a hitl operation, "uses": another tool's), and an agent's version of it
   * went live without review (#845, the owner's pick B).
   */
  whole?: "has" | "uses";
  /**
   * `hitl` when it comes only from a tool the agent can't see: the owner's card has it, the agent's reason not. (`whole`
   * is never such: it's by what the agent can see alone, as it changes what the agent sees of its build.)
   */
  unseen?: "hitl"[];
  /**
   * What the owner's one Allow gives and takes (absent on reviews from before 0.4.14: Allow grants nothing then):
   * exactly these grants (named on the card), and the values the version declares (its settings, with suggested
   * values, and keys), which Allow takes on the same card for any not set yet. A connection that signs in gets its keys
   * by signing in (`signIn`), after. `model`: what it asks for, for whether a model can run it.
   */
  allow?: {
    grants: string[];
    /** Among `grants`: another tool's operations it works with but doesn't need (optional, ABI 2.9). A no to one holds nothing back. */
    optional?: string[];
    settings: { name: string; description: string; suggested?: string }[];
    keys: { name: string; description: string }[];
    signIn?: true;
    model?: ModelRequirement;
    /** Every secret the version declares (without a `label`) when it has two or more, in their order, for the card to name each in words, as Allowed to does, even when only one is asked for. */
    secretNames?: string[];
    /** In a view: why a model it asks for can't run yet. */
    modelProblem?: string;
    /** In a view: for a host a setting names (`host:config:NAME`) whose value is set already, the host it gives (else the card's field says). */
    hosts?: Record<string, string>;
    /** In a view: what each named operation of another tool does (`capability:` grants): read, write or destructive. */
    ops?: Record<string, string>;
    /** In a view: the hosts it would reach (declared, or given by a setting already set) on this machine or the owner's own network. */
    ownNetwork?: string[];
    /** In a view: among `grants`, what can't be allowed yet, since the thing it names isn't there (Grants.notThereYet). Allow leaves it waiting. */
    waiting?: string[];
    /** In a view: the apps `waiting` names, as readiness's `notInstalled` names them (the web adds the name, and whether it's a connection). */
    notInstalled?: { id: string; name: string | null; connection?: true; official?: boolean; icon?: { hue: number | null; saturation: number | null; glyph: [number, number][] | null } }[];
  };
  /** What its checks found that didn't fail it (absent: none). The build's log has them too. */
  warnings?: CheckWarning[];
  /** Whether the candidate has sample data (Try it starts with it; without, empty). Absent on reviews from before 0.4.13. */
  sample?: boolean;
  /** The candidate's screen as validation rendered it (`desktop-light`, `desktop-dark`, `mobile-light`, `mobile-dark`): blobs `screenshots/<build>/<name>.png`. */
  shots?: string[];
}

/** What a build ran on (Settings › AI, or what was asked for), for the build page and Activity. */
export interface BuildModel {
  /** As asked or set: an alias ("fable"), a full name, or unset for the builder's default. */
  model?: string;
  effort?: string;
  /** What the builder reported running on (a full name). */
  ran?: string;
  /** What a Claude Code build ran on with Runs on set to the key: the owner's Anthropic key, or its sign-in (no key set). Unset: its sign-in, as Runs on said. */
  ranOn?: "key" | "sign-in";
}

/** An image or file the owner attached in the intake's box; the bytes are a blob (`attachments/<ref>`). */
export interface AttachmentRef {
  ref: string;
  kind: "image" | "file";
  name: string;
  mediaType: string;
  bytes: number;
  width?: number;
  height?: number;
}

/** One turn of the owner's conversation with the intake that led to a build. */
export interface BuildTurn {
  role: "user" | "intake";
  content: string;
  /** What the owner attached with this turn (refs into `attachments`). */
  attachments?: AttachmentRef[];
  /** An intake turn's structured reply (a draft, ideas, widgets…), so the web client can show it as the card it was. Opaque to the platform, except that OWNERS_WORDS.md names a draft or idea by its name and purpose (a drafted change by the first line of its request). */
  reply?: unknown;
}

/** The owner's answer to "Got what you asked for?": yes, no (a note may say what's off), or skip. */
export type BuildFeedbackScore = "yes" | "no" | "skip";
export interface BuildFeedback {
  score: BuildFeedbackScore;
  note?: string;
  at: string;
}

/** The owner's instructions for building, as a build runs with them: one rule per line. */
export interface OwnerInstructions {
  everyTool: string[];
  thisTool: string[];
}

/**
 * One entry of a tool's thread (`thread_entries`): a turn of the owner's conversation with the intake, a build, or a
 * line that ends a conversation without a build (schedules set). `aside`: a build asked for another way (an agent, a
 * fix's panel, or a Polish's from before Polish was removed) while a conversation was going on, and the turns that asked for it: they don't end that
 * conversation or join it. `apart`: an intake turn whose words don't go to a build or the chat (`Threads.recent`), as
 * its conversation may have carried an agent's words: one joined from outside the thread, a fix of an agent's work, or
 * one from before threads.
 */
export type ThreadEntry = { seq: number; at: string } & ThreadEntryBody;
export type ThreadEntryBody = ({ kind: "user" | "intake"; turn: BuildTurn; apart?: true } | { kind: "build"; buildId: string } | { kind: "note"; text: string }) & { aside?: true };

/**
 * One entry of the tool's thread as a build was given it (hewn #495): a turn, a change asked for (who asked, what, and
 * how it went by then), or a note.
 */
/**
 * `request`: the words of a change the owner asked for; an agent's change has none here (it names the agent only).
 * `content`: a turn's words; an intake turn from a conversation joined from outside the thread has none.
 */
export type RecentEntry = { at: string } & ({ kind: "user" | "intake"; content?: string } | { kind: "build"; by: string; request?: string; outcome: string } | { kind: "note"; text: string });

/** What led to a build, kept with it for the capability's life (`build_context`). */
export interface BuildContext {
  /** The tool's thread just before the build, its own conversation left out: the last `RECENT_THREAD_ENTRIES` (hewn #495). */
  thread?: RecentEntry[];
  /** The web client's conversation; an agent's build has none (its request is on the build). */
  conversation?: BuildTurn[];
  /** The owner's instructions the build ran with: its rules for every tool, and this tool's (a build of an existing tool only). */
  ownerInstructions?: OwnerInstructions;
  /** Which brief it ran on: the spec's version and a short hash of spec/builder-brief.md, e.g. "2.3.2+a1b2c3d4e5f6". */
  brief?: string;
  /** A client's submission as the owner's reader read it, or why the code wasn't read. The owner's only: never on the build an agent sees. */
  reading?: BuildReading;
}

/** What the reader said of a build's code (`summary`), or why the code wasn't read (`unread`), when, and who read it (`by`). */
export type BuildReading = ({ summary: BundleSummary; cut?: string[] } | { unread: string }) & { at: string; by?: string };

export interface BuildRow {
  id: string;
  capabilityId: string;
  kind: BuildKind;
  request: Record<string, unknown>;
  requestedBy: string;
  /** The platform builder that runs it (null only on builds recorded before every build had one). */
  builder: string | null;
  status: BuildStatus;
  baseVersion: number | null;
  resultVersion: number | null;
  /** The build this one waits for (e.g. the connection it calls). */
  dependsOn: string | null;
  /** Set while the build waits for the owner's review (status "review"). */
  review: BuildReview | null;
  log: string[];
  createdAt: string;
  updatedAt: string;
  /** When the owner discarded it (a failed build put aside: gone from the Inbox, kept in Activity). */
  discardedAt: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS capabilities (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  purpose        TEXT NOT NULL,
  active_version INTEGER,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  display_name   TEXT,
  icon_type      TEXT,
  archived_at    TEXT,
  hue            TEXT,
  home_order     TEXT,
  ui_key         TEXT,
  saturation     INTEGER,
  source         TEXT
);
CREATE TABLE IF NOT EXISTS capability_versions (
  capability_id TEXT NOT NULL REFERENCES capabilities(id),
  version       INTEGER NOT NULL,
  manifest      TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  build_id      TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  owner_ok      INTEGER,
  PRIMARY KEY (capability_id, version)
);
CREATE TABLE IF NOT EXISTS grants (
  capability_id TEXT NOT NULL REFERENCES capabilities(id),
  kind          TEXT NOT NULL,
  name          TEXT NOT NULL,
  approved_by   TEXT NOT NULL,
  approved_at   TEXT NOT NULL,
  PRIMARY KEY (capability_id, kind, name)
);
CREATE TABLE IF NOT EXISTS config_values (
  capability_id TEXT NOT NULL REFERENCES capabilities(id),
  name          TEXT NOT NULL,
  value         TEXT NOT NULL,
  set_by        TEXT NOT NULL,
  set_at        TEXT NOT NULL,
  PRIMARY KEY (capability_id, name)
);
CREATE TABLE IF NOT EXISTS ui_sessions (
  token_hash    TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL REFERENCES capabilities(id),
  kind          TEXT NOT NULL,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ui_sessions_by_expiry ON ui_sessions (expires_at);
CREATE TABLE IF NOT EXISTS web_sessions (
  token_hash   TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  created_at   TEXT,
  last_seen_at TEXT,
  user_agent   TEXT
);
CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  rp_id         TEXT NOT NULL,
  public_key    TEXT NOT NULL,
  sign_count    INTEGER NOT NULL,
  name          TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT
);
CREATE TABLE IF NOT EXISTS access_requests (
  capability_id TEXT NOT NULL,
  requested_by  TEXT NOT NULL,
  note          TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS grant_events (
  capability_id TEXT NOT NULL,
  action        TEXT NOT NULL,
  grant_ref     TEXT NOT NULL,
  actor         TEXT NOT NULL,
  at            TEXT NOT NULL
);
-- Sites a live tool tried and Hewn blocked (Info shows them, with Allow): how often on the last day it tried.
CREATE TABLE IF NOT EXISTS blocked_sites (
  capability_id TEXT NOT NULL,
  host          TEXT NOT NULL,
  day           TEXT NOT NULL,
  count         INTEGER NOT NULL,
  last_at       TEXT NOT NULL,
  ignored       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (capability_id, host)
);
-- The owner said no to a grant a version asks for (Deny): it stays unapproved, and nothing asks again for that version.
CREATE TABLE IF NOT EXISTS grant_declines (
  capability_id TEXT NOT NULL,
  grant_ref     TEXT NOT NULL,
  version       INTEGER NOT NULL,
  declined_by   TEXT NOT NULL,
  declined_at   TEXT NOT NULL,
  PRIMARY KEY (capability_id, grant_ref)
);
CREATE TABLE IF NOT EXISTS lifecycle_events (
  capability_id TEXT NOT NULL,
  action        TEXT NOT NULL,
  detail        TEXT NOT NULL,
  actor         TEXT NOT NULL,
  at            TEXT NOT NULL,
  data          TEXT
);
CREATE TABLE IF NOT EXISTS authority_events (
  at            TEXT NOT NULL,
  actor         TEXT NOT NULL,
  action        TEXT NOT NULL,
  subject       TEXT NOT NULL,
  capability_id TEXT,
  detail        TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS confirmations (
  id            TEXT PRIMARY KEY,
  agent_id      TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  operation     TEXT NOT NULL,
  input_hash    TEXT NOT NULL,
  input         TEXT NOT NULL,
  status        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  decided_at    TEXT,
  code_hash     TEXT,
  route         TEXT,
  root          TEXT,
  result        TEXT
);
CREATE TABLE IF NOT EXISTS capability_logs (
  capability_id TEXT NOT NULL,
  at            TEXT NOT NULL,
  entry         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS capability_logs_by_cap ON capability_logs (capability_id, at);
CREATE TABLE IF NOT EXISTS platform_kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_cache (
  key           TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL,
  view          TEXT,
  at            TEXT,
  error         TEXT,
  error_at      TEXT
);
CREATE TABLE IF NOT EXISTS model_calls (
  id             TEXT PRIMARY KEY,
  capability_id  TEXT NOT NULL,
  model          TEXT NOT NULL,
  month          TEXT NOT NULL,
  at             TEXT NOT NULL,
  status         TEXT NOT NULL,
  reserved_usd   REAL NOT NULL,
  cost_usd       REAL NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  caller         TEXT
);
CREATE INDEX IF NOT EXISTS model_calls_by_month ON model_calls (month, capability_id);
CREATE TABLE IF NOT EXISTS builds (
  id             TEXT PRIMARY KEY,
  capability_id  TEXT NOT NULL REFERENCES capabilities(id),
  kind           TEXT NOT NULL,
  request        TEXT NOT NULL,
  requested_by   TEXT NOT NULL,
  status         TEXT NOT NULL,
  base_version   INTEGER,
  result_version INTEGER,
  log            TEXT NOT NULL DEFAULT '[]',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  builder        TEXT,
  depends_on     TEXT,
  review         TEXT
);
-- What a build runs on: the model and effort asked for (or the owner's setting), and the model it
-- actually ran on.
CREATE TABLE IF NOT EXISTS build_models (
  build_id       TEXT PRIMARY KEY,
  model          TEXT,
  effort         TEXT,
  ran_model      TEXT
);
-- What the owner thought of a promoted build ("Got what you asked for?"): yes, no (with a note on
-- what's off), or skip. Stays in this database: nothing leaves the machine.
CREATE TABLE IF NOT EXISTS build_feedback (
  build_id       TEXT PRIMARY KEY,
  score          TEXT NOT NULL,
  note           TEXT,
  at             TEXT NOT NULL
);
-- What the builder's host charged (all attempts), in its own unit.
CREATE TABLE IF NOT EXISTS build_charges (
  build_id       TEXT PRIMARY KEY,
  amount         REAL NOT NULL,
  unit           TEXT NOT NULL
);
-- What led to a build, kept for the capability's life: the owner's conversation with the intake
-- (the web client's turns), the owner's instructions it ran with (owner_instructions, the lines as
-- JSON; a build from before 0.4.11 has BUILDER.md's section in instructions instead, not read), and
-- which brief it ran on (the spec's version and a short hash of spec/builder-brief.md as this Hewn had it);
-- and a client's submission as the owner's reader read it, or why it wasn't (reading, JSON).
CREATE TABLE IF NOT EXISTS build_context (
  build_id       TEXT PRIMARY KEY,
  conversation   TEXT,
  instructions   TEXT,
  brief          TEXT,
  reading        TEXT,
  thread         TEXT
);
-- Images and files the owner attached in the intake's box: the bytes are blobs (attachments/<ref>);
-- these rows say what they are, which conversation (session) they came with, and which build they
-- ended up with (none until then: those are dropped after a day).
CREATE TABLE IF NOT EXISTS attachments (
  ref            TEXT PRIMARY KEY,
  session        TEXT NOT NULL,
  build_id       TEXT,
  kind           TEXT NOT NULL,
  name           TEXT NOT NULL,
  media_type     TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  width          INTEGER,
  height         INTEGER,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_by_session ON attachments (session);
-- A tool's thread, kept in this Hewn for the tool's life, its newest 1,000 entries (never in a shared file; Delete
-- keeps it for Restore, Delete forever removes it): the owner's turns
-- with the intake ("user", "intake"), each build started from it ("build", its id) and a line that
-- ends a conversation without a build ("note"), in order (seq). body is JSON.
CREATE TABLE IF NOT EXISTS thread_entries (
  capability_id  TEXT NOT NULL,
  seq            INTEGER NOT NULL,
  at             TEXT NOT NULL,
  kind           TEXT NOT NULL,
  body           TEXT NOT NULL,
  PRIMARY KEY (capability_id, seq)
);
-- Everything the host charged, one row per charge (a build attempt, an intake turn, a model call),
-- in its own unit: "Credits used this month" when it runs them.
CREATE TABLE IF NOT EXISTS host_charges (
  at             TEXT NOT NULL,
  month          TEXT NOT NULL,
  kind           TEXT NOT NULL,
  capability_id  TEXT,
  amount         REAL NOT NULL,
  unit           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS host_charges_by_month ON host_charges (month);
-- Share links (/share/<token>): the version each serves, until when, and how often it was fetched
-- (a count, never who). Only the token's hash is kept: the link is shown once, when it's made.
CREATE TABLE IF NOT EXISTS share_links (
  id             TEXT PRIMARY KEY,
  token_hash     TEXT NOT NULL UNIQUE,
  capability_id  TEXT NOT NULL,
  version        INTEGER NOT NULL,
  created_at     TEXT NOT NULL,
  expires_at     TEXT,
  revoked_at     TEXT,
  downloads      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS share_links_by_cap ON share_links (capability_id);
-- Tool code running now (a call, a build's tests): a row while it runs. Rows left when Hewn stopped
-- responding say what was running then. \`state\`: '' for the tool's own data, else the scratch state.
CREATE TABLE IF NOT EXISTS running_code (
  id             TEXT PRIMARY KEY,
  capability_id  TEXT NOT NULL,
  state          TEXT NOT NULL,
  what           TEXT NOT NULL,
  caller         TEXT NOT NULL,
  started_at     TEXT NOT NULL
);
`;

type Row = Record<string, any>;
/** Ids bound in one `IN (…)` at most: Durable Object SQL takes 100 values per statement, with room for the rest. */
const IN_CHUNK = 90;
const now = () => new Date().toISOString();

/**
 * The one rule for what a stored grant to call another app counts for (SQL, on a `grants` row): an Allow counts only for
 * what was there when it was given. It counts while the app it is bound to (`answered_by`, else the id its name names)
 * went live at or before the Allow: that app's first version (written as it goes live) is no newer than `approved_at`.
 * An equal time counts: an install and the Allow given with it can share a millisecond. An Allow given while nothing
 * was live under the id (stored by a Hewn before 0.5.1) counts for no app installed under the id later. Every other kind of
 * grant counts as stored.
 */
const COUNTS = `(kind <> 'capability' OR EXISTS (SELECT 1 FROM capability_versions v WHERE v.capability_id = COALESCE(grants.answered_by, substr(grants.name, 1, instr(grants.name, '/') - 1)) AND v.created_at <= grants.approved_at))`;

/** A share link as the owner sees it in Share…: never its token. `expiresAt` null: until revoked. */
export interface ShareLink {
  id: string;
  capabilityId: string;
  version: number;
  createdAt: string;
  expiresAt: string | null;
  downloads: number;
}
const toShareLink = (r: Row): ShareLink => ({ id: r.id, capabilityId: r.capability_id, version: r.version, createdAt: r.created_at, expiresAt: r.expires_at ?? null, downloads: r.downloads });

export interface Confirmation {
  id: string;
  agentId: string;
  capabilityId: string;
  operation: string;
  inputHash: string;
  input: unknown;
  /** "ran": a late allow ran it, and its result waits for the agent's next call (`result`). */
  status: "pending" | "approved" | "rejected" | "used" | "reported" | "ran" | "done";
  createdAt: string;
  decidedAt: string | null;
  /** The code of the waiting call itself when it was asked for (since 0.5.0; null before). */
  codeHash: string | null;
  /** The apps the call was reached through, " → " between them; "" for one the agent made itself (#845). */
  route: string;
  /** The agent's own call it was reached in, for a late allow to run (a hitl call, since 0.5.0; null for any other). */
  root: ConfirmationRoot | null;
}

/** The agent's call a waiting call was reached in: what a late allow runs, on the code it was asked for. */
export type ConfirmationRoot = { capabilityId: string; operation: string; input: unknown; inputHash: string; code: string };

const confirmationRow = (x: Row): Confirmation => ({
  id: x.id as string,
  agentId: x.agent_id as string,
  capabilityId: x.capability_id as string,
  operation: x.operation as string,
  inputHash: x.input_hash as string,
  input: JSON.parse(x.input as string),
  status: x.status as Confirmation["status"],
  createdAt: x.created_at as string,
  decidedAt: (x.decided_at as string | null) ?? null,
  codeHash: (x.code_hash as string | null) ?? null,
  route: (x.route as string | null) ?? "",
  root: x.root ? (JSON.parse(x.root as string) as ConfirmationRoot) : null,
});

const toCapability = (r: Row): CapabilityRow => ({
  id: r.id,
  name: r.name,
  purpose: r.purpose,
  activeVersion: r.active_version,
  displayName: r.display_name ?? null,
  iconType: r.icon_type ?? null,
  hue: r.hue === null || r.hue === undefined ? null : Number(r.hue),
  saturation: r.saturation === null || r.saturation === undefined ? null : Number(r.saturation),
  homeOrder: r.home_order === null || r.home_order === undefined ? null : Number(r.home_order),
  source: r.source ? JSON.parse(r.source) : null,
  archivedAt: r.archived_at ?? null,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

const toVersion = (r: Row): VersionRow => ({
  capabilityId: r.capability_id,
  version: r.version,
  // A version stored before 0.5.0 says requires.capabilities: read it as requires.apps (manifest-names.ts).
  manifest: normaliseManifest(JSON.parse(r.manifest)),
  contentHash: r.content_hash,
  buildId: r.build_id,
  createdAt: r.created_at,
  ownerOk: r.owner_ok === 1,
});

const toAttachment = (r: Row): AttachmentRef & { session: string; buildId: string | null; createdAt: string } => ({
  ref: r.ref,
  session: r.session,
  buildId: r.build_id ?? null,
  kind: r.kind,
  name: r.name,
  mediaType: r.media_type,
  bytes: r.bytes,
  ...(r.width ? { width: r.width } : {}),
  ...(r.height ? { height: r.height } : {}),
  createdAt: r.created_at,
});

const toBuild = (r: Row): BuildRow => ({
  id: r.id,
  capabilityId: r.capability_id,
  kind: r.kind,
  request: JSON.parse(r.request),
  requestedBy: r.requested_by,
  builder: r.builder ?? null,
  status: r.status,
  baseVersion: r.base_version,
  resultVersion: r.result_version,
  dependsOn: r.depends_on ?? null,
  review: r.review ? JSON.parse(r.review) : null,
  log: JSON.parse(r.log),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  discardedAt: r.discarded_at ?? null,
});

const passkeyRow = (r: Row) => ({
  credentialId: r.credential_id as string,
  rpId: r.rp_id as string,
  publicKey: r.public_key as string,
  signCount: Number(r.sign_count),
  name: r.name as string,
  createdAt: r.created_at as string,
  lastUsedAt: (r.last_used_at as string | null) ?? null,
});

/** Columns added to a table after it first shipped (also in SCHEMA, for new homes): [table, column, type]. */
const ADDED_COLUMNS: [string, string, string][] = [
  ["capabilities", "saturation", "INTEGER"],
  ["capabilities", "source", "TEXT"],
  ["builds", "discarded_at", "TEXT"],
  ["build_context", "owner_instructions", "TEXT"],
  ["build_context", "reading", "TEXT"],
  ["running_code", "code_hash", "TEXT"],
  ["build_models", "ran_on", "TEXT"],
  ["build_context", "thread", "TEXT"],
  ["grants", "answered_by", "TEXT"],
  ["lifecycle_events", "data", "TEXT"],
  // The code a waiting call was asked for, so an allow given after the call stopped waiting runs it only on that code.
  ["confirmations", "code_hash", "TEXT"],
  ["confirmations", "route", "TEXT"],
  ["confirmations", "root", "TEXT"],
  ["confirmations", "result", "TEXT"],
  ["capability_versions", "owner_ok", "INTEGER"],
  // Hosted: what the host charged a model call, in its own unit (Activity says it, as the app's model card does).
  ["model_calls", "charge_amount", "REAL"],
  ["model_calls", "charge_unit", "TEXT"],
];

/** A lifecycle line's `data`: one that won't read is left out, never in the way of the rest of Activity. */
function parseData(raw: string): Record<string, number | string> | undefined {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Platform metadata store. Capability state lives elsewhere (one DB per capability). */
export class Registry {
  db: Sql;
  /**
   * Versions read so far, decoded, by tool: a version never changes once stored (purging its tool forgets them).
   * Every reader shares the one object, so nothing may change it (cfworker's Validator marks the schemas it
   * compiles, which is meant for schemas reused like this).
   */
  private versionRows = new Map<string, Map<number, VersionRow>>();

  /** The store was made here and now (this start made its schema): a new Hewn, not one updated. */
  readonly fresh: boolean;

  /** `version`: this Hewn's, kept on a store made here and now (STORE_MADE_BY). */
  constructor(db: Sql, version?: string) {
    this.db = db;
    // A store made here and now (no schema yet): marked, so what keeps track of Hewn's versions (the Inbox's notice
    // after an upgrade) can tell a new Hewn from one updated from a version before the mark.
    const fresh = !this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'capabilities'").get();
    this.fresh = fresh;
    const hadThreads = !!this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_entries'").get();
    this.db.exec(SCHEMA);
    if (fresh) this.setKv(STORE_CREATED, new Date().toISOString());
    if (fresh && version) this.setKv(STORE_MADE_BY, version);
    // Columns added after their table first shipped: CREATE TABLE IF NOT EXISTS leaves an existing table as it was.
    for (const [table, column, type] of ADDED_COLUMNS) {
      if (!(this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    // Updated from a Hewn before threads: each tool's thread starts with the conversations its builds kept.
    if (!fresh && !hadThreads) this.threadsFromBuilds();
  }

  // ---------- metrics (aggregates only; never inputs, outputs or names of data) ----------

  /**
   * Builds by who built them, for the usage counts, each in exactly one:
   * - `agent`: the files an agent handed in (builder "submitted"), or a row with no builder, which the rest of Hewn
   *   reads as an agent's own too (`builder ?? "agent"`);
   * - `installs`: an install or update from a file, a link or Official Tools ("bundle"), from a folder ("copy:<dir>"),
   *   or from files given as they are ("keep" on a new tool, kind create);
   * - `quick`: a quick change to a tool, made without a builder ("keep" on a modify: an Allow, a model, a widget,
   *   sample data by hand);
   * - `builder`: every other build, one a builder ran ("claude", "codex", "opencode", "remote", a test builder).
   * Those still waiting for another build to start aren't counted; failed ones are. `leaveOut`: a tool whose builds
   * none of them include.
   */
  buildsByWho(leaveOut = ""): { builder: number; agent: number; installs: number; quick: number } {
    const r = this.db
      .prepare(
        `SELECT sum(CASE WHEN who = 'agent' THEN 1 ELSE 0 END) AS agent,
                sum(CASE WHEN who = 'installs' THEN 1 ELSE 0 END) AS installs,
                sum(CASE WHEN who = 'quick' THEN 1 ELSE 0 END) AS quick,
                sum(CASE WHEN who = 'builder' THEN 1 ELSE 0 END) AS builder
         FROM (SELECT CASE
                        WHEN builder IS NULL OR builder = 'submitted' THEN 'agent'
                        WHEN builder = 'bundle' OR substr(builder, 1, 5) = 'copy:' OR (builder = 'keep' AND kind = 'create') THEN 'installs'
                        WHEN builder = 'keep' THEN 'quick'
                        ELSE 'builder'
                      END AS who
               FROM builds WHERE status <> 'waiting' AND capability_id <> ?)`,
      )
      .get(leaveOut) as { builder: number | null; agent: number | null; installs: number | null; quick: number | null };
    return { builder: r.builder ?? 0, agent: r.agent ?? 0, installs: r.installs ?? 0, quick: r.quick ?? 0 };
  }

  /**
   * Counts for the metrics endpoint: tools, builds, calls (from the call logs), model use this month. `leaveOut`: a tool
   * none of the counts of tools, builds or calls include (the usage counts leave Get started out).
   */
  metricsSnapshot(since24h: string, since7d: string, month: string, leaveOut = "") {
    const all = <T>(sql: string, ...args: unknown[]) => this.db.prepare(sql).all(...args) as T[];
    const one = <T>(sql: string, ...args: unknown[]) => this.db.prepare(sql).get(...args) as T;
    const tools = one<{ active: number; archived: number; unversioned: number }>(`
      SELECT sum(CASE WHEN archived_at IS NULL AND active_version IS NOT NULL THEN 1 ELSE 0 END) AS active,
             sum(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived,
             sum(CASE WHEN archived_at IS NULL AND active_version IS NULL THEN 1 ELSE 0 END) AS unversioned
      FROM capabilities WHERE id <> ?`, leaveOut);
    const builds = all<{ status: string; n: number }>("SELECT status, count(*) AS n FROM builds WHERE capability_id <> ? GROUP BY status", leaveOut);
    const buildTime = one<{ n: number; seconds: number | null }>(`
      SELECT count(*) AS n, sum((julianday(updated_at) - julianday(created_at)) * 86400) AS seconds
      FROM builds WHERE status = 'promoted' AND created_at >= ? AND capability_id <> ?`, since7d, leaveOut);
    const calls = (since: string) => all<{ capability_id: string; entry: string }>("SELECT capability_id, entry FROM capability_logs WHERE at >= ? AND capability_id <> ?", since, leaveOut);
    const model = one<{ usd: number | null; input: number | null; output: number | null; calls: number }>(`
      SELECT sum(cost_usd) AS usd, sum(input_tokens) AS input, sum(output_tokens) AS output, count(*) AS calls
      FROM model_calls WHERE month = ?`, month);
    // Failed builds' logs, for the count of those Hewn's checks caught on a copy (`explainFailure(...).caught`): only
    // those whose log has one of its causes (failure.ts), so a scrape doesn't read every failed build's log.
    const failedLogs = all<{ log: string }>(
      "SELECT log FROM builds WHERE status = 'failed' AND (log LIKE '%would lose data on %' OR log LIKE '%the upgrade dry run failed%' OR log LIKE '%declare it destructive%')",
    ).map((r) => JSON.parse(r.log) as string[]);
    return { tools, builds, buildTime, calls24h: calls(since24h), calls7d: calls(since7d), model, failedLogs };
  }

  /** The earliest time this store recorded a tool or a build: a first run's date for a store older than STORE_CREATED. */
  firstRecordedAt(): string | undefined {
    const r = this.db.prepare("SELECT min(at) AS at FROM (SELECT min(created_at) AS at FROM capabilities UNION ALL SELECT min(created_at) AS at FROM builds)").get() as { at: string | null } | undefined;
    return r?.at ?? undefined;
  }

  // ---------- platform settings (JSON values) ----------

  getKv<T>(key: string): T | undefined {
    const r = this.db.prepare("SELECT value FROM platform_kv WHERE key = ?").get(key) as Row | undefined;
    return r ? (JSON.parse(r.value as string) as T) : undefined;
  }

  /** The stored JSON text, for callers that cache by it. */
  getKvRaw(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM platform_kv WHERE key = ?").get(key) as Row | undefined)?.value as string | undefined;
  }

  deleteKv(key: string) {
    this.db.prepare("DELETE FROM platform_kv WHERE key = ?").run(key);
  }

  setKv(key: string, value: unknown) {
    this.db.prepare("INSERT INTO platform_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  // ---------- widget cache: the last view (and the last error) per widget and input ----------

  widgetCache(key: string): { view: unknown; at: string | null; error: string | null; errorAt: string | null } | undefined {
    const r = this.db.prepare("SELECT * FROM widget_cache WHERE key = ?").get(key) as Row | undefined;
    return r ? { view: r.view ? JSON.parse(r.view as string) : null, at: r.at ?? null, error: r.error ?? null, errorAt: r.error_at ?? null } : undefined;
  }

  putWidgetView(key: string, capabilityId: string, view: unknown) {
    this.db
      .prepare("INSERT INTO widget_cache (key, capability_id, view, at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET view = excluded.view, at = excluded.at, error = NULL, error_at = NULL")
      .run(key, capabilityId, JSON.stringify(view), now());
  }

  /** A failed refresh keeps the last view (Home shows it with a "!"). */
  putWidgetError(key: string, capabilityId: string, error: string) {
    this.db
      .prepare("INSERT INTO widget_cache (key, capability_id, error, error_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET error = excluded.error, error_at = excluded.error_at")
      .run(key, capabilityId, error, now());
  }

  dropWidgetCache(capabilityId: string) {
    this.db.prepare("DELETE FROM widget_cache WHERE capability_id = ?").run(capabilityId);
  }

  // ---------- model spend (one row per ctx.model call) ----------

  /**
   * Reserve `usd` for a call if both caps allow it (checked and written in one transaction, so
   * concurrent calls can't overshoot). Returns false when a cap would be exceeded.
   */
  reserveModelSpend(row: { id: string; capabilityId: string; model: string; month: string; usd: number; caller?: string }, caps: { total: number; capability?: number }): { ok: true } | { ok: false; spent: number; cap: number; scope: "all" | "capability" } {
    return this.db.transaction(() => {
      const sum = (where: string, ...p: unknown[]) =>
        Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE cost_usd END), 0) AS s FROM model_calls WHERE month = ? ${where}`).get(row.month, ...p) as Row).s);
      const total = sum("");
      if (total + row.usd > caps.total) return { ok: false as const, spent: total, cap: caps.total, scope: "all" as const };
      if (caps.capability !== undefined) {
        const mine = sum("AND capability_id = ?", row.capabilityId);
        if (mine + row.usd > caps.capability) return { ok: false as const, spent: mine, cap: caps.capability, scope: "capability" as const };
      }
      this.db.prepare("INSERT INTO model_calls (id, capability_id, model, month, at, status, reserved_usd, caller) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)").run(row.id, row.capabilityId, row.model, row.month, now(), row.usd, row.caller ?? null);
      return { ok: true as const };
    });
  }

  settleModelSpend(id: string, r: { costUsd: number; inputTokens: number; outputTokens: number; error?: string; charge?: { amount: number; unit: string } }) {
    this.db
      .prepare("UPDATE model_calls SET status = ?, cost_usd = ?, input_tokens = ?, output_tokens = ?, error = ?, charge_amount = ?, charge_unit = ? WHERE id = ?")
      .run(r.error ? "failed" : "settled", r.costUsd, r.inputTokens, r.outputTokens, r.error ?? null, r.charge?.amount ?? null, r.charge?.unit ?? null, id);
  }

  /** Reservations a crash left open count as spent at their reserved amount until settled; settle them at that amount. */
  settleStaleModelSpend(before: string): number {
    const r = this.db.prepare("UPDATE model_calls SET status = 'failed', cost_usd = reserved_usd, error = 'interrupted' WHERE status = 'reserved' AND at < ?").run(before) as { changes?: number };
    return Number(r?.changes ?? 0);
  }

  /** The latest model calls, newest first (Activity). */
  recentModelCalls(limit: number): { at: string; capabilityId: string; model: string; caller: string; status: string; costUsd: number; inputTokens: number; outputTokens: number; error: string | null; charge: { amount: number; unit: string } | null }[] {
    return this.db
      .prepare("SELECT * FROM model_calls ORDER BY at DESC LIMIT ?")
      .all(limit)
      .map((r) => ({
        at: r.at,
        capabilityId: r.capability_id,
        model: r.model,
        caller: r.caller ?? `capability:${r.capability_id}`,
        status: r.status,
        costUsd: Number(r.status === "reserved" ? r.reserved_usd : r.cost_usd),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        error: r.error ?? null,
        charge: r.charge_unit == null ? null : { amount: Number(r.charge_amount), unit: String(r.charge_unit) },
      }));
  }

  modelSpend(month: string): { capabilityId: string; model: string; calls: number; costUsd: number; inputTokens: number; outputTokens: number }[] {
    return this.db
      .prepare(
        `SELECT capability_id, model, COUNT(*) AS calls, SUM(CASE WHEN status = 'reserved' THEN reserved_usd ELSE cost_usd END) AS cost, SUM(input_tokens) AS tin, SUM(output_tokens) AS tout
         FROM model_calls WHERE month = ? GROUP BY capability_id, model ORDER BY cost DESC`,
      )
      .all(month)
      .map((r) => ({ capabilityId: r.capability_id, model: r.model, calls: Number(r.calls), costUsd: Number(r.cost), inputTokens: Number(r.tin), outputTokens: Number(r.tout) }));
  }

  // ---------- tool code running now ----------

  codeStarted(c: { capabilityId: string; state: string; what: string; caller: string; hash?: string }): string {
    const id = crypto.randomUUID();
    this.db.prepare("INSERT INTO running_code (id, capability_id, state, what, caller, started_at, code_hash) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, c.capabilityId, c.state, c.what, c.caller, now(), c.hash ?? null);
    return id;
  }

  codeEnded(id: string) {
    this.db.prepare("DELETE FROM running_code WHERE id = ?").run(id);
  }

  /** What was running when the previous process ended, oldest first; the rows go. */
  takeRunningCode(): { capabilityId: string; state: string; what: string; caller: string; startedAt: string; hash?: string }[] {
    return this.transaction(() => {
      const rows = this.db.prepare("SELECT * FROM running_code ORDER BY started_at").all().map((r) => ({ capabilityId: r.capability_id as string, state: r.state as string, what: r.what as string, caller: r.caller as string, startedAt: r.started_at as string, ...(r.code_hash ? { hash: r.code_hash as string } : {}) }));
      this.db.prepare("DELETE FROM running_code").run();
      return rows;
    });
  }

  /** Builds left mid-flight by a previous process can never finish. Returns their ids. */
  failInterruptedBuilds(): string[] {
    const ids = this.db
      .prepare("SELECT id FROM builds WHERE status IN ('building', 'validating')")
      .all()
      .map((r) => (r as Row).id as string);
    for (const id of ids) {
      const log = [...this.getBuild(id)!.log, "FAILED: interrupted by platform restart"];
      this.updateBuild(id, { status: "failed", log });
    }
    return ids;
  }

  close() {
    this.db.close?.();
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn);
  }

  /** One call's entry in a capability's log: a header line plus its own console lines (indented). */
  addCapabilityLog(capabilityId: string, at: string, header: string, lines: string[]) {
    this.db.prepare("INSERT INTO capability_logs (capability_id, at, entry) VALUES (?, ?, ?)").run(capabilityId, at, [header, ...lines.map((l) => `  ${l}`)].join("\n"));
  }

  /** The header lines of a capability's last `n` calls, newest first ("<at> <caller> <op> <outcome> <ms>ms"); the rest of each entry stays in the database. */
  capabilityLogHeaders(capabilityId: string, n: number): string[] {
    return this.capabilityLogHeadersWithIds(capabilityId, n).map((h) => h.header);
  }

  /**
   * The same with each entry's row id (for its lines, `capabilityLogEntriesByIds`) and how many lines follow it. A
   * header is everything before the first indented line: one an error broke over lines (before 0.4.12) is joined.
   */
  capabilityLogHeadersWithIds(capabilityId: string, n: number): { id: number; header: string; lines: number }[] {
    return this.db
      .prepare(
        "SELECT rowid AS id, CASE WHEN instr(entry, char(10) || '  ') > 0 THEN substr(entry, 1, instr(entry, char(10) || '  ') - 1) ELSE entry END AS header, (length(entry) - length(replace(entry, char(10) || '  ', ''))) / 3 AS lines FROM capability_logs WHERE capability_id = ? ORDER BY at DESC, rowid DESC LIMIT ?",
      )
      .all(capabilityId, n)
      .map((r) => ({ id: Number(r.id), header: String(r.header).replace(/\s*\n\s*/g, " "), lines: Number(r.lines) }));
  }

  /**
   * These call-log entries of a capability (by row id), newest first. In groups of IN_CHUNK ids: a statement takes at
   * most 100 values on Durable Object SQL, and a call log is read 100 at a time.
   */
  capabilityLogEntriesByIds(capabilityId: string, ids: number[]): { id: number; entry: string }[] {
    const rows: Row[] = [];
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const some = ids.slice(i, i + IN_CHUNK);
      rows.push(...this.db.prepare(`SELECT rowid AS id, at, entry FROM capability_logs WHERE capability_id = ? AND rowid IN (${some.map(() => "?").join(", ")})`).all(capabilityId, ...some));
    }
    return rows
      .sort((a, b) => (a.at === b.at ? Number(b.id) - Number(a.id) : String(a.at) < String(b.at) ? 1 : -1))
      .map((r) => ({ id: Number(r.id), entry: String(r.entry) }));
  }

  /** The last `n` log lines of a capability, oldest first. */
  capabilityLogLines(capabilityId: string, n: number): string[] {
    const rows = this.db.prepare("SELECT entry FROM capability_logs WHERE capability_id = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(capabilityId, n);
    return rows.reverse().flatMap((r) => String(r.entry).split("\n")).slice(-n);
  }

  getCapability(id: string): CapabilityRow | undefined {
    const r = this.db.prepare("SELECT * FROM capabilities WHERE id = ?").get(id);
    return r ? toCapability(r) : undefined;
  }

  listActiveCapabilities(): CapabilityRow[] {
    return this.db
      .prepare("SELECT * FROM capabilities WHERE active_version IS NOT NULL AND archived_at IS NULL ORDER BY id")
      .all()
      .map(toCapability);
  }

  listArchivedCapabilities(): CapabilityRow[] {
    return this.db
      .prepare("SELECT * FROM capabilities WHERE active_version IS NOT NULL AND archived_at IS NOT NULL ORDER BY archived_at DESC")
      .all()
      .map(toCapability);
  }

  insertCapability(c: { id: string; name: string; purpose: string; createdBy: string }) {
    this.db
      .prepare("INSERT INTO capabilities (id, name, purpose, active_version, created_by, created_at) VALUES (?, ?, ?, NULL, ?, ?)")
      .run(c.id, c.name, c.purpose, c.createdBy, now());
  }

  /** A reserved id (one that never got a version) goes to the create opened on it now: its name, purpose and requester. */
  takeOverCapability(c: { id: string; name: string; purpose: string; createdBy: string }) {
    this.db.prepare("UPDATE capabilities SET name = ?, purpose = ?, created_by = ? WHERE id = ? AND active_version IS NULL").run(c.name, c.purpose, c.createdBy, c.id);
  }

  /** The secret part of a capability's UI address, made on first use (a new capability under a purged id gets a new one). */
  uiKey(id: string, make: () => string): string {
    const cur = this.db.prepare("SELECT ui_key FROM capabilities WHERE id = ?").get(id)?.ui_key as string | null | undefined;
    if (cur) return cur;
    const key = make();
    this.db.prepare("UPDATE capabilities SET ui_key = ? WHERE id = ?").run(key, id);
    return key;
  }

  setOwnerPrefs(id: string, prefs: { displayName?: string | null; iconType?: string | null; archivedAt?: string | null; hue?: number | null; saturation?: number | null }) {
    const map: Record<string, string> = { displayName: "display_name", iconType: "icon_type", archivedAt: "archived_at", hue: "hue", saturation: "saturation" };
    for (const [k, v] of Object.entries(prefs)) this.db.prepare(`UPDATE capabilities SET ${map[k]} = ? WHERE id = ?`).run(v ?? null, id);
  }

  /** Record where an installed capability came from (set once, at its first version). */
  setSource(id: string, source: ToolSource) {
    this.db.prepare("UPDATE capabilities SET source = ? WHERE id = ?").run(JSON.stringify(source), id);
  }

  promote(c: { id: string; name: string; purpose: string; version: number }) {
    this.db
      .prepare("UPDATE capabilities SET name = ?, purpose = ?, active_version = ? WHERE id = ?")
      .run(c.name, c.purpose, c.version, c.id);
  }

  getVersion(capabilityId: string, version: number): VersionRow | undefined {
    const kept = this.versionRows.get(capabilityId)?.get(version);
    if (kept) return kept;
    const r = this.db
      .prepare("SELECT * FROM capability_versions WHERE capability_id = ? AND version = ?")
      .get(capabilityId, version);
    if (!r) return undefined;
    const v = toVersion(r);
    if (!this.versionRows.has(capabilityId)) this.versionRows.set(capabilityId, new Map());
    this.versionRows.get(capabilityId)!.set(version, v);
    return v;
  }

  latestVersionNumber(capabilityId: string): number {
    const r = this.db
      .prepare("SELECT MAX(version) AS v FROM capability_versions WHERE capability_id = ?")
      .get(capabilityId) as Row;
    return r.v ?? 0;
  }

  insertVersion(v: Omit<VersionRow, "createdAt" | "ownerOk"> & { ownerOk?: boolean }) {
    // Its first version: any answer to an ask to call it, given before it was ever live here (by a Hewn before 0.5.1),
    // goes. An Allow, so no clock, set back or run ahead, can make it count for it (COUNTS holds them out until then);
    // a Deny, so the owner is asked about the app that's there, as for an Allow.
    if (!this.firstLive(v.capabilityId)) {
      this.db.prepare("DELETE FROM grant_declines WHERE substr(grant_ref, 1, ?) = ?").run(`capability:${v.capabilityId}/`.length, `capability:${v.capabilityId}/`);
      const stale = this.db
        .prepare("SELECT capability_id, name FROM grants WHERE kind = 'capability' AND (answered_by = ? OR (answered_by IS NULL AND substr(name, 1, ?) = ?))")
        .all(v.capabilityId, v.capabilityId.length + 1, `${v.capabilityId}/`) as Row[];
      for (const r of stale) {
        this.revokeGrant(r.capability_id, "capability", r.name);
        this.addGrantEvent(r.capability_id, "revoke", `capability:${r.name}`, "platform");
      }
    }
    this.db
      .prepare("INSERT INTO capability_versions (capability_id, version, manifest, content_hash, build_id, created_at, owner_ok) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(v.capabilityId, v.version, JSON.stringify(v.manifest), v.contentHash, v.buildId, now(), v.ownerOk ? 1 : 0);
  }

  insertBuild(b: Pick<BuildRow, "id" | "capabilityId" | "kind" | "request" | "requestedBy" | "baseVersion" | "builder"> & { dependsOn?: string }) {
    const t = now();
    const status = b.dependsOn ? "waiting" : "building";
    this.db
      .prepare("INSERT INTO builds (id, capability_id, kind, request, requested_by, builder, status, base_version, depends_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(b.id, b.capabilityId, b.kind, JSON.stringify(b.request), b.requestedBy, b.builder, status, b.baseVersion, b.dependsOn ?? null, t, t);
  }

  /** The model and effort a build runs with (kept apart from the request: retries copy the request, not the outcome). */
  setBuildModel(buildId: string, m: { model?: string; effort?: string }) {
    this.db.prepare("INSERT OR REPLACE INTO build_models (build_id, model, effort) VALUES (?, ?, ?)").run(buildId, m.model ?? null, m.effort ?? null);
  }

  /** The model the builder reported running on. */
  setRanModel(buildId: string, model: string) {
    this.db.prepare("INSERT OR IGNORE INTO build_models (build_id) VALUES (?)").run(buildId);
    this.db.prepare("UPDATE build_models SET ran_model = ? WHERE build_id = ?").run(model, buildId);
  }

  /** What a build on Runs on's key ran on: the owner's Anthropic key, or the builder's sign-in (no key set). */
  setRanOn(buildId: string, on: "key" | "sign-in") {
    this.db.prepare("INSERT OR IGNORE INTO build_models (build_id) VALUES (?)").run(buildId);
    this.db.prepare("UPDATE build_models SET ran_on = ? WHERE build_id = ?").run(on, buildId);
  }

  /** What led to a build; a later call adds to (or replaces) only the parts it gives. */
  setBuildContext(buildId: string, c: BuildContext) {
    const next = { ...this.buildContext(buildId), ...c };
    this.db
      .prepare("INSERT OR REPLACE INTO build_context (build_id, conversation, owner_instructions, brief, reading, thread) VALUES (?, ?, ?, ?, ?, ?)")
      .run(buildId, next.conversation ? JSON.stringify(next.conversation) : null, next.ownerInstructions ? JSON.stringify(next.ownerInstructions) : null, next.brief ?? null, next.reading ? JSON.stringify(next.reading) : null, next.thread?.length ? JSON.stringify(next.thread) : null);
  }

  buildContext(buildId: string): BuildContext | undefined {
    const r = this.db.prepare("SELECT conversation, owner_instructions, brief, reading, thread FROM build_context WHERE build_id = ?").get(buildId) as Row | undefined;
    if (!r) return undefined;
    return { ...(r.conversation ? { conversation: JSON.parse(r.conversation) } : {}), ...(r.owner_instructions ? { ownerInstructions: JSON.parse(r.owner_instructions) } : {}), ...(r.brief ? { brief: r.brief } : {}), ...(r.reading ? { reading: JSON.parse(r.reading) } : {}), ...(r.thread ? { thread: JSON.parse(r.thread) } : {}) };
  }

  insertAttachment(a: AttachmentRef & { session: string }) {
    this.db
      .prepare("INSERT INTO attachments (ref, session, kind, name, media_type, bytes, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.ref, a.session, a.kind, a.name, a.mediaType, a.bytes, a.width ?? null, a.height ?? null, now());
  }

  attachment(ref: string): (AttachmentRef & { session: string; buildId: string | null; createdAt: string }) | undefined {
    const r = this.db.prepare("SELECT * FROM attachments WHERE ref = ?").get(ref) as Row | undefined;
    return r ? toAttachment(r) : undefined;
  }

  /** What a conversation has attached so far (for the limits). */
  attachmentsOf(session: string) {
    return this.db.prepare("SELECT * FROM attachments WHERE session = ? ORDER BY created_at").all(session).map((r) => toAttachment(r as Row));
  }

  /** The attachments a build keeps: claimed when the build is recorded, so they outlive the day. */
  claimAttachments(refs: string[], buildId: string) {
    for (const ref of refs) this.db.prepare("UPDATE attachments SET build_id = ? WHERE ref = ? AND build_id IS NULL").run(buildId, ref);
  }

  attachmentsOfBuild(buildId: string): string[] {
    return this.db.prepare("SELECT ref FROM attachments WHERE build_id = ?").all(buildId).map((r) => (r as Row).ref as string);
  }

  /**
   * Let go of what these builds (a capability's, being purged) claimed: a ref another build's
   * conversation still shows (several tools from one ideas draft share theirs) moves to that build;
   * the rest are dropped and returned, for their blobs to go.
   */
  releaseAttachments(buildIds: string[]): string[] {
    const dropped: string[] = [];
    if (!buildIds.length) return dropped;
    // Not a NOT IN over the builds: a statement takes at most 100 values on Durable Object SQL, and a tool may have more builds.
    const going = new Set(buildIds);
    const showing = this.db.prepare("SELECT build_id FROM build_context WHERE conversation LIKE ?");
    this.transaction(() => {
      for (const b of buildIds) {
        for (const ref of this.attachmentsOfBuild(b)) {
          const keeper = (showing.all(`%"ref":${JSON.stringify(ref)}%`) as Row[]).find((r) => !going.has(r.build_id as string));
          if (keeper) this.db.prepare("UPDATE attachments SET build_id = ? WHERE ref = ?").run(keeper.build_id, ref);
          else (this.deleteAttachment(ref), dropped.push(ref));
        }
      }
    });
    return dropped;
  }

  /** Attachments no build took, older than `before`: a conversation that never led to one (one a tool's thread still shows stays). */
  staleAttachments(before: string): string[] {
    const shown = this.db.prepare("SELECT 1 FROM thread_entries WHERE kind = 'user' AND body LIKE ? LIMIT 1");
    return this.db
      .prepare("SELECT ref FROM attachments WHERE build_id IS NULL AND created_at < ?")
      .all(before)
      .map((r) => (r as Row).ref as string)
      .filter((ref) => !shown.get(`%"ref":${JSON.stringify(ref)}%`));
  }

  deleteAttachment(ref: string) {
    this.db.prepare("DELETE FROM attachments WHERE ref = ?").run(ref);
  }

  // ---------- a tool's thread ----------

  /** A tool's thread, in order. */
  threadEntries(capabilityId: string): ThreadEntry[] {
    return this.db
      .prepare("SELECT seq, at, kind, body FROM thread_entries WHERE capability_id = ? ORDER BY seq")
      .all(capabilityId)
      .map((r) => {
        const x = r as Row;
        return { seq: x.seq as number, at: x.at as string, kind: x.kind, ...JSON.parse(x.body as string) } as ThreadEntry;
      });
  }

  /** Add to the end of a tool's thread; returns the entry's seq. */
  appendThread(capabilityId: string, entry: ThreadEntryBody, at = now()): number {
    const { kind, ...body } = entry;
    const last = this.db.prepare("SELECT max(seq) AS seq FROM thread_entries WHERE capability_id = ?").get(capabilityId) as { seq: number | null } | undefined;
    const seq = (last?.seq ?? 0) + 1;
    this.db.prepare("INSERT INTO thread_entries (capability_id, seq, at, kind, body) VALUES (?, ?, ?, ?, ?)").run(capabilityId, seq, at, kind, JSON.stringify(body));
    return seq;
  }

  /** Keep a tool's thread to its newest `keep` entries. */
  trimThread(capabilityId: string, keep: number) {
    this.db.prepare("DELETE FROM thread_entries WHERE capability_id = ? AND seq <= (SELECT max(seq) FROM thread_entries WHERE capability_id = ?) - ?").run(capabilityId, capabilityId, keep);
  }

  /** Take an entry back out (a turn the intake never answered). */
  dropThreadEntry(capabilityId: string, seq: number) {
    this.db.prepare("DELETE FROM thread_entries WHERE capability_id = ? AND seq = ?").run(capabilityId, seq);
  }

  /**
   * Once, on a Hewn updated from a version before threads: each tool's thread starts with what its builds kept, in
   * the order they were made: the conversation that led to each (if one was kept), then the build. Once per
   * conversation in a tool: a build chained after the same tool's, with its conversation (a new tool's widgets), adds
   * only its build.
   */
  private threadsFromBuilds() {
    const rows = this.db
      .prepare(
        `SELECT b.id, b.capability_id, b.created_at, b.request, c.conversation FROM builds b JOIN build_context c ON c.build_id = b.id
         JOIN capabilities t ON t.id = b.capability_id WHERE c.conversation IS NOT NULL ORDER BY b.created_at, b.rowid`,
      )
      .all() as Row[];
    // Each build's tool and conversation, as kept, by build: a build chained after another of the same tool (a new tool's
    // widgets, after the tool) carries the same conversation, already in that thread through the build it waited on. One
    // chained after another tool's (a new tool after its new connection, or new tools from one draft) has it only here.
    const kept = new Map(rows.map((r) => [r.id as string, { capabilityId: r.capability_id as string, conversation: r.conversation as string }]));
    this.transaction(() => {
      for (const r of rows) {
        const capabilityId = r.capability_id as string;
        const at = r.created_at as string;
        // A retry carries the conversation of the build it retries: the thread shows it through that build.
        const req = JSON.parse(r.request as string) as { retryOf?: string; autoRetryOf?: string; after?: string };
        if (req.retryOf || req.autoRetryOf) continue;
        const before = req.after ? kept.get(req.after) : undefined;
        const said = before?.capabilityId === capabilityId && before.conversation === r.conversation;
        // `apart`: whether the intake there read an agent's words (picked up from an agent's build) isn't known now.
        if (!said) for (const turn of JSON.parse(r.conversation as string) as BuildTurn[]) this.appendThread(capabilityId, { kind: turn.role, turn, ...(turn.role === "intake" ? { apart: true as const } : {}) }, at);
        this.appendThread(capabilityId, { kind: "build", buildId: r.id as string }, at);
      }
    });
  }

  // ---------- share links ----------

  insertShareLink(l: { id: string; tokenHash: string; capabilityId: string; version: number; expiresAt: string | null }) {
    this.db.prepare("INSERT INTO share_links (id, token_hash, capability_id, version, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(l.id, l.tokenHash, l.capabilityId, l.version, now(), l.expiresAt);
  }

  /** A tool's links that still work (not revoked, not expired), newest first. */
  shareLinks(capabilityId: string): ShareLink[] {
    return this.db.prepare("SELECT * FROM share_links WHERE capability_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC, rowid DESC").all(capabilityId, now()).map((r) => toShareLink(r as Row));
  }

  /** The link a token opens, if it still works. */
  workingShareLink(tokenHash: string): ShareLink | undefined {
    const r = this.db.prepare("SELECT * FROM share_links WHERE token_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(tokenHash, now()) as Row | undefined;
    return r && toShareLink(r);
  }

  /** A link's file was served: one more download. */
  countShareDownload(id: string) {
    this.db.prepare("UPDATE share_links SET downloads = downloads + 1 WHERE id = ?").run(id);
  }

  /** Stop a link (or, without `id`, every link of the tool). How many that still worked were stopped. */
  revokeShareLinks(capabilityId: string, id?: string): number {
    const live = this.shareLinks(capabilityId).filter((l) => !id || l.id === id);
    for (const l of live) this.db.prepare("UPDATE share_links SET revoked_at = ? WHERE id = ?").run(now(), l.id);
    return live.length;
  }

  /** The owner's answer to "Got what you asked for?" on a build; a later answer replaces it. */
  setBuildFeedback(buildId: string, f: { score: BuildFeedbackScore; note?: string }) {
    this.db.prepare("INSERT OR REPLACE INTO build_feedback (build_id, score, note, at) VALUES (?, ?, ?, ?)").run(buildId, f.score, f.note ?? null, now());
  }

  buildFeedback(buildId: string): BuildFeedback | undefined {
    const r = this.db.prepare("SELECT score, note, at FROM build_feedback WHERE build_id = ?").get(buildId) as Row | undefined;
    return r ? { score: r.score, ...(r.note ? { note: r.note } : {}), at: r.at } : undefined;
  }

  /** Builds since `since` (ISO), newest first, with what they ran on and what the owner said: the raw rows of the feedback report. */
  buildsSince(since: string): (BuildRow & { model?: string; effort?: string; ranModel?: string; brief?: string; feedback?: BuildFeedback; archivedAt?: string })[] {
    return this.db
      .prepare(
        `SELECT b.*, m.model AS m_model, m.effort AS m_effort, m.ran_model AS m_ran, x.brief AS x_brief, f.score AS f_score, f.note AS f_note, f.at AS f_at, c.archived_at AS c_archived
         FROM builds b
         LEFT JOIN build_models m ON m.build_id = b.id
         LEFT JOIN build_context x ON x.build_id = b.id
         LEFT JOIN build_feedback f ON f.build_id = b.id
         LEFT JOIN capabilities c ON c.id = b.capability_id
         WHERE b.created_at >= ? ORDER BY b.created_at DESC`,
      )
      .all(since)
      .map((r) => {
        const x = r as Row;
        return {
          ...toBuild(x),
          ...(x.m_model ? { model: x.m_model } : {}),
          ...(x.m_effort ? { effort: x.m_effort } : {}),
          ...(x.m_ran ? { ranModel: x.m_ran } : {}),
          ...(x.x_brief ? { brief: x.x_brief } : {}),
          ...(x.f_score ? { feedback: { score: x.f_score, ...(x.f_note ? { note: x.f_note } : {}), at: x.f_at } } : {}),
          ...(x.c_archived ? { archivedAt: x.c_archived } : {}),
        };
      });
  }

  /** One charge from the host, for the month's total. */
  addHostCharge(kind: "build" | "intake" | "model", c: { amount: number; unit: string }, capabilityId?: string) {
    const at = now();
    this.db.prepare("INSERT INTO host_charges (at, month, kind, capability_id, amount, unit) VALUES (?, ?, ?, ?, ?, ?)").run(at, at.slice(0, 7), kind, capabilityId ?? null, c.amount, c.unit);
  }

  /** What the host charged in a month, per unit and kind (amounts are decimals: a model call is often a fraction). */
  hostCharges(month: string): { unit: string; kind: string; amount: number; count: number }[] {
    return this.db
      .prepare("SELECT unit, kind, SUM(amount) AS amount, COUNT(*) AS n FROM host_charges WHERE month = ? GROUP BY unit, kind ORDER BY unit, kind")
      .all(month)
      .map((r) => ({ unit: String(r.unit), kind: String(r.kind), amount: Number(r.amount), count: Number(r.n) }));
  }

  /** A month's model-call charges per capability (hosted: per-tool caps and the model sheet). */
  hostChargesByCapability(month: string): { capabilityId: string; unit: string; amount: number; count: number }[] {
    return this.db
      .prepare("SELECT capability_id, unit, SUM(amount) AS amount, COUNT(*) AS n FROM host_charges WHERE month = ? AND kind = 'model' AND capability_id IS NOT NULL GROUP BY capability_id, unit")
      .all(month)
      .map((r) => ({ capabilityId: String(r.capability_id), unit: String(r.unit), amount: Number(r.amount), count: Number(r.n) }));
  }

  /** The unit of a capability's latest model-call charge (the host's unit). */
  latestHostChargeUnit(capabilityId: string): string | undefined {
    const r = this.db.prepare("SELECT unit FROM host_charges WHERE kind = 'model' AND capability_id = ? ORDER BY at DESC LIMIT 1").get(capabilityId);
    return r ? String(r.unit) : undefined;
  }

  /** Add an attempt's charge to the build's (a different unit replaces it). */
  addBuildCharge(buildId: string, c: { amount: number; unit: string }) {
    const cur = this.buildCharge(buildId);
    const amount = cur && cur.unit === c.unit ? cur.amount + c.amount : c.amount;
    this.db.prepare("INSERT OR REPLACE INTO build_charges (build_id, amount, unit) VALUES (?, ?, ?)").run(buildId, amount, c.unit);
  }

  buildCharge(buildId: string): { amount: number; unit: string } | undefined {
    const r = this.db.prepare("SELECT amount, unit FROM build_charges WHERE build_id = ?").get(buildId);
    return r ? { amount: Number(r.amount), unit: String(r.unit) } : undefined;
  }

  buildModel(buildId: string): BuildModel | undefined {
    const r = this.db.prepare("SELECT * FROM build_models WHERE build_id = ?").get(buildId);
    if (!r) return undefined;
    return {
      ...(r.model ? { model: r.model as string } : {}),
      ...(r.effort ? { effort: r.effort as string } : {}),
      ...(r.ran_model ? { ran: r.ran_model as string } : {}),
      ...(r.ran_on === "key" || r.ran_on === "sign-in" ? { ranOn: r.ran_on } : {}),
    };
  }

  /** Builds waiting for `buildId` (or, without it, every waiting build). */
  waitingBuilds(buildId?: string): BuildRow[] {
    const rows = buildId
      ? this.db.prepare("SELECT * FROM builds WHERE status = 'waiting' AND depends_on = ? ORDER BY created_at").all(buildId)
      : this.db.prepare("SELECT * FROM builds WHERE status = 'waiting' ORDER BY created_at").all();
    return rows.map(toBuild);
  }

  /**
   * The newest build of a capability still on its way: waiting, running or validating (not one done
   * and waiting for the owner's review). `running`: only one running or validating now. `kind`: only
   * one of that kind.
   */
  unfinishedBuild(capabilityId: string, { running = false, except = "", kind }: { running?: boolean; except?: string; kind?: BuildKind } = {}): BuildRow | undefined {
    const statuses = running ? "'open', 'building', 'validating'" : "'waiting', 'open', 'building', 'validating'";
    const row = this.db
      .prepare(`SELECT * FROM builds WHERE capability_id = ? AND id != ? AND status IN (${statuses})${kind ? " AND kind = ?" : ""} ORDER BY rowid DESC LIMIT 1`)
      .get(capabilityId, except, ...(kind ? [kind] : []));
    return row ? toBuild(row as Row) : undefined;
  }

  /** A capability's builds that haven't ended (waiting, open, building, validating, in review) or failed and weren't put aside, newest first. */
  buildsNotEnded(capabilityId: string): BuildRow[] {
    return this.db
      .prepare("SELECT * FROM builds WHERE capability_id = ? AND (status IN ('waiting', 'open', 'building', 'validating', 'review') OR (status = 'failed' AND discarded_at IS NULL)) ORDER BY rowid DESC")
      .all(capabilityId)
      .map((r) => toBuild(r as Row));
  }

  /** Every unfinished build (waiting, open, building, validating) of a capability, newest first. */
  unfinishedBuilds(capabilityId: string): BuildRow[] {
    return this.db
      .prepare("SELECT * FROM builds WHERE capability_id = ? AND status IN ('waiting', 'open', 'building', 'validating') ORDER BY rowid DESC")
      .all(capabilityId)
      .map((r) => toBuild(r as Row));
  }

  /** A capability's failed builds of one of `kinds` (a paused one is stored as failed), newest first. */
  failedBuilds(capabilityId: string, kinds: BuildKind[]): BuildRow[] {
    return this.db
      .prepare(`SELECT * FROM builds WHERE capability_id = ? AND status = 'failed' AND kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY rowid DESC`)
      .all(capabilityId, ...kinds)
      .map((r) => toBuild(r as Row));
  }

  /**
   * A capability's changes on their way (modify and widgets builds), oldest first: waiting, running
   * or validating. Not one in review: a new change doesn't wait for it (see unfinishedBuild).
   */
  pendingChanges(capabilityId: string): BuildRow[] {
    return this.db
      .prepare("SELECT * FROM builds WHERE capability_id = ? AND kind IN ('modify', 'widgets') AND status IN ('waiting', 'open', 'building', 'validating') ORDER BY rowid")
      .all(capabilityId)
      .map((r) => toBuild(r as Row));
  }

  /** The newest retry of a build ("retryOf" in its request), if any. */
  retryOf(buildId: string): string | undefined {
    const rows = this.db.prepare("SELECT id, request FROM builds WHERE created_at >= (SELECT created_at FROM builds WHERE id = ?) ORDER BY created_at DESC").all(buildId);
    return rows.find((r) => r.id !== buildId && JSON.parse(r.request as string).retryOf === buildId)?.id as string | undefined;
  }

  /**
   * User-approved authority for a capability: "secret:NAME" / "host:example.com" / "capability:id/op@v". A grant to call
   * another app only while it counts (COUNTS): what the rest of Hewn reads to decide what an app may do.
   */
  grants(capabilityId: string): Set<string> {
    return new Set(
      this.db
        .prepare(`SELECT kind, name FROM grants WHERE capability_id = ? AND ${COUNTS}`)
        .all(capabilityId)
        .map((r) => `${(r as Row).kind}:${(r as Row).name}`),
    );
  }

  /** Every grant row kept for a capability, counting or not: only for taking rows off, never to decide what counts. */
  storedGrants(capabilityId: string): Set<string> {
    return new Set(
      this.db
        .prepare("SELECT kind, name FROM grants WHERE capability_id = ?")
        .all(capabilityId)
        .map((r) => `${(r as Row).kind}:${(r as Row).name}`),
    );
  }

  /**
   * A capability's grants to call other tools, each with the tool it was approved for when that isn't the one its name
   * names (`answeredBy`: an Official tool installed under another id answered for it), newest approval first.
   */
  capabilityGrants(capabilityId: string): { grant: string; answeredBy: string | null }[] {
    return this.db
      .prepare(`SELECT name, answered_by FROM grants WHERE capability_id = ? AND kind = 'capability' AND ${COUNTS} ORDER BY approved_at DESC, name`)
      .all(capabilityId)
      .map((r) => ({ grant: `capability:${r.name as string}`, answeredBy: (r.answered_by as string | null) ?? null }));
  }

  /**
   * Approve a grant; approved again, it's tied to the tool it's approved for now (`answeredBy`, see capabilityGrants). A
   * grant to call an app is refused while that app has never been live (COUNTS): there is nothing to allow yet. Its time
   * is never before that app went live, so a clock set back (a Hewn moved to another machine) doesn't leave an Allow
   * given now out of count.
   */
  approveGrant(capabilityId: string, kind: GrantKind, name: string, by: string, answeredBy: string | null = null) {
    let at = now();
    if (kind === "capability") {
      const app = answeredBy ?? name.split("/")[0];
      const live = this.firstLive(app);
      if (!live) throw new Error(`a grant to call ${app} can't be stored: ${app} has never been live here`);
      if (live > at) at = live;
    }
    this.db
      .prepare(
        "INSERT INTO grants (capability_id, kind, name, approved_by, approved_at, answered_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (capability_id, kind, name) DO UPDATE SET approved_by = excluded.approved_by, approved_at = excluded.approved_at, answered_by = excluded.answered_by",
      )
      .run(capabilityId, kind, name, by, at, answeredBy);
  }

  /** When an app first went live here (its first version's time, written as it went live), if it ever did. */
  firstLive(capabilityId: string): string | undefined {
    return (this.db.prepare("SELECT min(created_at) AS at FROM capability_versions WHERE capability_id = ?").get(capabilityId) as Row | undefined)?.at ?? undefined;
  }

  /**
   * Grants other capabilities hold to call `capabilityId`: [holder, "capability:<id>/<op>"]. Those approved for it: named
   * by its id and approved for that id, or approved for it under another id it answered for. Counting or not (COUNTS):
   * only for taking them off.
   */
  grantsTo(capabilityId: string): [string, string][] {
    return this.db
      .prepare("SELECT capability_id, name FROM grants WHERE kind = 'capability' AND ((substr(name, 1, ?) = ? AND answered_by IS NULL) OR answered_by = ?)")
      .all(capabilityId.length + 1, `${capabilityId}/`, capabilityId)
      .map((r) => [r.capability_id as string, `capability:${r.name as string}`]);
  }

  revokeGrant(capabilityId: string, kind: GrantKind, name: string) {
    this.db.prepare("DELETE FROM grants WHERE capability_id = ? AND kind = ? AND name = ?").run(capabilityId, kind, name);
  }

  /**
   * A live tool's fetch to `host` was blocked on `day` (the owner's): counted, the count starting again on a new day. A
   * tool keeps at most `most` sites: a new one past them takes the place of the one tried longest ago, one the owner
   * didn't ignore first (an ignored one stays put away while it can).
   */
  noteBlockedSite(capabilityId: string, host: string, day: string, most: number) {
    const row = this.db.prepare("SELECT day, count FROM blocked_sites WHERE capability_id = ? AND host = ?").get(capabilityId, host) as Row | undefined;
    if (row) {
      this.db.prepare("UPDATE blocked_sites SET day = ?, count = ?, last_at = ? WHERE capability_id = ? AND host = ?").run(day, row.day === day ? Number(row.count) + 1 : 1, now(), capabilityId, host);
      return;
    }
    const over = Number((this.db.prepare("SELECT COUNT(*) AS n FROM blocked_sites WHERE capability_id = ?").get(capabilityId) as Row).n) - most + 1;
    if (over > 0) this.db.prepare("DELETE FROM blocked_sites WHERE rowid IN (SELECT rowid FROM blocked_sites WHERE capability_id = ? ORDER BY ignored ASC, last_at ASC LIMIT ?)").run(capabilityId, over);
    this.db.prepare("INSERT INTO blocked_sites (capability_id, host, day, count, last_at) VALUES (?, ?, ?, 1, ?)").run(capabilityId, host, day, now());
  }

  /** The sites a tool tried and was blocked from, the ones the owner put away (Ignore) left out, the latest first. */
  blockedSites(capabilityId: string): { host: string; day: string; count: number; lastAt: string }[] {
    return this.db
      .prepare("SELECT host, day, count, last_at FROM blocked_sites WHERE capability_id = ? AND ignored = 0 ORDER BY last_at DESC")
      .all(capabilityId)
      .map((r) => ({ host: r.host as string, day: r.day as string, count: Number(r.count), lastAt: r.last_at as string }));
  }

  /** Ignore (`ignored`): the row stays put away, however often the tool tries again. Else the row goes (Allow). */
  dropBlockedSite(capabilityId: string, host: string, ignored: boolean) {
    if (ignored) this.db.prepare("UPDATE blocked_sites SET ignored = 1 WHERE capability_id = ? AND host = ?").run(capabilityId, host);
    else this.db.prepare("DELETE FROM blocked_sites WHERE capability_id = ? AND host = ?").run(capabilityId, host);
  }

  /** Grants the owner said no to for `version` ("host:x", "capability:id/op@1" …). */
  declinedGrants(capabilityId: string, version: number): Set<string> {
    return new Set(this.db.prepare("SELECT grant_ref FROM grant_declines WHERE capability_id = ? AND version = ?").all(capabilityId, version).map((r) => (r as Row).grant_ref as string));
  }

  declineGrant(capabilityId: string, grant: string, version: number, by: string) {
    this.db.prepare("INSERT OR REPLACE INTO grant_declines (capability_id, grant_ref, version, declined_by, declined_at) VALUES (?, ?, ?, ?, ?)").run(capabilityId, grant, version, by, now());
  }

  clearDecline(capabilityId: string, grant: string) {
    this.db.prepare("DELETE FROM grant_declines WHERE capability_id = ? AND grant_ref = ?").run(capabilityId, grant);
  }

  /** The owner's no to `grants` for version `from`, kept for version `to` (a quick change isn't a new ask). */
  carryDeclines(capabilityId: string, from: number, to: number, grants: Set<string>) {
    for (const g of this.declinedGrants(capabilityId, from)) {
      if (grants.has(g)) this.db.prepare("UPDATE grant_declines SET version = ? WHERE capability_id = ? AND grant_ref = ?").run(to, capabilityId, g);
    }
  }

  /** The owner's values for a capability's declared config (non-secret settings). */
  config(capabilityId: string): Record<string, string> {
    return Object.fromEntries(this.db.prepare("SELECT name, value FROM config_values WHERE capability_id = ?").all(capabilityId).map((r) => [r.name as string, r.value as string]));
  }

  setConfig(capabilityId: string, name: string, value: string, by: string) {
    this.db.prepare("INSERT OR REPLACE INTO config_values (capability_id, name, value, set_by, set_at) VALUES (?, ?, ?, ?, ?)").run(capabilityId, name, value, by, now());
  }

  deleteConfig(capabilityId: string, name: string) {
    this.db.prepare("DELETE FROM config_values WHERE capability_id = ? AND name = ?").run(capabilityId, name);
  }

  /** UI auth: one-time tickets (the web client's frame) and renewals (its open page's), and the sessions they are exchanged for. */
  insertUiToken(hash: string, capabilityId: string, kind: "ticket" | "renew" | "session", expiresAt: number) {
    this.db.prepare("DELETE FROM ui_sessions WHERE expires_at < ?").run(Date.now());
    this.db
      .prepare("INSERT INTO ui_sessions (token_hash, capability_id, kind, expires_at) VALUES (?, ?, ?, ?)")
      .run(hash, capabilityId, kind, expiresAt);
  }

  /** Returns the capability id for a live token of that kind; tickets and renewals are consumed. */
  useUiToken(hash: string, kind: "ticket" | "renew" | "session"): string | undefined {
    const r = this.db
      .prepare("SELECT capability_id FROM ui_sessions WHERE token_hash = ? AND kind = ? AND expires_at >= ?")
      .get(hash, kind, Date.now()) as Row | undefined;
    if (r && kind !== "session") this.db.prepare("DELETE FROM ui_sessions WHERE token_hash = ?").run(hash);
    return r?.capability_id;
  }

  insertWebToken(hash: string, kind: "ticket" | "session", expiresAt: number, userAgent?: string) {
    this.db.prepare("DELETE FROM web_sessions WHERE expires_at < ?").run(Date.now());
    const t = now();
    this.db
      .prepare("INSERT INTO web_sessions (token_hash, kind, expires_at, created_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)")
      .run(hash, kind, expiresAt, t, t, userAgent?.slice(0, 300) ?? null);
  }

  /** Sliding expiry: push a live session's expiry out (and note when it was last used). */
  touchWebSession(hash: string, expiresAt: number) {
    this.db.prepare("UPDATE web_sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ? AND kind = 'session'").run(expiresAt, now(), hash);
  }

  webSessions() {
    return this.db
      .prepare("SELECT token_hash, created_at, last_seen_at, user_agent, expires_at FROM web_sessions WHERE kind = 'session' AND expires_at >= ? ORDER BY last_seen_at DESC")
      .all(Date.now())
      .map((r) => {
        const x = r as Row;
        return { hash: x.token_hash as string, createdAt: x.created_at as string | null, lastSeenAt: x.last_seen_at as string | null, userAgent: x.user_agent as string | null, expiresAt: x.expires_at as number };
      });
  }

  deleteWebSession(hash: string) {
    this.db.prepare("DELETE FROM web_sessions WHERE token_hash = ? AND kind = 'session'").run(hash);
  }

  useWebToken(hash: string, kind: "ticket" | "session"): boolean {
    const r = this.db.prepare("SELECT 1 FROM web_sessions WHERE token_hash = ? AND kind = ? AND expires_at >= ?").get(hash, kind, Date.now());
    if (r && kind === "ticket") this.db.prepare("DELETE FROM web_sessions WHERE token_hash = ?").run(hash);
    return !!r;
  }

  // ---------- passkeys (the owner's, per public host) ----------

  insertPasskey(p: { credentialId: string; rpId: string; publicKey: string; signCount: number; name: string }) {
    this.db.prepare("INSERT INTO passkeys (credential_id, rp_id, public_key, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(p.credentialId, p.rpId, p.publicKey, p.signCount, p.name, now());
  }

  passkey(credentialId: string) {
    const r = this.db.prepare("SELECT * FROM passkeys WHERE credential_id = ?").get(credentialId) as Row | undefined;
    return r ? passkeyRow(r) : undefined;
  }

  passkeys() {
    return this.db.prepare("SELECT * FROM passkeys ORDER BY created_at").all().map((r) => passkeyRow(r as Row));
  }

  usePasskey(credentialId: string, signCount: number) {
    this.db.prepare("UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE credential_id = ?").run(signCount, now(), credentialId);
  }

  deletePasskey(credentialId: string) {
    this.db.prepare("DELETE FROM passkeys WHERE credential_id = ?").run(credentialId);
  }

  /**
   * How each version of a tool was made, oldest first, read lean (Home's list asks for it, #404): its builder, and for
   * an install or an update from a file, a link or Official Apps (builder "bundle") its request, which says where it
   * came from. Other builds' requests (a builder's, with its spec) aren't read.
   */
  versionMakers(capabilityId: string): { version: number; builder: string | null; baseVersion: number | null; request: { source?: { from?: string; id?: string; version?: number } } | null }[] {
    return this.db
      .prepare(
        `SELECT v.version, b.builder, b.base_version, CASE WHEN b.builder = 'bundle' THEN json_object('source', json_extract(b.request, '$.source')) END AS request
         FROM capability_versions v LEFT JOIN builds b ON b.id = v.build_id
         WHERE v.capability_id = ? ORDER BY v.version`,
      )
      .all(capabilityId)
      .map((r) => {
        const x = r as Row;
        return { version: x.version as number, builder: (x.builder as string | null) ?? null, baseVersion: (x.base_version as number | null) ?? null, request: x.request ? JSON.parse(x.request as string) : null };
      });
  }

  /**
   * Whether a version of the tool went live from an agent's build that the owner didn't approve on review (#845, the
   * owner's pick B): an agent in its retries (an owner's Retry of an agent's build is that agent's), and no
   * build_approved for it. Read from the builds Hewn keeps; nothing is stored for it.
   */
  agentVersionUnreviewed(capabilityId: string): boolean {
    const approved = new Set((this.db.prepare("SELECT detail FROM authority_events WHERE action = 'build_approved' AND capability_id = ?").all(capabilityId) as Row[]).map((r) => r.detail));
    const build = this.db.prepare("SELECT id, requested_by, request FROM builds WHERE id = ?");
    const fromAgent = (id: string) => {
      const seen = new Set<string>();
      for (let b = build.get(id) as Row | undefined; b; ) {
        if (seen.has(b.id) || seen.size >= 2000) return true;
        seen.add(b.id);
        if (b.requested_by !== "user" && b.requested_by !== "web") return true;
        let from: string | undefined;
        try {
          const r = JSON.parse(b.request ?? "{}") as { retryOf?: string; autoRetryOf?: string };
          from = r.retryOf ?? r.autoRetryOf;
        } catch {
          return true;
        }
        if (!from) return false;
        b = build.get(from) as Row | undefined;
        // A retry of a build Hewn no longer has: it can't be said to be the owner's.
        if (!b) return true;
      }
      return true;
    };
    const versions = this.db.prepare("SELECT build_id FROM capability_versions WHERE capability_id = ?").all(capabilityId) as Row[];
    return versions.some((v) => !approved.has(v.build_id) && fromAgent(v.build_id));
  }

  /** Implementation history with the build that produced each version, and whether it kept a conversation. */
  versions(capabilityId: string) {
    return this.db
      .prepare(
        `SELECT v.version, v.created_at, v.build_id, b.kind, b.requested_by, b.builder, b.request, c.conversation IS NOT NULL AS conversation
         FROM capability_versions v LEFT JOIN builds b ON b.id = v.build_id LEFT JOIN build_context c ON c.build_id = v.build_id
         WHERE v.capability_id = ? ORDER BY v.version DESC`,
      )
      .all(capabilityId)
      .map((r) => {
        const x = r as Row;
        return { version: x.version, createdAt: x.created_at, buildId: x.build_id, kind: x.kind, requestedBy: x.requested_by, builder: x.builder ?? "agent", request: x.request ? JSON.parse(x.request) : null, conversation: x.conversation === 1 };
      });
  }

  /** Authority history for the activity timeline: approve / revoke / decline (the owner said no) / request (an agent asking). */
  addGrantEvent(capabilityId: string, action: GrantAction, grant: string, actor: string) {
    this.db.prepare("INSERT INTO grant_events (capability_id, action, grant_ref, actor, at) VALUES (?, ?, ?, ?, ?)").run(capabilityId, action, grant, actor, now());
  }

  grantEvents(limit = 500) {
    return this.db
      .prepare("SELECT * FROM grant_events ORDER BY at DESC LIMIT ?")
      .all(limit)
      .map((r) => {
        const x = r as Row;
        return { capabilityId: x.capability_id as string, action: x.action as GrantAction, grant: x.grant_ref as string, actor: x.actor as string, at: x.at as string };
      });
  }

  /**
   * Who changed what has authority over the owner's Hewn, beyond grants (those have their own
   * events): agents approved, declined, revoked or re-scoped; secrets set or removed;
   * destructive calls confirmed or rejected.
   */
  addAuthorityEvent(e: { actor: string; action: string; subject: string; capabilityId?: string; detail?: string }) {
    this.db.prepare("INSERT INTO authority_events (at, actor, action, subject, capability_id, detail) VALUES (?, ?, ?, ?, ?, ?)").run(now(), e.actor, e.action, e.subject, e.capabilityId ?? null, e.detail ?? "");
  }

  /** #674 When each of a tool's secrets was last set, by its name: the newest secret_set in the authority log. */
  secretsSetAt(capabilityId: string): Map<string, string> {
    const rows = this.db.prepare("SELECT subject, max(at) AS at FROM authority_events WHERE capability_id = ? AND action = 'secret_set' GROUP BY subject").all(capabilityId);
    return new Map(rows.map((r) => [(r as Row).subject as string, (r as Row).at as string]));
  }

  authorityEvents(limit = 500) {
    return this.db
      .prepare("SELECT * FROM authority_events ORDER BY at DESC, rowid DESC LIMIT ?")
      .all(limit)
      .map((r) => {
        const x = r as Row;
        return { at: x.at as string, actor: x.actor as string, action: x.action as string, subject: x.subject as string, capabilityId: (x.capability_id as string | null) ?? null, detail: x.detail as string };
      });
  }

  // ---------- confirmations (destructive calls by agents) ----------

  /** `code`: the code of the waiting call itself (with a route, another app's than the root's). */
  addConfirmation(c: { id: string; agentId: string; capabilityId: string; operation: string; inputHash: string; input: unknown; route?: string; root?: ConfirmationRoot; code?: string }) {
    this.db
      .prepare("INSERT INTO confirmations (id, agent_id, capability_id, operation, input_hash, input, status, created_at, code_hash, route, root) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)")
      .run(c.id, c.agentId, c.capabilityId, c.operation, c.inputHash, JSON.stringify(c.input ?? {}), now(), c.code ?? c.root?.code ?? null, c.route ?? "", c.root ? JSON.stringify(c.root) : null);
  }

  /**
   * The newest confirmation for exactly this call (agent, capability, operation, input), reached the same way (`route`):
   * a call reached through another app never takes the record of one the agent made itself, nor the other way round.
   * A hitl call kept for a late allow is found only from the same agent's call it was reached in (`root`), so a late
   * allow runs the call the owner was asked for, and its result goes to that call.
   */
  findConfirmation(agentId: string, capabilityId: string, operation: string, inputHash: string, route = "", root?: Pick<ConfirmationRoot, "capabilityId" | "operation" | "inputHash">): Confirmation | undefined {
    const byRoot = root ? "json_extract(root, '$.capabilityId') = ? AND json_extract(root, '$.operation') = ? AND json_extract(root, '$.inputHash') = ?" : "root IS NULL";
    const r = this.db
      .prepare(`SELECT * FROM confirmations WHERE agent_id = ? AND capability_id = ? AND operation = ? AND input_hash = ? AND COALESCE(route, '') = ? AND ${byRoot} AND status IN ('pending', 'approved', 'rejected') ORDER BY created_at DESC LIMIT 1`)
      .get(agentId, capabilityId, operation, inputHash, route, ...(root ? [root.capabilityId, root.operation, root.inputHash] : []));
    return r && confirmationRow(r as Row);
  }

  /**
   * A hitl call reached in an agent's call ran on the owner's yes: its result, kept (status "done") until that agent's
   * call goes through, so a run of it again (a late allow of another of its calls, the agent's call again) doesn't run
   * it twice nor ask for it again (#845). Kept while another of its calls waits or is allowed (a day at most), else
   * KEPT_RESULT_MS from the yes (findDone).
   */
  keepDone(id: string, result: unknown) {
    this.db.prepare("UPDATE confirmations SET status = 'done', result = ? WHERE id = ?").run(JSON.stringify(result ?? null), id);
  }

  /**
   * What a hitl call already ran in this agent's call (keepDone), on the same code: since `since`, or for as long as
   * another call of that agent's call waits for the owner or was allowed (a late allow of it hours on reruns the call,
   * which mustn't repeat this one). One not given in this run yet (`skip`), so two calls with the same input in one run
   * are two.
   */
  findDone(agentId: string, capabilityId: string, operation: string, inputHash: string, route: string, root: Pick<ConfirmationRoot, "capabilityId" | "operation" | "inputHash">, code: string, since: string, skip: Set<string>): { id: string; result: unknown } | undefined {
    // Past `since` with nothing of that agent's call waiting, what ran is spent for good: a call asked for again after
    // that is a new one, which a later wait doesn't make the old result stand for.
    this.db
      .prepare(`UPDATE confirmations SET status = 'used', result = NULL WHERE agent_id = ? AND status = 'done' AND decided_at < ? AND json_extract(root, '$.capabilityId') = ? AND json_extract(root, '$.operation') = ? AND json_extract(root, '$.inputHash') = ? AND NOT EXISTS (SELECT 1 FROM confirmations w WHERE w.agent_id = confirmations.agent_id AND w.status IN ('pending', 'approved') AND json_extract(w.root, '$.capabilityId') = json_extract(confirmations.root, '$.capabilityId') AND json_extract(w.root, '$.operation') = json_extract(confirmations.root, '$.operation') AND json_extract(w.root, '$.inputHash') = json_extract(confirmations.root, '$.inputHash'))`)
      .run(agentId, since, root.capabilityId, root.operation, root.inputHash);
    const rows = this.db
      .prepare("SELECT id, result FROM confirmations WHERE agent_id = ? AND capability_id = ? AND operation = ? AND input_hash = ? AND COALESCE(route, '') = ? AND status = 'done' AND code_hash = ? AND (decided_at >= ? OR EXISTS (SELECT 1 FROM confirmations w WHERE w.agent_id = confirmations.agent_id AND w.status IN ('pending', 'approved') AND json_extract(w.root, '$.capabilityId') = json_extract(confirmations.root, '$.capabilityId') AND json_extract(w.root, '$.operation') = json_extract(confirmations.root, '$.operation') AND json_extract(w.root, '$.inputHash') = json_extract(confirmations.root, '$.inputHash'))) AND json_extract(root, '$.capabilityId') = ? AND json_extract(root, '$.operation') = ? AND json_extract(root, '$.inputHash') = ? ORDER BY created_at")
      .all(agentId, capabilityId, operation, inputHash, route, code, since, root.capabilityId, root.operation, root.inputHash) as Row[];
    const r = rows.find((x) => !skip.has(x.id as string));
    return r && { id: r.id as string, result: JSON.parse((r.result as string | null) ?? "null") };
  }

  /**
   * The agent's call went through: what its hitl calls ran isn't kept for it any more (keepDone). Not while another of
   * its calls still waits for the owner, or was allowed and not run yet: a run of it again would repeat what ran.
   */
  clearDone(agentId: string, root: Pick<ConfirmationRoot, "capabilityId" | "operation" | "inputHash">) {
    const same = "json_extract(root, '$.capabilityId') = ? AND json_extract(root, '$.operation') = ? AND json_extract(root, '$.inputHash') = ?";
    this.db
      .prepare(`UPDATE confirmations SET status = 'used', result = NULL WHERE agent_id = ? AND status = 'done' AND ${same} AND NOT EXISTS (SELECT 1 FROM confirmations WHERE agent_id = ? AND status IN ('pending', 'approved') AND ${same})`)
      .run(agentId, root.capabilityId, root.operation, root.inputHash, agentId, root.capabilityId, root.operation, root.inputHash);
  }

  /** A late allow's run went through: its result, kept for the agent's next call with the same input (takeRanResult). */
  keepRanResult(id: string, result: unknown) {
    // The latest run's result is the one kept: one an earlier late run of the same agent's call kept goes.
    this.db
      .prepare("UPDATE confirmations SET status = 'used', result = NULL WHERE status = 'ran' AND id != ? AND agent_id = (SELECT agent_id FROM confirmations WHERE id = ?) AND root IS NOT NULL AND json_extract(root, '$.capabilityId') = (SELECT json_extract(root, '$.capabilityId') FROM confirmations WHERE id = ?) AND json_extract(root, '$.operation') = (SELECT json_extract(root, '$.operation') FROM confirmations WHERE id = ?) AND json_extract(root, '$.inputHash') = (SELECT json_extract(root, '$.inputHash') FROM confirmations WHERE id = ?)")
      .run(id, id, id, id, id);
    // A call that ran in that run keeps its own result (keepDone) on its record: the run's goes on a copy of it.
    const row = this.db.prepare("SELECT status FROM confirmations WHERE id = ?").get(id) as Row | undefined;
    if (row?.status === "done") {
      this.db
        .prepare("INSERT OR REPLACE INTO confirmations (id, agent_id, capability_id, operation, input_hash, input, status, created_at, decided_at, code_hash, route, root, result) SELECT ?, agent_id, capability_id, operation, input_hash, input, 'ran', created_at, decided_at, code_hash, route, root, ? FROM confirmations WHERE id = ?")
        .run(`${id}-ran`, JSON.stringify(result ?? null), id);
      return;
    }
    this.db.prepare("UPDATE confirmations SET status = 'ran', result = ? WHERE id = ?").run(JSON.stringify(result ?? null), id);
  }

  /**
   * The result a late allow's run kept for this agent's call (the agent's own call, by capability, operation and
   * input), once: given, it's spent, and not kept after. Only on the code it ran on, allowed since `since`.
   */
  takeRanResult(agentId: string, capabilityId: string, operation: string, inputHash: string, code: string, since: string): { result: unknown } | undefined {
    const r = this.db
      .prepare("SELECT id, result FROM confirmations WHERE agent_id = ? AND status = 'ran' AND json_extract(root, '$.capabilityId') = ? AND json_extract(root, '$.operation') = ? AND json_extract(root, '$.inputHash') = ? AND json_extract(root, '$.code') = ? AND decided_at >= ? ORDER BY created_at DESC LIMIT 1")
      .get(agentId, capabilityId, operation, inputHash, code, since) as Row | undefined;
    if (!r) return undefined;
    this.db.prepare("UPDATE confirmations SET status = 'used', result = NULL WHERE id = ?").run(r.id);
    return { result: JSON.parse((r.result as string | null) ?? "null") };
  }

  getConfirmation(id: string): Confirmation | undefined {
    const r = this.db.prepare("SELECT * FROM confirmations WHERE id = ?").get(id);
    return r && confirmationRow(r as Row);
  }

  setConfirmation(id: string, status: Confirmation["status"]) {
    this.db.prepare("UPDATE confirmations SET status = ?, decided_at = COALESCE(decided_at, ?) WHERE id = ?").run(status, now(), id);
  }

  pendingConfirmations(): Confirmation[] {
    return this.db.prepare("SELECT * FROM confirmations WHERE status = 'pending' ORDER BY created_at").all().map((r) => confirmationRow(r as Row));
  }

  /**
   * Drop confirmations older than `before` (pending ones expire, decided ones are spent). What a hitl call ran (status
   * "done") stays while another call of the same agent's call still waits or is allowed (findDone), and goes with it.
   */
  expireConfirmations(before: string) {
    this.db
      .prepare(`DELETE FROM confirmations WHERE created_at < ? AND NOT (status = 'done' AND EXISTS (SELECT 1 FROM confirmations w WHERE w.agent_id = confirmations.agent_id AND w.status IN ('pending', 'approved') AND w.created_at >= ? AND json_extract(w.root, '$.capabilityId') = json_extract(confirmations.root, '$.capabilityId') AND json_extract(w.root, '$.operation') = json_extract(confirmations.root, '$.operation') AND json_extract(w.root, '$.inputHash') = json_extract(confirmations.root, '$.inputHash')))`)
      .run(before, before);
  }

  /** Capability call logs are kept for a limited time (14 days by default). */
  pruneCapabilityLogs(before: string): number {
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM capability_logs WHERE at < ?").get(before) as Row).n as number;
    this.db.prepare("DELETE FROM capability_logs WHERE at < ?").run(before);
    return n;
  }

  /** Owner's Home order: ids in the order given; everything else keeps no position. */
  setHomeOrder(ids: string[]) {
    this.transaction(() => {
      this.db.prepare("UPDATE capabilities SET home_order = NULL").run();
      ids.forEach((id, i) => this.db.prepare("UPDATE capabilities SET home_order = ? WHERE id = ?").run(String(i), id));
    });
  }

  /** Lifecycle actions for the activity timeline: delete, restore, rollback, purge …, and Hewn's own (stalled, suspend). */
  addLifecycleEvent(capabilityId: string, action: "delete" | "restore" | "rollback" | "purge" | "schedule" | "start-over" | "sample" | "share" | "stalled" | "held-up" | "suspend" | "resume" | "logs" | "key-lock" | "update-undone", detail: string, actor: string, data?: Record<string, number | string>) {
    this.db.prepare("INSERT INTO lifecycle_events (capability_id, action, detail, actor, at, data) VALUES (?, ?, ?, ?, ?, ?)").run(capabilityId, action, detail, actor, now(), data ? JSON.stringify(data) : null);
  }

  /** An agent read a tool's call log: one row per agent and tool while it keeps reading (within an hour of its last), counting the reads. */
  noteLogRead(capabilityId: string, actor: string) {
    const last = this.db.prepare("SELECT rowid AS id, detail FROM lifecycle_events WHERE capability_id = ? AND action = 'logs' AND actor = ? AND at >= ? ORDER BY at DESC LIMIT 1").get(capabilityId, actor, new Date(Date.now() - 3600_000).toISOString());
    if (last) this.db.prepare("UPDATE lifecycle_events SET detail = ?, at = ? WHERE rowid = ?").run(String((Number(last.detail) || 1) + 1), now(), last.id);
    else this.addLifecycleEvent(capabilityId, "logs", "1", actor);
  }

  lifecycleEvents(limit = 500) {
    return this.db
      .prepare("SELECT * FROM lifecycle_events ORDER BY at DESC, rowid DESC LIMIT ?")
      .all(limit)
      .map((r) => {
        const x = r as Row;
        // `data`: what the line says in words, for Hewn to read rather than the words (a rollback's own from and to, #791).
        return { capabilityId: x.capability_id as string, action: x.action as string, detail: x.detail as string, actor: x.actor as string, at: x.at as string, ...(x.data ? { data: parseData(x.data as string) } : {}) };
      });
  }

  /** Point the capability at an existing version (rollback). */
  activate(id: string, version: number) {
    const v = this.getVersion(id, version)!;
    this.promote({ id, name: v.manifest.name, purpose: v.manifest.purpose, version });
  }

  /** Remove every row about a capability (permanent delete). */
  purgeCapability(id: string) {
    this.transaction(() => {
      // Attachments go first (`releaseAttachments`): shared ones move to a sibling build, the rest with their blobs.
      for (const table of ["build_context", "build_feedback"]) this.db.prepare(`DELETE FROM ${table} WHERE build_id IN (SELECT id FROM builds WHERE capability_id = ?)`).run(id);
      for (const table of ["grants", "grant_declines", "blocked_sites", "config_values", "grant_events", "access_requests", "ui_sessions", "builds", "capability_versions", "capability_logs", "confirmations", "share_links", "thread_entries"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE capability_id = ?`).run(id);
      }
      this.db.prepare("DELETE FROM capabilities WHERE id = ?").run(id);
      this.versionRows.delete(id);
      // Its failed calls (for "Ask builder to fix this"), the owner's rules for it and the license it was shared under go with it: a new tool under the id starts clean.
      this.db.prepare("DELETE FROM platform_kv WHERE key IN (?, ?, ?, ?, ?)").run(`failures:${id}`, `instructions:${id}`, `stalls:${id}`, `stalled-ops:${id}`, `share:license:${id}`);
    });
  }

  /** Builds that ended (promoted, failed, cancelled) before `before` (ISO time). */
  finishedBuildsBefore(before: string): { id: string; capabilityId: string; status: string }[] {
    return this.db
      .prepare("SELECT id, capability_id, status FROM builds WHERE status IN ('promoted', 'failed', 'cancelled') AND updated_at < ?")
      .all(before)
      .map((r) => ({ id: r.id, capabilityId: r.capability_id, status: r.status }));
  }

  /** Reserved ids that never got a version: capabilities without an active one or an archive mark. */
  unpromotedCapabilities(): string[] {
    return this.db.prepare("SELECT id FROM capabilities WHERE active_version IS NULL AND archived_at IS NULL").all().map((r) => r.id as string);
  }

  buildIdsFor(capabilityId: string): string[] {
    return this.db.prepare("SELECT id FROM builds WHERE capability_id = ?").all(capabilityId).map((r) => (r as Row).id as string);
  }

  /** Who asked for a capability's builds, each once. */
  buildRequesters(capabilityId: string): string[] {
    return this.db.prepare("SELECT DISTINCT requested_by FROM builds WHERE capability_id = ?").all(capabilityId).map((r) => (r as Row).requested_by as string);
  }

  /** The most recent build per capability (for Home badges). */
  latestBuilds(): Map<string, { id: string; status: BuildStatus; builder: string | null; discardedAt: string | null }> {
    const out = new Map<string, { id: string; status: BuildStatus; builder: string | null; discardedAt: string | null }>();
    for (const r of this.db.prepare("SELECT id, capability_id, status, builder, discarded_at FROM builds ORDER BY created_at ASC").all()) {
      const x = r as Row;
      out.set(x.capability_id, { id: x.id, status: x.status, builder: x.builder ?? null, discardedAt: x.discarded_at ?? null });
    }
    return out;
  }

  recentBuilds(limit = 20) {
    return this.db.prepare("SELECT id FROM builds ORDER BY created_at DESC LIMIT ?").all(limit).map((r) => (r as Row).id as string);
  }

  addAccessRequest(capabilityId: string, requestedBy: string, note: string) {
    this.db.prepare("INSERT INTO access_requests (capability_id, requested_by, note, created_at) VALUES (?, ?, ?, ?)").run(capabilityId, requestedBy, note, now());
  }

  accessRequests(capabilityId?: string) {
    const rows = capabilityId
      ? this.db.prepare("SELECT * FROM access_requests WHERE capability_id = ? ORDER BY created_at DESC").all(capabilityId)
      : this.db.prepare("SELECT * FROM access_requests ORDER BY created_at DESC").all();
    return rows.map((r) => ({ capabilityId: (r as Row).capability_id, requestedBy: (r as Row).requested_by, note: (r as Row).note, createdAt: (r as Row).created_at }));
  }

  clearAccessRequests(capabilityId: string) {
    this.db.prepare("DELETE FROM access_requests WHERE capability_id = ?").run(capabilityId);
  }

  getBuild(id: string): BuildRow | undefined {
    const r = this.db.prepare("SELECT * FROM builds WHERE id = ?").get(id);
    return r ? toBuild(r) : undefined;
  }

  /**
   * A build's status, kind and request, without its log or review: what Home's list of running builds needs, read
   * again for each answer while a build runs, as its log grows.
   */
  getBuildHead(id: string): Pick<BuildRow, "status" | "kind" | "request"> | undefined {
    const r = this.db.prepare("SELECT status, kind, request FROM builds WHERE id = ?").get(id);
    return r ? { status: r.status, kind: r.kind, request: JSON.parse(r.request) } : undefined;
  }

  updateBuild(id: string, patch: Partial<Pick<BuildRow, "status" | "resultVersion" | "log" | "baseVersion" | "dependsOn" | "review">>) {
    const cur = this.getBuild(id)!;
    const next = { ...cur, ...patch };
    this.db
      .prepare("UPDATE builds SET status = ?, result_version = ?, log = ?, base_version = ?, depends_on = ?, review = ?, updated_at = ? WHERE id = ?")
      .run(next.status, next.resultVersion, JSON.stringify(next.log), next.baseVersion, next.dependsOn, next.review ? JSON.stringify(next.review) : null, now(), id);
  }

  /** Put a failed build aside (its status and time stay as they were: Activity shows it where it ended). */
  discardBuild(id: string) {
    this.db.prepare("UPDATE builds SET discarded_at = ? WHERE id = ?").run(now(), id);
  }

  /** Whether any version (of any capability) is stored under this content hash. */
  versionWithHash(hash: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM capability_versions WHERE content_hash = ? LIMIT 1").get(hash);
  }

  /** Builds waiting for the owner's review, oldest first. */
  buildsInReview(): BuildRow[] {
    return this.db.prepare("SELECT * FROM builds WHERE status = 'review' ORDER BY created_at").all().map(toBuild);
  }

  /**
   * The same builds, oldest first, without their logs or reviews: of a review, only its candidate's hash and whether
   * it is a connection. Home's list reads them for every answer.
   */
  heldBuildHeads(): { id: string; capabilityId: string; kind: BuildKind; request: unknown; contentHash: string | null; connection: boolean }[] {
    return this.db
      .prepare("SELECT id, capability_id, kind, request, json_extract(review, '$.contentHash') AS content_hash, json_extract(review, '$.connection') AS connection FROM builds WHERE status = 'review' ORDER BY created_at")
      .all()
      .map((r) => ({ id: r.id, capabilityId: r.capability_id, kind: r.kind, request: JSON.parse(r.request), contentHash: r.content_hash ?? null, connection: !!r.connection }));
  }
}
