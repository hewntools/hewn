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
    return `- ${c.name} (${c.id})${c.kind === "connection" ? " [connection]" : ""}: ${JSON.stringify(c.purpose)} Operations: ${c.operations.join(", ")}.${c.widgets ? ` Widgets: ${c.widgets.join(", ")}.` : ""}${c.ready ? "" : " NOT READY: needs user setup (see capabilities_get status)."}`;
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
const BUILDS = new Set(["capabilities_create", "capabilities_modify", "capabilities_add_widgets"]);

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

function platformTools(platform: Platform, agent: Agent, caps: CapabilitySummary[], docs?: Docs, origin?: () => string | undefined, inbox?: InboxReader): Tool[] {
  const known = `\n\n${catalog(caps)}`;
  // The tools themselves (names, scopes, descriptions, input schemas) are the spec's; these run them.
  const run: Record<string, Pick<Tool, "handler" | "format">> = {
    capabilities_list: { handler: (a) => grouped(platform.list(agent, a).map(toAgent)) },
    capabilities_get: {
      handler: (a) => {
        const got = platform.get(agent, a.capabilityId);
        const m = { ...toAgent(got), operations: got.operations.map((o) => ({ ...o, description: cut(o.description, AGENT_TEXT.description) })) };
        // For an agent that can change it: the changes on their way, which a new one lands after.
        const coming = agent.scopes.has("modify") ? platform.changesComing(agent, a.capabilityId) : [];
        return coming.length ? { ...m, changesComing: coming.map(({ buildId, kind, status, request }) => ({ buildId, kind, status, request })) } : m;
      },
    },
    capabilities_invoke: { handler: (a) => platform.invoke(agent, a as any) },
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
        const shown = { ...r, view, ...(own ? { own: true } : {}), icon: await widgetIcon(platform, a.capabilityId), input: a.input ?? {}, size };
        if (own && words !== undefined) ownShown.set(shown, { words, drawn: { html: own.html, css: own.css, taps: own.taps ?? [], ...(own.timeZone ? { timeZone: own.timeZone } : {}), ...(own.locale ? { locale: own.locale } : {}) } });
        return shown;
      },
      format: (r) => {
        const own = ownShown.get(r);
        return { content: [{ type: "text", text: own ? `${r.title}\n${own.words}` : viewText(r.title, r.view, r.size) }], structuredContent: r, ...(own ? { _meta: { [WIDGET_META]: own.drawn } } : {}) };
      },
    },
    capabilities_logs: { handler: (a) => platform.callLog(agent, a.capabilityId, { n: a.n, operation: a.operation, confirmationId: a.confirmationId }) },
    capabilities_create: { handler: (a) => platform.create(agent, a as any) },
    capabilities_modify: { handler: (a) => platform.modify(agent, a as any) },
    capabilities_add_widgets: { handler: (a) => platform.addWidgets(agent, a as any) },
    capabilities_request_access: { handler: (a) => platform.requestAccess(agent, a.capabilityId, a.note) },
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
    capabilities_pack: {
      // The download link on the address the client reached this Hewn at (else its path only).
      handler: async (a) => {
        const p = await platform.pack(agent, a);
        const at = origin?.();
        return p.download && at ? { ...p, download: { url: `${at}${p.download.path}`, expiresAt: p.download.expiresAt } } : p;
      },
    },
    capabilities_check: {
      handler: (a) => platform.checkFiles(agent, a),
      // The check's text first (what passed and failed, what to fix), then its renders as images; their names, in that order, in structuredContent (no image data there: a client may show it to the model as text).
      // The report goes in structuredContent too: Claude Code shows its model structuredContent in place of the text.
      format: (r: ClientCheck) => ({
        content: [{ type: "text", text: r.text }, ...r.images.map((i) => ({ type: "image" as const, data: toBase64(i.png), mimeType: "image/png" }))],
        structuredContent: { passed: r.passed, report: r.text, failures: r.failures, warnings: r.warnings, defects: r.defects, screenshots: r.images.map((i) => i.name) },
      }),
    },
    capabilities_submit: { handler: (a) => platform.submitFiles(agent, a) },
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
        // The Skill's old page name (build-a-hewn-tool, until 0.5.x ends) reads the same page.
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
export function createMcpServer(platform: Platform, agent: () => Agent, log: (line: string) => void = (l) => console.error(l), opts: { widgetHtml?: () => Promise<string>; docs?: Docs; origin?: () => string | undefined; listChanged?: boolean; inbox?: InboxReader } = {}): Server {
  const caps = agent().scopes.has("discover") ? platform.list(agent()) : [];
  const instructions = `${SERVER_INSTRUCTIONS}\n\n${catalog(caps)}`;
  // cfworker validation: no eval, so the same server runs on workerd.
  const server = new Server(
    serverInfo(platform.version),
    { capabilities: { tools: opts.listChanged === false ? {} : { listChanged: true }, ...(opts.widgetHtml ? { resources: {} } : {}) }, instructions, jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(platform, agent()).map(listed) }));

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
    log(`[${new Date().toISOString()}] ${who.id} ${name} ${logArgs(args)}`);
    const tool = toolsFor(platform, who, opts.docs, opts.origin, opts.inbox).find((t) => t.name === name);
    try {
      if (!tool) throw new PlatformError("not_found", `unknown tool ${name}`);
      const token = req.params._meta?.progressToken;
      let n = 0;
      const progress =
        token === undefined
          ? undefined
          : (message: string) =>
              void extra
                .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++n, message } })
                .catch(() => {});
      const result = await tool.handler(args, { progress, signal: extra.signal });
      if (tool.format) return tool.format(result);
      // The text for apps that read only text; the same result as structured content where the spec gives its shape.
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], ...(tool.outputSchema ? { structuredContent: result as Record<string, unknown> } : {}) };
    } catch (e) {
      const err =
        e instanceof PlatformError
          ? { error: e.code, message: e.message, details: e.details }
          : { error: "internal", message: (e as Error).message };
      log(`  -> ${err.error}: ${err.message}`);
      return { isError: true, content: [{ type: "text", text: JSON.stringify(err, null, 2) }] };
    }
  });

  return server;
}

/** What `hewn mcp --inspect` answers a tool call with. */
export const INSPECT_REFUSAL = "This only lists Hewn's tools: to use them, connect your agent to your own Hewn (see https://docs.hewn.tools/agents).";

/**
 * `hewn mcp --inspect`: Hewn's agent tools as every Hewn defines them, for a directory that reads a server's tool
 * list. No platform, no owner: initialize and tools/list answer, and a tool call is refused (INSPECT_REFUSAL).
 * `version`: the CLI's.
 */
export function inspectServer(version: string): Server {
  const server = new Server(serverInfo(version), { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: AGENT_TOOLS.map((t) => listed(definition(t))) }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({ isError: true, content: [{ type: "text", text: INSPECT_REFUSAL }] }));
  return server;
}
