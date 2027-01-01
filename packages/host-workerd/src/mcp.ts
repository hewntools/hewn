// SPDX-License-Identifier: AGPL-3.0-or-later
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker-provider.js";
import { CallToolRequestSchema, ErrorCode, ListResourcesRequestSchema, ListToolsRequestSchema, McpError, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { type Agent, requireScope, type Scope } from "@hewntools/core/auth.ts";
import { type DocPage, docsText } from "@hewntools/core/docs.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { JSONSchema } from "@hewntools/core/manifest.ts";
import type { CapabilitySummary, ClientCheck, Platform } from "@hewntools/core/platform.ts";
import { toBase64 } from "@hewntools/core/files.ts";
import { isOwnOutput, type OwnTap, type OwnWidgetView, viewFor, viewText } from "@hewntools/core/widgets.ts";
import { OLD_SKILL_PATHS, SKILL_PATH } from "@hewntools/core/skill.ts";
import { AGENT_TOOLS, type AgentTool, SERVER_INSTRUCTIONS, WIDGET_META } from "@hewntools/spec/agents.ts";
import { newToolName, OLD_AGENT_TOOL_NAMES, OLD_TOOL_NOTE_FIELD, oldDefinition, oldToolNote } from "@hewntools/spec/agents-old.ts";
import { WIDGET_APP_MIME, WIDGET_APP_URI } from "./surface/widget-app.ts";

/** Per-call context: lets long-running tools stream progress back over the open response. */
interface CallContext {
  progress?: (message: string) => void;
  signal: AbortSignal;
}

interface Tool {
  name: string;
  title: string;
  annotations?: AgentTool["annotations"];
  scopes: Scope[];
  description: string;
  inputSchema: JSONSchema;
  /** What a successful call returns (the spec's): the result goes out as structured content too. */
  outputSchema?: JSONSchema;
  handler: (args: Record<string, any>, ctx: CallContext) => unknown;
  /** Tool `_meta` (MCP Apps: the UI resource that renders the result). */
  meta?: Record<string, unknown>;
  /** Shape the result (default: its JSON as text, and with an outputSchema the result itself as structured content). */
  format?: (result: any) => { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
}

/** A call's arguments for the log: a file list as its count and size, never the files. */
const logArgs = (args: Record<string, unknown>) =>
  JSON.stringify(Array.isArray(args.files) ? { ...args, files: `${args.files.length} files, ${Math.round(args.files.reduce((n: number, f: { content?: unknown }) => n + (typeof f?.content === "string" ? f.content.length : 0), 0) / 1024)} KB` } : args);


/** How much of what a capability says about itself agents get: its author's words, not Hewn's. */
export const AGENT_TEXT = { name: 80, purpose: 600, description: 600 };

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
/**
 * What goes with a result that shows a widget its tool draws, kept out of the result itself: its whole plain words
 * (for the model; the result's card holds them cut) and its drawing (for the widget page alone, in `_meta`).
 */
const ownShown = new WeakMap<object, { words: string; drawn: { html: string; css: string; taps: OwnTap[]; timeZone?: string; locale?: string } }>();
/** A name on one line, cut to size. */
const nameText = (s: string) => cut(s.replace(/\s+/g, " ").trim(), AGENT_TEXT.name);

/** A capability as agents see it: its name and purpose cut to size. */
const toAgent = <T extends { name: string; purpose: string }>(c: T): T => ({ ...c, name: nameText(c.name), purpose: cut(c.purpose, AGENT_TEXT.purpose) });

/**
 * "Running Log (running-log): "purpose …"" lines the agent sees in tool descriptions: the user's
 * capabilities, then their connections (the external services those capabilities use) apart. The
 * purpose is quoted (as a JSON string, so it stays on its line): the capability's words, not Hewn's.
 */
function catalog(caps: CapabilitySummary[]): string {
  if (!caps.length) return "The user has no apps yet.";
  const line = (summary: CapabilitySummary) => {
    const c = toAgent(summary);
    return `- ${c.name} (${c.id})${c.kind === "connection" ? " [connection]" : ""}: ${JSON.stringify(c.purpose)} Operations: ${c.operations.join(", ")}.${c.widgets ? ` Widgets: ${c.widgets.join(", ")}.` : ""}${c.ready ? "" : " NOT READY: needs user setup (see apps_get status)."}`;
  };
  const { capabilities, connections } = grouped(caps);
  return [
    capabilities.length ? `The user's apps right now:\n${capabilities.map(line).join("\n")}` : "The user has no apps yet (only connections).",
    connections.length && `Connections (external services the apps use; call their operations for raw data from that service, or build on them):\n${connections.map(line).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The user's capabilities and their connections, apart: what Home shows, and the services behind it. */
const grouped = (caps: CapabilitySummary[]) => ({ capabilities: caps.filter((c) => c.kind !== "connection"), connections: caps.filter((c) => c.kind === "connection") });

/**
 * Discovery: tool descriptions and server instructions name the agent's visible capabilities
 * (the catalog), so agents that drop server instructions still see them.
 */
/** The capability's icon for a widget's corner, inlined (the chat's sandbox loads nothing); a big upload falls back to the monogram. */
async function widgetIcon(platform: Platform, id: string) {
  const file = await platform.icon(id).catch(() => undefined);
  const src = file && file.data.byteLength <= 32_768 ? { kind: file.glyph ? "glyph" : "image", src: `data:${file.type};base64,${btoa(Array.from(file.data, (b) => String.fromCharCode(b)).join(""))}` } : {};
  const saturation = platform.saturationOf(id);
  return { id, name: platform.activeManifest(id).name, hue: platform.hueOf(id), ...(saturation === null ? {} : { saturation }), ...src };
}

/** Hewn's docs, from the host (its assets); undefined where it has none. */
type Docs = () => Promise<DocPage[]>;
/**
 * What waits for the owner (`inbox_list`), with links on `origin`, as `agent` may read it (only its tools' rows when it
 * is limited to some), or `unchanged` when `etag` is the answer's; undefined where the host has no Inbox.
 */
export type InboxReader = (origin?: string, agent?: Agent, etag?: string) => Promise<unknown>;

/** The server's name and Hewn's version in `initialize` (a Hewn run without one, as in tests, says so). */
const serverInfo = (version: string | undefined) => ({ name: "hewn", version: version ?? "unknown" });

/** The tools that ask Hewn's builder for a build: a running Hewn tells the agent which models it may ask for. */
const BUILDS = new Set(["apps_create", "apps_modify", "apps_add_widgets"]);

/**
 * A tool's definition as the spec has it, with what a running Hewn appends for its owner: the owner's tools on the
 * tools that list them (`catalog`), and the models this agent may ask for on the build tools (`models`). Without
 * either, the same on every machine: what `hewn mcp --inspect` lists.
 */
function definition(t: AgentTool, owner: { catalog?: string; models?: string } = {}): Pick<Tool, "name" | "title" | "annotations" | "description" | "inputSchema" | "outputSchema" | "meta"> {
  return {
    name: t.name,
    title: t.title,
    ...(t.annotations ? { annotations: t.annotations } : {}),
    description: t.description + (t.catalog && owner.catalog ? owner.catalog : "") + (BUILDS.has(t.name) && owner.models ? owner.models : ""),
    inputSchema: t.inputSchema,
    ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
    ...(t.widgetApp ? { meta: { ui: { resourceUri: WIDGET_APP_URI }, "ui/resourceUri": WIDGET_APP_URI } } : {}),
  };
}

/** A tool as tools/list sends it. */
const listed = ({ name, title, annotations, description, inputSchema, outputSchema, meta }: Pick<Tool, "name" | "title" | "annotations" | "description" | "inputSchema" | "outputSchema" | "meta">) => ({
  name,
  title,
  description,
  inputSchema: inputSchema as any,
  ...(outputSchema ? { outputSchema: outputSchema as any } : {}),
  // The title again for clients that read it there (an older revision of MCP), with the tool's promises if it makes any.
  annotations: { title, ...annotations },
  ...(meta ? { _meta: meta } : {}),
});

// An agent's words, apart from the platform's. The platform names an app's id capabilityId and another app's grant
// capability:<id>/<op>; the apps_* tools say appId and app:<id>/<op>. The tools that kept their names (widgets_show,
// schedules_*, builds_*) say the same, and through 0.5.x also take capabilityId and return it beside appId: the lines
// marked REMOVED IN 0.6.0 below, with the OLD NAMES block further down and spec/src/agents-old.ts.

/** The tools that kept their names and take an app's id: appId, or capabilityId (its old name; REMOVED IN 0.6.0). */
const TAKES_EITHER = new Set(["widgets_show", "schedules_list", "schedules_propose"]);
/** The tools that kept their names and return an app's id: appId, and capabilityId beside it (REMOVED IN 0.6.0). */
const RETURNS_BOTH = new Set(["builds_get", "builds_wait", "builds_retry", "builds_cancel", "schedules_list", "schedules_propose"]);
/** The tools whose words this maps: the apps_* tools and the ones that kept their names. */
const inAppWords = (tool: string) => tool.startsWith("apps_") || TAKES_EITHER.has(tool) || RETURNS_BOTH.has(tool);

/** A refusal written in an agent's words already: its message is left as it is. */
class AgentRefusal extends PlatformError {}

/** A call's arguments in the platform's words. */
function platformArgs(tool: string, a: Record<string, any>): Record<string, any> {
  if (tool.startsWith("apps_")) {
    if (a.capabilityId !== undefined) throw new AgentRefusal("invalid_request", `${tool} takes appId, the app's id: capabilityId is its old name`);
    const { appId, ...rest } = a;
    return appId === undefined ? rest : { ...rest, capabilityId: appId };
  }
  // REMOVED IN 0.6.0: capabilityId taken beside appId (the platform's word is what goes on, so a call with it alone is as before):
  // the check of the two goes; appId still becomes the platform's capabilityId, so the rest of the block stays.
  if (TAKES_EITHER.has(tool) && a.appId !== undefined) {
    if (a.capabilityId !== undefined && a.capabilityId !== a.appId) throw new AgentRefusal("invalid_request", "appId and capabilityId name different apps: send appId alone");
    const { appId, ...rest } = a;
    return { ...rest, capabilityId: appId };
  }
  return a;
}

/**
 * `r` with appId where it says capabilityId, and its `request` (a build's, as asked) in the same words; `keep`:
 * capabilityId stays beside appId (a tool that kept its name; REMOVED IN 0.6.0).
 */
function withAppId<T>(r: T, keep = false): T {
  if (!r || typeof r !== "object" || Array.isArray(r)) return r;
  const out = Object.fromEntries(Object.entries(r).flatMap(([k, v]) => (k === "capabilityId" ? [["appId", v], ...(keep ? [[k, v]] : [])] : [[k, v]]))) as Record<string, any>;
  if (out.request && typeof out.request === "object" && !Array.isArray(out.request)) {
    const request = withAppId(out.request, keep) as Record<string, unknown>;
    out.request = request.kind === "capability" ? { ...request, kind: "app" } : request;
  }
  return out as T;
}

/** Where Hewn names another app's grant in what it says: a grant list, and the lines that name one. */
const GRANT_WORDS = /grants$|^(userAction|instructions|log|message)$/i;
/** capability:<id>/<op> as an agent reads it: app:<id>/<op>. */
const appGrant = (s: string) => s.replace(/\bcapability:(?=[\w.-]+\/)/g, "app:");
/** The person's or the app's own data in a result: an operation's output, and the input a schedule runs with. */
const OWN_DATA = new Set(["result", "input"]);
/**
 * A result (or a refusal's details) with every grant in an agent's words, however deep: a readiness, a build's review
 * (asks, changes, allow), a log line. Never inside the person's or the app's own data (OWN_DATA).
 */
function appGrantWords<T>(v: T, key?: string): T {
  if (key !== undefined && OWN_DATA.has(key)) return v;
  if (typeof v === "string") return (key && GRANT_WORDS.test(key) ? appGrant(v) : v) as T;
  if (Array.isArray(v)) return v.map((x) => appGrantWords(x, key)) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, appGrantWords(x, k)])) as T;
  return v;
}

