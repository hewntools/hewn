// SPDX-License-Identifier: AGPL-3.0-or-later
// Capability UIs, served under the web client's host at /apps/<id>/ (site.ts; the old /tools/<id>/ too, REMOVED IN 0.6.0). Every response there
// carries a CSP `sandbox` without allow-same-origin, so the browser gives each UI page an opaque
// origin of its own, framed or opened as a page: it can't read the web client, its cookies or
// storage, or another UI's. The UI is just another client: it calls the same public operations
// as agents, as `ui:<id>` with authority limited to its capability, with a bearer token (never a
// cookie), and cross-origin (its requests say `Origin: null`).
import { text } from "@hewntools/core/files.ts";
import { localOf } from "@hewntools/core/local.ts";
import { sameDigest } from "@hewntools/core/sha256.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import { bindSession, loadOfTicket, recordAsk, takeRenewalLoad } from "./allow-asks.ts";
import type { SurfaceHost } from "./host.ts";
import { body, errorBody, json, readJson, typeOf, validated } from "./http.ts";
import { type Site, UI_PREFIX } from "./site.ts";
import { PLATFORM_ASSETS } from "./web-files.ts";

/** What a UI page may do: run its scripts and forms, open links and downloads. Never allow-same-origin. */
export const UI_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";
/** A held build's Try it (try.ts): code the owner hasn't allowed yet, so no popups, which could carry what its calls return off Hewn, and no downloads. */
export const TRY_SANDBOX = "allow-scripts allow-forms allow-modals";

/**
 * The UI may load and call only its own files and API and the design system, and may be framed
 * only by the owner's web client. `web` is the site's origin. This keeps a UI's fetches home; it
 * doesn't stop a deliberately hostile page from leaving with data by navigating or opening a
 * popup (links are allowed), which is outside a capability's network grants (threat-model.md). `prefix` is the one the
 * page was loaded under (site.ts UI_PREFIXES): its own files and API are under that one.
 */
export const uiCsp = (web: string, capabilityId: string, prefix: string = UI_PREFIX) => {
  const own = `${web}${prefix}/${capabilityId}/`;
  const files = `${own} ${web}/_platform/`;
  return `sandbox ${UI_SANDBOX}; default-src 'none'; script-src ${files} 'unsafe-inline'; style-src ${files} 'unsafe-inline'; img-src ${files} data: blob:; font-src ${files}; media-src ${own} blob:; connect-src ${own}; frame-ancestors ${web}; form-action ${own}; base-uri 'none'`;
};

/** Whether a request's Origin is the web client's (exact on the public URL, any port locally). */
export function sameOrigin(site: Site, origin: string): boolean {
  if (site.kind === "public") return origin === site.web;
  try {
    return site.isWeb(new URL(origin).host);
  } catch {
    return false;
  }
}

const SHIM = '<script src="/_platform/session.js"></script>';
/** The owner's way of writing dates and time zone, for session.js to give the page as hewn.locale and hewn.timeZone. */
export const localArgs = (platform: Platform) => {
  const l = localOf({ timeZone: platform.timezone(), locale: platform.locale() });
  return `&locale=${encodeURIComponent(l.locale)}&zone=${encodeURIComponent(l.timeZone)}`;
};
/** Inject the session shim before any capability script runs. */
export const withShim = (html: string) => (/<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + SHIM) : SHIM + html);

/**
 * Set the session cookie, then continue to "/" via a same-origin meta refresh rather than a 302:
 * when the sign-in link is opened from another origin (the web client), browsers withhold
 * SameSite=Strict cookies on the rest of that redirect chain.
 */
export const signedIn = (setCookie: string | string[], to = "/") => {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'", "cache-control": "no-store", "cross-origin-opener-policy": "same-origin" });
  for (const c of [setCookie].flat()) headers.append("set-cookie", c);
  return new Response(`<!doctype html><meta http-equiv="refresh" content="0;url=${to}"><title>Signing in…</title>`, { status: 200, headers });
};

/**
 * The policy of the frame a tool's own widget is drawn in. It lets Hewn's two script files run and nothing else: no
 * inline script or handler, and nothing from another address (an image only from a data: URI, no font, no form). The
 * sandbox gives the page an origin of its own, so it can't reach the web client's page, its session or its storage.
 * Only the web client may frame it.
 */
export const widgetFrameCsp = (web: string) =>
  `sandbox allow-scripts; default-src 'none'; script-src ${web}/_platform/widget-frame.js ${web}/_platform/widget-own.js; style-src ${web}/_platform/ui.css 'unsafe-inline'; img-src data:; frame-ancestors ${web}; form-action 'none'; base-uri 'none'`;

