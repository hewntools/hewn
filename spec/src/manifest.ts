// SPDX-License-Identifier: Apache-2.0
// The manifest (app.json): an app's public, machine-readable description. The host validates
// it before any version is installed or promoted. JSON Schema: ../schemas/app.schema.json.
// Before ABI 2.9 the file was capability.json and `requires.apps` was `requires.capabilities`: Hewn reads both names
// through Hewn 0.5.x (a folder with both files, or a manifest with both fields, is refused), and ABI 3.0 (Hewn 0.6.0) removes the old ones.

/** The manifest's file name (ABI 2.9). */
export const MANIFEST_FILE = "app.json";
/** @deprecated The manifest's file name before ABI 2.9, still read through Hewn 0.5.x; removed in ABI 3.0 (Hewn 0.6.0). Use MANIFEST_FILE. */
export const OLD_MANIFEST_FILE = "capability.json";

/**
 * Platform-owned runtime profiles. A manifest names one; never an arbitrary command.
 * "isolate" (ABI v2: a JS bundle in a V8 isolate) is the only one. Process and container profiles
 * may come later.
 */
export const RUNTIME_PROFILES = ["isolate"] as const;
export type RuntimeProfile = "isolate";

export type JSONSchema = Record<string, any>;
export const SIDE_EFFECTS = ["read", "write", "destructive"] as const;
export type SideEffect = (typeof SIDE_EFFECTS)[number];

export interface OperationManifest {
  name: string;
  description: string;
  /** Operation contract major version. Breaking changes require a new number. */
  version: number;
  inputSchema: JSONSchema;
  outputSchema: JSONSchema;
  sideEffect: SideEffect;
  /**
   * hitl (ABI 2.9, "human in the loop"): the operation acts in the owner's name, so it waits for the owner unless they
   * started the call (Run, the CLI or the page of the tool). A flag on a write or destructive operation; a read one with it is refused.
   */
  hitl?: boolean;
  /**
   * Deprecated (ABI 2.1): still works, but callers should move to `replacement`
   * ("op@N" here, or "capability-id/op@N"). A later version may remove it once nothing that
   * the platform knows of (capabilities, schedules) uses it.
   */
  deprecated?: { replacement?: string; note?: string };
  /**
   * For a hitl operation only (ABI 2.9; any other is refused): the words the owner is asked in Hewn when its call waits: a `title` ("Post issue on
   * {repo}?"), an optional `summary` line and the `action` on the button ("Post"). A `{name}` is the call's input
   * property of that name, on one line, cut short when long. Without it: the operation's name as a question, and Run.
   */
  confirm?: { title: string; summary?: string; action?: string };
}

/** Where an installed app came from (ABI 2.5). */
export interface AppSource {
  /** The tool's id where it was exported. */
  id: string;
  /** Its name there. */
  name?: string;
  /** Its version there. */
  version: number;
  /** That version's content hash. */
  hash: string;
  from: "file" | "link" | "hub";
  /** The host a link was on. */
  host?: string;
}

/** One step of getting a connection's secret (ABI 2.9): a sentence, a link to where it's done, a value to copy there. */
export interface SecretStep {
  /** One sentence. With a `link`, the words in [ ] carry it ("Open [BotFather], and press Start."); none marked, all of it. */
  text: string;
  /** An https address the step opens. */
  link?: string;
  /**
   * What the sheet offers to copy at this step: `bot_username`, a fresh, likely-free Telegram bot username;
   * `sign_in_code` (ABI 2.9), the code a sign-in step returned (`needs_input`'s `code`).
   */
  suggest?: SecretSuggestion;
}
export const SECRET_SUGGESTIONS = ["bot_username", "sign_in_code"] as const;

/** A connection's secret (ABI 2.1; `steps`, `afterSave`, `label`, `optional`, `operations` and `signIn` since 2.9). */
export interface SecretRequirement {
  name: string;
  description: string;
  /** How to get it, as short numbered steps the sheets show. */
  steps?: SecretStep[];
  /** One sentence under the paste box (or the sign-in's last step), for what's left once it's saved. */
  afterSave?: string;
  /**
   * Kept for its maker, never shown: with two or more secrets each is named from its key in words ("GitHub secret
   * (Post)"), with one "GitHub secret".
   */
  label?: string;
  /** The connection is ready without it: nothing asks for it, and it's added when the owner chooses. */
  optional?: boolean;
  /** Only these operations of the connection ("name@N"), and its sign-in step, are given it and may update it. */
  operations?: string[];
  /** Filled by the connection's sign-in step (`connect@N`) through the sign-in dialog, never pasted. */
  signIn?: boolean;
}
export type SecretSuggestion = (typeof SECRET_SUGGESTIONS)[number];