/**
 * A manifest or a summary in one set of words: `apps`, requires.apps and kind "app" (the apps_* tools), or `old`,
 * requires.capabilities and kind "capability" (the old tool names), whichever the platform hands out (it may hand out
 * both requires lists: each set gets its own alone).
 */
export function manifestWords<T>(m: T, words: "apps" | "old"): T {
  if (!m || typeof m !== "object") return m;
  const out: Record<string, any> = { ...(m as Record<string, any>) };
  const [kind, wrong] = words === "apps" ? ["app", "capability"] : ["capability", "app"];
  if (out.kind === wrong) out.kind = kind;
  const req = out.requires;
  if (req && typeof req === "object" && ("capabilities" in req || "apps" in req)) {
    const { capabilities, apps, ...rest } = req;
    const list = words === "apps" ? (apps ?? capabilities) : (capabilities ?? apps);
    out.requires = { ...rest, [words === "apps" ? "apps" : "capabilities"]: list };
  }
  return out as T;
}

/** A tool's result in an agent's words. */
function agentResult(tool: string, r: any): any {
  // widgets_show says appId in its own handler: its result is the key its drawing is kept under (ownShown).
  if (!inAppWords(tool) || tool === "widgets_show") return r;
  let out = r;
  if (tool === "apps_list") {
    const { capabilities, connections, ...rest } = r;
    out = { apps: capabilities.map((x: unknown) => manifestWords(x, "apps")), connections: connections.map((x: unknown) => manifestWords(x, "apps")), ...rest };
  } else if (tool === "apps_get") out = manifestWords(r, "apps");
  else if (tool === "schedules_list") out = Array.isArray(r) ? r.map((x) => withAppId(x, true)) : r;
  else out = withAppId(r, RETURNS_BOTH.has(tool));
  return appGrantWords(out);
}