/**
 * The frame a tool's own widget is drawn in (ABI 2.8): one page for every widget, with no data in it and no session
 * behind it. The web client posts the tool's filled layout to it, and Hewn's script there (widget-frame.js) draws it.
 * Its colour scheme is the tile's (light and dark declared here; the script sets the one in use): a frame whose
 * scheme isn't the page's around it gets an opaque background from the browser, where Hewn's surface should show.
 *
 * Home loads it once per widget, and again for a widget that moved, so it is answered with an ETag: asked again, it
 * is a 304 with no body (hewn #381). The browser still asks every time (`no-cache`), so a new Hewn's page shows at once.
 */
export const widgetFramePage = (web: string) => ({
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Widget</title><link rel="stylesheet" href="${web}/_platform/ui.css"><style>html, html[data-theme], body { margin: 0; height: 100%; overflow: hidden; background: transparent; } #w { height: 100%; overflow: hidden; }</style><style id="tool"></style><script type="module" src="${web}/_platform/widget-frame.js"></script></head><body><div id="w"></div></body></html>`,
  headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": widgetFrameCsp(web), "x-content-type-options": "nosniff", "cache-control": "no-cache", "referrer-policy": "no-referrer" },
});
/** The frame's page as Home asks for it: with an ETag, and a 304 when the browser already has it. */
export const widgetFrame = (web: string, req: Request) => {
  const page = widgetFramePage(web);
  return validated(req, new TextEncoder().encode(page.html), page.headers);
};

/**
 * The shared design system, served at /_platform/* (public, no session). Each file carries an ETag of its bytes: a
 * browser that has the file asks whether it changed and gets a 304 with no body (hewn #381). It still asks every time
 * (`no-cache`), so after an upgrade the next load gets the new file.
 */
export async function platformAsset(host: SurfaceHost, path: string, req: Request): Promise<Response | undefined> {
  const name = /^\/_platform\/([a-z.-]+)$/.exec(path)?.[1];
  if (!name || !PLATFORM_ASSETS.has(name)) return undefined;
  const data = await host.asset(`platform-ui/${name}`);
  if (!data) return undefined;
  // Any origin may load them: capability UIs (opaque origins) import the modules with CORS.
  return validated(req, data, { "content-type": typeOf(name), "x-content-type-options": "nosniff", "cache-control": "no-cache", "access-control-allow-origin": "*" });
}

/** UI session token, attached by /_platform/session.js as `Authorization: Hewn <token>`. */
const sessionToken = (req: Request) => /^Hewn\s+(\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];

// The UI's own requests come from its opaque origin: cross-origin, `Origin: null`. Code and the
// design system are public; the API answers that origin only (with the token, never a cookie).
const CORS_FILES = { "access-control-allow-origin": "*" };
const CORS_API = { "access-control-allow-origin": "null", vary: "origin" };

/**
 * `path` is inside `<prefix>/<id>`: `/auth?ticket=…` (the way in), else `/~<key>/…` (`/`, `/app.js`,
 * `/api/invoke`, …). Without the capability's UI key every path answers 404, as for a capability
 * that doesn't exist: which tools exist, and their code, stay the owner's. `prefix` is the one the request came in
 * under (`/apps`, or the old `/tools`, REMOVED IN 0.6.0): the page, its refresh and its CSP all stay under it.
 */
