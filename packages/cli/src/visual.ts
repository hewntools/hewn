// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { homedir, platform } from "node:os";
import { basename, extname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { VisualShot, VisualWidget } from "@hewntools/core/ports.ts";
import { partName } from "@hewntools/core/passes.ts";
import { sourceAsset } from "./assets.ts";
import { askedUrl, httpServer, listening, tcpServer } from "./guarded.ts";
import { readInside } from "./inside.ts";
import { whereOnPath } from "./on-path.ts";
import { scratchDir } from "./scratch.ts";
import { processes, processesAsync } from "./supervisor/group.ts";
import { clickThrough, defectLines, layoutDefects, type MeasuredPage, onScreen, type ScreenDefects } from "./defects.ts";
import { UI_PREFIX } from "@hewntools/host-workerd/surface/site.ts";
import { uiCsp, widgetFramePage, withShim } from "@hewntools/host-workerd/surface/ui.ts";

/**
 * The fit is measured in fonts whose glyphs are the same width wherever the check runs: Arial (macOS, Windows), or
 * Liberation Sans or Arimo (Linux), cut to Arial's metrics, with `FIT_TRACK` added between letters (buttons too, which
 * don't inherit it) so text is at least as wide as SF, Home's font on Macs and iPhones: SF is up to 0.6 px a letter
 * wider at 11–13 px, less as it grows. What fits here fits there. (A Linux desktop's system-ui, DejaVu Sans say, can be
 * wider still.) Home's own stack starts at system-ui, which a machine resolves as it likes (a Linux one with only the
 * Liberation fonts to Liberation Mono, far wider), so measured in it the same widget would fit on one machine and not
 * on another (hewn #323). Mono stays Home's, a chart's included: a widget's title is one line cut short with an
 * ellipsis, and a chart's legend can wrap, but monospace advances barely differ between machines. Owners' browsers
 * still draw widgets in Home's fonts.
 */
export const FIT_FONT = `Arial, "Liberation Sans", Arimo, sans-serif`;
export const FIT_TRACK = "0.6px";
/** A probe's width at 100 px in Arial, and so in Liberation Sans and Arimo: another width means none of them is here. */
const FIT_PROBE = { text: "Hamburgefonstiv 0123456789", width: 1339.84 };
/** In the build's log when the fit can't be measured. */
export const NO_FIT_FONT = "the widgets' fit, tap sizes and icon corner aren't measured: this machine has none of Arial, Liberation Sans or Arimo (on Linux, install fonts-liberation)";

// The sheet's times: its frames have DRAW_MS to draw; a walk over a drawing's shown parts looks at them within WALK_MS,
// and the last one's hide and a drawing made again after a cut walk take at most WALK_END_MS more. The sheet waits
// for each picture past all three.
const DRAW_MS = 8000;
const WALK_MS = 6000;
const WALK_END_MS = 3000;

/**
 * The widget sheet: every widget in every size it offers, at Home's sizes. A card is drawn by the platform renderer;
 * a widget its tool draws, in the frame it has on Home (/widget-frame, the same page and policy), which reports what
 * Hewn's copying left out of it and whether its content is cut off.
 */
const SHEET_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Widgets</title><link rel="stylesheet" href="/_platform/ui.css"><link rel="stylesheet" href="/_platform/parts.css"><link rel="stylesheet" href="/sheet.css"></head><body><main id="sheet"></main><script type="module" src="/sheet.js"></script></body></html>`;
const SHEET_CSS = `body { padding: 24px; } #sheet { display: flex; flex-wrap: wrap; gap: 28px 20px; align-items: flex-start; }
figure { margin: 0; display: flex; flex-direction: column; gap: 6px; } figcaption { font-size: 12px; color: var(--text-3); }
.cell { display: flex; --font: ${FIT_FONT}; font-family: var(--font); letter-spacing: ${FIT_TRACK}; }
.cell .jw-value { letter-spacing: calc(-0.03em + ${FIT_TRACK}); } .cell .jw .jw-value.jw-value-sm { letter-spacing: calc(-0.01em + ${FIT_TRACK}); } .cell .jw-unit { letter-spacing: ${FIT_TRACK}; }
.cell button { letter-spacing: ${FIT_TRACK}; } .cell .chart { letter-spacing: normal; } .cell > .jw { flex: 1; } .strip { width: 158px; height: 60px; } .small { width: 158px; height: 158px; } .medium { width: 338px; height: 158px; } .large { width: 338px; height: 354px; }`;
/**
 * In the check, the frame measures in the fit's fonts, whatever fonts the tool's CSS names (it can name only the
 * machine's own, which differ from one machine to the next). Off until the frame's script measures, so the sheet's
 * picture shows the widget in the tool's fonts.
 *
 * The rule has to win over an \`!important\` of the tool's, wherever that stands:
 * - In the tool's CSS: the rule is in a cascade layer, the page's first (FRAME_FIT goes in before ui.css), and of
 *   two \`!important\`s the one in the earlier layer wins. The layer has no name, so the tool's CSS can't add to it,
 *   and none it opens or joins (\`@layer fit\`, \`@layer hewn\`) comes before it.
 * - On text the CSS writes itself (\`::before\`): the rule names those too.
 * - In a \`style\` attribute of the layout, which wins over every rule of a stylesheet: the frame's script sets the
 *   font on such an element itself while it measures (\`inFit\` in widget-frame.js, from \`data-font\` here).
 */
const FIT_PARTS = ["", "::before", "::after", "::first-line", "::first-letter", "::marker"].flatMap((part) => [`#w${part}`, `#w *${part}`]).join(", ");
const FRAME_FIT = `<style id="fit" media="not all" data-font='${FIT_FONT}'>@layer { ${FIT_PARTS} { font-family: ${FIT_FONT} !important; } } body { letter-spacing: ${FIT_TRACK}; }</style>`;
/** The frame's page with the fit's style as its first: before ui.css, whose layer the tool's CSS could join. */
const withFit = (html: string) => {
  const first = '<link rel="stylesheet"';
  if (!html.includes(first)) throw new Error("the widget frame's page has no stylesheet link to put the fit's style before");
  return html.replace(first, `${FRAME_FIT}${first}`);
};
const SHEET_JS = `import { renderWidget, viewFor } from "/_platform/widgets.js";
// First, so a widget that fails to render can't leave it unanswered: whether the fit's fonts are here.
const probe = document.createElement("canvas").getContext("2d");
probe.font = "100px " + ${JSON.stringify(FIT_FONT)};
window.fitFont = Math.abs(probe.measureText(${JSON.stringify(FIT_PROBE.text)}).width - ${FIT_PROBE.width}) < 1;
// The frames of the widgets their tools draw. For the check's pictures: every one has drawn itself in this scheme,
// and been judged in it, its hidden parts too (set before anything is awaited, so the check never asks too early).
const frames = [];
let measured = false;
window.sheetIn = (scheme) => new Promise((done) => {
  const look = () => (measured && frames.every((f) => !f.drawn || (f.shows === scheme && f.walked === scheme)) ? done(true) : setTimeout(look, 30));
  look();
});
const session = /(?:^#|&)hewn_session=([^&]+)/.exec(location.hash)?.[1] ?? "";
const widgets = await (await fetch("/api/sheet", { headers: { authorization: "Hewn " + session } })).json();
const sheet = document.getElementById("sheet");
// A widget its tool draws: its filled layout per size, shown in Hewn's frame.
const isOwn = (v) => !!v && typeof v === "object" && !("template" in v) && Object.values(v).some((x) => x && x.template === "own");
for (const w of widgets) for (const size of w.sizes) {
  const cell = document.createElement("div");
  cell.className = "cell " + size;
  if (isOwn(w.view)) {
    const box = document.createElement("div");
    box.className = "jw-own";
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = (w.label || w.title || w.name) + ", " + size;
    frame.src = "/widget-frame";
    box.append(frame);
    cell.append(box);
    frames.push({ frame, view: viewFor(w.view, size), label: (w.label || w.title || w.name) + ", " + size, layout: w.layout || "its layout" });
  } else renderWidget(cell, w.view, { size, title: w.title, onButton: () => {} });
  const fig = document.createElement("figure");
  const cap = document.createElement("figcaption");
  // In words (#684): the widget's title and its size, as the picture shows them to people.
  cap.textContent = (w.title || w.name) + ", " + size;
  // The builder's lines name it in words too, never by its id alone or with a separator (#650): its title, with its
  // name beside it only when two widgets share a title.
  fig.dataset.label = (w.label || w.title || w.name) + ", " + size;
  fig.append(cell, cap);
  sheet.append(fig);
}
// The frames draw when they're ready, and again when the page turns light or dark. Each says what Hewn's copying left
// out of the tool's markup (a script, a handler, a link, an outside address: none of it runs or loads, and a version
// that has any fails here, in words for its builder), whether its content is cut off, and what it drew in the corner
// Hewn keeps for the tool's icon. Each drawing is judged, so a widget is held to all of it in light and in dark.
const theme = () => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const draw = (f) => f.frame.contentWindow.postMessage({ type: "draw", theme: (f.asked = theme()), check: true, view: { html: f.view.html, css: f.view.css } }, "*");
// A frame is judged in light first, then in dark. What light said of it isn't said again, and a line that only the
// dark drawing gives says so, or its builder would look for it in light. The same for a line that shows only with a
// hidden part shown (below). A line is kept with where it was found: said of the drawing as it first shows, it covers
// every later look at that drawing; said with a part shown, it covers that part only, so it doesn't hide the same
// line from the drawing itself in dark, or from another part.
const sayOf = (f, part) => (line) => {
  const said = (f.said ??= new Set());
  if (said.has(line + " @ ") || said.has(line + " @ " + (part ?? ""))) return;
  said.add(line + " @ " + (part ?? ""));
  console.error(\`widget \${f.label}\${f.shows === "dark" ? ", in dark" : ""}\${part ? \`, with "\${part}" shown\` : ""}: \${line}\`);
};
// What the frame said of a drawing (d), held to the rules. Where a text ends is measured only in the fit's own
// fonts: in any other it would be the machine's verdict, so it isn't given. Whether content is cut off or scrolls,
// how big a tap target is and what sits in the corner all follow where text ends, so none is judged without them.
const judge = (f, d = f.drawn, part) => {
  const say = sayOf(f, part);
  // A CSS rule for the page around the layout is its own line: the frame applies it, an agent's chat doesn't.
  const pageRules = (d.dropped ?? []).filter((x) => x.startsWith("the CSS's rule for "));
  const leftOut = (d.dropped ?? []).filter((x) => !pageRules.includes(x));
  if (pageRules.length) say(\`a widget's CSS styles the layout's own elements, not html, body or :root. Take out of \${f.layout}: \${pageRules.join(", ")}\`);
  if (leftOut.length) say(\`a widget runs no script, takes no link, form or frame, and loads nothing from outside. Take out of \${f.layout}: \${leftOut.join(", ")}\`);
  if (pageRules.length || leftOut.length) return;
  // A tap target has words: Home names its button by them, and one without them gets no button. No font decides it.
  if ((d.taps ?? []).some((t) => !t.words)) say("a tap target has no words. Give it text, an aria-label or a title: Home names its button by them.");
  if (!window.fitFont) return;
  if (d.cut) say("the content doesn't fit. Show less at this size, or don't offer it.");
  if (d.scrolls) say(\`\${d.scrolls} holds more than it shows, and a widget doesn't scroll. Show less at this size.\`);
  if (d.corner?.length) say(\`\${d.corner.join(", ")} \${d.corner.length > 1 ? "are" : "is"} under the icon of the app. Keep the top right 36 × 36 px free at this size: Hewn puts the icon of the app there.\`);
  // A tap target is big enough for a finger: what shows of it, where a part around it or the widget's edge cuts it.
  for (const t of d.taps ?? []) {
    if (t.w >= 35.5 && t.h >= 35.5) continue;
    const named = t.words ? \`the tap target "\${t.words.slice(0, 24)}"\` : "a tap target";
    const size = \`\${Math.round(t.w)} × \${Math.round(t.h)} px\`;
    say(t.cut ? \`\${named} shows only \${size} of itself: the rest is cut off. Let at least 36 × 36 px of it show.\` : \`\${named} is \${size}. Make it at least 36 × 36 px.\`);
  }
};
// A part a tap shows (data-show) is looked at too: each one shown by itself and judged as the drawing is, then hidden
// again, so the sheet's picture is the widget as it first shows. The frame is asked with a number, which its answer
// carries; a frame that doesn't answer is passed by. A walk looks at its parts within WALK_MS, however many it has and
// however slowly the frame answers, and ends within WALK_END_MS after that; the sheet's wait for its picture is
// longer than the frames' drawing and the whole walk: the sheet never turns to dark with a walk in light still going.
const WALK_MS = ${WALK_MS};
const WALK_END_MS = ${WALK_END_MS};
let asked = 0;
const answers = new Map();
const toggle = (f, id, until) => new Promise((done) => {
  const n = ++asked;
  answers.set(n, done);
  setTimeout(() => answers.delete(n) && done(null), Math.max(0, Math.min(3000, until - Date.now())));
  f.frame.contentWindow.postMessage({ type: "show", id, n }, "*");
});
// A walk cut short may leave a part shown: the drawing is made again with none shown (a drawing for the check starts
// so), and the sheet's picture is taken of that one. Asked with a number, so its answer is no new drawing to judge.
const fresh = (f, end) => new Promise((done) => {
  const n = ++asked;
  answers.set(n, done);
  setTimeout(() => answers.delete(n) && done(null), Math.max(0, Math.min(1500, end - Date.now())));
  f.frame.contentWindow.postMessage({ type: "draw", theme: f.shows, check: true, n, view: { html: f.view.html, css: f.view.css } }, "*");
});
const shownParts = async (f) => {
  const scheme = f.shows;
  const until = Date.now() + WALK_MS;
  const end = until + WALK_END_MS;
  let cut = false;
  for (const id of new Set((f.view.taps ?? []).filter((t) => typeof t.show === "string").map((t) => t.show))) {
    if (Date.now() >= until) break;
    const d = await toggle(f, id, until);
    // No answer (in time): the part may be shown, so the walk ends there, and no other part is judged beside it.
    if (!d) {
      cut = true;
      break;
    }
    if (d.missing) sayOf(f)(\`a tap shows "\${id}", and no part of the widget has that id at this size. Give the part id="\${id}".\`);
    else {
      judge(f, d, id);
      // Hidden again with a moment of its own past the walk's end (leaving the drawing made again its own), so the
      // picture isn't taken with it shown. A frame that doesn't answer may have it shown still: the walk ends there,
      // so no other part is judged beside it.
      if (!(await toggle(f, id, Math.min(end - 1500, Math.max(until, Date.now() + 1500))))) {
        cut = true;
        break;
      }
    }
  }
  if (cut) await fresh(f, end);
  f.walked = scheme;
};
// One drawing's parts at a time: a drawing that comes while the last one's are looked at waits its turn.
const look = (f) => (judge(f), (f.looking = (f.looking ?? Promise.resolve()).then(() => shownParts(f))));
let allDrawn = () => {};
addEventListener("message", (e) => {
  const f = frames.find((x) => x.frame.contentWindow === e.source);
  if (!f) return;
  if (e.data?.type === "ready") draw(f);
  if (e.data?.type !== "drawn") return;
  if (typeof e.data.n === "number") {
    const done = answers.get(e.data.n);
    answers.delete(e.data.n);
    return void done?.(e.data);
  }
  f.drawn = e.data;
  f.shows = f.asked;
  if (measured) look(f);
  else if (frames.every((x) => x.drawn)) allDrawn();
});

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => frames.forEach(draw));
// Content cut off at a size fails the check: the widget should drop that size or show less there.
// Revealed text counts too (it replaces the body when "Show" is tapped). Only in the fit's own fonts: in any other
// the verdict would be the machine's, so it isn't given (the check says so).
await document.fonts.ready;
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
if (frames.some((f) => !f.drawn)) await Promise.race([new Promise((r) => (allDrawn = r)), new Promise((r) => setTimeout(r, ${DRAW_MS}))]);
measured = true;
for (const f of frames) f.drawn ? look(f) : console.error(\`widget \${f.label}: it wasn't drawn.\`);
const clipped = (el) => el && el.scrollHeight > el.clientHeight + 2;
if (window.fitFont) for (const fig of sheet.children) {
  if (fig.querySelector("iframe")) continue;
  const label = fig.dataset.label;
  const body = () => fig.querySelector(".jw-body");
  if (clipped(body()) || clipped(fig.querySelector(".jw-text"))) console.error(\`widget \${label}: the content doesn't fit. Show less at this size, or don't offer it.\`);
  const show = fig.querySelector(".jw-show");
  if (show) {
    show.click();
    if (clipped(body())) console.error(\`widget \${label}: the revealed text doesn't fit. Shorten it at this size, or don't offer it.\`);
  }
}`;

/**
 * Visual validation: render a candidate capability UI in a headless Chromium-based browser, on a
 * desktop and a phone screen, collect page errors and console errors, and take screenshots. The UI
 * is served from the build workspace by a throwaway server whose API runs the candidate against the
 * state the caller gives it (a fresh, empty one checks the "empty data" case). Talks to the browser
 * over the DevTools protocol on its pipe, never a port; no dependencies.
 */

export interface VisualRequest {
  /** The candidate's ui/ directory. */
  uiDir: string;
  manifest: unknown;
  /** Runs an operation on the candidate; returns the body the real UI API would send. */
  invoke: (body: { operation: string; operationVersion?: number; input?: unknown }) => Promise<unknown>;
  /** Render a sheet of these widgets (each size, platform renderer) instead of the UI. */
  widgets?: VisualWidget[];
  width?: number;
  height?: number;
  timeoutMs?: number;
  /**
   * Also measure what a builder should fix (defects.ts): what sticks out past each screen's edge,
   * text cut short, and controls that break the page when clicked. Clicks write: give it state
   * that's a copy.
   */
  measure?: boolean;
  /** Tests only: one of Hewn's own files (`/_platform/NAME`), served in place of Hewn's. */
  platformAssets?: Record<string, string>;
}

export interface VisualResult {
  /** Why it didn't run (no browser found); the build is not failed for that. */
  skipped?: string;
  /** From both screens, light and dark; one only the phone shows says so ("on the phone (390 px): …"). */
  errors: string[];
  /** The desktop screen as it first shows, with prefers-color-scheme: light, then dark: the build page's. */
  screenshot?: Buffer;
  screenshotDark?: Buffer;
  /**
   * The UI (not the widget sheet) whole, down to 5,000 px, 1280 and 390 px wide, light and dark: four
   * images, a long page in parts ("mobile-light", then "mobile-light-2" …; see `wholePageParts`).
   */
  shots?: VisualShot[];
  /** With `measure`: what to fix, one line each (defectLines). */
  defects?: string[];
  /** What the check couldn't measure on this machine, for the build's log (the widgets' fit without its fonts). */
  notes?: string[];
}

export type VisualCheck = (req: VisualRequest) => Promise<VisualResult>;

/**
 * A Chromium-based browser on this machine. Playwright's headless shell first: it's a plain
 * binary with no updater. Launching an app from /Applications (Chrome, Edge…) lets its updater
 * touch the app bundle, which macOS reports as node wanting "App Management" permission.
 * Under node's test runner an app from /Applications is left out when HOME has no login keychain (a test run with HOME
 * moved to an empty folder): macOS then puts a Keychain dialog on the screen at each launch, whatever the flags, as
 * Microsoft Edge did. Hewn itself, run as a service user with no login keychain, still finds them.
 */
export function findBrowser(userHome = homedir(), os = platform()): string | undefined {
  if (process.env.HEWN_BROWSER && existsSync(process.env.HEWN_BROWSER)) return process.env.HEWN_BROWSER;
  const pw = os === "darwin" ? join(userHome, "Library", "Caches", "ms-playwright") : join(process.env.XDG_CACHE_HOME ?? join(userHome, ".cache"), "ms-playwright");
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).filter((x) => x.startsWith("chromium_headless_shell-") || x.startsWith("chromium-")).sort().reverse()) {
      for (const sub of readdirSync(join(pw, d))) {
        for (const name of ["chrome-headless-shell", "headless_shell", "chrome"]) {
          const bin = join(pw, d, sub, name);
          if (existsSync(bin)) return bin;
        }
      }
    }
  }
  if (os === "darwin") {
    const apps = [
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
    if (process.env.NODE_TEST_CONTEXT && !["login.keychain-db", "login.keychain"].some((f) => existsSync(join(userHome, "Library", "Keychains", f)))) return undefined;
    return apps.find((a) => existsSync(a));
  }
  // Linux / WSL: a browser on PATH.
  for (const bin of ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome", "microsoft-edge"]) {
    const at = whereOnPath(bin);
    if (at) return at;
  }
  return undefined;
}