/**
 * The refusals whose message and details carry what an app wrote or asks for (its thrown error, its own input's fields
 * and output): they are never put in other words, since a field of the app's may well be named capabilityId.
 */
const APPS_OWN_WORDS = new Set(["operation_failed", "invalid_input", "invalid_output"]);
/** Whether a refusal is Hewn's own words, about the call, which an agent reads in its tool's words. */
const hewnRefusal = (e: PlatformError) => !(e instanceof AgentRefusal) && !APPS_OWN_WORDS.has(e.code);

/** A refusal in an agent's words: the platform's message names the id and the grants in the platform's words. */
const agentMessage = (tool: string, message: string) => (inAppWords(tool) ? appGrant(tool.startsWith("apps_") ? message.replace(/\bcapabilityId\b/g, "appId") : message) : message);

// ---- OLD NAMES. The capabilities_* tools, renamed apps_* in 0.5.0, answered through 0.5.x. REMOVED IN 0.6.0, with
// spec/src/agents-old.ts. A call to an old name runs its new tool in the old words: capabilityId in, the old result
// out (capabilityId, the list's capabilities, capability:<id>/<op> grants), and the note that it goes. ----

/** An old name's result in the old words, where the platform hands out the new ones too (a manifest's). */
function oldResult(tool: string, r: any): any {
  if (tool === "apps_get") return manifestWords(r, "old");
  if (tool === "apps_pack" && r && typeof r.next === "string") return { ...r, next: oldWords(r.next) };
  if (tool === "apps_list") return { ...r, capabilities: r.capabilities.map((x: unknown) => manifestWords(x, "old")), connections: r.connections.map((x: unknown) => manifestWords(x, "old")) };
  return r;
}