/** @deprecated Since ABI 2.9 its name is AppSource; this one is removed in ABI 3.0 (Hewn 0.6.0). */
export type ToolSource = AppSource;

/** Another app whose operations this one calls (`requires.apps`, ABI 2.9; `requires.capabilities` before). */
export interface AppRequirement {
  id: string;
  operations: string[];
  hub?: string;
  minVersion?: number;
  optional?: boolean;
}

export interface AppManifest {
  id: string;
  name: string;
  purpose: string;
  description?: string;
  /** Lowest Hewn ABI (`major.minor`) the capability needs. Missing means 2.0 (see ABI). */
  abi?: string;
  /**
   * "connection" (ABI 2.1): wraps one external service and is the only kind that may hold
   * credentials (`requires.secrets`). Other apps reach the service through its operations.
   * Default "app" (ABI 2.9; "capability" before, still taken through Hewn 0.5.x).
   */
  kind?: "app" | "capability" | "connection";
  /** Platform-owned runtime profile. Defaults to "isolate", the only one. */
  runtime?: (typeof RUNTIME_PROFILES)[number];
  /** Tile colour for the app icon (OKLCH hue, 0–359). The design system derives tile and glyph shades from it. */
  hue?: number;
  /** How colourful the tile is, in percent of the design system's chroma (0–150, default 100); 0 is black or white on grey. Since ABI 2.4. */
  saturation?: number;
  /**
   * Where an installed tool came from (ABI 2.5): the tool and version it was exported from, and how
   * it arrived (a file, a link with its host, or the hub). The host writes it at install and keeps
   * it on every later version; a builder's value is replaced.
   */
  source?: AppSource;
  /**
   * The license the tool is shared under (ABI 2.7): an SPDX id such as "MIT" or "Apache-2.0", or an expression of
   * them. Unset: all rights reserved. The host writes it when the owner shares the tool, with a LICENSE file beside
   * the manifest; a builder leaves it alone.
   */
  license?: string;
  /**
   * The service's own site (ABI 2.9), an https address such as "https://telegram.org": a connection's page links to it
   * under its name, for the owner to manage their account or make a new key there.
   */
  link?: string;
  /**
   * Its sample data, removable (ABI 2.9): the operations that count and remove the rows its sample data put in, each
   * "name@N". A sample replay's calls have `ctx.sample` true, so the tool marks what they write; `count` (a read)
   * returns `{ rows }`, how many marked rows are left, and `remove` (destructive) deletes those, and only those,
   * returning `{ removed }`. The app's Info shows Remove sample data while `rows` is above 0, and agents call `remove` as any
   * operation.
   */
  sampleData?: { count: string; remove: string };
  /**
   * Non-secret settings the owner fills in (ABI 2.1), e.g. a site URL. Code reads them as
   * `ctx.config.NAME`; `requires.hosts` may name one as `config:NAME` (its host). `suggested`
   * (ABI 2.6): the value the setup form opens with, for a setting with an obvious answer. The
   * owner confirms it by saving; until then the tool isn't ready. Never a default the host fills in.
   */
  config?: { name: string; description: string; suggested?: string }[];
  /** Authority the implementation needs. Usable only once the user grants it. */
  requires?: {
    /**
     * A connection's credentials. `steps` (ABI 2.9): how to get one, as short numbered steps the setup sheets show above
     * the paste box, each a sentence with an optional `link` (https). A step's `suggest` makes the sheet offer a value
     * to copy at that step: `bot_username`, a fresh, likely-free Telegram bot username such as `hewn_family_k7q2m_bot`.
     * `afterSave` (ABI 2.9): one sentence under the paste box, for what's left to do once it's saved ("Once it's saved,
     * open its page to pair your chat."). `label`, `optional`, `operations` and `signIn` (ABI 2.9): a second secret the
     * connection works without, given only to some of its operations, and filled by its sign-in step (SecretRequirement).
     */
    secrets?: SecretRequirement[];
    /** Hostnames reachable over HTTPS (443) or HTTP; "*.example.com" allowed; "config:NAME" = the host in that config value. */
    hosts?: string[];
    /**
     * Other apps' operations this one calls, pinned "name@version" (ABI 2.9; `capabilities` before). `hub` and
     * `minVersion` (ABI 2.5): the app it builds on is "<publisher>/<slug>" on the hub, at least that version;
     * the host fills them in when the app is published. `optional` (ABI 2.9): the app works without
     * this one. It is ready while this one is missing or not allowed yet, and a call to it then fails
     * with an error that names it, for the calling code to catch and go on without it.
     */
    apps?: AppRequirement[];
    /** @deprecated `requires.apps` before ABI 2.9, still read through Hewn 0.5.x (never both in one manifest); removed in ABI 3.0 (Hewn 0.6.0). */
    capabilities?: AppRequirement[];
    /**
     * A model the platform runs for it (ABI 2.2): `ctx.model.generate`. A portable tier (the
     * owner maps tiers to models) or one pinned "<provider>/<model-id>". `input` lists what the
     * prompts carry ("image" needs a model that takes images).
     */
    model?: ModelRequirement;
  };
  tags?: string[];
  operations: OperationManifest[];
  ui?: { available: boolean };
  /** Widgets (ABI 2.3): read operations whose output the platform draws on Home and in agent chats. */
  widgets?: WidgetManifest[];
}