/** Keep a full browser quiet: no updates, sync, default apps or Keychain. */
const QUIET = [
  "--disable-component-update",
  "--disable-background-networking",
  "--no-service-autorun",
  "--disable-sync",
  "--disable-default-apps",
  "--password-store=basic",
  "--use-mock-keychain",
  "--disable-features=Translate,MediaRouter,OptimizationHints",
];

/**
 * Keep a browser to one origin (`http://127.0.0.1:<port>`, the candidate's): the page being checked
 * is a tool's own code, run on this machine before anything is granted it, and its CSP doesn't stop
 * it navigating or opening a window, nor WebRTC. Every other request goes to `proxyPort`, a port the check holds
 * itself and that answers nothing (loopback too, which Chromium otherwise never proxies: `<-loopback>` comes first;
 * a port nobody holds could be taken by another account's listener, which would then get them), no other
 * name is looked up (the rules apply to an address too, so the origin's own is left out), and
 * WebRTC sends no UDP of its own. The headless shell takes that from its flag; Chrome, Edge, Brave and
 * Chromium ignore the flag, so `launchBrowser` also sets it as a preference of the profile, and the
 * check makes sure it holds before the tool's page runs. QUIC is off: no UDP at all.
 */
export function onlyOrigin(origin: string, proxyPort: number): string[] {
  const { host, hostname } = new URL(origin);
  return [`--proxy-server=http://127.0.0.1:${proxyPort}`, `--proxy-bypass-list=<-loopback>;${host}`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${hostname}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic"];
}

/** A screen to render on: its size in CSS px, whether it's a touch screen, and its pixels per CSS px. */
export interface Screen {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  scale: number;
}
/** The phone a UI is rendered on, here and in the build-quality bench. */
export const PHONE: Screen = { name: "mobile", width: 390, height: 844, mobile: true, scale: 2 };

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

// The widget sheet is the platform's own page (widget views are data, rendered by widgets.js).
const SHEET_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";
const CANDIDATE = "candidate";
/** The most a call from the page under check may carry: as much as an MCP request. */
export const CALL_MAX_BYTES = 8 << 20;

/** A call's body. Nothing when it is more than a call may carry, said by its length or found as it comes. */
async function callBody(r: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(r.headers["content-length"] ?? 0) > CALL_MAX_BYTES) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of r as AsyncIterable<Buffer>) {
    if ((size += c.length) > CALL_MAX_BYTES) return undefined;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/**
 * The candidate UI on a random local port, at /apps/candidate/ with the same sandbox, CSP and
 * session shim as a real UI (ui.ts), so what breaks there breaks here first. What it is asked is the page's to
 * choose (a tool's own code, before anything is granted it): an address or a file's name that can't be read is
 * refused, a call carries at most `CALL_MAX_BYTES`, and nothing it is sent ends more than its own request.
 */
export async function serveCandidate(req: VisualRequest) {
  let web = "";
  // The page's session, its own for this check: its API answers only that (any local process can reach the port).
  const session = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Hewn ${session}`);
  const fromPage = (r: IncomingMessage) => {
    const said = Buffer.from(String(r.headers.authorization ?? ""));
    return said.length === expected.length && timingSafeEqual(said, expected);
  };
  const server = httpServer(async (r, res) => {
    const url = askedUrl(r, web);
    if (!url) return void res.writeHead(400).end();
    const asset = /^\/_platform\/([a-z.-]+)$/.exec(url.pathname)?.[1];
    if (asset) {
      const data = req.platformAssets?.[asset] ?? (await sourceAsset(`platform-ui/${asset}`));
      if (data) return void res.writeHead(200, { "content-type": asset.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", "access-control-allow-origin": "*" }).end(data);
    }
    if (req.widgets) {
      const page = (type: string, body: string) => res.writeHead(200, { "content-type": type, "content-security-policy": SHEET_CSP, "cache-control": "no-store" }).end(body);
      if (url.pathname === "/") return page(TYPES[".html"], SHEET_HTML);
      // In ui.css's cascade layer ("hewn"), as app.css is on Home, so widgets cascade as they do there.
      if (url.pathname === "/sheet.css") return page("text/css; charset=utf-8", `@layer hewn {${SHEET_CSS}}`);
      if (url.pathname === "/sheet.js") return page(TYPES[".js"], SHEET_JS);
      if (url.pathname === "/api/sheet") return fromPage(r) ? page("application/json", JSON.stringify(req.widgets)) : void res.writeHead(401).end();
      // The frame a tool's own widget has on Home: the same page under the same policy, so what is refused there is refused here.
      if (url.pathname === "/widget-frame") {
        const frame = widgetFramePage(web);
        return void res.writeHead(200, { ...frame.headers, "cache-control": "no-store" }).end(withFit(frame.html));
      }
      return void res.writeHead(404).end();
    }
    const csp = uiCsp(web, CANDIDATE);
    const prefix = `${UI_PREFIX}/${CANDIDATE}`;
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json", "content-security-policy": csp, "access-control-allow-origin": "null" }).end(JSON.stringify(body));
    if (!url.pathname.startsWith(`${prefix}/`)) return json(404, { error: "not found" });
    const path = url.pathname.slice(prefix.length);
    if (path.startsWith("/api/") && r.method === "OPTIONS") {
      return void res.writeHead(204, { "access-control-allow-origin": "null", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "authorization, content-type, x-hewn-ui" }).end();
    }
    if (path.startsWith("/api/") && !fromPage(r)) return json(401, { error: "unauthorized" });
    if (path === "/api/manifest") return json(200, req.manifest);
    if (path === "/api/invoke" && r.method === "POST") {
      const body = await callBody(r);
      // The rest of it isn't read: the connection goes with the answer.
      if (!body) return void res.writeHead(413, { "content-security-policy": csp, "access-control-allow-origin": "null", connection: "close" }).end();
      try {
        return json(200, await req.invoke(JSON.parse(body.toString("utf8") || "{}")));
      } catch (e) {
        return json(400, { error: "operation_failed", message: (e as Error).message });
      }
    }
    if (path.startsWith("/api/")) return json(404, { error: "not found" });
    let rel = "index.html";
    try {
      if (path !== "/") rel = decodeURIComponent(path.slice(1));
    } catch {
      return json(400, { error: "bad request" });
    }
    // The builder's own files only: no link anywhere on the way, a regular file (Hewn reads it as itself).
    const body = readInside(req.uiDir, rel);
    if (!body) return json(404, { error: "not found" });
    const type = TYPES[extname(rel)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": type, "content-security-policy": csp, "cache-control": "no-store", "access-control-allow-origin": "*" });
    res.end(type.startsWith("text/html") ? withShim(body.toString("utf8")) : body);
  });
  await listening(server, 0, "127.0.0.1");
  web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The browser's proxy: a port held here for the check's length, where nothing is answered (`onlyOrigin`). A connection
  // is closed once its request has come, not before: dropped at once, it could stall Chrome's next picture on macOS.
  const open = new Set<Socket>();
  const refuse = tcpServer((c) => {
    open.add(c);
    c.once("close", () => open.delete(c)).once("data", () => c.end());
  });
  try {
    await listening(refuse, 0, "127.0.0.1");
  } catch (e) {
    server.close();
    throw e;
  }
  const entry = req.widgets ? `${web}/#hewn_session=${session}` : `${web}${UI_PREFIX}/${CANDIDATE}/#hewn_session=${session}`;
  const closed = (s: { close(cb: () => void): unknown }) => new Promise<void>((r) => s.close(() => r()));
  return { url: entry, proxyPort: (refuse.address() as AddressInfo).port, close: async () => void (open.forEach((c) => c.destroy()), await Promise.all([closed(server), closed(refuse)])) };
}

/** A browser's profile folder, in the scratch folder: `hewn-browser-` and six characters of its own. */
const PROFILE = "hewn-browser-";
/** A profile folder nothing was added to for this long isn't one made a moment ago, for a browser about to start. */
const PROFILE_SETTLED_MS = 60_000;

/** The names of the profile folders this process's browsers have open: added when one starts, taken out by its close(). */
const openProfiles = new Set<string>();

/**
 * The profile folders that browsers before this one left in the scratch folder: the process that started one was
 * killed or ended by a timeout, so its `close` never ran. A folder is removed when its browser is gone (no running
 * process has the folder's name in its command line, as a browser and its helpers do in `--user-data-dir`) and
 * nothing was added to it in the last minute. A folder a browser of this process has open (`open`) is left out before
 * that: the processes are listed only when another folder is left (#420). Only this user's own folders: the system's
 * temp folder can be one that others write to, and a folder of someone else's is left alone, with whatever it links
 * to. When the processes can't be listed, nothing is removed. It never fails the start it runs before. The folder,
 * the open set and the listing are parameters for the tests.
 */
export function removeLeftoverProfiles(dir = scratchDir(), open: ReadonlySet<string> = openProfiles, list: () => [number, string][] = processes): void {
  try {
    const settled = readdirSync(dir).filter((name) => {
      if (!name.startsWith(PROFILE) || open.has(name)) return false;
      const at = lstatSync(join(dir, name), { throwIfNoEntry: false });
      return !!at?.isDirectory() && at.uid === process.getuid?.() && Date.now() - at.mtimeMs > PROFILE_SETTLED_MS;
    });
    if (!settled.length) return;
    // This process is always among them: an empty list is one that couldn't be read (no `ps`).
    const running = list();
    if (!running.length) return;
    for (const name of settled) if (!running.some(([, command]) => command.includes(name))) rmSync(join(dir, name), { recursive: true, force: true });
  } catch {
    // a temp dir
  }
}

/** The tallest part of a whole-page render, in image px, and the most pixels in one (see `wholePageParts`). */
const MAX_PART_PX = 2000;
const MAX_PART_PIXELS = 1_600_000;

type Msg = { id?: number; method?: string; params?: any; result?: any; error?: { message: string }; sessionId?: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A tab in the browser, at one screen's size. */
export interface Page extends MeasuredPage {
  scheme(value: "light" | "dark"): Promise<void>;
  /** What's on screen, as PNG. */
  shot(): Promise<Buffer>;
  /** What's in this box of the page, in CSS px from its top left, as PNG. */
  shotOf(clip: { width: number; height: number }): Promise<Buffer>;
  /** Make the screen as tall as the page, up to `maxHeight` CSS px, so `shot` takes all of it with every frame in it painted. */
  grow(maxHeight?: number): Promise<void>;
  /** The whole page, down to `maxHeight` CSS px, as PNG. */
  wholePage(maxHeight?: number): Promise<Buffer>;
  /**
   * The whole page, down to `maxHeight` CSS px, in parts a model reads as they are, top to bottom: each
   * at most 2,000 px tall and 1.6 megapixels (a model's client shrinks a taller image until it can't be read).
   */
  wholePageParts(maxHeight?: number): Promise<Buffer[]>;
  close(): Promise<void>;
}

export interface Browser {
  page(screen: Screen): Promise<Page>;
  close(): Promise<void>;
}

/**
 * A headless Chromium driven over the DevTools protocol on its pipe (`--remote-debugging-pipe`: file descriptors 3
 * and 4, each message ended by a NUL; no dependencies): the visual check's, and the build-quality bench's. It
 * listens on no port: only the process that started it can ask it anything. Downloads are refused. A browser that won't start
 * throws, saying why ("the browser (chrome) didn't start: …"). Nothing waits forever: a page that
 * blocks (an endless loop) fails the call after `callTimeoutMs`, and alert/confirm/prompt are
 * dismissed. The browser ends with the process that started it, however that ends: Chromium quits when its DevTools
 * pipe closes, and the system closes the pipe when this process is gone. The profile folder such a browser leaves is
 * removed at the next start (`removeLeftoverProfiles`).
 */
export async function launchBrowser(binary: string, opts: { flags?: string[]; loadTimeoutMs?: number; callTimeoutMs?: number; startTimeoutMs?: number } = {}): Promise<Browser> {
  const loadTimeoutMs = opts.loadTimeoutMs ?? 30_000;
  // How long its first answer may take: it says the browser started (or its quitting says it didn't, sooner).
  const startTimeoutMs = opts.startTimeoutMs ?? 30_000;
  const callTimeoutMs = opts.callTimeoutMs ?? 60_000;
  removeLeftoverProfiles();
  const profile = mkdtempSync(join(scratchDir(), PROFILE));
  // WebRTC sends no UDP of its own: Chrome, Edge, Brave and Chromium ignore
  // --force-webrtc-ip-handling-policy and read the preference only, which a fresh profile doesn't have.
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ webrtc: { ip_handling_policy: "disable_non_proxied_udp" } }));
  const child = spawn(binary, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", ...QUIET, ...(opts.flags ?? []), "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  // A browser that goes first resets the pipe: that isn't an error of its own (its calls fail, below).
  for (const end of child.stdio.slice(3)) end?.on("error", () => {});
  const toBrowser = child.stdio[3] as Writable;
  const fromBrowser = child.stdio[4] as Readable;
  let stderr = "";
  let exited = false;
  child.stderr!.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
  child.on("exit", () => (exited = true));
  child.on("error", (e) => ((exited = true), (stderr += `\nerror: ${e.message}`)));
  // Taken out by close(): a start that throws before this line leaves its folder to the next start, as before.
  const profileName = basename(profile);
  openProfiles.add(profileName);
  const close = async () => {
    // Cleanup never fails anything: wait for the browser to be gone before removing its profile
    // (it may still be writing to it), and leave what can't be removed to the next start (`removeLeftoverProfiles`).
    const gone = exited ? Promise.resolve() : new Promise<void>((r) => child.once("exit", () => r()));
    // The pipe too: a browser that a wrapper started as its own child, without `exec`, isn't the process killed here,
    // and quits when its pipe closes. Left open, the pipe would also keep this process from ending by itself.
    for (const end of child.stdio.slice(3)) end?.destroy();
    child.kill("SIGKILL");
    await Promise.race([gone, sleep(3000)]);
    // The browser's helper processes end a moment after it, and may write to the profile until then, after a removal
    // that worked too, which would leave the folder behind. So it is removed once none of them is left (each has the
    // folder in its command line, from --user-data-dir), and a removal that fails is tried again; a little later each
    // time, for three seconds in all (#402), and the last try is made whatever still runs. The list is read without
    // holding up Hewn (as a start leaves it alone, #420). The waits are made here: rmSync's own tries hold this
    // process up, and on Node 24 they don't wait between them.
    for (let wait = 50; ; wait *= 2) {
      const last = wait > 1600;
      if (last || !(await processesAsync()).some(([, command]) => command.includes(profileName))) {
        try {
          rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          // a temp dir: after the last try it stays for the next start
        }
      }
      if (last) break;
      await sleep(wait);
    }
    openProfiles.delete(profileName);
  };
  let next = 0;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const listeners = new Set<(m: Msg) => void>();
  // What the browser says, a message at a time (each ends in a NUL). Part of it is the page's own words (its console,
  // its errors): a message that can't be read, or that a listener can't take, is dropped; it never ends more than itself.
  let heard = Buffer.alloc(0);
  fromBrowser.on("data", (d: Buffer) => {
    heard = Buffer.concat([heard, d]);
    for (let end = heard.indexOf(0); end >= 0; end = heard.indexOf(0)) {
      const line = heard.subarray(0, end).toString("utf8");
      heard = heard.subarray(end + 1);
      try {
        const m: Msg = JSON.parse(line);
        if (m.id !== undefined && pending.has(m.id)) {
          const p = pending.get(m.id)!;
          pending.delete(m.id);
          m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
        } else for (const l of listeners) l(m);
      } catch {
        // dropped
      }
    }
  });
  // The browser gone: what waits on it fails now, not at its timeout.
  fromBrowser.on("close", () => {
    for (const [id, p] of pending) (pending.delete(id), p.reject(new Error("the browser quit")));
  });
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => (pending.delete(id), reject(new Error(`the page stopped responding (${method} took over ${callTimeoutMs / 1000}s)`))), callTimeoutMs);
      pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      toBrowser.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  // Its first answer says it started. Then downloads are refused: a full browser would keep a page's download in the
  // Downloads of the account Hewn runs as.
  try {
    await Promise.race([send("Browser.getVersion"), new Promise((_r, reject) => setTimeout(() => reject(new Error("no answer")), startTimeoutMs).unref())]);
    await send("Browser.setDownloadBehavior", { behavior: "deny" });
  } catch (e) {
    // What it says on its way out can come after its pipe has closed: read to its end (a second at most) first.
    await Promise.race([new Promise<void>((r) => child.stderr!.once("close", () => r())), sleep(1000)]);
    await close();
    // Not its D-Bus lines: a Linux without a session bus says "Failed to connect to the bus" on every start, one that works too.
    const why = stderr.split("\n").map((l) => l.replace(/^\[[^\]]*\]\s*/, "").trim()).find((l) => /error|fail|denied|cannot|missing|not open/i.test(l) && !/to the bus\b|dbus/i.test(l));
    const asked = (e as Error).message;
    throw new Error(`the browser (${binary.split("/").pop()}) didn't start${why ? `: ${why.slice(0, 200)}` : asked === "no answer" || asked === "the browser quit" ? "" : `: ${asked.slice(0, 200)}`}`);
  }

  return {
    async page(screen) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const s = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
      const errors: string[] = [];
      const apiErrors: string[] = [];
      const dialogs: string[] = [];
      let loaded = () => {};
      let loads = 0;
      const onMsg = (m: Msg) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === "Page.loadEventFired") loaded();
        // alert/confirm/prompt block the page until answered: dismiss them (a confirm is cancelled) and note it.
        if (m.method === "Page.javascriptDialogOpening") {
          dialogs.push(`${m.params.type}: ${String(m.params.message).slice(0, 120)}`);
          void s("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
        }
        if (m.method === "Runtime.exceptionThrown") errors.push(`uncaught: ${m.params.exceptionDetails.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails.text}`);
        if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(`console.error: ${m.params.args.map((a: any) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
        // Not the UI's fault: the browser's own favicon request, and error answers from the
        // capability's API (an operation failing on empty, offline data is data the UI shows).
        const quiet = (u = "") => /\/favicon\.ico$/.test(u) || /^https?:\/\/[^/]+(\/apps\/[a-z0-9-]+)?\/api\//.test(u);
        if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && !(m.params.entry.source === "network" && quiet(m.params.entry.url))) errors.push(`${m.params.entry.source}: ${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url.replace(/^https?:\/\/[^/]+/, "")})` : ""}`);
        if (m.method === "Network.responseReceived" && /\/api\/invoke$/.test(m.params.response.url) && m.params.response.status >= 400) apiErrors.push(`${m.params.response.status} ${m.params.response.url.replace(/^https?:\/\/[^/]+/, "")}`);
      };
      listeners.add(onMsg);
      await Promise.all([s("Page.enable"), s("Runtime.enable"), s("Log.enable"), s("Network.enable")]);
      await s("Emulation.setDeviceMetricsOverride", { width: screen.width, height: screen.height, deviceScaleFactor: screen.scale, mobile: screen.mobile });
      if (screen.mobile) await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      return {
        errors,
        apiErrors,
        dialogs,
        clear: () => ((errors.length = 0), (apiErrors.length = 0), (dialogs.length = 0)),
        async goto(url, settleMs = 1500) {
          const load = new Promise<void>((r) => (loaded = r));
          // After the first, a fresh load every time: the same URL again (its fragment the same) would
          // be a same-document navigation, with no load event and no new page.
          const u = new URL(url);
          if (loads++) u.searchParams.set("_load", String(loads));
          await s("Page.navigate", { url: u.href });
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = await Promise.race([load.then(() => false), new Promise<boolean>((r) => (timer = setTimeout(() => r(true), loadTimeoutMs)))]);
          clearTimeout(timer);
          if (timedOut) errors.push(`page didn't finish loading in ${loadTimeoutMs / 1000}s`);
          // Let the first round of API calls and rendering settle.
          await sleep(settleMs);
        },
        async eval<T>(expression: string) {
          const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value as T;
        },
        async scheme(value) {
          await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
          await sleep(300);
        },
        async shot() {
          return Buffer.from((await s("Page.captureScreenshot", { format: "png" })).data, "base64");
        },
        async shotOf(clip) {
          return Buffer.from((await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, ...clip, scale: 1 } })).data, "base64");
        },
        async grow(maxHeight = 5000) {
          const { cssContentSize } = await s("Page.getLayoutMetrics");
          const height = Math.min(Math.ceil(cssContentSize.height), maxHeight);
          if (height <= screen.height) return;
          await s("Emulation.setDeviceMetricsOverride", { width: screen.width, height, deviceScaleFactor: screen.scale, mobile: screen.mobile });
          await sleep(300);
        },
        async wholePage(maxHeight = 5000) {
          const { cssContentSize } = await s("Page.getLayoutMetrics");
          const height = Math.min(Math.max(Math.ceil(cssContentSize.height), screen.height), maxHeight);
          const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: screen.width, height, scale: 1 } });
          return Buffer.from(data, "base64");
        },
        async wholePageParts(maxHeight = 5000) {
          const { cssContentSize } = await s("Page.getLayoutMetrics");
          const height = Math.min(Math.max(Math.ceil(cssContentSize.height), screen.height), maxHeight);
          const most = Math.floor(Math.min(MAX_PART_PX / screen.scale, MAX_PART_PIXELS / (screen.width * screen.scale ** 2)));
          // Even parts: no sliver left over at the end.
          const n = Math.ceil(height / most);
          const part = Math.ceil(height / n);
          const out: Buffer[] = [];
          for (let y = 0; y < height; y += part) {
            const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y, width: screen.width, height: Math.min(part, height - y), scale: 1 } });
            out.push(Buffer.from(data, "base64"));
          }
          return out;
        },
        async close() {
          listeners.delete(onMsg);
          await send("Target.closeTarget", { targetId }).catch(() => {});
        },
      };
    },
    async close() {
      await close();
    },
  };
}