/** Hewn's own words, in a pack's next step or a refusal, as an old name says them: capabilities_*, capabilityId. */
const NEW_NAMES = new RegExp(`\\b(${Object.values(OLD_AGENT_TOOL_NAMES).join("|")})\\b`, "g");
function oldWords(s: string): string {
  const back = Object.fromEntries(Object.entries(OLD_AGENT_TOOL_NAMES).map(([o, n]) => [n, o]));
  return s.replace(NEW_NAMES, (n) => back[n] ?? n).replace(/\bappId\b/g, "capabilityId");
}

/** An old name's arguments: capabilityId, as before. appId is the new tool's word, so it is refused, never ignored. */
function oldArgs(old: string, a: Record<string, any>): Record<string, any> {
  if (a.appId !== undefined) throw new AgentRefusal("invalid_request", `${old} takes capabilityId: appId belongs to ${OLD_AGENT_TOOL_NAMES[old]}`);
  return a;
}

/** Whether tools/list shows the old names too. The owner's switch: by default only the apps_* names are listed. */
export const LIST_OLD_NAMES = false;

/** The old names' definitions, each after its new tool's, for a list that shows both. */
const withOldNames = <T extends Pick<AgentTool, "name" | "title" | "description" | "inputSchema" | "outputSchema">>(tools: T[]): T[] =>
  tools.flatMap((t) => {
    const old = Object.keys(OLD_AGENT_TOOL_NAMES).find((o) => OLD_AGENT_TOOL_NAMES[o] === t.name);
    return old ? [t, oldDefinition(t, old)] : [t];
  });

