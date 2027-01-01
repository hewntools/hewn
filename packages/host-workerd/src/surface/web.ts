// SPDX-License-Identifier: AGPL-3.0-or-later
// The owner's web client: http://hewn.localhost:<port>, and https://hewn.example.com once a public
// URL is set (see site.ts; passkey sign-in exists only there). Principal = the owner (kind "user"), so
// owner actions (secrets, grants, agents, settings, connecting local agent harnesses) are
// available here, unlike for agents. Install and service management stay CLI-only.
import { type Agent, canSee, GET_STARTED, type Scope, USER, WEB_USER } from "@hewntools/core/auth.ts";
import { AGENT_POINTER } from "../pointer.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { readSummary } from "@hewntools/core/bundle.ts";
import { ABI, isConnection, sourceWords, type ToolSource } from "@hewntools/core/manifest.ts";
import { fromBase64 } from "@hewntools/core/files.ts";
import { cellsFromRows, cellsFromSvg } from "@hewntools/core/glyph.ts";
import type { CallLogEntry, Platform, Readiness } from "@hewntools/core/platform.ts";
import { nextLabel } from "@hewntools/core/platform/context.ts";
import { type HubCard, secretOwnPart } from "@hewntools/core/platform/sharing.ts";
import { secretsWords } from "@hewntools/core/platform/secret-words.ts";
import { localOf } from "@hewntools/core/local.ts";
import type { Schedule } from "@hewntools/core/schedules.ts";
import { failureOf, MAX_TURN_CHARS } from "@hewntools/core/platform/builds.ts";
import { type BuildTurn, type CapabilityRow, STORE_CREATED, STORE_MADE_BY } from "@hewntools/core/registry.ts";
import { isSkillUrl } from "@hewntools/core/skill.ts";
import type { IntakeProgress, IntakeReply, IntakeRequest } from "./intake-types.ts";
import { agentModels, HOSTED_HOME_IDLE_MINUTES, intakeJob, jobModel, type Hosted, type SurfaceHost, type TunnelStatus } from "./host.ts";
import { OLD_SETTING_NAMES, withOldSettingNames } from "./old-names.ts";
import { loadOfTicket, passesOf, readAsk, rememberRenewal } from "./allow-asks.ts";
import { getStartedInstall, installGetStarted } from "./get-started.ts";
import { recordProposals, takeProposal } from "./rule-proposals.ts";
import { body, cookieValue, errorBody, esc, hexDigest, json, readJson, sse, STATUS, typeOf, validated } from "./http.ts";
import { fetchLink } from "./fetch-link.ts";
import { SHARE_PREFIX } from "./public.ts";
import { PUBLIC_FILES, WEB_CODE } from "./web-files.ts";
import { dnsRecords, localSite, type Site, UI_PREFIXES } from "./site.ts";
import { platformAsset, sameOrigin, signedIn, widgetFrame } from "./ui.ts";

export { PUBLIC_FILES, WEB_CODE };
const SESSION_MAX_AGE = 30 * 86400;
// On the public URL the cookie is __Host- (Secure, this exact host, Path=/). Capability UIs under
// /apps/ run on opaque origins: they can neither read it nor send it (their requests are cross-site).
const cookieName = (site: Site) => (site.secure ? "__Host-hewn_web" : "hewn_web");
/**
 * Where to go after signing in, when it wasn't Home: set by the signed-out /approve page (an agent
 * waits for approval), read once by /auth. Lax, so it comes back from the host's sign-in page.
 */
const nextName = (site: Site) => (site.secure ? "__Host-hewn_next" : "hewn_next");
const nextCookie = (site: Site, maxAge: number) => `${nextName(site)}=agents; HttpOnly;${site.secure ? " Secure;" : ""} SameSite=Lax; Path=/; Max-Age=${maxAge}`;
const withNext = (site: Site, res: Response) => (res.headers.append("set-cookie", nextCookie(site, 15 * 60)), res);
const sessionCookie = (site: Site, session: string, maxAge = SESSION_MAX_AGE) =>
  `${cookieName(site)}=${session}; HttpOnly;${site.secure ? " Secure;" : ""} SameSite=Strict; Path=/; Max-Age=${maxAge}`;

// No inline scripts: the owner surface holds owner authority, so XSS must have nowhere to run.
const webCsp = (site: Site) =>
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src ${UI_PREFIXES.map((p) => `${site.web}${p}/`).join(" ")} ${site.web}/try/ ${site.web}/widget-frame; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`;
export const WEB_CSP = webCsp(localSite(0));
/**
 * The web client and the signed-out page keep no window handle for the page that opened them: an opener can't move
 * them to an address of its choosing afterwards (frame-ancestors covers frames, not windows). What Hewn opens itself
 * opens without one too (noopener).
 */
const COOP = { "cross-origin-opener-policy": "same-origin" };

export const webOrigin = (port: number) => localSite(port).web;

// JSON never renders, so API answers carry the same policy on either site; HTML pages get their site's.
const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  json(status, body, { "content-security-policy": WEB_CSP, "cache-control": "no-store", ...headers });

/**
 * The page a signed-out browser sees: what to do, nothing else. A moment screen (the ASCII H behind
 * a bottom-anchored column, phone-width first), static HTML on the design system; no inline script,
 * so the strict CSP holds (and on this machine no script at all). On the public URL with a passkey it offers passkey sign-in (passkey.js);
 * a sign-in link from the server is the other way in. On the public URL passkey.js also asks whether this browser is
 * signed in after all (a link from another site arrives without the Strict cookie, or is answered as signed out)
 * and goes on to Home if it is.
 */
function signedOutPage(site: Site, status: number, title: string, line: string, command = "hewn open", passkey = false, hosted?: Hosted): Response {
  // Hosted: the owner has no terminal; the host signs them in (a link, when it gives one).
  const fromHost = hosted?.signInUrl ? `<a class="btn primary lg wide" href="${esc(hosted.signInUrl)}">Sign in</a>` : "";
  const action = passkey
    ? `<button id="passkey" class="primary lg wide" type="button">Sign in with a passkey</button>
      <div id="passkey-error" class="small danger-text" role="alert" hidden></div>
      ${hosted ? `<div class="small faint center">New device? ${hosted.signInUrl ? `<a href="${esc(hosted.signInUrl)}">Sign in from your account</a>.` : "Open Hewn again from your account."}</div>` : `<div class="small faint center">New device? On the server run <span class="mono">${command}</span> and scan the code.</div>`}`
    : hosted
      ? `<div class="muted">${line}</div>
      ${fromHost}`
      : `<div class="muted">${line}</div>
      <div class="command-block"><span>${command}</span></div>`;
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hewn</title>
  <link rel="icon" href="/hewn-mark.svg" type="image/svg+xml">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="stylesheet" href="/_platform/ui.css">
  <link rel="stylesheet" href="/_platform/parts.css">
  <link rel="stylesheet" href="/app.css">${site.kind === "public" ? '\n  <script src="/_platform/ascii.js" defer></script>\n  <script type="module" src="/passkey.js"></script>' : ""}
</head>
<body>
  <div class="wallpaper dim" aria-hidden="true"><i class="signin-spot"></i></div>
  <div id="app">
    <div class="ascii-field" aria-hidden="true"><pre id="ascii" class="signin-ascii"></pre></div>
    <main class="signin" id="signed-out">
      <div class="signin-brand"><img src="/hewn-mark.svg" alt="" width="36" height="36"><span class="brand-name">Hewn</span></div>
      ${passkey ? "" : `<div class="display signin-title">${title}</div>`}
      ${action}
      <div id="signed-out-note" class="small danger-text" role="alert" hidden></div>
    </main>
  </div>
</body>
</html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": webCsp(site), "cache-control": "no-store", ...COOP } },
  );
}

/** Signed out on the public URL: passkey sign-in if one exists for this host, else the link. */
function publicSignIn(platform: Platform, site: Site, status: number, title?: string, hosted?: Hosted): Response {
  if (platform.hasPasskeys(site.rpId!)) return signedOutPage(site, status, title ?? "Sign in to Hewn.", "Use the passkey you added on this device.", "hewn open --print", true, hosted);
  if (hosted) return signedOutPage(site, status, title ?? "Sign in to Hewn.", hostedLine(hosted), "", false, hosted);
  return signedOutPage(site, status, title ?? "Sign in to Hewn.", "Sign in once with a link from the server (run this there over SSH), then add a passkey so this device can sign in on its own:", "hewn open --print");
}

/** What a signed-out hosted owner does: sign in through the host (they have no terminal). */
const hostedLine = (hosted: Hosted) => (hosted.signInUrl ? "Sign in from your account." : "Open Hewn again from your account.");

let webBuild: Promise<string> | undefined;

/**
 * The fingerprint covers the page's CSP too: a tab loaded under an older one can't frame what a newer Hewn hands out
 * (0.5.0 moved app pages to /apps/), so it is outdated as well, and offers the reload.
 */
function webBuildOf(host: SurfaceHost): Promise<string> {
  return (webBuild ??= (async () => {
    const parts = [...(await Promise.all(WEB_CODE.map((f) => host.asset(`web/${f}`)))), new TextEncoder().encode(WEB_CSP)];
    const all = new Uint8Array(parts.reduce((n, p) => n + (p?.length ?? 0), 0));
    let at = 0;
    for (const p of parts) {
      if (!p) continue;
      all.set(p, at);
      at += p.length;
    }
    return hexDigest(all, 8);
  })());
}

/**
 * The web client's files. The page itself (`/`) is never kept: it carries the session's cookie. Every other file (its
 * modules, style sheets, icons) has an ETag and `no-cache` (hewn #381): the browser keeps it, asks before each use
 * whether it changed, and gets a 304 with no body until an upgrade changes its bytes. A file served only past the
 * session check is `private` too, as the API's kept answers are: no cache between the browser and Hewn holds it.
 */
async function serveStatic(req: Request, host: SurfaceHost, site: Site, path: string, signedIn: boolean, setCookie?: string): Promise<Response> {
  const name = path === "/" ? "index.html" : path.slice(1);
  const data = name.includes("..") ? undefined : await host.asset(`web/${name}`);
  if (!data) return new Response("not found", { status: 404, headers: { "content-security-policy": webCsp(site), ...COOP } });
  const headers = { "content-type": typeOf(name), "content-security-policy": webCsp(site), "x-content-type-options": "nosniff", ...COOP };
  // The page by either name: `/index.html` is kept no more than `/` (only `/` renews the cookie).
  if (name === "index.html") return new Response(body(data), { status: 200, headers: { ...headers, "cache-control": "no-store", ...(setCookie ? { "set-cookie": setCookie } : {}) } });
  return validated(req, data, { ...headers, "cache-control": signedIn ? "private, no-cache" : "no-cache" });
}

/** The newest calls in the call logs (one tool's, with `only`), from their header lines; `logId` opens one to its lines. */
async function recentCalls(platform: Platform, owner: Agent, limit: number, perCapability = 400, only?: string) {
  const calls: (Omit<CallLogEntry, "lines"> & { capabilityId: string; logId: number; lineCount: number })[] = [];
  for (const c of platform.list(owner)) {
    if (only && c.id !== only) continue;
    // The caller is who made the call; `via`, the tools on its way here ("codex → weekly-review").
    for (const { id, ...call } of await platform.callLogHeadsFor(owner, c.id, perCapability)) calls.push({ ...call, capabilityId: c.id, logId: id });
  }
  return calls.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** The Agent Skill "build a Hewn app" (SKILL_URL), public like the design system: any agent may load it, here or where it reaches MCP. */
export const skillResponse = (platform: Platform) =>
  new Response(platform.skill(), { status: 200, headers: { "content-type": "text/markdown; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-cache", "access-control-allow-origin": "*" } });

export async function handleWeb(platform: Platform, host: SurfaceHost, site: Site, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const asset = await platformAsset(host, path, req);
  if (asset) return asset;
  // The frame a tool's own widget is drawn in: no data in it, so no session is asked for.
  if (path === "/widget-frame" && req.method === "GET") return widgetFrame(site.web, req);
  if (isSkillUrl(path) && req.method === "GET") return skillResponse(platform);
  const command = site.kind === "public" ? "hewn open --print" : "hewn open";
  /** Signed out: the command to run, or (hosted) the host's sign-in, after `hostedLead`. */
  const signIn = (status: number, title: string, line: string, cmd: string, hostedLead = "") =>
    host.hosted ? signedOutPage(site, status, title, `${hostedLead}${hostedLine(host.hosted)}`, "", false, host.hosted) : signedOutPage(site, status, title, line, cmd);

  if (path === "/auth") {
    const session = platform.redeemWebTicket(url.searchParams.get("ticket") ?? "", req.headers.get("user-agent") ?? undefined);
    if (!session) return signIn(401, "This link has expired.", "Sign-in links work once, for two minutes. Get a new one in a terminal:", command, "Sign-in links work once, for two minutes. ");
    // Signed in to approve an agent: to Agents, where its request waits.
    if (cookieValue(req, nextName(site)) === "agents") return signedIn([sessionCookie(site, session), nextCookie(site, 0)], "/#/agents");
    // `app` (hewn open <id>): that tool's page, as clicking it opens it.
    const tool = toolPage(platform, url.searchParams.get("app"));
    // On the public URL a link is how a device gets in the first time: offer it a passkey (then the tool's page).
    return signedIn(sessionCookie(site, session), site.kind === "public" ? `/#/passkey${tool ? `?then=${tool}` : ""}` : `/${tool ? `#/${tool}` : ""}`);
  }
  if (PUBLIC_FILES.has(path.slice(1))) return serveStatic(req, host, site, path, false);

  // Passkey sign-in (public URL only): options, then the device's signed answer.
  if (path.startsWith("/passkey/")) {
    if (site.kind !== "public") return send(404, { error: "not_found", message: "passkeys work on the public URL only" });
    if (req.method !== "POST" || req.headers.get("x-hewn-ui") !== "1" || (req.headers.get("origin") && req.headers.get("origin") !== site.web)) return send(403, { error: "cross-origin or missing X-Hewn-UI header" });
    try {
      if (path === "/passkey/options") return send(200, platform.passkeyGetOptions(site.rpId!));
      if (path === "/passkey/signin") {
        const session = await platform.passkeySignIn({ origin: site.web, rpId: site.rpId! }, await readJson(req), req.headers.get("user-agent") ?? undefined);
        return send(200, { ok: true }, { "set-cookie": sessionCookie(site, session) });
      }
      return send(404, { error: "not_found" });
    } catch (e) {
      if (e instanceof PlatformError) return send(STATUS[e.code] ?? 400, errorBody(e));
      throw e;
    }
  }

  const current = cookieValue(req, cookieName(site));
  // On the public URL a page load another site started is answered as signed out, one from a site under the same
  // domain (`blog.example.com` beside `hewn.example.com`) too, though SameSite lets the cookie come from there: the
  // signed-out page asks whether this browser is signed in, and opens Home. No other site chooses the page the owner
  // lands on. Hewn's own loads are same-origin; an address typed, a bookmark and an app's link, none.
  const fromElsewhere = site.kind === "public" && !path.startsWith("/api/") && req.headers.get("sec-fetch-dest") === "document" && ["same-site", "cross-site"].includes(req.headers.get("sec-fetch-site") ?? "");
  const session = platform.webPrincipal(current);
  const owner = fromElsewhere ? undefined : session;
  // From an agent's sign-in page ("Open Hewn to approve"). That page may open in a browser that
  // isn't signed in to Hewn: then say how to approve from a terminal instead of a dead end.
  if (path === "/approve") {
    if (owner) return new Response(null, { status: 302, headers: { location: "/#/agents" } });
    // After a sign-in link, to Agents: only for a browser that isn't signed in (one that is, here from elsewhere, goes
    // there on its own, and its next sign-in link should offer a passkey as usual).
    const next = (res: Response) => (session ? res : withNext(site, res));
    if (site.kind === "public" && (platform.hasPasskeys(site.rpId!) || host.hosted)) return next(publicSignIn(platform, site, 401, "Sign in to approve it.", host.hosted));
    const code = /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(url.searchParams.get("code") ?? "") ? url.searchParams.get("code")! : undefined;
    if (host.hosted) return next(signIn(401, "Sign in to approve it.", "", ""));
    return signedOutPage(site, 401, "Approve it in a terminal.", "This browser isn't signed in to Hewn. Approve the agent with:", code ? `hewn agents approve ${code}` : "hewn agents pending");
  }
  if (!owner) {
    if (path.startsWith("/api/")) return send(401, { error: host.hosted ? "not signed in" : `not signed in; run: ${command}` });
    if (site.kind === "public") return publicSignIn(platform, site, 401, undefined, host.hosted);
    return signIn(401, "Signed out.", "To sign in, run this in a terminal:", command);
  }

  // Loading the app renews the cookie, matching the session's sliding 30 days.
  if (!path.startsWith("/api/")) return serveStatic(req, host, site, path, true, path === "/" ? sessionCookie(site, current!) : undefined);

  // Defence in depth: capability UIs run on opaque origins (no cookies), and anything not
  // same-origin is refused: Origin (sent cross-origin), Sec-Fetch-Site, and a custom header on
  // state-changing requests.
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  const crossOrigin = (origin && !sameOrigin(site, origin)) || (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none");
  const mutating = req.method !== "GET" && req.method !== "HEAD";
  if (crossOrigin || (mutating && req.headers.get("x-hewn-ui") !== "1")) return send(403, { error: "cross-origin or missing X-Hewn-UI header" });

  if (!path.endsWith("/events") && !(req.method === "GET" && /\/(logs|icon)/.test(path))) host.log(`web ${req.method} ${path}`);
  const res = await answer(platform, host, site, owner, req, url, current!);
  res.headers.set("x-hewn-web", await webBuildOf(host));
  return res;
}

async function answer(platform: Platform, host: SurfaceHost, site: Site, owner: Agent, req: Request, url: URL, current: string): Promise<Response> {
  try {
    const result = await route(platform, host, site, owner, req, url, current);
    return result instanceof Response ? result : send(200, result ?? { ok: true });
  } catch (e) {
    if (e instanceof PlatformError) return send(STATUS[e.code] ?? 400, errorBody(e));
    host.log(`web error: ${(e as Error).stack ?? e}`);
    return send(500, errorBody(e));
  }
}