/** How many WebRTC candidates a blank page gathers: none when the browser keeps WebRTC in (no TURN, no UDP). */
async function webrtcCandidates(b: Browser): Promise<number> {
  const page = await b.page({ name: "probe", width: 100, height: 100, mobile: false, scale: 1 });
  try {
    return await page.eval<number>(`new Promise((done) => {
      const pc = new RTCPeerConnection({ iceServers: [] });
      let n = 0;
      const end = () => (pc.close(), done(n));
      pc.onicecandidate = (e) => (e.candidate ? n++ : end());
      pc.createDataChannel("probe");
      pc.createOffer().then((o) => pc.setLocalDescription(o));
      setTimeout(end, 3000);
    })`);
  } finally {
    await page.close();
  }
}

export function chromiumCheck(browser: string | undefined = findBrowser()): VisualCheck {
  return async (req) => {
    if (!browser) return { skipped: "no Chromium-based browser found (Chrome, Edge, Brave or Chromium)", errors: [] };
    const desktop: Screen = { name: "desktop", width: req.width ?? 1280, height: req.height ?? 800, mobile: false, scale: 1 };
    let site: Awaited<ReturnType<typeof serveCandidate>>;
    try {
      site = await serveCandidate(req);
    } catch (e) {
      // The machine's problem (nothing left to listen on): skipped, like a browser that won't start.
      return { skipped: `the check's own server didn't start: ${(e as Error).message}`, errors: [] };
    }
    let b: Browser;
    try {
      b = await launchBrowser(browser, { flags: [`--window-size=${desktop.width},${desktop.height}`, ...onlyOrigin(site.url, site.proxyPort)], loadTimeoutMs: req.timeoutMs });
    } catch (e) {
      await site.close().catch(() => {});
      // The machine's problem, not the candidate's: skip the check (and say why) rather than fail the build.
      // Chromium won't run as root with its sandbox (containers): say how, rather than turn the sandbox off here.
      const root = process.getuid?.() === 0 ? " (Hewn runs as root: set HEWN_BROWSER to a browser that can, see docs/troubleshooting.md)" : "";
      return { skipped: `${(e as Error).message}${root}`, errors: [] };
    }
    // WebRTC must find no way out before the tool's code runs: a browser whose policy or version
    // ignores Hewn's rule still gathers candidates, and then the check is skipped, not run open.
    if ((await webrtcCandidates(b).catch(() => 1)) > 0) {
      await b.close().catch(() => {});
      await site.close().catch(() => {});
      return { skipped: `the browser (${browser.split("/").pop()}) doesn't keep WebRTC to itself (a policy on this machine may allow it), so a page of an app could reach the network`, errors: [] };
    }
    try {
      // The widget sheet: on the desktop screen, light and dark.
      if (req.widgets) {
        const sheet = await b.page(desktop);
        // Light first, whatever the machine's own scheme is: a line the sheet gives "in dark" is one light didn't give.
        await sheet.scheme("light");
        await sheet.goto(site.url);
        // A frame of another origin below the first screen isn't painted: the sheet's picture is the whole sheet.
        const frames = req.widgets.some((w) => w.layout);
        if (frames) await sheet.grow();
        // A widget its tool draws is in a frame, which draws itself again when the scheme turns: each picture waits for that.
        const drawnIn = (scheme: "light" | "dark") => (frames ? Promise.race([sheet.eval(`window.sheetIn?.("${scheme}")`).catch(() => undefined), sleep(DRAW_MS + WALK_MS + WALK_END_MS + 1000)]) : undefined);
        await drawnIn("light");
        // The picture is the widgets with the sheet's margin around them, no more (#684): the frame it's shown in on the
        // build's page and the shelf fits the tallest widget, not the screen.
        const box = await sheet
          .eval<{ right: number; bottom: number } | null>(`(() => { const r = [...document.getElementById("sheet").children].map((c) => c.getBoundingClientRect()); return r.length ? { right: Math.max(...r.map((x) => x.right)), bottom: Math.max(...r.map((x) => x.bottom)) } : null; })()`)
          .catch(() => null);
        const clip = box && { width: Math.min(desktop.width, Math.ceil(box.right) + 24), height: Math.ceil(box.bottom) + 24 };
        const light = clip ? await sheet.shotOf(clip) : await sheet.shot();
        await sheet.scheme("dark");
        await drawnIn("dark");
        const dark = clip ? await sheet.shotOf(clip) : await sheet.shot();
        const fit = await sheet.eval<boolean>("window.fitFont !== false").catch(() => true);
        // The frame's policy also logs each handler it refused, from Hewn's own script: the sheet's line names them for the builder.
        const errors = [...new Set(sheet.errors)].filter((e) => !/^security: .*Content Security Policy.*\(\/_platform\/widget-own\.js\)$/.test(e));
        return { errors, screenshot: light, screenshotDark: dark, ...(fit ? {} : { notes: [NO_FIT_FONT] }) };
      }

      // The UI: on the desktop screen (what's on screen is the build page's screenshot, light and
      // dark), then on the phone, each also whole.
      const shots: VisualShot[] = [];
      const screens: ScreenDefects[] = [];
      const render = async (screen: Screen) => {
        const page = await b.page(screen);
        await page.goto(site.url);
        await page.scheme("light");
        const layout = req.measure ? await layoutDefects(page, screen.width) : undefined;
        const whole = async (scheme: string) => (await page.wholePageParts()).forEach((png, i) => shots.push({ name: partName(`${screen.name}-${scheme}`, i), png }));
        const light = await page.shot();
        await whole("light");
        await page.scheme("dark");
        const dark = await page.shot();
        await whole("dark");
        const errors = [...page.errors];
        // The phone's first, as a builder should fix them.
        if (layout) screens.unshift({ where: onScreen(screen.width, screen.mobile), layout, errors });
        return { page, errors, light, dark };
      };
      const wide = await render(desktop);
      const phone = await render(PHONE);
      const errors = [...new Set([...wide.errors, ...phone.errors.filter((e) => !wide.errors.includes(e)).map((e) => `${onScreen(PHONE.width, true)}: ${e}`)])];
      let defects: string[] | undefined;
      if (req.measure) {
        // The click-through reloads the page for each control: after the shots, on the desktop screen.
        const clicks = await clickThrough(wide.page, site.url);
        defects = defectLines(screens, clicks);
      }
      return { errors, screenshot: wide.light, screenshotDark: wide.dark, shots, ...(defects ? { defects } : {}) };
    } finally {
      await b.close();
      await site.close().catch(() => {});
    }
  };
}