/**
 * An old name's answer, for a tool that shapes its own (capabilities_check): the note as a field of its own in the
 * structured content, and as a last text part. Every other result carries it as a field (the call handler).
 */
function withOldNote<T extends { content: any[]; structuredContent?: Record<string, unknown> }>(out: T, old: string): T {
  const note = oldToolNote(old);
  return { ...out, content: [...out.content, { type: "text", text: note }], ...(out.structuredContent ? { structuredContent: { ...out.structuredContent, [OLD_TOOL_NOTE_FIELD]: note } } : {}) };
}
// ---- end of OLD NAMES ----

function platformTools(platform: Platform, agent: Agent, caps: CapabilitySummary[], docs?: Docs, origin?: () => string | undefined, inbox?: InboxReader): Tool[] {
  const known = `\n\n${catalog(caps)}`;
  // The tools themselves (names, scopes, descriptions, input schemas) are the spec's; these run them.
  const run: Record<string, Pick<Tool, "handler" | "format">> = {
    apps_list: { handler: (a) => grouped(platform.list(agent, a).map(toAgent)) },
    apps_get: {
      handler: (a) => {
        const got = platform.get(agent, a.capabilityId);
        const m = { ...toAgent(got), operations: got.operations.map((o) => ({ ...o, description: cut(o.description, AGENT_TEXT.description) })) };
        // For an agent that can change it: the changes on their way, which a new one lands after.
        const coming = agent.scopes.has("modify") ? platform.changesComing(agent, a.capabilityId) : [];
        return coming.length ? { ...m, changesComing: coming.map(({ buildId, kind, status, request }) => ({ buildId, kind, status, request })) } : m;
      },
    },
    apps_invoke: { handler: (a) => platform.invoke(agent, a as any) },
    widgets_show: {
      handler: async (a) => {
        const r = await platform.widget(agent, a.capabilityId, a.widget, a.input ?? {});
        const sizes = platform.activeManifest(a.capabilityId).widgets?.find((w) => w.name === a.widget)?.sizes ?? ["medium"];
        // A size the agent names, if the widget offers it; else the largest it offers (the maintainer's ruling: a chat
        // gets the biggest).
        const size = sizes.includes(a.size) ? a.size : ((["large", "medium", "small", "strip"] as const).find((s) => sizes.includes(s)) ?? sizes[0]);
        // A widget its tool draws: the model gets its words, never its markup. It reads all of them; the result's
        // card holds what a text card may (280 characters), for a client whose page gets no drawing. The drawing
        // itself (the filled layout, its CSS, its taps) travels in the result's `_meta`, which a client hands to the
        // widget page and not to the model (hewn #267).
        const own = isOwnOutput(r.view) ? (viewFor(r.view, size) as OwnWidgetView) : undefined;
        const words = own ? viewText("", r.view, size).trim() || r.title : undefined;
        const view = words !== undefined ? { template: "text" as const, text: cut(words, 280) } : r.view;
        // appId, with capabilityId (its old name) beside it: REMOVED IN 0.6.0, `withAppId(r, true)` becomes `withAppId(r)`.
        const shown = { ...withAppId(r, true), view, ...(own ? { own: true } : {}), icon: await widgetIcon(platform, a.capabilityId), input: a.input ?? {}, size };
        if (own && words !== undefined) ownShown.set(shown, { words, drawn: { html: own.html, css: own.css, taps: own.taps ?? [], ...(own.timeZone ? { timeZone: own.timeZone } : {}), ...(own.locale ? { locale: own.locale } : {}) } });
        return shown;
      },
      format: (r) => {
        const own = ownShown.get(r);
        return { content: [{ type: "text", text: own ? `${r.title}\n${own.words}` : viewText(r.title, r.view, r.size) }], structuredContent: r, ...(own ? { _meta: { [WIDGET_META]: own.drawn } } : {}) };
      },
    },
    apps_logs: { handler: (a) => platform.callLog(agent, a.capabilityId, { n: a.n, operation: a.operation, confirmationId: a.confirmationId }) },
    apps_create: { handler: (a) => platform.create(agent, a as any) },
    apps_modify: { handler: (a) => platform.modify(agent, a as any) },
    apps_add_widgets: { handler: (a) => platform.addWidgets(agent, a as any) },
    apps_request_access: { handler: (a) => platform.requestAccess(agent, a.capabilityId, a.note) },
    schedules_list: {
      handler: (a) => platform.listSchedules(agent, a.capabilityId),
      // Structured content is an object: the list goes in one, and the text stays the list, as it always was.
      format: (r) => ({ content: [{ type: "text", text: JSON.stringify(r, null, 2) }], structuredContent: { schedules: r } }),
    },
    schedules_propose: { handler: (a) => platform.proposeSchedule(agent, a as any) },
    builds_get: { handler: (a) => platform.getBuild(agent, a.buildId) },
    builds_wait: {
      handler: (a, ctx) =>
        platform.waitForBuild(agent, a.buildId, {
          timeoutMs: (a.timeoutSeconds ?? 600) * 1000,
          onEvent: ctx.progress,
          signal: ctx.signal,
        }),
    },
    builds_retry: { handler: (a) => platform.retryBuild(agent, a.buildId) },
    builds_cancel: { handler: (a) => platform.cancelBuild(agent, a.buildId) },
    apps_pack: {
      // The download link on the address the client reached this Hewn at (else its path only).
      handler: async (a) => {
        const p = await platform.pack(agent, a);
        const at = origin?.();
        return p.download && at ? { ...p, download: { url: `${at}${p.download.path}`, expiresAt: p.download.expiresAt } } : p;
      },
    },
    apps_check: {
      handler: (a) => platform.checkFiles(agent, a),
      // The check's text first (what passed and failed, what to fix), then its renders as images; their names, in that order, in structuredContent (no image data there: a client may show it to the model as text).
      // The report goes in structuredContent too: Claude Code shows its model structuredContent in place of the text.
      format: (r: ClientCheck) => ({
        content: [{ type: "text", text: r.text }, ...r.images.map((i) => ({ type: "image" as const, data: toBase64(i.png), mimeType: "image/png" }))],
        structuredContent: { passed: r.passed, report: r.text, failures: r.failures, warnings: r.warnings, defects: r.defects, screenshots: r.images.map((i) => i.name) },
      }),
    },
    apps_submit: { handler: (a) => platform.submitFiles(agent, a) },
    inbox_list: {
      // The owner's Inbox, read as the web client reads it: the scope is the gate (the tool is offered only with it).
      handler: (a) => {
        requireScope(agent, "inbox");
        if (!inbox) throw new PlatformError("not_found", "this Hewn has no Inbox to read");
        if (a.etag !== undefined && (typeof a.etag !== "string" || a.etag.length > 100)) throw new PlatformError("invalid_request", "etag: the etag of an earlier answer");
        return inbox(origin?.(), agent, a.etag as string | undefined);
      },
    },
    hewn_docs: {
      // The Skill is a page of its own (listed, and read by name), out of the search: its text is the brief's, which is searched already.
      handler: async (a) => {
        const pages = docs ? await docs() : [];
        // Made from the brief only when it's read: a search never needs it.
        let text: string | undefined;
        const skill = { name: SKILL_PATH, get text() { return (text ??= platform.skill()); } };
        // The Skill's old page name (build-a-hewn-tool) reads the same page. REMOVED IN 0.6.0.
        const page = a.page && OLD_SKILL_PATHS.includes(a.page) ? SKILL_PATH : a.page;
        return docsText(a.query && !page ? pages : [...pages, ...(pages.length ? [skill] : [])], { query: a.query, page });
      },
      format: (text: string) => ({ content: [{ type: "text", text }] }),
    },
  };
  // Build tools say which models this agent may ask for (the owner ticks them in Settings › AI).
  const models = `\n\nModels you may ask for (model): ${platform.agentModelChoices().join(", ")}.`;
  return AGENT_TOOLS.map((t) => {
    const impl = run[t.name];
    if (!impl) throw new Error(`no handler for the spec's tool ${t.name}`);
    return { ...definition(t, { catalog: known, models }), scopes: [...t.scopes], ...impl };
  });
}