/** @deprecated Since ABI 2.9 its name is AppManifest; this one is removed in ABI 3.0 (Hewn 0.6.0). */
export type CapabilityManifest = AppManifest;

/**
 * A widget's sizes, smallest first. On Home's grid (columns × rows): strip 2 × 1, small 2 × 2, medium 4 × 2, large 4 × 4.
 * "strip" (ABI 2.8) is only for a widget the tool draws itself (`layout`).
 */
export const WIDGET_SIZES = ["strip", "small", "medium", "large"] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];

export interface WidgetManifest {
  name: string;
  /** Bumped when the widget's meaning changes. */
  version: number;
  title: string;
  description?: string;
  /** The read operation that returns the view model, "name@N" (see widgets.ts). */
  operation: string;
  sizes: WidgetSize[];
  /** Interval refresh while Home is open ("15m", "1h"…). Event refresh arrives with events. */
  refresh?: { every?: string };
  /** Where a tap goes: "ui" or "ui#section" (the capability's UI). Default: its page in Hewn. */
  open?: string;
  /**
   * A widget the tool draws itself (ABI 2.8): a file of the tool's, "ui/widgets/<name>.html", with a `<style>` and a
   * `<template data-size="…">` for each size it offers. Hewn fills it with what `operation` returns (see widgets.ts) and
   * shows it in a frame where no script of the tool's runs. Without it, the operation returns a card's view model.
   * A part of the layout can take a tap (ABI 2.8): `data-run` with `data-input`, `data-open` or `data-show` on an element.
   */
  layout?: string;
}

export const MODEL_TIERS = ["light", "standard", "strong", "max"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
export const MODEL_PROVIDERS = ["anthropic", "openai", "openrouter"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];
export interface ModelRequirement {
  tier?: ModelTier;
  model?: string;
  input?: ("text" | "image")[];
}
/** What a connection's required `health@1` reports. The platform calls it for the Connections page. */
export const HEALTH_STATUSES = ["connected", "expired", "broken"] as const;
/**
 * A connection's optional `connect` operation: the owner's sign-in step (e.g. email + password,
 * then a code), run only by the owner in Hewn. It stores what it obtains with ctx.updateSecret.
 * "needs_input" asks for another step: `message`, `inputSchema` (the next fields), `state` (sent back), and since ABI
 * 2.9 `code` (a code the owner types on the service's page, shown with Copy) and `link` (an https address for that
 * page, shown with its host).
 */
export const CONNECT_OUTPUT: JSONSchema = { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "needs_input"] } } };
/** What a tool's `sampleData.count` returns (ABI 2.9): how many rows its sample data put in are left. */
export const SAMPLE_COUNT_OUTPUT: JSONSchema = { type: "object", required: ["rows"], properties: { rows: { type: "integer", minimum: 0 } } };
/** What a tool's `sampleData.remove` returns (ABI 2.9): how many rows it deleted. */
export const SAMPLE_REMOVE_OUTPUT: JSONSchema = { type: "object", required: ["removed"], properties: { removed: { type: "integer", minimum: 0 } } };
export const HEALTH_OUTPUT: JSONSchema = { type: "object", required: ["status"], properties: { status: { type: "string", enum: [...HEALTH_STATUSES] } } };