export async function handleUi(platform: Platform, host: SurfaceHost, site: Site, capabilityId: string, path: string, req: Request, prefix: string = UI_PREFIX): Promise<Response> {
  const csp = uiCsp(site.web, capabilityId, prefix);
  // no-referrer: the address holds the UI key.
  const headers = (extra: Record<string, string> = {}) => ({ "content-security-policy": csp, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
  const send = (status: number, body: unknown, extra: Record<string, string> = {}) => json(status, body, headers(extra));
  const url = new URL(req.url);
  const key = platform.uiKey(capabilityId);
  const base = `${site.web}${prefix}/${capabilityId}/~${key}/`;

  // Ticket (the web client's, for its frame) → session token, handed to the page in the URL fragment and kept per tab
  // by the session shim. Never a renewal: those only work under the UI key (api/session, below).
  if (path === "/auth") {
    const ticket = url.searchParams.get("ticket") ?? "";
    const session = platform.redeemUiTicket(ticket, capabilityId);
    if (!session || !key) return send(401, { error: "invalid or expired ticket; open it again from Hewn" });
    // The frame's load this session belongs to (the web client knows it by the same ticket): an ask from Get started's
    // screen is recorded for it, and only the web client's page with that load open reads it (allow-asks.ts).
    bindSession(platform, session, loadOfTicket(ticket));
    const section = /^[A-Za-z0-9_-]{1,40}$/.exec(url.searchParams.get("section") ?? "")?.[0];
    // The web client's light or dark (the system's when it has none), for session.js to put on
    // the page before any style loads.
    const theme = /^(?:light|dark)$/.exec(url.searchParams.get("theme") ?? "")?.[0];
    return new Response(`<!doctype html><meta http-equiv="refresh" content="0;url=${base}#hewn_session=${session}${section ? `&section=${section}` : ""}${theme ? `&theme=${theme}` : ""}${localArgs(platform)}"><title>Opening…</title>`, {
      status: 200,
      headers: headers({ "content-type": "text/html; charset=utf-8" }),
    });
  }

  const keyed = /^\/~([A-Za-z0-9_-]+)(\/.*)?$/.exec(path);
  if (!key || !keyed || !sameDigest(keyed[1], key)) return send(404, { error: "not found" });
  if (keyed[2] === undefined) return new Response(null, { status: 302, headers: headers({ location: base }) });
  path = keyed[2];

  if (path.startsWith("/api/")) {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: headers({ ...CORS_API, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "authorization, content-type, x-hewn-ui", "access-control-max-age": "600" }) });
    }
    const api = (status: number, body: unknown) => send(status, body, CORS_API);
    // A custom header forces a CORS preflight; only the UI's own (opaque) origin passes it.
    const origin = req.headers.get("origin");
    const ownOrigin = req.headers.get("x-hewn-ui") === "1" && (origin === null || origin === "null");
    // A new session for an open page whose session ran out: a renewal the web client got for it (never a ticket).
    if (path === "/api/session") {
      if (req.method !== "POST") return api(405, { error: "POST only" });
      if (!ownOrigin) return api(403, { error: "cross-origin or missing X-Hewn-UI header" });
      const ticket = (await readJson(req).catch(() => ({}))).ticket;
      const session = typeof ticket === "string" ? platform.redeemUiRenewal(ticket, capabilityId) : undefined;
      if (!session) return api(401, { error: "invalid or expired ticket; open it again from Hewn" });
      // The new session keeps the frame's load the web client asked the renewal for.
      const load = takeRenewalLoad(platform, ticket);
      if (load) bindSession(platform, session, load);
      return api(200, { session });
    }
    const agent = platform.uiAgent(sessionToken(req), capabilityId);
    if (!agent) return api(401, { error: "not signed in; open this app from Hewn" });
    if (!ownOrigin) return api(403, { error: "cross-origin or missing X-Hewn-UI header" });
    try {
      if (path === "/api/manifest") return api(200, platform.get(agent, capabilityId));
      // Get started asks Hewn to change how agents work (session.js `hewn.allow`): Hewn records the ask, and only Get
      // started as shipped may make one. The screen hands the web client the ask's id; the owner's Allow sets it.
      if (path === "/api/allow") {
        if (req.method !== "POST") return api(405, { error: "POST only" });
        const body = await readJson(req);
        const id = recordAsk(platform, capabilityId, sessionToken(req)!, body?.change);
        host.log(`${agent.id} (user) asks to change ${JSON.stringify(body?.change ?? null)}`);
        return api(200, { ask: id });
      }
      if (path !== "/api/invoke") return api(404, { error: "not found" });
      if (req.method !== "POST") return api(405, { error: "POST only" });
      const body = await readJson(req);
      host.log(`${agent.id} (user) invoke ${body.operation} ${JSON.stringify(body.input ?? {})}`);
      const out = await platform.invoke(agent, { capabilityId, operation: body.operation, operationVersion: body.operationVersion, input: body.input });
      // appId, the app's id (0.5.0), beside capabilityId, its name before: that one goes in 0.6.0 (manifest-names.ts).
      // REMOVED IN 0.6.0: capabilityId beside appId (manifest-names.ts); the line stays, with appId alone.
      return api(200, { appId: out.capabilityId, ...out });
    } catch (e) {
      const code = (e as { code?: string }).code;
      return api(code === "not_ready" ? 409 : 400, errorBody(e));
    }
  }

  // Static UI files need only the UI key (module scripts from the opaque origin carry no cookie or
  // token); all data goes through the authenticated API.
  let file: string;
  try {
    file = decodeURIComponent(path);
  } catch {
    return send(404, { error: "not found" });
  }
  const found = await platform.uiFile(capabilityId, file);
  if (!found) return send(404, { error: "not found" });
  const type = typeOf(found.path);
  return new Response(body(type.startsWith("text/html") ? withShim(text(found.data)) : found.data), { status: 200, headers: headers({ "content-type": type, ...CORS_FILES }) });
}