/** The agent's tools right now: filtered by scope, with its visible capabilities in the descriptions. */
export function toolsFor(platform: Platform, agent: Agent, docs?: Docs, origin?: () => string | undefined, inbox?: InboxReader): Tool[] {
  const caps = agent.scopes.has("discover") ? platform.list(agent) : [];
  return platformTools(platform, agent, caps, docs, origin, inbox).filter((t) => t.scopes.some((s) => agent.scopes.has(s)));
}

/** What the agent's tool list looks like: when it changes, the session gets tools/list_changed. */
export const toolSignature = (platform: Platform, agent: Agent) => JSON.stringify(toolsFor(platform, agent).map((t) => [t.name, t.description]));

/**
 * One MCP server per session, for the authenticated agent. `agent()` is read per request, so
 * scope changes apply mid-session; tools are listed fresh each time.
 */
export function createMcpServer(platform: Platform, agent: () => Agent, log: (line: string) => void = (l) => console.error(l), opts: { widgetHtml?: () => Promise<string>; docs?: Docs; origin?: () => string | undefined; listChanged?: boolean; inbox?: InboxReader; listOldNames?: boolean } = {}): Server {
  const caps = agent().scopes.has("discover") ? platform.list(agent()) : [];
  const instructions = `${SERVER_INSTRUCTIONS}\n\n${catalog(caps)}`;
  // cfworker validation: no eval, so the same server runs on workerd.
  const server = new Server(
    serverInfo(platform.version),
    { capabilities: { tools: opts.listChanged === false ? {} : { listChanged: true }, ...(opts.widgetHtml ? { resources: {} } : {}) }, instructions, jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );

  const listOld = opts.listOldNames ?? LIST_OLD_NAMES;
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = toolsFor(platform, agent());
    return { tools: (listOld ? withOldNames(tools) : tools).map(listed) };
  });

  // MCP Apps: the one UI resource, platform code that draws widgets_show results in the chat.
  const widgetHtml = opts.widgetHtml;
  if (widgetHtml) {
    const resource = { uri: WIDGET_APP_URI, name: "Hewn widget", description: "Draws a Hewn widget (widgets_show) in the chat.", mimeType: WIDGET_APP_MIME };
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [resource] }));
    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      if (req.params.uri !== WIDGET_APP_URI) throw new McpError(ErrorCode.InvalidParams, `unknown resource ${req.params.uri}`);
      // No network: everything is inlined, so the host's CSP can stay closed.
      return { contents: [{ uri: WIDGET_APP_URI, mimeType: WIDGET_APP_MIME, text: await widgetHtml(), _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false } } }] };
    });
  }

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const { name, arguments: args = {} } = req.params;
    const who = agent();
    // An old name (capabilities_*) runs its new tool, in the old words. REMOVED IN 0.6.0.
    const renamed = newToolName(name);
    log(`[${new Date().toISOString()}] ${who.id} ${name}${renamed ? ` (old name of ${renamed})` : ""} ${logArgs(args)}`);
    const tool = toolsFor(platform, who, opts.docs, opts.origin, opts.inbox).find((t) => t.name === (renamed ?? name));
    try {
      if (!tool) throw new PlatformError("not_found", `unknown tool ${name}`);
      const token = req.params._meta?.progressToken;
      let n = 0;
      const progress =
        token === undefined
          ? undefined
          : (message: string) =>
              void extra
                .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++n, message: !renamed && inAppWords(tool.name) ? appGrant(message) : message } })
                .catch(() => {});
      const raw = await tool.handler(renamed ? oldArgs(name, args) : platformArgs(tool.name, args), { progress, signal: extra.signal });
      let result = renamed ? oldResult(tool.name, raw) : agentResult(tool.name, raw);
      if (tool.format) return renamed ? withOldNote(tool.format(result), name) : tool.format(result);
      if (renamed && result && typeof result === "object" && !Array.isArray(result)) result = { ...result, [OLD_TOOL_NOTE_FIELD]: oldToolNote(name) };
      // The text for apps that read only text; the same result as structured content where the spec gives its shape.
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], ...(tool.outputSchema ? { structuredContent: result as Record<string, unknown> } : {}) };
    } catch (e) {
      const err =
        e instanceof PlatformError
          ? {
              error: e.code,
              message: !tool || !hewnRefusal(e) ? e.message : renamed ? oldWords(e.message) : agentMessage(tool.name, e.message),
              details: tool && !renamed && hewnRefusal(e) && inAppWords(tool.name) ? appGrantWords(e.details) : e.details,
            }
          : { error: "internal", message: (e as Error).message };
      log(`  -> ${err.error}: ${err.message}`);
      return { isError: true, content: [{ type: "text", text: JSON.stringify(renamed ? { ...err, [OLD_TOOL_NOTE_FIELD]: oldToolNote(name) } : err, null, 2) }] };
    }
  });

  return server;
}

/** What `hewn mcp --inspect` answers a tool call with. */
export const INSPECT_REFUSAL = "This only lists Hewn's tools: to use them, connect your agent to your own Hewn (see https://docs.hewn.tools/agents/).";

/**
 * `hewn mcp --inspect`: Hewn's agent tools as every Hewn defines them, for a directory that reads a server's tool
 * list. No platform, no owner: initialize and tools/list answer, and a tool call is refused (INSPECT_REFUSAL).
 * `version`: the CLI's.
 */
export function inspectServer(version: string): Server {
  const server = new Server(serverInfo(version), { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });
  const tools = AGENT_TOOLS.map((t) => definition(t));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (LIST_OLD_NAMES ? withOldNames(tools) : tools).map(listed) }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({ isError: true, content: [{ type: "text", text: INSPECT_REFUSAL }] }));
  return server;
}