async function route(platform: Platform, host: SurfaceHost, site: Site, owner: Agent, req: Request, url: URL, current: string): Promise<unknown> {
  const [, , resource, id, sub, arg] = url.pathname.split("/").map(decodeURIComponent); // /api/<resource>/<id>/<sub>/<arg>
  const method = req.method;
  const n = Number(url.searchParams.get("n") ?? 100);

  // Whether this browser is signed in, for the signed-out page (passkey.js): it got here, so it is. Like every API
  // answer, only to Hewn's own pages (401 without a session, 403 from another site). Signed in, it has no use for a
  // note to go to Agents after the next sign-in link (an agent's /approve from another site leaves one, not knowing).
  if (resource === "session" && !id && method === "GET") return send(200, { signedIn: true }, { "set-cookie": nextCookie(site, 0) });

  if (resource === "capabilities" && !id) {
    if (method === "POST") {
      const body = pick(await readJson(req), ["name", "purpose", "requirements", "kind", "after", "widgets", "schedules", "model", "effort", "conversation", "held", "failed"]) as any;
      const b = await platform.create(owner, body);
      // A new tool's thread starts with the conversation that made it (one made on held or failed work has one already).
      if (body.conversation !== undefined && body.held === undefined && body.failed === undefined) platform.startThread(owner, b);
      return b;
    }
    if (url.searchParams.get("archived") === "1") return deletedList(platform, owner);
    return withEtag(req, await capabilityList(platform, owner, host));
  }

  if (resource === "capabilities" && id) {
    switch (`${method} ${sub ?? ""}`) {
      case "GET ": {
        const m = platform.get(owner, id);
        await nameNotInstalled(platform, owner, host, [m.status]);
        // #672, #731 The numbers the owner sees, for an installed app: the number it came with, a fork's own after a change.
        const labels = platform.versionLabels(id);
        const active = platform.registry.getCapability(id)?.activeVersion;
        const live = active ? labels?.get(active) : undefined;
        return {
          ...m,
          // Where it came from, when it was installed from outside, in Hewn's words (Info's pill).
          origin: m.source ? sourceWords(m.source, true) : null,
          // An installed app: the number Info shows for its live version ("4", or a fork's "1"), #672. `official`: that
          // number while it's Official Apps' own (Info's Official pill). `forkedFrom`: once the owner changed it, the
          // installed version the fork started from, where from and the number it came with ("Forked from Official App
          // [v4]", #731). Null for any other.
          shown: live?.number ?? null,
          official: live && !live.forked && live.base.from === "hub" ? live.number : null,
          forked: live?.forked ?? false,
          forkedFrom: live?.forked ? { from: live.base.from, version: live.base.version, ...(live.base.host ? { host: live.base.host } : {}) } : null,
          versions: platform.registry.versions(id).map((v) => ({ ...v, label: labels?.get(v.version)?.number ?? null, forked: labels?.get(v.version)?.forked ?? false })),
          grants: [...platform.granted(id)],
          authorization: platform.authorization(id),
          // Sites it tried and Hewn blocked (Info, under Allowed to, with Allow and Ignore).
          blockedSites: platform.blockedSites(owner, id),
          usedBy: platform.usedBy(id),
        };
      }
      // A blocked site: Allow saves a version that declares it (its next call reaches it); Ignore puts the row away.
      case "POST sites":
        if (arg === "allow") return platform.allowSite(owner, id, String((await readJson(req)).host ?? ""));
        if (arg === "ignore") return (platform.ignoreSite(owner, id, String((await readJson(req)).host ?? "")), { ignored: true });
        break;
      case "POST invoke": {
        const body = await readJson(req);
        return platform.invoke(owner, { capabilityId: id, operation: body.operation, operationVersion: body.operationVersion, input: body.input });
      }
      // Its last failed calls, for "Ask builder to fix this".
      case "GET failures":
        return platform.recentFailures(owner, id);
      // The owner's standing rules for building this tool (one per line); the ones for every tool are /api/instructions.
      case "GET instructions":
        return { lines: platform.instructions(owner, id) };
      case "PUT instructions":
        return { lines: platform.setInstructions(owner, id, (await readJson(req)).text) };
      case "POST modify": {
        const body = await readJson(req);
        // `held`: a change to the held change with that build id (its card's "Ask builder to fix"), not to the live version.
        const start = (conversation: BuildTurn[] | undefined) =>
          platform.modify(owner, { capabilityId: id, request: body.request, ...(body.after ? { after: String(body.after) } : {}), ...(body.schedules !== undefined ? { schedules: body.schedules } : {}), ...(body.held !== undefined ? { held: body.held } : {}), ...(body.failed !== undefined ? { failed: body.failed } : {}), ...pick(body, ["model", "effort"]), ...(conversation !== undefined ? { conversation } : {}) });
        // `thread`: built from the tool's thread, with the conversation going on there (not the client's copy of it).
        return body.thread === true && body.held === undefined && body.failed === undefined ? buildFromThread(platform, owner, id, start) : start(body.conversation);
      }
      // The tool's thread (#482): its turns, its builds and the versions they made, and a reply on its way.
      case "GET thread":
        return { ...platform.thread(owner, id), pending: threadReplies.get(id)?.view() ?? null };
      // Stop: the reply on its way in the thread stops, and the owner's turn it answers goes (back to their box).
      case "DELETE thread":
        if (arg !== undefined && arg !== "reply") break;
        threadReplies.get(id)?.stop.abort();
        return { ok: true };
      // A line that ends the conversation going on without a build (schedules set from it).
      case "POST thread":
        platform.threadNote(owner, id, (await readJson(req)).note);
        return { ok: true };
      case "DELETE widgets":
        return platform.removeWidget(owner, id, arg);
      case "POST widgets": {
        const body = await readJson(req);
        const start = (conversation: BuildTurn[] | undefined) =>
          platform.addWidgets(owner, { capabilityId: id, ...(body.request ? { request: String(body.request) } : {}), ...(body.after ? { after: String(body.after) } : {}), ...pick(body, ["model", "effort"]), ...(conversation !== undefined ? { conversation } : {}) });
        return body.thread === true ? buildFromThread(platform, owner, id, start) : start(body.conversation);
      }
      // A renewal for the open page's frame whose session ran out (only its api/session, under the UI key, takes it).
      case "POST renew": {
        platform.get(owner, id); // visibility
        const ticket = platform.createUiRenewal(id);
        // The frame's load the page has open: the session this renewal becomes keeps it (allow-asks.ts).
        const load = (await readJson(req).catch(() => ({})))?.load;
        if (typeof load === "string" && /^[0-9a-f]{32}$/.test(load)) rememberRenewal(platform, ticket, load);
        return { ticket };
      }
      case "POST open": {
        platform.get(owner, id); // visibility
        // `section`: where a widget's tap lands ("ui#today" → the UI opens at #today).
        const section = /^[A-Za-z0-9_-]{1,40}$/.exec(String((await readJson(req)).section ?? ""))?.[0];
        const ticket = platform.createUiTicket(id);
        // The version the frame opens at, whether it's Get started as shipped, and whether it's an Official App as
        // shipped (`asShipped`, for its page's hewn.change): the page's gates hold to this load.
        // `load`: the frame's load this way in starts; an ask from its screen is read back with it (allow-asks.ts).
        const version = platform.registry.getCapability(id)?.activeVersion ?? null;
        return {
          url: `${site.ui(id)}/auth?ticket=${ticket}${section ? `&section=${section}` : ""}`,
          version,
          getStarted: shippedGetStarted(platform, id),
          asShipped: platform.madeByOfficialTools(id) !== null,
          load: loadOfTicket(ticket),
        };
      }
      case "GET logs":
        return { lines: platform.logLines(id, n) };
      case "GET calls":
        // One call in the log, opened to its lines (Activity's logId).
        return platform.callLogEntryFor(owner, id, Number(arg));
      case "GET icon": {
        // A deleted app's too, for the owner: its row in Settings › Data, and where an app that needs it names it.
        const deleted = platform.archived(owner).some((a) => a.id === id);
        if (!deleted) platform.get(owner, id);
        // ?default=1: the builder's glyph, without the owner's (what Use default goes back to).
        const icon = await platform.icon(id, { owner: url.searchParams.get("default") !== "1", keep: !deleted });
        if (!icon) throw new PlatformError("not_found", "no icon");
        // Uploaded SVGs are untrusted: sandboxed, no scripts, even if opened directly on this origin.
        return new Response(body(icon.data), {
          status: 200,
          headers: { "content-type": icon.type, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store" },
        });
      }
      case "PUT icon": {
        const body = await readJson(req);
        if (body.hue !== undefined) platform.setHue(owner, id, body.hue);
        if (body.saturation !== undefined) platform.setSaturation(owner, id, body.saturation);
        if (body.glyph !== undefined) {
          const cells = typeof body.glyph === "string" ? cellsFromSvg(body.glyph) : cellsFromRows(body.glyph);
          if (!cells) throw new PlatformError("invalid_request", 'glyph must be five rows like ".##.." or a 5×5 SVG');
          await platform.setIcon(owner, id, { glyph: cells });
        } else if (body.emoji !== undefined) throw new PlatformError("invalid_request", "emoji icons are gone: send { glyph } (a 5×5 glyph) or { dataUrl } (an image)");
        else if (body.dataUrl !== undefined) {
          const m = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,(.+)$/.exec(String(body.dataUrl ?? ""));
          if (!m) throw new PlatformError("invalid_request", "send { glyph } or { dataUrl: data:image/...;base64,... }");
          await platform.setIcon(owner, id, { type: m[1], data: fromBase64(m[2]) });
        }
        return { ok: true };
      }
      case "DELETE icon":
        await platform.setIcon(owner, id, null);
        platform.setHue(owner, id, null);
        platform.setSaturation(owner, id, null);
        return { ok: true };
      case "POST rename":
        platform.rename(owner, id, String((await readJson(req)).name ?? ""));
        return { ok: true };
      case "POST restore":
        platform.restore(owner, id);
        return { ok: true };
      // A tool Hewn suspended (it kept Hewn's tools from responding) runs again.
      case "POST resume":
        platform.resume(owner, id);
        return { ok: true };
      case "POST rollback":
        return platform.rollback(owner, id, (await readJson(req)).version);
      case "POST purge":
        await platform.purge(owner, id, String((await readJson(req)).confirm ?? ""));
        return { ok: true };
      // The code browser: a version's files with what changed since the one before (?version=N), or one file (&path=…).
      case "GET code": {
        const version = Number(url.searchParams.get("version"));
        if (!Number.isInteger(version) || version < 1) throw new PlatformError("invalid_request", "version must be a version number");
        const path = url.searchParams.get("path");
        return path ? platform.versionFile(owner, id, version, path) : platform.versionCode(owner, id, version);
      }
      // Share…: what a version would ship (?version=N), its links and where they'd point, or the file itself (share/download).
      case "GET share": {
        const v = url.searchParams.get("version");
        const version = v ? Number(v) : undefined;
        if (arg !== "download") return { ...(await platform.shareCheck(owner, id, version)), links: platform.shareLinks(owner, id), address: publicAddress(platform, await tunnelNow(host)) };
        const { name, bundle } = await platform.shareBundle(owner, id, version);
        return new Response(body(bundle), { status: 200, headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      }
      // Share… › License: the license this tool is shared under from now on, and the name for its copyright line. No new version.
      case "PUT share": {
        if (arg !== "license") throw new PlatformError("not_found", `no route PUT /api/capabilities/${id}/share/${arg ?? ""}`);
        const b = await readJson(req);
        return platform.setShareLicense(owner, id, { ...(b.license !== undefined ? { license: String(b.license) } : {}), ...(b.holder !== undefined ? { holder: b.holder === null ? null : String(b.holder) } : {}), ...(b.version !== undefined ? { version: Number(b.version) } : {}) });
      }
      // Share… › Link: one version, for anyone with the link, until it expires or is revoked. Needs a public address.
      case "POST links": {
        const address = publicAddress(platform, await tunnelNow(host));
        if (!address) throw new PlatformError("conflict", "Links need a public address. Set up remote access first (Settings › Remote access).");
        const b = await readJson(req);
        const { token, link } = await platform.createShareLink(owner, id, { version: b.version === undefined ? undefined : Number(b.version), expires: b.expires === undefined ? undefined : String(b.expires) });
        return { url: `${address}${SHARE_PREFIX}${token}`, link };
      }
      case "DELETE links":
        platform.revokeShareLink(owner, id, String(arg ?? ""));
        return { ok: true };
      // Info › Data › Start over: empty the data, keep the tool (a copy is kept inside, not shown).
      case "POST start-over": {
        const b = await readJson(req);
        return platform.startOver(owner, id, { confirm: String(b.confirm ?? ""), sample: !!b.sample });
      }
      // Info › Data › Remove sample data (ABI 2.9): the rows its sample data wrote, and only those.
      case "POST remove-sample":
        return platform.removeSample(owner, id);
      // Write it yourself: sample/calls.json as a new version.
      case "POST sample":
        return platform.setSample(owner, id, String((await readJson(req)).text ?? ""));
      // Info › Data: rows per table and the last write.
      case "GET data":
        return platform.dataSummary(owner, id);
      case "GET export": {
        const data = await platform.exportData(owner, id);
        return new Response(JSON.stringify(data, null, 2), {
          status: 200,
          headers: { "content-type": "application/json", "content-disposition": `attachment; filename="${id}-${data.exportedAt.slice(0, 10)}.json"`, "content-security-policy": WEB_CSP, "cache-control": "no-store" },
        });
      }
      case "DELETE ": {
        if ((await readJson(req)).confirm !== id) throw new PlatformError("invalid_request", `to delete, confirm with the id '${id}'`);
        platform.archive(owner, id);
        return { ok: true };
      }
      case "PUT secrets":
        platform.setSecret(owner, id, arg, String((await readJson(req)).value ?? ""));
        return { ok: true };
      case "GET health":
        return platform.connectionHealth(owner, id);
      case "POST model": {
        const body = await readJson(req);
        return platform.setCapabilityModel(owner, id, { ...(body.tier !== undefined ? { tier: String(body.tier) } : {}), ...(body.model !== undefined ? { model: String(body.model) } : {}) });
      }
      case "POST connect":
        return platform.connect(owner, id, ((await readJson(req)).input ?? {}) as Record<string, unknown>);
      case "PUT config":
        // What the save took off, and what now waits for Allow (another site): the page opens the Allow sheet from it.
        return { ok: true, ...platform.setConfig(owner, id, arg, String((await readJson(req)).value ?? "")) };
      case "DELETE secrets":
        platform.deleteSecret(owner, id, arg);
        return { ok: true };
      case "GET schedules":
        return withWaits(platform, platform.listSchedules(owner, id));
      case "POST schedules": {
        const body = await readJson(req);
        return platform.createSchedule(owner, { capabilityId: id, operation: body.operation, operationVersion: body.operationVersion, input: body.input, cadence: String(body.cadence ?? "") });
      }
      // Info › Agents: which agents can use it; switching one overrides its default (every tool, or only some).
      case "GET agents":
        return platform.capabilityAgents(owner, id);
      case "PUT agents":
        return platform.setCapabilityAgent(owner, id, arg ?? "", (await readJson(req)).canUse);
      case "POST grants":
        if (arg === "approve") {
          // A body names one grant, or `grants`: what the screen showed to allow. Then everything the version requests that
          // can be allowed now and was shown is approved (no list: Grants.allowableNow's rule for an older client), and
          // `left` says what it asks that could be allowed now but wasn't shown, so the screen asks again.
          const { grant, grants } = await readJson(req);
          if (grant === undefined) {
            const approved = platform.approveGrants(owner, id, grants);
            return { approved, left: platform.leftAsked(id) };
          }
          platform.approveGrant(owner, id, String(grant));
          return { approved: [String(grant)] };
        }
        if (arg === "revoke") return platform.revokeGrant(owner, id, String((await readJson(req)).grant ?? ""));
        if (arg === "decline") return (platform.declineGrant(owner, id, String((await readJson(req)).grant ?? "")), { declined: true });
    }
  }

  if (resource === "accounts") return platform.accounts(owner);

  // Official Tools (shipped with the release; offline; under + New since 0.4.11, the Hub tab before): cards, a tool's page, its images and code, and staging one to install.
  if (resource === "hub") {
    const shelf = host.shelf ? await host.shelf.tools() : { tools: [] };
    if (!id && method === "GET") return { tools: platform.hubCards(owner, shelf.tools) };
    if (id && !sub && method === "GET") return platform.hubDetail(owner, shelf.tools, id);
    if (id && sub === "image" && method === "GET") {
      const image = platform.hubImage(owner, shelf.tools, id, arg ?? "");
      const png = await host.shelf?.image(image.id, image.name);
      if (!png) throw new PlatformError("not_found", "no such image");
      // Its URL carries the release (?v=), so a day's caching never outlives an upgrade.
      return new Response(body(png), { status: 200, headers: { "content-type": "image/png", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
    }
    if (id && sub === "code" && method === "GET") {
      const path = url.searchParams.get("path");
      return path ? platform.hubFile(owner, shelf.tools, id, path) : platform.hubCode(owner, shelf.tools, id);
    }
    if (id && sub === "stage" && method === "POST") return platform.hubStage(owner, shelf.tools, id);
  }

  // Updates from Official Tools: which of your tools have one, and Update (one tool's next version, its data kept).
  if (resource === "hub-updates") {
    const shelf = host.shelf ? (await host.shelf.tools()).tools : [];
    if (!id && method === "GET") return platform.hubUpdates(owner, shelf);
    // `after`: the build of the update it waits for (Update all: GitHub's, then the app that calls it).
    if (id && !sub && method === "POST") {
      const b = await readJson(req);
      if (b.after !== undefined && typeof b.after !== "string") throw new PlatformError("invalid_request", "after must be a build id");
      return platform.hubUpdate(owner, shelf, id, b.after);
    }
    // Not now: out of the Inbox until Official Tools have a newer version of it.
    if (id && sub === "not-now" && method === "POST") return platform.hubUpdateNotNow(owner, shelf, id), { ok: true };
    // Updates on or off for this tool (Info has the way back on).
    if (id && sub === "offered" && method === "PUT") {
      const b = await readJson(req);
      if (typeof b.offered !== "boolean") throw new PlatformError("invalid_request", "offered must be true or false");
      return platform.setHubUpdatesOffered(owner, id, b.offered), { ok: true };
    }
  }

  // Install from a file or a link: upload or fetch (staged, read before anything is installed), its code, install, or drop it.
  if (resource === "bundles") {
    if (!id && method === "POST") {
      const b = await readJson(req);
      if (b.url === undefined) return platform.stageBundle(owner, fromBase64(String(b.data ?? "")), { from: "file" });
      platform.agents(owner); // owner only, before anything is fetched
      const fetched = await fetchLink(String(b.url), host.fetch);
      return platform.stageBundle(owner, fetched.bytes, fetched.origin);
    }
    if (id && !sub && method === "GET") return platform.stagedBundle(owner, id);
    if (id && sub === "code" && method === "GET") {
      const path = url.searchParams.get("path");
      return path ? platform.bundleFile(owner, id, path) : platform.bundleCode(owner, id);
    }
    if (id && sub === "install" && method === "POST") {
      const b = await readJson(req);
      return platform.installBundle(owner, id, { name: String(b.name ?? ""), sample: !!b.sample, ...(b.schedules !== undefined ? { schedules: b.schedules } : {}) });
    }
    if (id && !sub && method === "DELETE") {
      readings.get(id)?.abort();
      await platform.dropStaged(owner, id);
      return { ok: true };
    }
    // R2: your builder reads the code before you install it: what it does with your data, and what it found.
    if (id && sub === "summary" && method === "POST") return readBundle(platform, host, owner, id, req);
    // Install anyway (or the sheet closed) while it reads: stop it, and keep nothing it says after.
    if (id && sub === "summary" && method === "DELETE") return (readings.get(id)?.abort(), { ok: true });
  }

  if (resource === "inbox" && method === "GET") return inbox(platform, host, owner, url.searchParams.get("recent") === "1");
  // The notice after an upgrade, seen (the Inbox that showed it closed, or it was opened): told about the version that
  // notice named, never one newer than Hewn runs (an upgrade while the Inbox was open is still to be shown), never
  // lowering what was told. A page that doesn't say which tells nothing.
  if (resource === "inbox" && id === "release" && method === "POST") {
    platform.agents(owner); // owner only
    const body = await readJson(req);
    const shown: unknown = body.version;
    const running = host.version ? await host.version().catch(() => undefined) : undefined;
    if (typeof shown === "string" && parseVersion(shown) && running && (cmpVersion(shown, running) ?? 1) <= 0) {
      tell(platform, shown);
      // The question went with it: asked, answered or not (no answer is a no), and not asked again.
      if (body.askedUsage === true && platform.registry.getKv(USAGE_ASKED) === undefined) platform.registry.setKv(USAGE_ASKED, shown);
    }
    return { ok: true };
  }

  // The Get started row, opened: it goes (its page in Official Tools has Install), whether or not it's installed there.
  if (resource === "inbox" && id === "get-started" && method === "POST") {
    platform.agents(owner); // owner only
    if (platform.registry.getKv(GET_STARTED_ROW) === true) platform.registry.setKv(GET_STARTED_ROW, false);
    return { ok: true };
  }

  // Images and files for the intake's box: uploaded as they're added, fetched back for thumbnails. Owner only.
  if (resource === "attachments") {
    if (!id && method === "POST") return platform.addAttachment(owner, pick(await readJson(req), ["session", "kind", "name", "mediaType", "data"]));
    if (id && method === "GET") {
      const { meta, bytes: data } = await platform.attachmentBytes(owner, id);
      return new Response(body(data), {
        status: 200,
        headers: {
          "content-type": meta.kind === "image" ? meta.mediaType : "text/plain; charset=utf-8",
          "content-security-policy": "default-src 'none'; sandbox",
          "x-content-type-options": "nosniff",
          "content-disposition": `inline; filename="${meta.name.replace(/["\\]/g, "")}"`,
          "cache-control": "private, max-age=3600",
        },
      });
    }
  }

  // A rule the intake proposed (rule-proposals.ts): the owner keeps it, or not, once, from this session only. Keep
  // saves exactly what was proposed; Not now drops it.
  if (resource === "instructions" && id === "proposals" && sub && method === "POST" && (arg === "keep" || arg === "not-now")) {
    const p = takeProposal(platform, sub, (await readJson(req))?.session);
    if (arg === "not-now") return { kept: false };
    const entry = [{ scope: p.scope, text: p.text }];
    const done = platform.applyIntakeMemory(owner, p.capabilityId, p.what === "remember" ? entry : [], p.what === "forget" ? entry : []);
    return { kept: true, changed: done[p.what].length > 0 };
  }

  // The owner's standing rules for building, for every tool (one per line; the builder reads them; a rule the intake
  // proposes is added once the owner keeps it).
  if (resource === "instructions" && !id) {
    if (method === "PUT") return { lines: platform.setInstructions(owner, undefined, (await readJson(req)).text) };
    return { lines: platform.instructions(owner) };
  }

  if (resource === "builds") {
    // ?brief=1: without the logs (the Builds page lists up to 200).
    // A failed first build of an app that isn't installed comes with its tile (`icon`, #1015).
    if (!id) return Promise.all(platform.registry.recentBuilds(Math.min(n, 200)).map((b) => platform.getBuild(owner, b)).map(async (v) => ({ ...(url.searchParams.get("brief") === "1" ? { ...v, log: [] } : v), ...(await buildTile(platform, host, owner, v)) })));
    if (sub === "events") return streamBuild(platform, owner, host, id, req.signal);
    // What led to it (the conversation, the instructions, the brief) and the builder's log: kept for the tool's life.
    if (sub === "context") return platform.buildContext(owner, id);
    if (sub === "transcript") return { text: (await platform.buildTranscript(owner, id)) ?? null };
    // "Got what you asked for?": yes, no (with a note), or skip. Stays here.
    if (sub === "feedback" && method === "POST") return platform.setBuildFeedback(owner, id, pick(await readJson(req), ["score", "note"]));
    if (sub === "retry" && method === "POST") return platform.retryBuild(owner, id);
    if (sub === "fix" && method === "POST") return platform.retryBuild(owner, id, { fix: true });
    // Try it: a held build's screen on its sample data, for an hour (core platform/trying.ts).
    // `reopen`: its page (a reload) goes on with one already open, never starts a new one; only the button does.
    if (sub === "try" && method === "POST") return platform.tryBuild(owner, id, { reopen: (await readJson(req)).reopen === true });
    if (sub === "cancel" && method === "POST") {
      const cancelled = platform.cancelBuild(owner, id);
      await streamsEnded(id);
      return cancelled;
    }
    if (sub === "discard" && method === "POST") return platform.discardBuild(owner, id);
    // One Allow: the values the card asked for (settings, keys) come with it, and what it drew as waiting (Builds.approveNow).
    if (sub === "approve" && method === "POST") {
      const body = await readJson(req).catch(() => ({}));
      return platform.approveBuild(owner, id, { settings: body.settings, keys: body.keys, declined: body.declined, waiting: body.waiting });
    }
    if (sub === "reject" && method === "POST") return platform.rejectBuild(owner, id);
    // Check it yourself, on a held build or an agent's tool that went live: your builder reads its code now, whatever
    // Settings › AI says, and it's kept.
    if (sub === "read" && method === "POST") return platform.readBuildCode(owner, id);
    // A held build's review card: its files against the version it was built on (or one file, ?path=), and its four renders.
    if (sub === "code" && method === "GET") {
      const path = url.searchParams.get("path");
      return path ? platform.reviewFile(owner, id, path) : platform.reviewCode(owner, id);
    }
    if (sub === "shots" && arg && method === "GET") return new Response(body(await platform.reviewShot(owner, id, arg)), { status: 200, headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
    if (sub === "screenshot") {
      platform.getBuild(owner, id);
      // ?scheme=dark: the dark-mode render, if the build has one (older builds have only light). ?sheet=widgets: the
      // widgets' sheet, when it was drawn beside the UI's screenshot.
      const name = url.searchParams.get("sheet") === "widgets" ? `${id}-widgets` : id;
      const png = (url.searchParams.get("scheme") === "dark" ? await platform.blobs.get(`screenshots/${name}-dark.png`) : undefined) ?? (await platform.blobs.get(`screenshots/${name}.png`));
      if (!png) throw new PlatformError("not_found", "no screenshot for this build");
      return new Response(body(png), { status: 200, headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
    }
    if (sub === "icon") {
      const b = platform.getBuild(owner, id);
      // One that waits for approval has its glyph in its frozen candidate.
      const g = await platform.buildGlyph(id, b.status === "review" ? b.review?.contentHash : undefined);
      if (!g) throw new PlatformError("not_found", "no icon yet");
      return new Response(g.svg, { status: 200, headers: { "content-type": "image/svg+xml", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
    }
    const view = platform.getBuild(owner, id);
    // An app its Allow card names that isn't installed: named, and a connection said as one, as Info names it.
    await nameNotInstalled(platform, owner, host, [view.review?.allow]);
    return { ...view, ...(await buildTile(platform, host, owner, view)) };
  }

  if (resource === "schedules") {
    if (!id && method === "POST") return platform.createSchedule(owner, pick(await readJson(req), ["capabilityId", "operation", "operationVersion", "input", "cadence"]) as any);
    if (!id) return withWaits(platform, platform.listSchedules(owner));
    if (method === "PUT") return platform.updateSchedule(owner, id, pick(await readJson(req), ["status", "cadence", "input"]) as any);
    if (method === "DELETE") return platform.deleteSchedule(owner, id), { ok: true };
    if (method === "POST" && sub === "run") return platform.runScheduleNow(owner, id);
  }

  if (resource === "confirmations") {
    // Allow all N: the calls the owner saw (one agent, one operation).
    if (id === "all" && method === "POST") {
      const ids = (await readJson(req))?.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === "string")) throw new PlatformError("invalid_request", "ids: the calls to allow, a list of their ids");
      return platform.approveConfirmations(owner, ids);
    }
    if (id && method === "POST") {
      // A hitl call allowed after it stopped waiting runs now: its result, or why it failed, comes back (`ran`).
      const r = platform.decideConfirmation(owner, id, !!(await readJson(req)).approve);
      return r.ran ? { ok: true, ran: await r.ran } : r;
    }
    return confirmationsOf(platform, owner);
  }

  if (resource === "activity") {
    return activity(platform, host, owner, {
      capability: url.searchParams.get("capability") || undefined,
      agent: url.searchParams.get("agent") || undefined,
      before: url.searchParams.get("before") || undefined,
      kinds: url.searchParams.get("kinds")?.split(",").filter(Boolean),
      limit: Math.min(Number(url.searchParams.get("limit") ?? 100), 300),
    });
  }

  // The usage counts' question, asked in Hewn's own dialog (Get started's step): kept, so no other place asks it again.
  if (resource === "settings" && id === "usage-asked" && method === "POST") {
    platform.agents(owner); // owner only
    if (platform.registry.getKv(USAGE_ASKED) === undefined) platform.registry.setKv(USAGE_ASKED, "get-started");
    return { ok: true };
  }

  // Hewn's Allow (#497): the ask Get started's screen had Hewn record, for the confirm the page draws over it, and on
  // the owner's Allow, exactly that change, once. Only this, the owner's own session, reads or confirms one.
  if (resource === "allow" && id) {
    platform.agents(owner); // owner only
    if (method === "GET" && !sub) return readAsk(platform, id, url.searchParams.get("load") ?? "");
    if (method === "POST" && sub === "confirm") return confirmAsk(platform, host, owner, id, await readJson(req));
  }

  if (resource === "settings") {
    platform.agents(owner); // owner only
    // Whether the usage counts' question was asked, wherever (Get started reads it through hewn.setup()).
    const asked = { usageAsked: platform.registry.getKv(USAGE_ASKED) !== undefined };
    if (method === "PUT") {
      const change = await readJson(req);
      // Hosted: the host manages how long an untouched Home keeps asking (HOSTED_HOME_IDLE_MINUTES).
      if (host.hosted && change?.homeIdleMinutes !== undefined) throw new PlatformError("invalid_request", `the host sets how long an untouched Home keeps asking for changes (${HOSTED_HOME_IDLE_MINUTES} minutes)`);
      const next = await host.settings.write(pick(change, ["builder", "intake", "maxBuildAttempts", "sandbox", "backupDir", "firstRunDone", "logRetentionDays", "timeZone", "locale", "jobsChosen", "jobModels", "agentModels", "buildPasses", "appDataLimitMB", "appDataLimitsMB", ...OLD_SETTING_NAMES, "codeReading", "agentApprovalMode", "releaseCheck", "usageCounts", "claudeRunsOn", "homeIdleMinutes"]));
      host.log(`web settings changed: ${JSON.stringify(next)}`);
      return { ...withOldSettingNames(next), ...asked, ...(host.hosted ? { hosted: true, homeIdleMinutes: HOSTED_HOME_IDLE_MINUTES } : {}) };
    }
    return { ...withOldSettingNames(await host.settings.read()), ...asked, ...(host.hosted ? { hosted: true, homeIdleMinutes: HOSTED_HOME_IDLE_MINUTES } : {}) };
  }

  // Settings → Models: provider keys (write-only), tiers, budget, the model catalog, spend.
  if (resource === "models") {
    if (!id && method === "GET") {
      const m = platform.models(owner);
      // Hosted: the allowance as stated (read now for the Models page, `fresh=1`; else the last 10 minutes').
      if (!m.host || !host.allowance) return m;
      const allowance = await host.allowance(url.searchParams.get("fresh") === "1").catch(() => null);
      return { ...m, host: { ...m.host, allowance } };
    }
    if (!id && method === "PUT") return platform.setModelSettings(owner, pick(await readJson(req), ["provider", "tiers", "monthlyCapUsd", "capabilityCapsHost", "capabilityCapsUsd", "prices"]));
    if (id === "keys" && sub && method === "PUT") {
      // A key (with its expiry, if the owner gave one), or only the expiry of the key that's set.
      const b = await readJson(req);
      const expiresOn = typeof b.expiresOn === "string" ? b.expiresOn : null;
      return b.key === undefined ? platform.setModelKeyExpiry(owner, sub, expiresOn) : platform.setModelKey(owner, sub, String(b.key ?? ""), { expiresOn });
    }
    if (id === "keys" && sub && method === "DELETE") return platform.setModelKey(owner, sub, null);
    if (id === "check" && sub && method === "POST") return platform.checkModelProvider(owner, sub);
    if (id === "catalog" && method === "POST") {
      platform.models(owner); // owner only
      return platform.refreshModelCatalog();
    }
    if (id === "spend" && method === "GET") return platform.modelSpend(owner, url.searchParams.get("month") ?? undefined);
  }

  if (resource === "setup") return setupRoute(platform, host, owner, req, id, sub);

  if (resource === "tools") {
    platform.agents(owner); // owner only
    // /api/tools/<agent>/models: what that agent's CLI (or the host's builder) offers, and the
    // names agents may ask a build by it to use, as the platform checks them.
    if (id && sub === "models") {
      const catalog = host.modelCatalog ? await host.modelCatalog(id, url.searchParams.get("fresh") === "1") : { agent: id, models: [{ id: "default", label: "Default", kind: "default", efforts: [] }] };
      return { ...catalog, agentModels: agentModels(await host.settings.read(), id) };
    }
    // /api/tools/sign-in-command: the command that signs Claude Code in for this Hewn, as Hewn makes it. The web shows a
    // command to copy only when an error's words end with exactly this one, never one it found in the words.
    if (id === "sign-in-command" && !sub) return host.hosted || !host.signInCommand ? {} : { command: await host.signInCommand() };
    // /api/tools/<agent>/fetch: Hewn's Docker image downloads that builder (the owner picked it, or asked again).
    if (id && sub === "fetch" && req.method === "POST") {
      if (host.hosted || !host.fetchBuilder) throw new PlatformError("invalid_request", "Hewn downloads a builder only in its Docker image");
      return host.fetchBuilder(id);
    }
    return host.tools ? host.tools() : [];
  }

  if (resource === "status") {
    platform.agents(owner); // owner only
    const firstRun = !platform.list(owner).length && !(await host.settings.read()).firstRunDone;
    return { ...(host.status ? await host.status() : {}), abi: ABI, firstRun, agents: platform.agents(owner).length };
  }

  // Home: a layout of icons and widgets. Widgets draw their cached view first, then refresh one by one. `changes`: where
  // Home's question for what changed since starts.
  // A new Hewn's Get started, still to be installed: Home says how it goes; Try again installs it again.
  if (resource === "home" && id === "get-started" && method === "POST") {
    if (host.shelf) void installGetStarted(platform, host, (m) => host.log(m));
    return { getStarted: getStartedInstall(platform) };
  }
  if (resource === "home" && !id && method === "GET") return { getStarted: getStartedInstall(platform), layout: platform.homeLayout(owner), sort: platform.homeSort(owner), density: platform.homeDensity(owner), gallery: platform.widgetGallery(owner), changes: platform.homeChanges(owner, null).at };
  // Home's folders alone: search finds a tool by its folder's name, and asks for no more than that.
  if (resource === "home" && id === "folders" && method === "GET") return { folders: platform.homeFolders(owner), hidden: platform.homeHidden(owner) };
  // An open Home's question, every few seconds: what changed since it last asked.
  if (resource === "home" && id === "changes" && method === "GET") return platform.homeChanges(owner, url.searchParams.get("since"));
  // `sort` ("az", or null for the owner's own order) and `density` (how far apart the tiles stand) are saved with the
  // layout when they're sent.
  if (resource === "home" && id === "layout" && method === "PUT") {
    const b = await readJson(req);
    return { layout: platform.setHomeLayout(owner, b.entries, b.sort, b.density), sort: platform.homeSort(owner), density: platform.homeDensity(owner) };
  }
  if (resource === "home" && id === "widgets" && sub && arg === "refresh" && method === "POST") return platform.refreshHomeWidget(owner, sub);
  // A press on a widget's button: the call and the redraw in one step.
  if (resource === "home" && id === "widgets" && sub && arg === "press" && method === "POST") {
    const b = await readJson(req);
    return platform.pressHomeWidget(owner, sub, typeof b.tap === "string" ? { tap: b.tap } : { operation: String(b.operation ?? ""), input: b.input }, b.confirmed === true);
  }
  // A widget's current view without placing it (the Widgets dialog's preview).
  if (resource === "home" && id === "preview" && method === "POST") {
    const b = await readJson(req);
    const capId = String(b.id ?? "");
    try {
      return await platform.widget(owner, capId, String(b.widget ?? ""), b.input && typeof b.input === "object" ? b.input : {});
    } catch (e) {
      // Why it isn't ready as the owner sees it (#653): the widget's own run is told nothing of other apps, so another app
      // it needs that isn't installed would go unsaid.
      const st = e instanceof PlatformError && e.code === "not_ready" ? notReadyOf(platform.readiness(capId)) : null;
      if (st && !st.ready && !st.suspended) {
        await nameNotInstalled(platform, owner, host, [st]);
        throw new PlatformError("not_ready", (e as Error).message, st);
      }
      throw e;
    }
  }
  // Show on Home, from a tool's menu: one icon shown or hidden, the rest of the layout as it is (not read whole here).
  if (resource === "home" && id === "icons" && sub && !arg && method === "PUT") {
    const { shown } = await readJson(req);
    if (typeof shown !== "boolean") throw new PlatformError("invalid_request", "send { shown: true } or { shown: false }");
    platform.showOnHome(owner, sub, shown);
    return { ok: true };
  }
  if (resource === "home" && id === "widgets" && !sub && method === "POST") return { layout: platform.placeWidget(owner, pick(await readJson(req), ["id", "widget", "size", "input"]) as any) };

  if (resource === "home" && id === "order" && method === "PUT") {
    platform.agents(owner); // owner only
    const ids = (await readJson(req)).ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw new PlatformError("invalid_request", "send { ids: [...] }");
    platform.registry.setHomeOrder(ids.filter((x) => platform.registry.getCapability(x)));
    return { ok: true };
  }

  if (resource === "sessions") {
    if (id === "signout" && method === "POST") {
      platform.signOut(current);
      return send(200, { ok: true }, { "set-cookie": sessionCookie(site, "", 0) });
    }
    if (id && method === "DELETE") {
      platform.revokeWebSession(owner, id);
      return { ok: true };
    }
    return platform.webSessions(owner, current);
  }

  if (resource === "passkeys") {
    if (method === "GET" && !id) return platform.passkeys(owner);
    if (method === "DELETE" && id) return platform.removePasskey(owner, id), { ok: true };
    if (site.kind !== "public") throw new PlatformError("invalid_request", "passkeys are added on the public address, from the device that will use them");
    if (method === "POST" && id === "options") return platform.passkeyCreateOptions(owner, site.rpId!);
    if (method === "POST" && !id) return platform.addPasskey(owner, { origin: site.web, rpId: site.rpId! }, await readJson(req));
  }

  if (resource === "remote" && method === "GET") {
    platform.agents(owner); // owner only
    const url = platform.publicUrl() ?? null;
    // Where a reverse proxy on this machine forwards to (the public listener); `hewn url` says the same.
    return { url, here: site.kind, records: url ? dnsRecords(url) : [], proxyTo: `127.0.0.1:${host.port + 1}`, passkeys: platform.passkeys(owner) };
  }

  if (resource === "backups") {
    platform.agents(owner); // owner only
    if (!host.backups) throw new PlatformError("not_found", "backups are not available here");
    if (method === "POST") {
      const b = await host.backups.now();
      host.log(`web backup: ${b.file} (${b.bytes} bytes)`);
      return b;
    }
    return { dir: await host.backups.location(), backups: await host.backups.list(), sameDisk: (await host.backups.sameDisk?.()) ?? null };
  }

  if (resource === "agents") {
    if (id === "pending") {
      // OAuth connection requests waiting for the owner.
      if (sub && method === "POST") {
        const b = await readJson(req);
        return platform.decideAgent(owner, sub, b.approve ? { approve: true, name: b.name, scopes: b.scopes as Scope[], capabilities: b.capabilities, ...(b.approvalMode !== undefined ? { approvalMode: b.approvalMode } : {}) } : { approve: false });
      }
      return platform.pendingAgents(owner);
    }
    if (!id) {
      // Last call per agent, for "Last used …" and the live dot (calls are newer than the token check's minute).
      const last = new Map<string, string>();
      for (const c of await recentCalls(platform, owner, 5000, 2000)) if (!last.has(c.caller)) last.set(c.caller, c.at);
      return platform.agents(owner).map((a) => {
        const call = last.get(a.id) ?? null;
        return { ...a, lastUsedAt: [call, a.lastUsedAt].filter(Boolean).sort().at(-1) ?? null };
      });
    }
    if (method === "PUT") {
      const b = await readJson(req);
      return platform.updateAgent(owner, id, { ...(b.scopes ? { scopes: b.scopes as Scope[] } : {}), ...(b.capabilities ? { capabilities: b.capabilities } : {}), ...(b.approvalMode !== undefined ? { approvalMode: b.approvalMode } : {}) });
    }
    // Its build held one of your stored keys, and you've looked: it may build again.
    if (sub === "key-lock" && method === "DELETE") return (platform.acknowledgeKeyLock(owner, id), { ok: true });
    if (method === "DELETE") return platform.updateAgent(owner, id, "revoke");
  }

  if (resource === "intake" && method === "POST") {
    if (!host.intake) throw new PlatformError("not_found", "intake is not configured");
    const intake = host.intake;
    const body = (await readJson(req)) as IntakeRequest;
    // A turn of the tool's thread: the owner's message joins the thread now (another tab sees it on its way), the
    // conversation the intake reads is the thread's, and the reply joins it once it comes. One at a time per tool.
    let thread: ThreadReply | undefined;
    // Hewn's to fill in, never the client's.
    delete body.threadBefore;
    if (body.thread === true) {
      if (body.mode !== "modify" || !body.capabilityId) throw new PlatformError("invalid_request", "a thread is a tool's: mode modify, with its capabilityId");
      if (typeof body.turn?.content !== "string" || !body.turn.content.trim()) throw new PlatformError("invalid_request", "turn: the owner's message, as text");
      const capabilityId = body.capabilityId;
      if (threadReplies.has(capabilityId)) throw new PlatformError("conflict", "A reply in this thread is on its way. Wait for it, or stop it where it was sent.");
      const seq = platform.addThreadTurn(owner, capabilityId, { role: "user", content: body.turn.content, ...(body.turn.attachments !== undefined ? { attachments: body.turn.attachments as any } : {}) });
      thread = new ThreadReply(capabilityId, seq);
      threadReplies.set(capabilityId, thread);
      body.messages = platform.threadTurns(capabilityId);
      // What came before it in the thread: its last entries, as a build gets them (THREAD.md), not one earlier conversation.
      const before = platform.threadRecent(capabilityId);
      if (before.length) body.threadBefore = before;
    }
    // Nothing may leave the thread waiting: a request refused before the intake runs ends its turn there too.
    const prepare = async () => {
      const catalog = platform.list(owner).map((c) => ({ id: c.id, name: c.name, purpose: c.purpose, operations: c.operations, ...(c.kind ? { kind: c.kind } : {}) }));
      // Official Tools the owner hasn't installed: one that covers the request is named (and linked), not drafted again.
      // They help the answer, nothing more: if they can't be read (or one's manifest doesn't parse), the intake goes on
      // without them, as it did before there were any.
      let shelf: Awaited<ReturnType<NonNullable<typeof host.shelf>["tools"]>>["tools"] = [];
      let official: ReturnType<typeof platform.officialForIntake> = [];
      if (body.mode !== "summarize" && host.shelf)
        try {
          shelf = (await host.shelf.tools()).tools;
          official = platform.officialForIntake(owner, shelf);
        } catch (e) {
          host.log(`web intake: Official Tools not read (${e instanceof Error ? e.message : e})`);
          shelf = [];
          official = [];
        }
      if (body.mode === "modify" && !body.capabilityId) throw new PlatformError("invalid_request", "a change needs a capabilityId");
      if (body.session !== undefined && (typeof body.session !== "string" || !/^[\w-]{1,80}$/.test(body.session))) throw new PlatformError("invalid_request", "session must be a short id");
      // "Continue from here" on a version: that build's conversation, from the platform (the client only names the build).
      const earlier = body.earlier !== undefined ? earlierConversation(platform, owner, body.earlier?.buildId) : undefined;
      const currentManifest = body.mode !== "create" && body.capabilityId ? platform.get(owner, body.capabilityId) : undefined;
      const started = Date.now();
      const finish = (reply?: IntakeReply, error?: string) => {
        thread?.end(platform, owner, reply);
        const turn = body.messages.filter((m) => m.role === "user").length;
        const outcome = !reply ? `ERROR ${error}` : reply.kind === "questions" ? `${reply.questions.length} question(s)` : reply.kind === "widgets" ? `${reply.proposals.length} widget proposal(s)` : reply.kind === "ideas" ? `${reply.ideas.length} idea(s)` : reply.kind === "schedules" ? `${reply.schedules.length} schedule(s)` : reply.kind === "answer" ? "answer" : reply.kind === "new_tool" ? "new tool (for New tool)" : "draft";
        host.log(
          `web intake ${body.mode}${body.capabilityId ? ` ${body.capabilityId}` : ""} turn ${turn} → ${outcome} (${Math.round((Date.now() - started) / 1000)}s)`,
        );
        // The owner's intake conversations, for their own reference/debugging (never shown to agents).
        host.intakeLog?.({ at: new Date().toISOString(), mode: body.mode, capabilityId: body.capabilityId, messages: body.messages, reply, error }).catch(() => {});
      };
      // The owner's standing rules, for the intake to follow (and to propose more: what it asks to remember is recorded
      // below, for the owner to keep or not).
      const instructions = { global: platform.instructions(owner), ...(currentManifest ? { tool: platform.instructions(owner, body.capabilityId!) } : {}) };
      // What the owner attached (the client sends refs): the bytes come from the store, for the intake to read.
      if (!Array.isArray(body.messages)) throw new PlatformError("invalid_request", "messages must be a list");
      const messages = await Promise.all(body.messages.map(async (m) => (m?.attachments?.length ? { ...m, attachments: await platform.attachmentsWithData(owner, m.attachments) } : { ...m })));
      // Changes on their way: this one lands after them, so the intake builds on them rather than repeating them.
      // A change an agent asked for (or the owner's fix of one) is named, never quoted: its words are the agent's.
      const coming = currentManifest ? platform.changesComing(owner, body.capabilityId!).map((b) => (b.ownersAsk ? b.request || `(${b.kind})` : comingFromAgent(b))) : [];
      const request = { ...body, messages, catalog, ...(official.length ? { official } : {}), current: currentManifest, coming: coming.length ? coming : undefined, instructions, ...(earlier ? { earlier } : {}) } as IntakeRequest;
      return { request, finish, shelf };
    };
    let prepared: Awaited<ReturnType<typeof prepare>>;
    try {
      prepared = await prepare();
    } catch (e) {
      thread?.end(platform, owner);
      throw e;
    }
    const { request, finish, shelf } = prepared;
    const kept = (whole: IntakeReply): IntakeReply => {
      // Only Official Tools are drawn as links to their page: an id the intake made up is dropped.
      const { official: named, ...reply } = whole;
      const ships = new Set(shelf.map((t) => t.id));
      const linked = (named ?? []).filter((id) => ships.has(id));
      if (linked.length) (reply as IntakeReply).official = linked;
      // What it asks to remember or drop: proposed, saved only when the owner keeps it (rule-proposals.ts).
      const { remember, forget, ...rest } = reply as IntakeReply;
      const turn = Array.isArray(body.messages) ? body.messages.filter((m) => m?.role === "user").length : 0;
      const proposed = recordProposals(platform, owner, { capabilityId: body.capabilityId, session: body.session, turn }, remember, forget);
      return proposed.remember.length || proposed.forget.length ? { ...rest, proposed } : rest;
    };
    // With Accept: text/event-stream the answer streams as it is written: progress events, then reply (or error).
    if (!/text\/event-stream/.test(req.headers.get("accept") ?? "")) {
      try {
        const reply = kept(await intake(request, thread && ((p) => (p as IntakeProgress).charge === undefined && thread!.progress(p as IntakeProgress))));
        finish(reply);
        return reply;
      } catch (e) {
        finish(undefined, (e as Error).message);
        throw e;
      }
    }
    // The owner can stop it (Stop in the chat closes the request): the intake's CLI is stopped too. A thread's reply
    // goes on when the request closes (a reload, a closed tab) and joins the thread: only Stop (DELETE …/thread/reply)
    // stops it there.
    return sse(
      { "content-security-policy": WEB_CSP },
      async (event, closed) => {
        const signal = thread ? thread.stop.signal : closed;
        try {
          const reply = kept(await intake(request, (p) => ((p as IntakeProgress).charge !== undefined ? platform.recordHostCharge(owner, "intake", (p as IntakeProgress).charge) : (thread?.progress(p as IntakeProgress), event("progress", p))), signal));
          // Into the thread first: a tab told of it now finds it there.
          finish(reply);
          event("reply", reply);
        } catch (e) {
          const message = signal.aborted ? "stopped" : (e as Error).message;
          event("error", { message });
          finish(undefined, message);
        }
      },
      req.signal,
    );
  }

  throw new PlatformError("not_found", `no route ${method} ${url.pathname}`);
}

/** A reply on its way in a tool's thread (one at a time per tool), for another tab to show and to take its place. */
class ThreadReply {
  private last: IntakeProgress | null = null;
  private readonly since = new Date().toISOString();
  private done = false;
  /** Stop: aborted by the owner's Stop only, not by the request closing. */
  readonly stop = new AbortController();
  readonly capabilityId: string;
  readonly seq: number;
  constructor(capabilityId: string, seq: number) {
    this.capabilityId = capabilityId;
    this.seq = seq;
  }
  progress(p: IntakeProgress) {
    this.last = { ...this.last, ...p };
  }
  /** What GET …/thread says of it: the owner's turn it answers, since when, and the latest of what it's doing. */
  view() {
    return { seq: this.seq, since: this.since, ...(this.last ? { progress: this.last } : {}) };
  }
  /** It came (the reply joins the thread), or it didn't (stopped or failed: the owner's turn goes, back to their box). */
  end(platform: Platform, owner: Agent, reply?: IntakeReply) {
    if (this.done) return;
    this.done = true;
    if (threadReplies.get(this.capabilityId) === this) threadReplies.delete(this.capabilityId);
    try {
      // A reply longer than a turn keeps (a very long answer) is cut to fit: the thread still has it, as the tab does.
      if (reply) platform.addThreadTurn(owner, this.capabilityId, { role: "intake", content: intakeTurnText(reply).slice(0, MAX_TURN_CHARS), reply });
      else platform.dropThreadTurn(owner, this.capabilityId, this.seq);
    } catch (e) {
      // The tool was deleted meanwhile: its thread went with it. Anything else is a fault, said as one.
      if (!(e instanceof PlatformError && e.code === "not_found")) throw e;
    }
  }
}
const threadReplies = new Map<string, ThreadReply>();
/**
 * A build from the tool's thread: refused while a reply in it is on its way (asked for in this tab or another), so a
 * build never starts without what that reply says, or ends the conversation under it.
 */
function buildFromThread(platform: Platform, owner: Agent, capabilityId: string, start: Parameters<Platform["buildFromThread"]>[2]) {
  if (threadReplies.has(capabilityId)) throw new PlatformError("conflict", "A reply in this thread is on its way. Build once it comes, or stop it.");
  return platform.buildFromThread(owner, capabilityId, start);
}

/**
 * A reply as the intake reads it back next turn: its message, and what it proposed in full. The web client's turnOf
 * (web/app/turns.js) writes the same for a conversation it keeps itself (New tool's): test/thread.test.ts keeps the
 * two saying the same.
 */
export function intakeTurnText(reply: IntakeReply): string {
  const r = reply as any;
  const schedules = (list: any[] = []) => list.map((x) => `- ${x.operation} ${x.cadence}${x.why ? ` (${x.why})` : ""}`).join("\n");
  const draft = (d: any) =>
    [
      d.name && `${d.name}: ${d.purpose}`,
      d.requirements ?? d.request,
      d.connection && (d.connection.mode === "create" ? `First builds the connection ${d.connection.name}: ${d.connection.purpose}\n${d.connection.requirements}` : `First changes the connection ${d.connection.capabilityId}: ${d.connection.request}`),
      d.schedules?.length && `Schedules:\n${schedules(d.schedules)}`,
    ]
      .filter(Boolean)
      .join("\n");
  const join = (parts: unknown[], sep = "\n\n") => parts.filter(Boolean).join(sep);
  switch (r.kind) {
    case "questions":
      return join([r.message, ...(r.questions ?? [])], "\n");
    case "answer":
      return String(r.message ?? "");
    case "widgets":
      return join([r.message, ...(r.proposals ?? []).map((p: any, i: number) => `${i + 1}. ${p.title} (${p.template ?? "own"}; ${(p.sizes ?? []).join(", ")}${p.replaces ? `; replaces ${p.replaces}` : ""}): ${p.shows}`)], "\n");
    case "ideas":
      return join([r.message, `IDEAS\n${(r.ideas ?? []).map((d: any, i: number) => `${i + 1}. ${draft(d)}`).join("\n\n")}`]);
    case "schedules":
      return join([r.message, `SCHEDULES\n${schedules(r.schedules)}`]);
    // A thread's Polish from before Polish was removed (#692).
    case "polish":
      return join([r.message, `POLISH${r.polish?.note ? `\nNote: ${r.polish.note}` : ""}`]);
    case "new_tool":
      return join([r.message, `NEW APP (not built from here: the owner starts it from New app)\n${draft(r.draft ?? {})}`]);
    default:
      return join([r.message, `DRAFT\n${draft(r.draft ?? {})}`]);
  }
}

/**
 * Readings under way, by staged file. The client stops one itself (DELETE …/summary, or dropping the
 * file): a closed request doesn't always reach this far (workerd), and the agent should stop then.
 */
const readings = new Map<string, AbortController>();

/** The intake's agent isn't there: none set up, none by that name, or its CLI isn't installed (the sandbox can't start it). */
export const NO_READER = /intake is not configured|no intake named|intake isn't configured|execvp.*No such file/i;
const NO_BUILDER = "No builder is set up (Settings › AI)";

/**
 * R2: your builder reads a staged tool's code before it's installed (the intake, mode "summarize"):
 * what it does with your data, and what it found, kept with the staged file for the install. With
 * Accept: text/event-stream it streams as the intake does (progress, then the reading; a ping while
 * the agent is quiet, so a proxy doesn't cut a long one). Stopping it (`readings`) or closing the
 * request stops the agent, and a reading that ends after that isn't kept.
 */
async function readBundle(platform: Platform, host: SurfaceHost, owner: Agent, token: string, req: Request): Promise<unknown> {
  const intake = host.intake;
  if (!intake) throw new PlatformError("not_found", NO_BUILDER);
  const bundle = await platform.summaryInput(owner, token);
  // Who reads it: the agent the intake runs on (the builder's).
  const by = intakeJob(await host.settings.read()).agent;
  const read = async (closed?: AbortSignal, onProgress?: (p: IntakeProgress) => void) => {
    readings.get(token)?.abort();
    const stop = new AbortController();
    readings.set(token, stop);
    const signal = closed ? AbortSignal.any([closed, stop.signal]) : stop.signal;
    const started = Date.now();
    const log = (outcome: string) => host.log(`web intake summarize ${bundle.manifest.id} → ${outcome} (${Math.round((Date.now() - started) / 1000)}s)`);
    try {
      const reply = await intake({ mode: "summarize", messages: [], bundle }, (p) => ((p as IntakeProgress).charge !== undefined ? platform.recordHostCharge(owner, "intake", (p as IntakeProgress).charge) : onProgress?.(p as IntakeProgress)), signal);
      const summary = reply.kind === "summary" ? readSummary(reply) : null;
      if (!summary) throw new PlatformError("operation_failed", "the reading didn't come back as a summary");
      // The owner moved on (Install anyway, Cancel, closed the sheet): a reading that ends now isn't theirs to keep.
      if (signal.aborted) throw new PlatformError("operation_failed", "stopped");
      const kept = await platform.keepSummary(owner, token, summary);
      log(`${summary.findings.filter((f) => f.kind === "warn").length} warning(s)`);
      return { summary: kept, unread: bundle.cut, seconds: Math.round((Date.now() - started) / 1000), by };
    } catch (e) {
      log(`ERROR ${(e as Error).message}`);
      throw NO_READER.test((e as Error).message) && !signal.aborted ? new PlatformError("not_found", NO_BUILDER) : e;
    } finally {
      if (readings.get(token) === stop) readings.delete(token);
    }
  };
  if (!/text\/event-stream/.test(req.headers.get("accept") ?? "")) return read(req.signal);
  return sse(
    { "content-security-policy": WEB_CSP },
    async (event, signal) => {
      const ping = setInterval(() => event("ping", null), 15_000);
      try {
        event("reply", await read(signal, (p) => event("progress", p)));
      } catch (e) {
        event("error", { message: signal.aborted ? "stopped" : (e as Error).message });
      } finally {
        clearInterval(ping);
      }
    },
    req.signal,
  );
}

/**
 * A change on its way that an agent asked for, as the intake is told of it: who, never its words. The agent is the one
 * whose request it carries, also through the owner's retry or fix of its build.
 */
function comingFromAgent(b: { kind: string; requestedBy: string; agent?: string }): string {
  const what = b.kind === "widgets" ? "widgets build" : "change";
  const agent = JSON.stringify(b.agent ?? b.requestedBy);
  return b.requestedBy === USER.id || b.requestedBy === WEB_USER.id
    ? `(the owner's ${what} that carries on from one the agent ${agent} asked for; its words aren't given here)`
    : `(a ${what} the agent ${agent} asked for; its words aren't given here)`;
}

/** The conversation that led to a build (and the version it made), for the intake to continue from. */

function earlierConversation(platform: Platform, owner: Agent, buildId: unknown): NonNullable<IntakeRequest["earlier"]> {
  if (typeof buildId !== "string") throw new PlatformError("invalid_request", "earlier.buildId must be a build id");
  const b = platform.getBuild(owner, buildId);
  // An agent's build has no conversation with the intake (held work being fixed): what it asked for goes alongside,
  // labelled as the agent's words; a new tool's is its name, purpose and requirements.
  const conversation = platform.buildContext(owner, buildId).conversation ?? [];
  const r = (b.request ?? {}) as Record<string, unknown>;
  const said = (k: string) => (typeof r[k] === "string" && (r[k] as string).trim() ? (r[k] as string) : "");
  const asked = conversation.length ? "" : said("request") || [said("name"), said("purpose"), said("requirements")].filter(Boolean).join("\n");
  return { buildId, ...(b.resultVersion ? { version: b.resultVersion } : {}), messages: conversation, ...(asked ? { asked: { by: b.requestedBy, text: asked } } : {}) };
}

/**
 * Each build's events streams that are open: `ended` settles once one has ended on this side, `stop` ends it now. A
 * cancel answers only once they have ended: a client that closes its stream when the cancel answers (the build page
 * did before 0.4.14; it now lets the stream end itself) would otherwise race the stream's last events, and workerd logs each write to a closed stream as an error
 * (Broken pipe, Connection reset). A running build's end comes once its builder has exited and its transcript is kept,
 * which under load can take a while: after 2 s the streams are ended without it (the page has the cancel's answer).
 */
type OpenStream = { ended: Promise<void>; stop: () => void };
const openStreams = new Map<string, Set<OpenStream>>();
const within = (ms: number, p: Promise<unknown>) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([p, new Promise((r) => (timer = setTimeout(r, ms)))]).finally(() => timer !== null && clearTimeout(timer));
};
const streamsEnded = async (buildId: string) => {
  const open = [...(openStreams.get(buildId) ?? [])];
  if (!open.length) return;
  const all = Promise.all(open.map((s) => s.ended));
  await within(2000, all);
  for (const s of open) s.stop();
  await within(1000, all);
};

/** Server-sent events: replay the build transcript, then follow live until promoted/failed. */
function streamBuild(platform: Platform, owner: Agent, host: Pick<SurfaceHost, "shelf">, buildId: string, clientSignal: AbortSignal): Response {
  platform.getBuild(owner, buildId); // exists
  let ended!: () => void;
  const stopped = new AbortController();
  const entry: OpenStream = { ended: new Promise<void>((r) => (ended = r)), stop: () => stopped.abort() };
  const open = openStreams.get(buildId) ?? new Set();
  openStreams.set(buildId, open.add(entry));
  void entry.ended.then(() => {
    open.delete(entry);
    if (!open.size && openStreams.get(buildId) === open) openStreams.delete(buildId);
  });
  return sse(
    { "content-security-policy": WEB_CSP },
    async (event, signal) => {
      const transcript = (await platform.buildTranscript(owner, buildId).catch(() => undefined)) ?? "";
      for (const line of transcript.split("\n").filter(Boolean).slice(-500)) event("line", line);
      const stamp = () => new Date().toTimeString().slice(0, 8);
      const now = platform.stepState(buildId);
      if (now) event("step", now);
      const final = await platform.waitForBuild(owner, buildId, {
        timeoutMs: 30 * 60_000,
        signal,
        onEvent: (line) => event("line", `${stamp()} ${line}`),
        onStep: (step) => event("step", step),
      });
      // Named as the build's own answer names them: the page draws its Allow card again from this one.
      if (!signal.aborted) await nameNotInstalled(platform, owner, host, [final.review?.allow]);
      if (!signal.aborted) event("done", final);
    },
    AbortSignal.any([clientSignal, stopped.signal]),
    ended,
  );
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => k in (o ?? {})).map((k) => [k, o[k]]));

/** What a widget needs to say why its app isn't ready: the readiness, without the words for agents. */
const notReadyOf = ({ userAction: _, ...r }: ReturnType<Platform["readiness"]>) => r;

/**
 * A needed app that isn't installed, and isn't among the deleted apps to restore, is installed from Official Apps
 * when it's one of them (#653): `official`, and its name and kind from there when Hewn never had it ("Needs Telegram
 * connection."). One
 * that isn't can't be installed from anywhere: the app needs a change. Official Apps are read only for those, and only
 * their own manifests.
 */
async function nameNotInstalled(platform: Platform, owner: Agent, host: Pick<SurfaceHost, "shelf">, statuses: (Pick<Readiness, "notInstalled"> | null | undefined)[]) {
  const gone = statuses.flatMap((s) => s?.notInstalled ?? []).filter((t) => !t.deleted);
  if (!gone.length) return;
  const ids = new Set(gone.map((t) => t.id));
  // Official Apps that couldn't be read say nothing either way: the line offers the install, as before it's known.
  const read = host.shelf ? await host.shelf.tools().then((r) => r.tools, () => null) : [];
  if (read === null) return;
  const shelf = read.filter((t) => ids.has(t.id));
  const cards = new Map(platform.hubCards(owner, shelf).map((c) => [c.id, c]));
  for (const t of gone) {
    const card = cards.get(t.id);
    t.official = !!card;
    t.name ??= card?.name ?? null;
    // Drawn as Official Apps draw it, its glyph in its colours, not its initial.
    if (card) t.icon = card.icon;
    if (card?.kind === "connection") t.connection = true;
  }
}

/**
 * The deleted apps (Settings › Data), each drawn as on Home: its icon's kind and its colours. `standsFor`: the Official
 * tool one installed under another id ("telegram-2") answers for, so an app that names "telegram" finds it.
 */
async function deletedList(platform: Platform, owner: Agent) {
  return Promise.all(
    platform.archived(owner).map(async (a) => {
      const from = platform.registry.getCapability(a.id)?.source;
      return {
        ...a,
        iconKind: await platform.iconKind(a.id, { keep: false }).catch(() => null),
        hue: platform.hueOf(a.id),
        saturation: platform.saturationOf(a.id),
        ...(from?.from === "hub" && from.id && from.id !== a.id ? { standsFor: from.id } : {}),
        // A connection, named as one where it's said to be deleted ("The ◎ Garmin Trend connection was deleted.").
        ...((() => { try { return isConnection(platform.activeManifest(a.id)); } catch { return false; } })() ? { connection: true } : {}),
      };
    }),
  );
}

/** Home: active capabilities plus capabilities whose first build is still in flight. */
async function capabilityList(platform: Platform, owner: Agent, host: Pick<SurfaceHost, "shelf">) {
  const active = platform.activeBuilds();
  const latest = platform.registry.latestBuilds();
  const building = (capId: string) => {
    const b = active.find((x) => x.capabilityId === capId);
    return b ? { buildId: b.buildId, progress: b.state.progress, step: b.state.step, tests: b.state.tests ?? null } : null;
  };
  // A build held for the owner, per tool (the newest): opening the tool shows it, whatever was built since.
  // Read once per answer, and without their logs (hewn #404).
  const inReview = platform.registry.heldBuildHeads();
  const held = new Map(inReview.map((b) => [b.capabilityId, b.id]));
  // Each tool's row, read once (the sort below would read it at every comparison).
  const listed = platform.list(owner).map((c) => ({ c, row: platform.registry.getCapability(c.id) }));
  const order = (row: CapabilityRow | undefined) => row?.homeOrder ?? Number.MAX_SAFE_INTEGER;
  const caps: Record<string, any>[] = [];
  // Unplaced tiles follow in creation order, so a new capability lands last (next to "New").
  const created = (row: CapabilityRow | undefined) => row?.createdAt ?? "";
  for (const { c, row } of listed.sort((a, b) => order(a.row) - order(b.row) || created(a.row).localeCompare(created(b.row)))) {
    const m = platform.get(owner, c.id);
    // Its kind only: the icon itself is fetched by the page, and Home asks for this list again and again.
    const iconKind = await platform.iconKind(c.id).catch(() => null);
    const last = latest.get(c.id);
    const labels = platform.versionLabels(c.id);
    const notReady = c.ready ? null : notReadyOf(platform.readiness(c.id));
    const from = platform.registry.getCapability(c.id)?.source;
    caps.push({
      ...c,
      // An Official tool installed under another id ("habits-2"): the id it stands for, which an app that needs it names.
      ...(from?.from === "hub" && from.id && from.id !== c.id ? { standsFor: from.id } : {}),
      hasIcon: !!iconKind,
      // "image": an owner upload (shown as is); "glyph": a 5×5 glyph, the owner's or the builder's ui/icon.svg (tinted by the tile).
      iconKind,
      hue: platform.hueOf(c.id),
      saturation: platform.saturationOf(c.id),
      ui: !!m.ui?.available,
      // Get started as shipped with Hewn (unchanged since Official Tools made it): its screen may ask Hewn to open a sheet.
      getStarted: shippedGetStarted(platform, c.id),
      // An Official App as Official Apps made it (unchanged since): its page may prefill its own Change box (hewn.change).
      asShipped: platform.madeByOfficialTools(c.id) !== null,
      version: row?.activeVersion ?? null,
      // An installed app: the number its top bar shows ("4", or a fork's "1"), `forked` once the owner changed it (its
      // Forked pill, #731), its versions' numbers, which of them are the fork's, and the number the next change gets
      // (verOf, forkOf), #672. Null for any other.
      shown: (row?.activeVersion && labels?.get(row.activeVersion)?.number) ?? null,
      forked: (row?.activeVersion && labels?.get(row.activeVersion)?.forked) ?? false,
      labels: labels ? Object.fromEntries([...labels].map(([n, l]) => [n, l.number])) : null,
      forks: labels ? [...labels].filter(([, l]) => l.forked).map(([n]) => n) : null,
      next: nextLabel(labels, row?.activeVersion),
      requests: platform.registry.accessRequests(c.id).length,
      // Not ready only because the owner said no (Deny) to what it asks: nothing to nag about.
      saidNo: !!notReady?.onlySaidNo,
      // Not ready: what holds it back, for its widget to say (an approval, a secret, a model, an app to install …).
      notReady,
      // A failed build the owner discarded isn't shown on the tool (Home's badge, Info's notice): it's put aside.
      lastBuild: last && !last.discardedAt ? { buildId: last.id, status: last.status, builder: last.builder, ...(last.status === "failed" && failureOf(last.id, () => platform.registry.getBuild(last.id)?.log ?? []).paused ? { paused: true } : {}) } : null,
      building: building(c.id),
      held: held.get(c.id) ?? null,
      // Suspended by Hewn (it kept Hewn's tools from responding): opening it says why, with Resume.
      suspended: platform.suspension(c.id)?.reason ?? null,
    });
  }
  // Tools that aren't one yet: being built, or an agent's new tool held for the owner (its tile opens the review card).
  const unbuilt = (o: { id: string; name: string; purpose: string; buildId: string; status: string; glyph?: { hue: number | null; saturation: number | null }; connection: boolean }) => ({
    id: o.id,
    name: o.name,
    purpose: o.purpose,
    tags: [],
    operations: [],
    ready: false,
    hasIcon: !!o.glyph,
    iconKind: o.glyph ? "glyph" : null,
    iconUrl: o.glyph ? `/api/builds/${o.buildId}/icon` : null,
    hue: o.glyph?.hue ?? null,
    saturation: o.glyph?.saturation ?? null,
    ui: false,
    version: null,
    requests: 0,
    lastBuild: { buildId: o.buildId, status: o.status },
    building: building(o.id),
    held: o.status === "review" ? o.buildId : null,
    // A new connection belongs under Accounts, not on Home.
    ...(o.connection ? { kind: "connection" } : {}),
  });
  const pending: Record<string, any>[] = [];
  for (const b of active.filter((b) => b.kind === "create" && !caps.some((c) => c.id === b.capabilityId))) {
    // The builder writes the icon first, so a new capability has its own tile while it builds.
    pending.push(unbuilt({ id: b.capabilityId, name: b.name, purpose: b.purpose, buildId: b.buildId, status: "building", glyph: await platform.buildGlyph(b.buildId), connection: b.connection }));
  }
  for (const b of inReview.filter((b) => b.kind === "create" && !caps.some((c) => c.id === b.capabilityId))) {
    const req = b.request as { name?: string; purpose?: string; kind?: string };
    const name = platform.registry.getCapability(b.capabilityId)?.name ?? req.name ?? b.capabilityId;
    // The glyph its build drew stays on its tile while it waits (from the frozen candidate: its workspace is gone).
    pending.push(unbuilt({ id: b.capabilityId, name, purpose: req.purpose ?? "", buildId: b.id, status: "review", glyph: await platform.buildGlyph(b.id, b.contentHash ?? undefined), connection: b.connection || req.kind === "connection" }));
  }
  await nameNotInstalled(platform, owner, host, caps.map((c) => c.notReady));
  return [...caps, ...pending];
}

/**
 * A list a page polls (Home's tools), with an ETag of what it says: the browser asks again with If-None-Match, and an
 * unchanged list is a 304 it answers from its own cache.
 */
const withEtag = (req: Request, value: unknown): Promise<Response> =>
  validated(req, new TextEncoder().encode(JSON.stringify(value)), { "content-type": "application/json", "content-security-policy": WEB_CSP, "cache-control": "private, no-cache" });

const LIVE = new Set(["waiting", "open", "building", "validating"]);

/**
 * Failed builds nobody has dealt with: not retried or discarded, and nothing of that capability
 * promoted since (a later change replaced it).
 */
export function unresolvedFailures<T extends { buildId: string; capabilityId: string; kind: string; status: string; createdAt: string; request: Record<string, unknown>; discardedAt?: string }>(builds: T[]): T[] {
  return builds.filter(
    (b) =>
      b.status === "failed" &&
      !b.discardedAt &&
      !builds.some((x) => x.request?.retryOf === b.buildId || x.request?.autoRetryOf === b.buildId) &&
      !builds.some((x) => x.capabilityId === b.capabilityId && (x.kind === b.kind || b.kind === "create") && x.status === "promoted" && x.createdAt > b.createdAt),
  );
}

/**
 * A failed build's reason in one line, as its build page leads with it: the failure's title ("1 of
 * 3 tests didn't pass"), or, when the title only says the builder stopped, what it stopped on.
 */
export const failureReason = (f?: { title: string; detail: string }) => (!f ? "" : f.title === "The builder stopped" && f.detail ? f.detail : f.title);

export interface InboxItem {
  /**
   * "builder-model": the model the owner picked for building has a successor. "model-key": a provider's key the owner
   * said expires. "builder-sign-in": Claude Code builds or talks requests through here and isn't signed in on this Hewn.
   * "release": Hewn was updated (asks for nothing: gone once the owner opens it or puts it away). "updates": Official
   * Tools have a later version of tools the owner installed from them and hasn't changed (one row for all of them).
   */
  kind: "grant" | "build" | "review" | "agent" | "confirmation" | "schedule" | "model" | "model-key" | "spend" | "connection" | "builder-model" | "builder-sign-in" | "suspended" | "key-lock" | "release" | "get-started" | "updates";
  id: string;
  capabilityId?: string;
  agentId?: string;
  /** "schedule": when it runs (and `operation`, what), for the Inbox to say in words ("Fetch tonight", "daily at 6:00 PM"); `by`: who asks; `failures`: how many in a row stopped it (`stopped`). */
  cadence?: string;
  by?: string;
  failures?: number;
  /** "schedule": it stopped itself after failing (else an agent proposes it). */
  stopped?: true;
  /** "key-lock": the agent's name, for the dialog. */
  agentName?: string;
  /** A key lock: the secrets that turned up, as the owner knows them ("Tally secret"), when Hewn can name them. */
  secrets?: string;
  /** How many secrets `secrets` names, when it is more than one. */
  secretCount?: number;
  /** A key lock whose agent is no longer connected. */
  disconnected?: boolean;
  buildId?: string;
  title: string;
  detail: string;
  /** "info": tells, asks for nothing (sorts after what needs the owner). */
  severity: "warn" | "danger" | "info";
  action: string;
  /** "connection": what its health check says, not a setup it needs; the row opens Connections at it. */
  health?: true;
  at?: string;
  /** "builder-sign-in": the command that signs it in, in a terminal on the machine that runs Hewn (shown to copy). */
  command?: string;
  /** "confirmation": the operation that waits, and the schedule that made the call (its app and cadence), if one did. "schedule": the operation it runs. */
  operation?: string;
  schedule?: { capabilityId: string; cadence: string };
  /** "updates": the tools that have one, for the row's icons. */
  capabilityIds?: string[];
  /** "release": the usage counts' question goes with it (asked once after an update, never on a hosted Hewn: #492). */
  askUsage?: boolean;
  /**
   * "get-started": the update brought Get started, which this Hewn doesn't have (it came from before 0.5.0): a row that
   * opens its page in Official Tools to install it. Nothing is installed by itself.
   */
  getStarted?: { id: string; name: string; icon: HubCard["icon"] };
  /**
   * "grant", "connection": the other tool the detail names (what it wants to read or write to), and the detail without
   * that name, for an agent that may not see it (`inbox_list`).
   */
  about?: { capabilityId: string; detail: string; name?: string; icon?: NonNullable<Readiness["notInstalled"]>[number]["icon"]; connection?: true; deleted?: true; answeredBy?: string };
}

/** The version of Hewn the owner was last told about (the Inbox's notice after an upgrade), in platform_kv. */
export const RELEASE_TOLD = "inbox:release-told";
/**
 * Where the usage counts' question was asked (#492), in platform_kv: "get-started" (its step, in Hewn's own dialog) or
 * the version whose notice asked it in the Inbox. One record for both places: once asked, neither asks again.
 */
export const USAGE_ASKED = "usage-counts:asked";
/** The first version that says so: a Hewn on an older one runs a checkout ahead of its release, and says nothing. */
const RELEASE_TOLD_FROM = "0.4.14";
/** A release version: its numbers and pre-release identifiers ("0.4.14-rc.2+abc" → [0, 4, 14], ["rc", 2]); null for anything else ("unknown", a number). */
function parseVersion(v: unknown): { core: number[]; pre: (string | number)[] } | null {
  const m = typeof v === "string" ? /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim()) : null;
  return m ? { core: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split(".").map((x) => (/^\d+$/.test(x) ? Number(x) : x)) : [] } : null;
}
/** "0.4.14" vs "0.4.13": >0 when a is newer, by semver's rules (a pre-release before its release, rc.1 before rc.2); null when either isn't a version. */
export function cmpVersion(a: unknown, b: unknown): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return (x.pre.length ? 0 : 1) - (y.pre.length ? 0 : 1);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}
/**
 * Whether `version` is newer than the one told (`told`, as stored): a mark that can't be read (not a version) counts as
 * not told, so the notice shows and seeing it writes a good one. Reading and writing the mark both ask this.
 */
const newerThanTold = (version: string, told: unknown) => (cmpVersion(version, told) ?? 1) > 0;
/** Told about `version`: kept as the newest told (a stale page after a downgrade doesn't lower it). */
function tell(platform: Platform, version: string) {
  const told = platform.registry.getKv<unknown>(RELEASE_TOLD);
  if (told === undefined || newerThanTold(version, told)) platform.registry.setKv(RELEASE_TOLD, version);
}
/**
 * After an upgrade: one quiet notice that names the version Hewn runs now, linking to the changelog, until the owner
 * has seen it (`POST /api/inbox/release`: the Inbox that showed it closed). After several unseen upgrades, one, for the
 * newest. A new Hewn starts told: until its Inbox first loads, the version that made its store (STORE_MADE_BY) is the
 * one told, so an upgrade before then still shows. Hewn fetches nothing for it: the version is the running one's, the
 * host's own.
 */
/** The release that brought Get started: an update across it names it in the notice. */
const GET_STARTED_FROM = [0, 5, 0];
/** Whether `v` (a version, its pre-release ignored) is before the one that brought Get started. */
const beforeGetStarted = (v: unknown) => {
  const core = parseVersion(v)?.core;
  if (!core) return false;
  const i = core.findIndex((n, k) => n !== GET_STARTED_FROM[k]);
  return i >= 0 && core[i] < GET_STARTED_FROM[i];
};
/**
 * Whether the Inbox has the Get started row (kv): true from the update across 0.5.0 on, false once the row was opened.
 * Kept apart from the notice after the update, which goes once seen: an owner who reads What's new first keeps the row.
 */
export const GET_STARTED_ROW = "inbox:get-started";
/**
 * After an update across the release that brought Get started, on a Hewn without it (an updated Hewn doesn't get it by
 * itself): a row that opens its page in Official Tools, while they have it. It stays until Get started is installed (and
 * comes back if it's deleted) or the row is opened.
 */
/** Get started as shipped with Hewn: its active version is the one Official Tools made, unchanged since. */
const shippedGetStarted = (platform: Platform, id: string) => id === GET_STARTED && platform.madeByOfficialTools(id) === GET_STARTED;

/**
 * The owner's Allow on an ask (allow-asks.ts): used up whatever happens next, then exactly its change. Hewn's own
 * settings in one write; each agent the confirm listed (`agents`), one at a time. What was set and what wasn't, with why.
 */
async function confirmAsk(platform: Platform, host: SurfaceHost, owner: Agent, id: string, body: { load?: unknown; agents?: unknown; settings?: unknown } | undefined) {
  const { change } = readAsk(platform, id, String(body?.load ?? ""), { take: true });
  // Only what the confirm listed: its own settings by name (`settings`), and the agents (`agents`). A recorded setting
  // the confirm didn't show (it was already so when the confirm opened) is left as it is now.
  const listed = new Set(Array.isArray(body?.settings) ? body.settings.filter((k): k is string => typeof k === "string") : []);
  const { approvalMode } = change.set;
  const codeReading = listed.has("codeReading") ? change.set.codeReading : undefined;
  const secondLook = listed.has("secondLook") ? change.set.secondLook : undefined;
  // An approval style also sets where the agents that connect later start (#506), when the confirm listed that too.
  const later = listed.has("agentApprovalMode") ? approvalMode : undefined;
  const out: { settings: Record<string, unknown> | null; settingsError?: { status: number; message: string }; agents: { id: string; ok: boolean; status?: number; message?: string }[] } = { settings: null, agents: [] };
  const settings = { ...(codeReading ? { codeReading } : {}), ...(secondLook ? { buildPasses: passesOf(secondLook) } : {}), ...(later ? { agentApprovalMode: later } : {}) };
  if (Object.keys(settings).length) {
    try {
      out.settings = { ...(await host.settings.write(settings)), ...(host.hosted ? { hosted: true, homeIdleMinutes: HOSTED_HOME_IDLE_MINUTES } : {}) };
      host.log(`web settings changed by Allow: ${JSON.stringify(settings)}`);
    } catch (e) {
      out.settingsError = { status: STATUS[(e as PlatformError).code] ?? 400, message: (e as Error).message };
    }
  }
  const agents = approvalMode && Array.isArray(body?.agents) ? [...new Set(body.agents.filter((a): a is string => typeof a === "string"))].slice(0, 200) : [];
  for (const a of agents) {
    try {
      platform.updateAgent(owner, a, { approvalMode });
      out.agents.push({ id: a, ok: true });
    } catch (e) {
      out.agents.push({ id: a, ok: false, status: STATUS[(e as PlatformError).code] ?? 400, message: (e as Error).message });
    }
  }
  return out;
}

async function getStartedRow(platform: Platform, host: Partial<Pick<SurfaceHost, "shelf">>): Promise<InboxItem[]> {
  if (platform.registry.getKv(GET_STARTED_ROW) !== true || !host.shelf) return [];
  const has = platform.registry.getCapability(GET_STARTED);
  if (has?.activeVersion && !has.archivedAt) return [];
  const shelf = (await host.shelf.tools().catch(() => ({ tools: [] }))).tools;
  const card = shelf.some((x) => x.id === GET_STARTED) ? platform.hubCards(WEB_USER, shelf).find((c) => c.id === GET_STARTED) : undefined;
  if (!card) return [];
  // Its tile, as Official Tools show it: the row is drawn before it's installed.
  return [{ kind: "get-started", id: GET_STARTED, title: `${card.name} is in Official Apps`, detail: "Set up Hewn step by step.", severity: "info", action: `Add ${card.name} ›`, getStarted: { id: card.id, name: card.name, icon: card.icon } }];
}
export async function releaseNotice(platform: Platform, host: Pick<SurfaceHost, "version"> & Partial<Pick<SurfaceHost, "settings" | "hosted" | "shelf">>): Promise<InboxItem[]> {
  const version = host.version ? await host.version().catch(() => undefined) : undefined;
  // Not a release's version ("unknown"): nothing to say, nothing kept.
  if (!version || !parseVersion(version)) return [];
  const notice = noticeFor(platform, version);
  // The usage counts' question, once, with the first notice after an update while it's unanswered (a hosted Hewn sends none).
  const askUsage =
    notice.length > 0 && !host.hosted && !!host.settings && platform.registry.getKv(USAGE_ASKED) === undefined && (await host.settings.read().catch(() => ({ usageCounts: false }))).usageCounts === undefined;
  return [...(askUsage ? notice.map((n) => ({ ...n, askUsage })) : notice), ...(await getStartedRow(platform, host))];
}
/** The notice for `version`, the one Hewn runs, if the owner wasn't told of it yet. */
function noticeFor(platform: Platform, version: string): InboxItem[] {
  const madeBy = platform.registry.getKv<unknown>(STORE_MADE_BY);
  // Never told yet: a store that says which version made it counts that one as told; one made before that mark but
  // marked with its date is a new Hewn (told now, quietly); one made before either mark was updated from before 0.4.14.
  const stored = platform.registry.getKv<unknown>(RELEASE_TOLD);
  const told = stored !== undefined ? stored : parseVersion(madeBy) ? madeBy : undefined;
  if (told === undefined && (platform.registry.getKv(STORE_CREATED) !== undefined || (cmpVersion(version, RELEASE_TOLD_FROM) ?? 0) < 0)) return (tell(platform, version), []);
  if (told !== undefined && !newerThanTold(version, told)) return (stored === undefined && tell(platform, version), []);
  const item: InboxItem = { kind: "release", id: version, title: `Hewn is updated to ${version}`, detail: "What's new ›", severity: "info", action: "What's new ›" };
  // Updated across the release that brought Get started (from one before it, or from before 0.4.14, which says no
  // version): its row starts, once (opened, it doesn't come back).
  const crossed = (told === undefined || beforeGetStarted(told)) && !beforeGetStarted(version);
  if (crossed && platform.registry.getKv(GET_STARTED_ROW) === undefined) platform.registry.setKv(GET_STARTED_ROW, true);
  return [item];
}

/** ["A", "B", "C"] → "A, B and C". */
const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/**
 * Hosted: the allowance at 80% and once it's used up (as stated: `used` is the host's own count), saying when it
 * renews in the owner's time zone ("renews on 1 Dec"; 00:00Z on the 1st is still the 30th in the Americas).
 */
async function allowanceNotices(platform: Platform, host: SurfaceHost): Promise<InboxItem[]> {
  const a = host.allowance && platform.hostModels ? await host.allowance().catch(() => null) : null;
  if (!a || !a.of || a.used < 0.8 * a.of) return [];
  // In the owner's way of writing dates ("30 Nov", "Nov 30"), as every other date.
  const on = a.resetsAt && new Intl.DateTimeFormat(localOf({ locale: platform.locale() }).locale, { timeZone: platform.timezone(), day: "numeric", month: "short" }).format(new Date(a.resetsAt));
  if (a.used >= a.of) return [{ kind: "spend", id: "allowance", title: a.unit, detail: on ? `All ${a.of} used, and they renew on ${on}` : `All ${a.of} used`, severity: "danger", action: "Open" }];
  return [{ kind: "spend", id: "allowance", title: a.unit, detail: `${Math.floor((a.used / a.of) * 100)}% of ${a.of} used, and ${on ? `they renew on ${on}` : "they don't renew"}`, severity: "warn", action: "Open" }];
}

const usdText = (n: number) => `$${n >= 10 ? Math.round(n) : n.toFixed(2).replace(/\.00$/, "")}`;

/**
 * Everything that waits for the owner, in one list (the Inbox's "Needs you"), what's building,
 * and (with `recent`) the last few Activity rows. Each "needs" row opens its own sheet.
 */
async function inbox(platform: Platform, host: SurfaceHost, owner: Agent, recent: boolean) {
  const builds = recentBuilds(platform, owner);
  const needs = await needsOf(platform, host, owner, builds);
  // A tool in its first build isn't listed yet: its reserved name, not its id.
  const caps = platform.list(owner);
  const nameOf = (id: string) => platform.registry.getCapability(id)?.displayName ?? caps.find((c) => c.id === id)?.name ?? platform.registry.getCapability(id)?.name ?? id;
  const building = builds
    .filter((b) => LIVE.has(b.status))
    .map((b) => ({ buildId: b.buildId, capabilityId: b.capabilityId, name: platform.registry.getCapability(b.capabilityId) ? nameOf(b.capabilityId) : String(b.request?.name ?? b.capabilityId), kind: b.kind, status: b.status, step: b.step ?? null, tests: b.tests ?? b.step?.tests ?? null, dependsOn: b.dependsOn ?? null, queued: !!b.queued }));
  return { needs, building, ...(recent ? { recent: (await activity(platform, host, owner, { limit: 6 })).items } : {}) };
}

/** The builds the Inbox looks at: the last 60. */
const recentBuilds = (platform: Platform, owner: Agent) => platform.registry.recentBuilds(60).map((id) => platform.getBuild(owner, id));

/** A key-lock row as an agent reads it (`inbox_list`): it can't build until the owner looks, and nothing of why. */
export const KEY_LOCK_WORDS = "can't build until you look at the Inbox";

/** A tool's schedules for Info › Schedules: an active one whose runs are skipped while the tool waits for the owner's approval says so. */
function withWaits(platform: Platform, list: Schedule[]): (Schedule & { waitsForApproval?: true })[] {
  const waits = new Map<string, boolean>();
  const of = (id: string) => (waits.has(id) ? waits.get(id)! : (waits.set(id, platform.scheduleWaitsForApproval(id)), waits.get(id)!));
  return list.map((s) => (s.status === "active" && of(s.capabilityId) ? { ...s, waitsForApproval: true as const } : s));
}

/** Where the owner deals with an Inbox item in the web client: the page its row leads to, else Home, where the Inbox is. */
export function inboxLink(n: InboxItem): string {
  const enc = encodeURIComponent;
  if ((n.kind === "build" || n.kind === "review") && n.buildId) return `/#/b/${enc(n.buildId)}`;
  if (n.kind === "agent") return "/#/agents";
  if (n.kind === "connection" && n.health && n.capabilityId) return `/#/connections?c=${enc(n.capabilityId)}`;
  if (n.kind === "get-started" && n.getStarted) return `/#/new/apps/${enc(n.getStarted.id)}?install=1`;
  if (n.kind === "builder-model" || n.kind === "builder-sign-in") return "/#/settings/ai";
  if (n.kind === "model-key" || (n.kind === "spend" && !n.capabilityId)) return "/#/settings/ai/models";
  if (n.kind !== "confirmation" && n.kind !== "key-lock" && n.capabilityId) return `/#/c/${enc(n.capabilityId)}`;
  // One tool with an update: its page, whose band has Update. Several: Home, where the Inbox's row lists them all.
  if (n.kind === "updates" && n.capabilityIds?.length === 1) return `/#/c/${enc(n.capabilityIds[0])}`;
  return "/#/";
}

/**
 * What waits for the owner, for an agent with the `inbox` scope (`inbox_list`): the Inbox's rows ("Needs you"), the same
 * ones in the same order, each with a link into the web client (on `origin`, the address the agent reached Hewn at,
 * where there is one), and counts by kind. Read-only: nothing in it approves or changes anything.
 */
export async function inboxList(platform: Platform, host: SurfaceHost, origin?: string, agent?: Agent, etag?: string) {
  const needs = await needsOf(platform, host, WEB_USER, recentBuilds(platform, WEB_USER));
  // A key-lock row says no more than the rest of the list does (an agent reads this, the locked one too, and the scan
  // must never be an oracle on the owner's keys: security-and-authority.md). Which keys: never. Which tool and when:
  // only where the build the lock is about is a row of its own, which names its tool and time already; then the lock's
  // row takes that build's time and stays where the owner's Inbox has it. Else who, and that it waits, at a fixed place.
  // Either way it links to Home: the lock is released from the Inbox's dialog there (Let it build again), not a build's page.
  const rows = new Map(needs.filter((n) => (n.kind === "build" || n.kind === "review") && n.buildId).map((n) => [n.buildId!, n]));
  const shown = (n: InboxItem) => n.kind === "key-lock" && !!n.buildId && rows.has(n.buildId);
  const items = needs.map((n) =>
    n.kind === "key-lock"
      ? shown(n)
        ? { kind: n.kind, title: n.title, detail: `${n.agentName ?? "An agent"} ${KEY_LOCK_WORDS}`, severity: n.severity, at: rows.get(n.buildId!)!.at, link: `${origin ?? ""}${inboxLink(n)}`, cut: false, tool: n.capabilityId }
        : { kind: n.kind, title: n.agentName ?? "An agent", detail: KEY_LOCK_WORDS, severity: n.severity, link: `${origin ?? ""}${inboxLink(n)}`, cut: true, tool: undefined, self: !!agent && n.agentId === agent.id }
      : {
          tool: n.capabilityId,
          about: n.about,
          kind: n.kind,
          title: n.title,
          detail: n.detail,
          severity: n.severity,
          ...(n.at ? { at: n.at } : {}),
          // A line that ends "Run this…:" comes with the command it points at (Claude Code's sign-in).
          ...(n.command ? { command: n.command } : {}),
          link: `${origin ?? ""}${inboxLink(n)}`,
          cut: false,
        },
  );
  // A cut key-lock row sits at a fixed place, last among the "danger" rows and in its agent's name's order, so that its
  // place says nothing of when the lock began either.
  const locks = items.filter((n) => n.cut).sort((a, b) => a.title.localeCompare(b.title));
  const rest = items.filter((n) => !n.cut);
  let at = 0;
  rest.forEach((n, i) => n.severity === "danger" && (at = i + 1));
  rest.splice(at, 0, ...locks);
  // Kinds in name order, not the rows' order: rows an agent doesn't get changing places move no count, so its etag stays.
  const tally: Record<string, number> = {};
  for (const n of rest) tally[n.kind] = (tally[n.kind] ?? 0) + 1;
  const counts = Object.fromEntries(Object.entries(tally).sort(([a], [b]) => (a < b ? -1 : 1)));
  // An agent limited to some tools (hewn #496): rows about its tools; the rest, a row about another tool or about none
  // (an agent waiting to connect, a setting, the spend), only in the counts. Nothing of another tool's: no title, no
  // detail, no link. An agent that may see every tool gets every row. A cut key-lock row is decided without its tool,
  // which it hides: the locked agent gets its own (KEY_LOCKED tells it as much), any other limited agent the count.
  const limited = !!agent && (agent.capabilities !== "*" || !!agent.except?.size);
  // A row about its tool can name another (what that tool wants to read or write to): for a limited agent that may not
  // see it, the row says "another tool" instead.
  // Get started is kept from agents as shipped only (a tool of the owner's that took its name is like any other).
  const shipped = (id: string) => platform.madeByOfficialTools(id) === id;
  const mine = (n: { cut: boolean; tool?: string; self?: boolean }) => (n.cut ? !!n.self : !!n.tool && canSee(agent!, n.tool, shipped));
  type Row = { cut: boolean; tool?: string; self?: boolean; about?: InboxItem["about"]; detail: string } & Record<string, unknown>;
  const listed = rest
    .filter((n) => !limited || mine(n))
    .map(({ cut: _, tool: __, self: ___, about, ...n }: Row) => (limited && about && !canSee(agent!, about.capabilityId, shipped) ? { ...n, detail: about.detail } : n));
  // Rows counted but not listed: Home is where the owner sees them all.
  const answer = { items: listed, counts, total: rest.length, shown: listed.length, ...(listed.length < rest.length ? { more: `${origin ?? ""}/#/` } : {}) };
  // Cheap polling: the same answer has the same etag, made from this agent's answer only (so a change to a row it
  // doesn't get shows only where a count moves). A call with the current one gets `unchanged` and no rows.
  const tag = await inboxEtag(answer);
  return etag === tag ? { unchanged: true, etag: tag } : { ...answer, unchanged: false, etag: tag };
}

/** An `inbox_list` answer's etag: a short hash of what it says, as bare hex (24 characters, no quotes). */
async function inboxEtag(answer: unknown): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(answer))));
  return [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The calls waiting for the owner, each one a schedule made with that schedule's app and cadence (for its words). */
function confirmationsOf(platform: Platform, owner: Agent): (ReturnType<Platform["confirmations"]>[number] & { schedule?: { capabilityId: string; cadence: string } })[] {
  const waiting = platform.confirmations(owner);
  const schedules = waiting.some((c) => c.agentId.startsWith("schedule:")) ? platform.listSchedules(owner) : [];
  return waiting.map((c) => {
    const s = c.agentId.startsWith("schedule:") ? schedules.find((x) => x.id === c.agentId.slice(9)) : undefined;
    return s ? { ...c, schedule: { capabilityId: s.capabilityId, cadence: s.cadence } } : c;
  });
}

/** The Inbox's "Needs you": everything that waits for the owner, most urgent first. */
async function needsOf(platform: Platform, host: SurfaceHost, owner: Agent, builds: ReturnType<typeof recentBuilds>): Promise<InboxItem[]> {
  const needs: InboxItem[] = [];
  const caps = platform.list(owner);
  // A tool in its first build isn't listed yet: its reserved name, not its id.
  const nameOf = (id: string) => platform.registry.getCapability(id)?.displayName ?? caps.find((c) => c.id === id)?.name ?? platform.registry.getCapability(id)?.name ?? id;
  const live = new Set(builds.filter((b) => LIVE.has(b.status)).map((b) => b.capabilityId));
  const agents = new Map(platform.agents(owner).map((a) => [a.id, a.name]));
  const who = (id: string) => (id === "web" || id === "user" || id.startsWith("ui:") ? "You" : agents.get(id) ?? id);

  // An agent's destructive call blocks that agent: the most urgent. A hitl call (ABI 2.9) waits here too, an agent's or a schedule's.
  // An agent asks itself. Anything else is no actor: the call is the subject, with where it came from, never "You"
  // (the owner hasn't said yes to it yet). The web client names the app with its glyph from `agentId` and `schedule`;
  // `detail` says the same in words (`inbox_list`).
  const from = (id: string, schedule?: { capabilityId: string; cadence: string }) =>
    id.startsWith("ui:") ? `from the ${nameOf(id.slice(3))} page` : id === "web" || id === "user" ? "from an app you ran" : schedule ? `from a schedule of ${nameOf(schedule.capabilityId)} (${schedule.cadence})` : id.startsWith("schedule:") ? "from a schedule" : null;
  for (const c of confirmationsOf(platform, owner)) {
    const operation = c.operation.split("@")[0];
    needs.push({ kind: "confirmation", id: c.id, capabilityId: c.capabilityId, agentId: c.agentId, title: nameOf(c.capabilityId), detail: from(c.agentId, c.schedule) ? `${operation[0].toUpperCase()}${operation.slice(1).replace(/_/g, " ")} ${from(c.agentId, c.schedule)} waits for you` : `${who(c.agentId)} wants to run ${operation}`, operation, ...(c.schedule ? { schedule: c.schedule } : {}), severity: "danger", action: "Review", at: c.createdAt });
  }
  // An agent whose work held one of your stored keys builds nothing until you look, connected or not (a lock stays
  // with its id). Which keys: yours to change, since a hit confirms a guess.
  // Who, in a sentence: an agent still connected by its name, one disconnected by the name it had when it was locked
  // out, and "an agent" only when no name is known (never its id).
  const agentWords = (id: string, known?: string) => (agents.has(id) || id === "web" || id === "user" || id.startsWith("ui:") ? who(id) : known ?? "an agent");
  const keyLockNeed = (agentId: string, l: { buildId: string; capabilityId: string; at: string; keys?: string[]; agentName?: string }) => {
    const what = secretsWords(l.keys);
    const by = agentWords(agentId, l.agentName);
    const many = (l.keys?.length ?? 1) > 1;
    return {
      kind: "key-lock" as const,
      id: agentId,
      agentId,
      agentName: by,
      secrets: what ?? undefined,
      ...(what && many ? { secretCount: l.keys!.length } : {}),
      ...(agents.has(agentId) ? {} : { disconnected: true }),
      buildId: l.buildId,
      capabilityId: l.capabilityId,
      title: nameOf(l.capabilityId),
      detail: `${what ? `Your ${what}` : "One of your secrets"} turned up in work by ${by}${agents.has(agentId) ? "" : " (disconnected)"}, so change ${what && many ? "them" : "it"}, and ${by} waits until you look`,
      severity: "danger" as const,
      action: "Look…",
      at: l.at,
    };
  };
  for (const [agentId, l] of Object.entries(platform.keyLocks(owner)))
    needs.push(keyLockNeed(agentId, l));
  for (const p of platform.pendingAgents(owner))
    needs.push({ kind: "agent", id: p.id, title: p.clientName, detail: p.reconnects ? `Wants to connect again as ${p.reconnects}` : "Wants to connect", severity: "warn", action: "Review", at: p.createdAt });
  for (const b of builds.filter((x) => x.status === "review"))
    needs.push({ kind: "review", id: b.buildId, buildId: b.buildId, capabilityId: b.capabilityId, title: nameOf(b.capabilityId), detail: `${who(b.requestedBy)} ${b.kind === "create" ? "made it" : "changed it"}: it waits for you`, severity: "warn", action: "Review", at: b.updatedAt });
  for (const b of unresolvedFailures(builds))
    needs.push({ kind: "build", id: b.buildId, buildId: b.buildId, capabilityId: b.capabilityId, title: platform.registry.getCapability(b.capabilityId) ? nameOf(b.capabilityId) : String(b.request?.name ?? b.capabilityId), ...(await buildTile(platform, host, owner, b)), ...(b.failure?.paused ? { detail: `Paused: ${b.failure.detail}`, severity: "warn" as const, action: "Continue…" } : { detail: failureReason(b.failure).replace(/^./, (x) => x.toUpperCase()) || "The build didn't pass", severity: "danger" as const, action: "Show" }), at: b.updatedAt });
  for (const x of platform.listSchedules(owner).filter((s) => s.status === "proposed"))
    needs.push({ kind: "schedule", id: x.id, capabilityId: x.capabilityId, agentId: x.createdBy, title: nameOf(x.capabilityId), detail: `${who(x.createdBy)} wants to run ${x.operation.split("@")[0]} ${x.cadence}`, by: who(x.createdBy), operation: x.operation, cadence: x.cadence, severity: "warn", action: "Review", at: x.createdAt });
  // A schedule that stopped itself after failing in a row: whatever it keeps fresh goes stale quietly otherwise.
  for (const x of platform.listSchedules(owner).filter((s) => s.status === "paused" && s.pausedReason))
    needs.push({ kind: "schedule", id: x.id, capabilityId: x.capabilityId, title: nameOf(x.capabilityId), detail: `${x.operation.split("@")[0]} stopped running ${x.cadence}: it failed ${x.failures} times in a row`, operation: x.operation, cadence: x.cadence, stopped: true, failures: x.failures, severity: "danger", action: "Resume…", at: x.lastRunAt ?? x.createdAt });

  // Tools (and connections) that can't run until the owner does something.
  let modelUsers = false;
  // A secret as #781 names it, inside a sentence: "the Tally secret", one of two or more by its key in words ("the
  // Tally secret (Webhook token)"). A `label` (ABI 2.9) names nothing: "the GitHub secret (Post)".
  const secretInWords = (capId: string, name: string) => {
    const app = nameOf(capId);
    const all = platform.activeManifest(capId)?.requires?.secrets ?? [];
    return `the ${app} secret${all.length > 1 ? ` (${secretOwnPart(name, app)})` : ""}`;
  };
  // Each Inbox line starts as a sentence does, whatever wrote it (a service health check among them).
  const upFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  // Another app one asks to use that isn't installed: named from Official Apps or the deleted apps, not by its id.
  // Official Apps are read once for all of them.
  const ready = new Map(caps.map((c) => [c.id, platform.readiness(c.id)]));
  await nameNotInstalled(platform, owner, host, [...ready.values()]);
  for (const c of caps) {
    const m = platform.activeManifest(c.id);
    if (m.requires?.model) modelUsers = true;
    // Suspended by Hewn: nothing runs it until the owner resumes it, a fix on its way or not.
    const suspended = platform.suspension(c.id);
    if (suspended) {
      needs.push({ kind: "suspended", id: c.id, capabilityId: c.id, title: nameOf(c.id), detail: `Suspended: ${suspended.reason}`, severity: "danger", action: "Resume…", at: suspended.at });
      continue;
    }
    if (live.has(c.id)) continue;
    const st = ready.get(c.id)!;
    // Held back only by what the owner said no to (Deny): nothing to ask.
    if (st.onlySaidNo) continue;
    const gone = (x: string) => st.notInstalled?.find((t) => (t.id === x || t.answeredBy === x) && t.name);
    const otherName = (x: string) => gone(x)?.name ?? nameOf(x);
    const connection = m.kind === "connection";
    // What the owner said no to isn't asked again; whatever else it needs is. One that waits for an app that isn't
    // installed keeps the row too: Review opens the sheet, whose notice installs or restores that app.
    const asking = [...st.pendingGrants, ...(st.waitingGrants ?? [])].filter((g) => !st.declinedGrants?.includes(g));
    // An optional ask holds nothing back: it takes the row only when nothing else does (a setting, a key, a model).
    const needed = asking.filter((g) => !st.optionalGrants?.includes(g));
    const neededNo = st.declinedGrants?.some((g) => !st.optionalGrants?.includes(g));
    const unasked = (grants: string[]) => platform.authorization(c.id).items.filter((i) => !i.approved && grants.includes(i.grant));
    // What it asks for, a line of its own under the app's name: "Wants to reach login.example.com".
    const askWords = (first: ReturnType<typeof unasked>[number]) =>
      first.kind === "capability"
        ? `Wants to ${first.sideEffect === "read" ? "read" : "write to"} ${first.target ? otherName(first.target) : "another app"}${first.optional ? " (optional)" : ""}`
        : first.kind === "host"
          ? `Wants to reach ${first.grant.slice(5).replace(/^config:/, "")}`
          : first.kind === "secret"
            ? `Needs ${secretInWords(c.id, first.grant.slice(7))}`
            : "Wants to use a model";
    // The other tool an ask names, and the same words without its name (as when it has none), for an agent that may not see it.
    const aboutOf = (first?: ReturnType<typeof unasked>[number]) =>
      first?.kind === "capability" && first.target ? { about: { capabilityId: first.target, detail: askWords({ ...first, target: undefined }), ...(gone(first.target) ? { name: gone(first.target)!.name!, icon: gone(first.target)!.icon, ...(gone(first.target)!.connection ? { connection: true as const } : {}), ...(gone(first.target)!.deleted ? { deleted: true as const, answeredBy: gone(first.target)!.answeredBy } : {}) } : {}) } } : {};
    if (needed.length || st.missingConfig.length || (st.missingSecrets.length && !connection)) {
      const first = unasked(needed)[0];
      // Held back by unset settings alone: name them (the grant sheet takes them). Anything else it lacks (a no, a
      // key, a model) keeps the general words, since setting them wouldn't be enough.
      const onlySettings = !needed.length && !neededNo && !st.missingSecrets.length && !st.missingModel && st.missingConfig.length > 0;
      const words = onlySettings ? `Set ${andList(st.missingConfig)} before it runs` : first ? askWords(first) : connection ? "Needs setting up" : "Needs your authorization";
      needs.push({ kind: connection ? "connection" : "grant", id: c.id, capabilityId: c.id, title: nameOf(c.id), detail: words, severity: "warn", action: connection ? "Set up" : onlySettings ? "Set…" : "Review", ...(!onlySettings ? aboutOf(first) : {}) });
    } else if (st.retiredModel) {
      needs.push({ kind: "model", id: c.id, capabilityId: c.id, title: nameOf(c.id), detail: "The pinned model was retired", severity: "danger", action: "Replace…" });
    } else if (st.missingModel && !connection) {
      needs.push({ kind: "model", id: c.id, capabilityId: c.id, title: nameOf(c.id), detail: "Needs a model", severity: "warn", action: "Set up" });
    } else if (asking.length && !(connection && st.missingSecrets.length)) {
      // Only an optional ask left: this says what it would add. A connection that still has to sign in gets its sign-in
      // row (below) instead: that's what it needs first. Ready, it runs without it: told (info). Not ready for another
      // reason no row here names (a needed tool's operation gone, a version Hewn can't run, a connection without a
      // model), it doesn't run either way: warned.
      const first = unasked(asking)[0];
      needs.push({ kind: connection ? "connection" : "grant", id: c.id, capabilityId: c.id, title: nameOf(c.id), detail: first ? askWords(first) : "Needs your authorization", severity: st.ready ? "info" : "warn", action: connection ? "Set up" : "Review", ...aboutOf(first) });
    }
  }
  for (const x of (await platform.accounts(owner)).connections) {
    if (live.has(x.id) || needs.some((n) => n.capabilityId === x.id) || x.health.status === "connected") continue;
    // Still to set up (its key not given): its Grant sheet. Else what its health check says (broken, expired): the row
    // opens Connections, at its row; a sign-in still to do, or one that ran out (Expired), the sign-in.
    const setup = x.health.status === "needs_setup";
    // As its page has it (accounts.js healthWords): a secret the service turned down is red, as a broken one is, with
    // what the service said, else Refused; a sign-in that ran out is Expired (one that signs in for every secret: kit.js
    // signsIn, so GitHub's pasted secret, beside the GitHub secret (Post), is Refused).
    const refused = x.health.status === "expired" && !(x.secrets.length > 0 && x.secrets.every((k) => k.signIn));
    const word = refused ? "Refused" : { expired: "Expired", broken: "Not working", needs_setup: "Needs setup" }[x.health.status as string] ?? x.health.status;
    // Secrets still to give, named as on the app page ("Needs the Tally secret"), never by their key.
    const keys = setup && x.health.detail?.startsWith("needs ") ? x.health.detail.slice(6).split(", ") : [];
    const named = keys.length && keys.every((k) => x.secrets.some((s) => s.name === k)) ? `Needs ${andList(keys.map((k) => secretInWords(x.id, k)))}` : null;
    needs.push({ kind: "connection", id: x.id, capabilityId: x.id, title: x.name, detail: named ?? upFirst(x.health.detail ?? word), severity: x.health.status === "broken" || refused ? "danger" : "warn", action: x.signIn && (x.secrets.some((k) => k.signIn && !k.optional && !k.set) || (x.health.status === "expired" && !refused)) ? "Sign in" : setup ? "Set up" : "Open Connections", ...(setup ? {} : { health: true as const }) });
  }

  // A model key the owner said stops working: a week before, and once it has.
  for (const k of platform.keyExpiries(owner).filter((x) => x.daysLeft <= 7)) {
    // The days left, not the date: the date is on the Models page (the steward on round 2).
    const days = k.daysLeft;
    needs.push({ kind: "model-key", id: k.provider, title: `${k.label} secret`, detail: days < 0 ? "Apps can't call models until you replace it." : days === 0 ? "Expires today, so replace it to keep apps calling models." : `Expires in ${days} day${days === 1 ? "" : "s"}.`, severity: days <= 0 ? "danger" : "warn", action: "Replace…" });
  }

  // Model spend: 80% of the month's cap, and caps that refuse calls now.
  if (modelUsers) {
    const m = platform.models(owner);
    const { totalUsd, capUsd, rows } = m.spend;
    if (capUsd > 0 && totalUsd >= capUsd)
      needs.push({ kind: "spend", id: "all", title: "Models", detail: `Calls to models are refused until you raise the ${usdText(capUsd)} cap.`, severity: "danger", action: "Raise cap…" });
    else if (capUsd > 0 && totalUsd >= 0.8 * capUsd) needs.push({ kind: "spend", id: "all", title: "Models", detail: `${Math.round((totalUsd / capUsd) * 100)}% of the ${usdText(capUsd)} for this month is used.`, severity: "warn", action: "Open" });
    // Hosted: a tool over its own cap (in the host's unit).
    for (const [id, cap] of Object.entries(m.host ? m.capabilityCapsHost : {})) {
      const { spent, unit } = m.hostCapUse[id] ?? { spent: 0, unit: "Credits" };
      // As for the USD caps: 0 is "none for this tool", not something to flag.
      if (cap > 0 && spent >= cap && caps.some((c) => c.id === id)) needs.push({ kind: "spend", id, capabilityId: id, title: nameOf(id), detail: `Calls are refused until you raise the cap of ${cap} ${unit}.`, severity: "danger", action: "Raise cap…" });
    }
    for (const [id, cap] of Object.entries(m.capabilityCapsUsd)) {
      const spent = rows.filter((r) => r.capabilityId === id).reduce((n, r) => n + r.costUsd, 0);
      if (cap > 0 && spent >= cap && caps.some((c) => c.id === id)) needs.push({ kind: "spend", id, capabilityId: id, title: nameOf(id), detail: `Calls are refused until you raise the ${usdText(cap)} cap.`, severity: "danger", action: "Raise cap…" });
    }
  }
  needs.push(...(await modelNotices(host)));
  needs.push(...(await signInNotices(platform, host)));
  needs.push(...(await allowanceNotices(platform, host)));
  needs.push(...(await releaseNotice(platform, host)));
  needs.push(...(await updatesNotice(platform, host, owner)));

  // Nothing about a deleted tool itself (its builds, schedules, settings, suspension, spend): its page is gone, so such a
  // notice couldn't be dealt with (a restore brings them back). Never one about an agent (a key lock): that's still so.
  const ABOUT_THE_TOOL = new Set(["schedule", "build", "review", "grant", "connection", "model", "suspended", "spend"]);
  for (let i = needs.length - 1; i >= 0; i--) if (ABOUT_THE_TOOL.has(needs[i].kind) && needs[i].capabilityId && platform.registry.getCapability(needs[i].capabilityId!)?.archivedAt) needs.splice(i, 1);
  const order = { danger: 0, warn: 1, info: 2 };
  needs.sort((a, b) => (a.kind === "confirmation" ? -1 : b.kind === "confirmation" ? 1 : 0) || order[a.severity] - order[b.severity] || (b.at ?? "").localeCompare(a.at ?? ""));
  return needs;
}

/**
 * One row for every tool Official Tools have a later version of (installed from them, unchanged since): it opens the
 * sheet that lists them, each with Update. It tells, as the notice after an upgrade does: nothing updates until the
 * owner presses Update.
 */
async function updatesNotice(platform: Platform, host: SurfaceHost, owner: Agent): Promise<InboxItem[]> {
  if (!host.shelf) return [];
  // Those the owner said Not now to, or chose not to be offered, wait on the tool's page. Official Tools that can't be
  // read (or one's manifest that doesn't parse) leave the row out, not the Inbox: the log says why.
  let updates: ReturnType<Platform["hubUpdates"]>;
  try {
    updates = platform.hubUpdates(owner, (await host.shelf.tools()).tools).filter((u) => u.offered && !u.notNow);
  } catch (e) {
    host.log(`web inbox: Official Tools not read (${e instanceof Error ? e.message : e})`);
    return [];
  }
  if (!updates.length) return [];
  return [{ kind: "updates", id: "updates", title: updates.length === 1 ? "1 update" : `${updates.length} updates`, detail: andList(updates.map((u) => u.name)), severity: "info", action: "Review", capabilityIds: updates.map((u) => u.capabilityId) }];
}

/** The model the owner picked for a job, when its CLI names a successor. Gone once the owner picks another. */
async function modelNotices(host: SurfaceHost): Promise<InboxItem[]> {
  const s = await host.settings.read();
  const pinned = jobModel(s, "builder", s.builder).model;
  if (!pinned || !host.modelCatalog) return [];
  const upgrade = (await host.modelCatalog(s.builder).catch(() => undefined))?.models.find((m) => m.id === pinned)?.upgrade;
  return upgrade ? [{ kind: "builder-model", id: "builder", title: "Builds apps", detail: `${upgrade} replaces ${pinned}`, severity: "warn", action: "Change…" }] : [];
}

/**
 * Claude Code builds tools or talks requests through on this machine and isn't signed in on this Hewn: until it is, its
 * builds and talks stop. Seen here before a build fails (the first start after the update that brought the sign-in).
 * None for a builder and intake that run remotely, nor where they can't be told.
 */
async function signInNotices(platform: Platform, host: SurfaceHost): Promise<InboxItem[]> {
  // Runs on the owner's key (Settings › AI › Runs on, a key set): its runs don't need the sign-in.
  if (host.hosted || !host.tools || platform.claudeOnKey()) return [];
  const s = await host.settings.read();
  if (s.builder !== "claude" && s.intake !== "claude") return [];
  const claude = (await host.tools().catch(() => [])).find((t) => t.name === "claude");
  if (!claude?.found || claude.loggedIn !== false) return [];
  return [{ kind: "builder-sign-in", id: "claude", title: "Claude Code", detail: claude.command ? "Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:" : "Claude Code is not signed in.\nSign in Claude Code on the machine that runs Hewn.", severity: "danger", action: "Open", ...(claude.command ? { command: claude.command } : {}) }];
}

export interface ActivityItem {
  kind: "build" | "call" | "grant" | "lifecycle" | "authority" | "model";
  at: string;
  capabilityId: string;
  /** Who did it: an agent id, "web"/"user" (the owner), "ui:<id>" (the owner via an app), or "capability:<id>". */
  actor: string;
  outcome: string;
  [k: string]: unknown;
}

/** "you" is the owner however they acted: web, CLI, or an opened app (ui:<id>). */
const actorIs = (actor: string, filter: string) => (filter === "you" ? actor === "web" || actor === "user" || actor.startsWith("ui:") : actor === filter);

/** One merged, time-sorted timeline of builds, calls, grant and other authority changes (newest first), paginated by `before`. */
async function activity(platform: Platform, host: Pick<SurfaceHost, "shelf">, owner: Agent, q: { capability?: string; agent?: string; before?: string; kinds?: string[]; limit: number }) {
  const items: ActivityItem[] = [];
  // The Official App an app deleted for good was installed from, as its purge line keeps it (#1015): "" for none. A line
  // from before it kept one has no `from`: its own id is looked up.
  const purgedFrom = new Map<string, string>();
  for (const id of platform.registry.recentBuilds(500)) {
    const b = platform.getBuild(owner, id);
    const row = platform.registry.getBuild(id)!;
    items.push({
      kind: "build",
      at: b.status === "promoted" || b.status === "failed" ? row.updatedAt : row.createdAt,
      capabilityId: b.capabilityId,
      actor: b.requestedBy,
      outcome: b.status,
      buildId: b.buildId,
      buildKind: b.kind,
      builder: b.builder,
      // An install: "from a file", "from <host>", "from Official Apps" (Activity says "Installed from Official Apps, version 3").
      ...(b.builder === "bundle" && b.request?.source ? { installed: sourceWords(b.request.source as ToolSource) } : {}),
      // A client's submission: "submitted by Claude Code".
      ...(b.submittedBy ? { submittedBy: b.submittedBy } : {}),
      ...(b.model ? { buildModel: b.model } : {}),
      ...(b.charge ? { charge: b.charge } : {}),
      version: row.resultVersion,
      ...(b.failure ? { failure: b.failure, reason: failureReason(b.failure) } : {}),
      ...(b.discardedAt ? { discarded: true } : {}),
    });
  }
  for (const c of await recentCalls(platform, owner, 5000, 2000, q.capability)) {
    // Home's widgets refreshing themselves: kept in the tool's own call log, not in Activity.
    if (c.caller.startsWith("widget:")) continue;
    // `lineCount`: how many lines its code printed; the call opens to them (GET …/calls/<logId>).
    items.push({ kind: "call", at: c.at, capabilityId: c.capabilityId, actor: c.caller, outcome: c.outcome, operation: c.operation, ms: c.ms, via: c.via, logId: c.logId, lineCount: c.lineCount });
  }
  for (const m of platform.registry.recentModelCalls(2000)) {
    // Hosted: what the host charged, in its unit (`charge`), as the app's model card says it; `hosted` on a call at $0
    // with none recorded (made before Hewn kept it), so no "$0" is said for it (#1015). One that cost dollars (made
    // before the Hewn was hosted) keeps its figure.
    const billed = m.charge ? { charge: m.charge } : platform.hostModels && m.costUsd === 0 ? { hosted: true } : {};
    items.push({ kind: "model", at: m.at, capabilityId: m.capabilityId, actor: m.caller, outcome: m.status, model: m.model, costUsd: m.costUsd, inputTokens: m.inputTokens, outputTokens: m.outputTokens, ...billed, ...(m.error ? { error: m.error } : {}) });
  }
  for (const e of platform.registry.lifecycleEvents(500)) {
    // Newest first: an id deleted for good twice keeps the last one's, as its kept name does.
    if (e.action === "purge" && !purgedFrom.has(e.capabilityId)) purgedFrom.set(e.capabilityId, typeof e.data?.from === "string" ? e.data.from : e.capabilityId);
    items.push({ kind: "lifecycle", at: e.at, capabilityId: e.capabilityId, actor: e.actor, outcome: e.action, detail: e.detail, ...(e.action === "share" && typeof e.data?.version === "number" ? { shared: e.data.version } : {}), ...(typeof e.data?.name === "string" ? { name: e.data.name } : {}) });
  }
  for (const g of platform.registry.grantEvents(1000)) {
    items.push({ kind: "grant", at: g.at, capabilityId: g.capabilityId, actor: g.actor, outcome: g.action, grant: g.grant });
  }
  for (const e of platform.registry.authorityEvents(1000)) {
    // OK this version is gone (#845): the rows it left aren't shown.
    if (e.action === "version_ok") continue;
    items.push({ kind: "authority", at: e.at, capabilityId: e.capabilityId ?? "", actor: e.actor, outcome: e.action, subject: e.subject, detail: e.detail });
  }
  // An app deleted since is named as it was then (its delete or purge line keeps the name), never by its id, on every
  // row about it (#822). A delete or purge line names the app it was about, even once another app has the same id.
  // One pass, no sort, and one look-up for each app that has a kept name (not one for each row): every Inbox poll reads
  // this, up to some 10,000 rows (70 ms before, under 1 ms now).
  const kept = new Map<string, { at: string; name: string }>();
  for (const i of items) {
    if (i.kind !== "lifecycle" || typeof i.name !== "string" || !i.capabilityId) continue;
    const k = kept.get(i.capabilityId);
    if (!k || k.at <= i.at) kept.set(i.capabilityId, { at: i.at, name: i.name });
  }
  const gone = new Map<string, string>();
  for (const [id, k] of kept) {
    const live = platform.registry.getCapability(id);
    // Nothing live under its id: deleted, gone for good, or only a first build under it since (#1015).
    if (!live?.activeVersion || live.archivedAt) gone.set(id, k.name);
  }
  for (const i of items) {
    if (!i.capabilityId || typeof i.name === "string") continue;
    const name = gone.get(i.capabilityId);
    if (name) i.name = name;
  }
  const filtered = items
    .filter((i) => (!q.kinds?.length || q.kinds.includes(i.kind)) && (!q.capability || i.capabilityId === q.capability) && (!q.agent || actorIs(i.actor, q.agent) || (i.kind === "authority" && i.subject === q.agent)) && (!q.before || i.at < q.before))
    .sort((a, b) => b.at.localeCompare(a.at));
  const page = filtered.slice(0, q.limit);
  await withTiles(platform, host, owner, page, { gone, purgedFrom });
  return { items: page, next: filtered.length > page.length ? page.at(-1)!.at : null };
}

/** An app's tile as Official Apps draw it: its hue, saturation and 5×5 glyph (#1015). */
type Tile = HubCard["icon"];

/**
 * Official Apps' tiles for `ids` (the ids they have there), read only when a row needs one: none when Official Apps
 * can't be read, or the id isn't among them.
 */
async function officialTiles(platform: Platform, host: Pick<SurfaceHost, "shelf">, owner: Agent, ids: Set<string>): Promise<Map<string, Tile>> {
  if (!ids.size || !host.shelf) return new Map();
  const read = await host.shelf.tools().then((r) => r.tools, () => [] as Awaited<ReturnType<NonNullable<SurfaceHost["shelf"]>["tools"]>>["tools"]);
  return new Map(platform.hubCards(owner, read.filter((t) => ids.has(t.id))).map((c) => [c.id, c.icon]));
}

/**
 * A failed first build of an app that isn't installed (#1015): the tile its build drew (its workspace has it until the
 * build is discarded), else, for an install from Official Apps, that app's tile there (`official`, to look up). Its icon
 * is never served from the workspace: the cells are read from it and drawn again, as a running build's are.
 */
async function firstBuildTile(platform: Platform, b: { buildId: string; kind: string; status: string; capabilityId: string; builder?: string | null; request?: Record<string, unknown> | null }): Promise<{ tile?: Tile; official?: string } | undefined> {
  if (b.kind !== "create" || b.status !== "failed" || platform.registry.getCapability(b.capabilityId)?.activeVersion) return undefined;
  const g = await platform.buildGlyph(b.buildId).catch(() => undefined);
  const glyph = g ? cellsFromSvg(g.svg) : undefined;
  if (g && glyph) return { tile: { hue: g.hue, saturation: g.saturation, glyph } };
  // From a file or a link, `source.id` is only the id it had where it was shared: no Official App's tile.
  const source = b.builder === "bundle" ? (b.request?.source as { id?: unknown; from?: unknown } | undefined) : undefined;
  return source?.from === "hub" && typeof source.id === "string" ? { official: source.id } : undefined;
}

/** `icon`, the tile of a failed first build of an app that isn't installed (#1015), to spread into what's sent; else nothing. */
async function buildTile(platform: Platform, host: Pick<SurfaceHost, "shelf">, owner: Agent, b: { buildId: string; kind: string; status: string; capabilityId: string; builder?: string | null; request?: unknown }): Promise<{ icon?: Tile }> {
  const first = await firstBuildTile(platform, { ...b, request: b.request as Record<string, unknown> | null | undefined });
  const icon = first?.tile ?? (first?.official ? (await officialTiles(platform, host, owner, new Set([first.official]))).get(first.official) : undefined);
  return icon ? { icon } : {};
}

/**
 * Tiles on the rows about to be shown, for apps no installed or deleted version draws (#1015): a failed first build's
 * (`icon`, and `name`: the name it asked for, not its id), an Official App's deleted for good (`icon`, on its own rows),
 * and another app a row names by id that was deleted for good (`apps`: its kept name and, if it was an Official App,
 * its tile). A deleted app that can still be restored is drawn by the web client from the deleted list.
 */
async function withTiles(platform: Platform, host: Pick<SurfaceHost, "shelf">, owner: Agent, page: ActivityItem[], o: { gone: Map<string, string>; purgedFrom: Map<string, string> }) {
  // Gone for good: no version of it to draw, and not among the deleted apps (a first build under its id since has a row
  // with none live).
  const purged = (id: string) => {
    const row = platform.registry.getCapability(id);
    return o.gone.has(id) && !row?.archivedAt && !row?.activeVersion;
  };
  const official = new Map<ActivityItem | string, string>();
  const tiles = new Map<ActivityItem, Tile>();
  for (const i of page) {
    const request = i.kind === "build" ? (platform.registry.getBuild(String(i.buildId))?.request as Record<string, unknown> | undefined) : undefined;
    const first = i.kind === "build" ? await firstBuildTile(platform, { buildId: String(i.buildId), kind: String(i.buildKind), status: i.outcome, capabilityId: i.capabilityId, builder: i.builder as string | undefined, request }) : undefined;
    if (first) {
      // The name it asked for, over one an app deleted under its id had.
      if (typeof request?.name === "string") i.name = request.name;
      if (first.tile) tiles.set(i, first.tile);
      else if (first.official) official.set(i, first.official);
    } else if (i.capabilityId && purged(i.capabilityId) && (o.purgedFrom.get(i.capabilityId) ?? i.capabilityId)) official.set(i, o.purgedFrom.get(i.capabilityId) ?? i.capabilityId);
    // Another app the row names by id: a grant's ("capability:<id>/<op>"), or the apps an agent was given.
    const named = i.kind === "grant" && String(i.grant).startsWith("capability:") ? [String(i.grant).slice("capability:".length).split("/")[0]] : i.kind === "authority" && i.outcome === "agent_capabilities" ? String(i.detail ?? "").split(" ").filter(Boolean) : [];
    // Each is named by its kept name, with Official Apps' tile when it came from there.
    for (const id of named.filter(purged)) official.set(id, o.purgedFrom.get(id) ?? id);
  }
  const found = await officialTiles(platform, host, owner, new Set(official.values()));
  for (const [i, tile] of tiles) i.icon = tile;
  for (const [k, id] of official) {
    const tile = found.get(id);
    if (typeof k !== "string") {
      if (tile) k.icon = tile;
      continue;
    }
    for (const i of page) {
      const named = i.kind === "grant" ? String(i.grant).startsWith("capability:") && String(i.grant).slice("capability:".length).split("/")[0] === k : i.kind === "authority" && i.outcome === "agent_capabilities" && String(i.detail ?? "").split(" ").includes(k);
      if (named) i.apps = { ...(i.apps as Record<string, unknown> | undefined), [k]: { name: o.gone.get(k), ...(tile ? { icon: tile } : {}) } };
    }
  }
}

/** The tunnel's status, or null (no tunnel on this host, or it can't say). */
const tunnelNow = (host: SurfaceHost): Promise<TunnelStatus | null> => (host.tunnel ? host.tunnel().catch(() => null) : Promise.resolve(null));

/**
 * Where this Hewn is reachable from the internet: its public URL, else the tunnel's address once
 * it's up; null when neither. What MCP's public address and share links are built on.
 */
const publicAddress = (platform: Platform, tunnel: TunnelStatus | null): string | null => platform.publicUrl() ?? (tunnel?.state === "up" && tunnel.url ? tunnel.url : null);

/**
 * Connect an agent (owner only). `manual`: the addresses an MCP client connects to (it signs
 * in with OAuth, approved here). `agents/<id>`: registers Hewn with a local harness and starts its
 * OAuth login, streaming each step; the approval card shows up in Agents.
 */
async function setupRoute(platform: Platform, host: SurfaceHost, owner: Agent, req: Request, id: string, sub: string): Promise<unknown> {
  platform.agents(owner); // owner only
  const mcpUrl = `http://127.0.0.1:${host.port}/mcp`;
  const method = req.method;
  if (id === "manual") {
    const tunnel = await tunnelNow(host);
    const reachable = publicAddress(platform, tunnel);
    return { url: mcpUrl, publicUrl: reachable ? `${reachable}/mcp` : null, tunnel, pointer: AGENT_POINTER };
  }
  if (!host.setup) throw new PlatformError("not_found", host.hosted ? "there are no local agents to connect here: connect claude.ai, ChatGPT or another agent through your address" : "connecting agents from the web is not available here; run: hewn setup");
  const setup = host.setup;
  if (id !== "agents") throw new PlatformError("not_found", `no route ${method} /api/setup/${id ?? ""}`);
  const all = await setup.list();
  if (!sub) return all;
  const row = all.find((x) => x.agentId === sub);
  if (!row) throw new PlatformError("not_found", `no agent harness '${sub}'`);
  if (method !== "POST") return row;
  if (row.cloud) throw new PlatformError("invalid_request", `${row.label} connects through your tunnel, like claude.ai: add Hewn under Settings → Connectors`);
  // A desktop app that shares a harness's settings (Codex Desktop → Codex) connects through it.
  const h = row.via ? all.find((x) => x.agentId === row.via) : row;
  if (!h?.found) throw new PlatformError("not_found", row.via ? `${row.label} uses the ${h?.label ?? row.via} CLI's settings to connect; install it, then connect again` : `${row.label} was not found on this computer`);
  return sse({ "content-security-policy": WEB_CSP }, (event) => setup.connect(h.agentId, mcpUrl, event));
}

/** A tool's page in the web client for `/auth?app=<id>`: "app/<id>" (its screen) or "run/<id>" (its operations, without one); none for an id it doesn't know. */
function toolPage(platform: Platform, raw: string | null): string | undefined {
  const id = /^[a-z0-9][a-z0-9-]{0,63}$/.exec(raw ?? "")?.[0];
  if (!id || !platform.registry.getCapability(id)?.activeVersion) return undefined;
  return `${platform.activeManifest(id).ui?.available ? "app" : "run"}/${id}`;
}
