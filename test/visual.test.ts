// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { text } from "@hewntools/core/files.ts";
import { sourceAsset } from "@hewntools/cli/assets.ts";
import { widgetAppHtml } from "@hewntools/host-workerd/surface/widget-app.ts";
import type { CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import type { Home } from "@hewntools/cli/home.ts";
import { processes, signalGroup } from "@hewntools/cli/supervisor/group.ts";
import { CALL_MAX_BYTES, chromiumCheck, findBrowser, launchBrowser, PHONE, removeLeftoverProfiles, serveCandidate, type VisualCheck } from "@hewntools/cli/visual.ts";
import type { Validation } from "@hewntools/core/platform/validation.ts";
import { editJson, platformWith, setup } from "./helpers.ts";
import { ask, firstLine, sendAndDrop } from "./raw-http.ts";

const FIX = resolve(import.meta.dirname, "fixtures");

/** Sample data: `n` taps (sample/calls.json). */
const taps = (n: number) => JSON.stringify(Array.from({ length: n }, () => ({ operation: "increment" })));

/** A builder that writes the UI Counter fixture, optionally breaking its UI with a script, or with sample data. */
const counter = (breakUi?: string, sample?: string): CapabilityBuilder => ({
  name: "counter",
  build: async (job) => {
    cpSync(join(FIX, "ui-counter"), job.workspace, { recursive: true });
    if (sample) mkdirSync(join(job.workspace, "sample"), { recursive: true }), writeFileSync(join(job.workspace, "sample", "calls.json"), sample);
    if (breakUi) {
      const page = join(job.workspace, "ui", "index.html");
      writeFileSync(page, readFileSync(page, "utf8").replace("</body>", `<script>${breakUi}</script></body>`));
    }
  },
});

describe("visual validation", () => {
  let t: ReturnType<typeof setup>;
  let builder: CapabilityBuilder;
  const platformFor = (home: Home, visualCheck: VisualCheck) => platformWith(home, () => builder, { visualCheck, attempts: 1 });
  const buildCounter = async (platform: Platform, breakUi?: string, sample?: string) => {
    builder = counter(breakUi, sample);
    return platform.settle((await platform.create(USER, { name: "UI Counter", purpose: "x", requirements: "x" })).buildId);
  };
  const screenshot = (buildId: string) => readFileSync(join(t.home.root, "blobs", "screenshots", `${buildId}.png`));
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  test("errors from the check fail the build in plain language; the screenshot is kept", async () => {
    const seen: string[] = [];
    const fake: VisualCheck = async (req) => {
      seen.push(JSON.stringify(await req.invoke({ operation: "get", input: {} })));
      return { errors: ["uncaught: TypeError: x is undefined"], screenshot: Buffer.from("png") };
    };
    const platform = platformFor(t.home, fake);
    const done = await buildCounter(platform);
    assert.equal(done.status, "failed");
    assert.deepEqual(seen, ['{"result":{"count":0}}'], "the UI's API runs the candidate on fresh state");
    assert.equal(done.failure?.title, "Its page shows errors");
    assert.equal(screenshot(done.buildId).toString(), "png");
    assert.equal(done.screenshot, true, "the build page shows what broke");
    platform.close();
  });

  test("with sample data, the screen is checked empty and then filled with it, and the screenshot shows it in use", async () => {
    const seen: string[] = [];
    const fake: VisualCheck = async (req) => {
      seen.push(JSON.stringify(await req.invoke({ operation: "get", input: {} })));
      return { errors: [], screenshot: Buffer.from(`png ${seen.length}`) };
    };
    const platform = platformFor(t.home, fake);
    const done = await buildCounter(platform, undefined, taps(3));
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual(seen, ['{"result":{"count":0}}', '{"result":{"count":3}}']);
    assert.equal(screenshot(done.buildId).toString(), "png 2", "the filled one");
    assert.ok(done.log.some((l) => /empty and with its sample data/.test(l)));
    assert.equal(done.screenshot, true, "the build page shows it");
    assert.deepEqual((await platform.invoke(USER, { capabilityId: "ui-counter", operation: "get", input: {} })).result, { count: 0 }, "the check's state isn't the tool's");
    platform.close();
  });

  test("a screen that breaks only with sample data fails the build, and the build page shows it filled", async () => {
    const fake: VisualCheck = async (req) => {
      const { result } = (await req.invoke({ operation: "get", input: {} })) as { result: { count: number } };
      return { errors: result.count ? ["uncaught: TypeError: rows[0] is undefined"] : [], screenshot: Buffer.from(`png ${result.count}`) };
    };
    const platform = platformFor(t.home, fake);
    const broken = await buildCounter(platform, undefined, taps(2));
    assert.equal(broken.status, "failed");
    assert.match(broken.log.join("\n"), /didn't render cleanly with its sample data/);
    assert.equal(broken.failure?.title, "Its page shows errors");
    assert.equal(screenshot(broken.buildId).toString(), "png 2", "the filled screen, where it broke");
    assert.equal(broken.screenshot, true, "the build page shows it");
    platform.close();
  });

  test("no browser: the step is skipped, not failed", async () => {
    const platform = platformFor(t.home, async () => ({ skipped: "no Chromium-based browser found", errors: [] }));
    const done = await buildCounter(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /visual check skipped/.test(l)));
    platform.close();
  });

  // The visual check on Linux is P2 (#4).
  const browser = process.platform === "darwin" ? findBrowser() : undefined;
  test("a real headless browser: a broken UI fails, the fixed one passes with a screenshot", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const platform = platformFor(t.home, chromiumCheck(browser));
    const broken = await buildCounter(platform, "document.querySelector('#nope').textContent = 1;");
    assert.equal(broken.status, "failed");
    assert.match(broken.log.join("\n"), /uncaught: TypeError/);
    // The builder fixes it on a retry.
    builder = counter();
    const fixed = await platform.settle((await platform.retryBuild(USER, broken.buildId)).buildId);
    assert.equal(fixed.status, "promoted", fixed.log.join("\n"));
    assert.ok(fixed.log.some((l) => /UI renders without errors/.test(l)));
    assert.equal(fixed.screenshot, true);
    assert.equal(screenshot(fixed.buildId).subarray(1, 4).toString(), "PNG");
    const dark = readFileSync(join(t.home.root, "blobs", "screenshots", `${fixed.buildId}-dark.png`));
    assert.equal(dark.subarray(1, 4).toString(), "PNG", "a dark-mode render too");
    assert.notDeepEqual(dark, screenshot(fixed.buildId), "light and dark differ (ui.css follows the scheme)");
    platform.close();
  });

  test("a real headless browser: an operation that fails (shown by the UI) is not a render error", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const platform = platformFor(t.home, chromiumCheck(browser));
    const done = await buildCounter(platform, "fetch('/api/invoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'nope' }) }).then((r) => r.json()).then((j) => (document.title = j.error));");
    assert.equal(done.status, "promoted", done.log.join("\n"));
    platform.close();
  });

  test("a real headless browser: the UI runs sandboxed as in Hewn (no storage, its API reached cross-origin)", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const platform = platformFor(t.home, chromiumCheck(browser));
    const storage = await buildCounter(platform, "localStorage.setItem('x', '1');");
    assert.equal(storage.status, "failed");
    assert.match(storage.log.join("\n"), /uncaught: .*(SecurityError|localStorage)/i);
    builder = counter("fetch('/api/invoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'get' }) }).then((r) => r.json()).then((j) => { if (j.result?.count === undefined) throw new Error('no result: ' + JSON.stringify(j)); }); if (origin !== 'null') throw new Error('origin ' + origin);");
    const api = await platform.settle((await platform.retryBuild(USER, storage.buildId)).buildId);
    assert.equal(api.status, "promoted", api.log.join("\n"));
    platform.close();
  });

  test("a real headless browser: a tool's own CSS wins over ui.css, its dark tokens and a plain rule for a control too", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const render = async (style: string, button: string) => {
      const uiDir = mkdtempSync(join(tmpdir(), "hewn-ui-"));
      writeFileSync(join(uiDir, "index.html"), `<!doctype html><html><head><link rel="stylesheet" href="/_platform/ui.css"><style>${style}</style></head><body><main class="page"><button ${button}>Save</button></main></body></html>`);
      const r = await chromiumCheck(browser)({ uiDir, manifest: {}, invoke: async () => ({}) });
      assert.deepEqual(r.errors, []);
      return [r.screenshot, r.screenshotDark];
    };
    // The tool's own tokens, light and dark, and a rule for every button (ui.css's `button.primary` is more specific).
    const own = await render(":root { --bg: rgb(0 0 255); } @media (prefers-color-scheme: dark) { :root { --bg: rgb(255 0 0); } } button { background: rgb(0 160 0); }", `class="primary"`);
    // The same colours, set where nothing in ui.css can outrank them.
    const fixed = await render("body { background: rgb(0 0 255); } @media (prefers-color-scheme: dark) { body { background: rgb(255 0 0); } }", `class="primary" style="background: rgb(0 160 0)"`);
    assert.deepEqual(own[0], fixed[0], "light: the tool's background and button");
    assert.deepEqual(own[1], fixed[1], "dark: the tool's dark background wins over ui.css's dark tokens");
  });

  test("a real headless browser: the page reaches nothing but itself (no window, navigation or WebRTC elsewhere)", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    // Somewhere else on this machine, as a LAN address or a metadata service would be: what reaches it, over HTTP or UDP.
    const hits: string[] = [];
    const sink = createServer((req, res) => (hits.push(`http ${req.url}`), res.end("ok")));
    await new Promise<void>((ok) => sink.listen(0, "127.0.0.1", ok));
    const udp = createSocket("udp4").on("message", () => hits.push("udp"));
    await new Promise<void>((ok) => udp.bind(0, "127.0.0.1", ok));
    const away = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
    const uiDir = mkdtempSync(join(tmpdir(), "hewn-ui-"));
    writeFileSync(join(uiDir, "index.html"), `<!doctype html><html><head><script src="app.js"></script></head><body><main class="page">Hello</main></body></html>`);
    writeFileSync(
      join(uiDir, "app.js"),
      `fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "get" }) });
window.open(${JSON.stringify(`${away}/popup`)});
const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] });
pc.createDataChannel("x");
pc.createOffer().then((o) => pc.setLocalDescription(o));
setTimeout(() => (location.href = ${JSON.stringify(`${away}/navigate`)}), 300);
`,
    );
    try {
      // Its own origin still works: it calls its API.
      let calls = 0;
      await chromiumCheck(browser)({ uiDir, manifest: {}, invoke: async () => (calls++, {}) });
      await new Promise((r) => setTimeout(r, 500));
      assert.ok(calls > 0, "the page ran and reached its own API");
      assert.deepEqual(hits, []);
    } finally {
      sink.close();
      udp.close();
    }
  });
});

/** A stylesheet's top-level blocks, by what comes before their `{`, comments dropped (and anything after the last block). */
const topLevel = (css: string) => {
  const src = css.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (m) => (m.startsWith("/*") ? "" : `""`));
  const blocks: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) blocks.push(src.slice(from, i).trim());
    else if (src[i] === "}" && --depth === 0) from = i + 1;
  }
  const rest = src.slice(from).trim();
  return rest ? [...blocks, rest] : blocks;
};

test("Hewn's own CSS is all in the layer hewn, so a tool's own CSS wins over it (the browser test above, without a browser)", async () => {
  for (const path of ["platform-ui/ui.css", "web/app.css"]) assert.deepEqual(topLevel(text((await sourceAsset(path))!)), ["@layer hewn"], path);
  const style = /<style>([\s\S]*)<\/style>/.exec(await widgetAppHtml(sourceAsset))![1];
  assert.deepEqual(topLevel(style), ["@layer hewn", "@layer hewn"], "the widget app: ui.css, then its own CSS");
  assert.deepEqual(topLevel("@layer hewn { a { b: c } } d { e: f }"), ["@layer hewn", "d"], "a rule after the layer shows");
});

test("a browser that won't start skips the check (with the reason) instead of failing the build", async () => {
  const uiDir = mkdtempSync(join(tmpdir(), "hewn-ui-"));
  writeFileSync(join(uiDir, "index.html"), "<p>x</p>");
  for (const [bin, why] of [["/usr/bin/false", /the browser \(false\) didn't start/], ["/nope/chrome", /the browser \(chrome\) didn't start: error: spawn \/nope\/chrome ENOENT/]] as const) {
    const r = await chromiumCheck(bin)({ uiDir, manifest: {}, invoke: async () => ({}) });
    assert.match(r.skipped ?? "", why);
    assert.deepEqual(r.errors, []);
  }
});

test("the browser's fresh profile keeps WebRTC from sending UDP, as a preference (full browsers ignore the flag)", async () => {
  // A stand-in browser that copies the profile's Preferences it was given, then won't start.
  const dir = mkdtempSync(join(tmpdir(), "hewn-fake-browser-"));
  const bin = join(dir, "chrome");
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) cp "\${a#--user-data-dir=}/Default/Preferences" "${dir}/seen.json";; esac; done\nexit 1\n`, { mode: 0o755 });
  try {
    await assert.rejects(launchBrowser(bin), /didn't start/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")), { webrtc: { ip_handling_policy: "disable_non_proxied_udp" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a browser that doesn't get the pipe it is told to use (a wrapper that closes it) skips the check with the browser's own reason", async () => {
  // A stand-in browser that says what Chromium says when file descriptors 3 and 4 are closed, and won't start.
  const dir = mkdtempSync(join(tmpdir(), "hewn-fake-browser-"));
  const bin = join(dir, "chrome");
  writeFileSync(bin, `#!/bin/sh\necho "[1218/204125.722449:ERROR:headless/lib/headless_content_main_delegate.cc:250] Remote debugging pipe file descriptors are not open." >&2\nexit 1\n`, { mode: 0o755 });
  // And one whose pipe closes a moment before it says so (as a full Chromium on Linux was seen to).
  const late = join(dir, "chromium");
  writeFileSync(late, `#!/bin/sh\nexec 3>&- 4>&-\nsleep 0.3\necho "[1219/171111.525493:ERROR:chrome/app/chrome_main_delegate.cc:1226] Remote debugging pipe file descriptors are not open." >&2\nexit 13\n`, { mode: 0o755 });
  try {
    const r = await chromiumCheck(bin)({ uiDir: dir, manifest: {}, invoke: async () => ({}) });
    assert.equal(r.skipped, "the browser (chrome) didn't start: Remote debugging pipe file descriptors are not open.");
    assert.deepEqual(r.errors, []);
    assert.equal((await chromiumCheck(late)({ uiDir: dir, manifest: {}, invoke: async () => ({}) })).skipped, "the browser (chromium) didn't start: Remote debugging pipe file descriptors are not open.");
    // A Linux without a session bus says so on every start: never the reason it didn't start.
    const bus = join(dir, "chromium-browser");
    writeFileSync(bus, `#!/bin/sh\necho "[1:1:1223/141212.1:ERROR:dbus/bus.cc:408] Failed to connect to the bus: Could not parse server address: Unknown address type (examples of valid types are \\"tcp\\" and on UNIX \\"unix\\")" >&2\necho "[1:1:1223/141212.2:ERROR:headless/lib/headless_content_main_delegate.cc:250] Remote debugging pipe file descriptors are not open." >&2\nexit 1\n`, { mode: 0o755 });
    assert.equal((await chromiumCheck(bus)({ uiDir: dir, manifest: {}, invoke: async () => ({}) })).skipped, "the browser (chromium-browser) didn't start: Remote debugging pipe file descriptors are not open.");
    // One that never answers is given up on after the start's own time, not a fixed one.
    const mute = join(dir, "chrome-mute");
    writeFileSync(mute, `#!/bin/sh\nexec sleep 30\n`, { mode: 0o755 });
    const began = Date.now();
    await assert.rejects(launchBrowser(mute, { startTimeoutMs: 300 }), /^Error: the browser \(chrome-mute\) didn't start$/);
    assert.ok(Date.now() - began < 10_000, `gave up after ${Date.now() - began} ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the check's own server: what a page under check sends it never ends Hewn", () => {
  const browser = findBrowser();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A tool's page that runs `script`. */
  const pageWith = (script = "") => {
    const uiDir = mkdtempSync(join(tmpdir(), "hewn-ui-"));
    writeFileSync(join(uiDir, "index.html"), `<!doctype html><html><head><script src="app.js"></script></head><body><main class="page">Hello</main></body></html>`);
    writeFileSync(join(uiDir, "app.js"), script);
    return uiDir;
  };
  /** The check's server for a page, on its port, with the session its page is given; `calls` counts the operations it was asked to run. */
  const served = async () => {
    const uiDir = pageWith();
    const seen = { calls: 0 };
    const site = await serveCandidate({ uiDir, manifest: {}, invoke: async () => (seen.calls++, {}) });
    const session = /hewn_session=([^&]+)/.exec(new URL(site.url).hash)![1];
    return { port: Number(new URL(site.url).port), session, seen, close: async () => (await site.close(), rmSync(uiDir, { recursive: true, force: true })) };
  };
  let session = "";
  const post = (headers: string, body = "", as = `Authorization: Hewn ${session}\r\n`) => `POST /apps/candidate/api/invoke HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nConnection: close\r\n${as}${headers}\r\n\r\n${body}`;

  test("an address it can't read is answered 400, a file's name that can't be one 404, and it keeps serving", async () => {
    const s = await served();
    try {
      assert.equal(await ask(s.port, "/apps/candidate/"), "HTTP/1.1 200 OK");
      for (const target of ["//", "http://[", "/apps/candidate/%", "/apps/candidate/%E0%A4%A"]) assert.equal(await ask(s.port, target), "HTTP/1.1 400 Bad Request", target);
      for (const target of ["/apps/candidate/a%00/b", "/apps/candidate/a%00", `/apps/candidate/${"x".repeat(300)}/b`, `/apps/candidate/${"x".repeat(300)}`]) assert.equal(await ask(s.port, target), "HTTP/1.1 404 Not Found", target.slice(0, 40));
      assert.equal(await ask(s.port, "/apps/candidate/"), "HTTP/1.1 200 OK", "the page is still served");
    } finally {
      await s.close();
    }
  });

  test("a call whose body stops halfway, or is more than a call may carry, runs nothing, and it keeps serving", async () => {
    const s = await served();
    session = s.session;
    try {
      assert.equal(await firstLine(s.port, post("Content-Length: 19", `{"operation":"get"}`)), "HTTP/1.1 200 OK");
      assert.equal(s.seen.calls, 1);
      // Its sender is gone halfway through the body.
      await sendAndDrop(s.port, post("Content-Length: 1000", `{"operation":`), 50);
      await sleep(200);
      // More than a call may carry: said by its length, refused before any of it is read; unsaid, when it has come.
      assert.equal(await firstLine(s.port, post(`Content-Length: ${CALL_MAX_BYTES + 1}`)), "HTTP/1.1 413 Payload Too Large");
      const chunk = "x".repeat(1 << 20);
      // (That answer goes out while the rest of the body is still coming in, so its sender may see only the connection end.)
      assert.match(await firstLine(s.port, post("Transfer-Encoding: chunked", `${chunk.length.toString(16)}\r\n${chunk}\r\n`.repeat(CALL_MAX_BYTES / chunk.length + 1))), /^(HTTP\/1\.1 413 Payload Too Large|closed)$/);
      assert.equal(s.seen.calls, 1, "none of them ran an operation");
      assert.equal(await firstLine(s.port, post("Content-Length: 19", `{"operation":"get"}`)), "HTTP/1.1 200 OK", "a call is still answered");
    } finally {
      await s.close();
    }
  });

  test("only the page under check may call it: without the session its page was given, or with another, nothing runs (401)", async () => {
    const s = await served();
    try {
      assert.notEqual(s.session, "visual-check", "a session of its own");
      assert.ok(s.session.length >= 24, "not one to guess");
      const other = await served();
      try {
        assert.notEqual(other.session, s.session, "each check its own");
      } finally {
        await other.close();
      }
      const call = `{"operation":"get"}`;
      for (const as of ["", "Authorization: Hewn visual-check\r\n", `Authorization: Hewn ${s.session}x\r\n`, `Authorization: Bearer ${s.session}\r\n`, "Origin: null\r\n"]) {
        assert.equal(await firstLine(s.port, post(`Content-Length: ${call.length}`, call, as)), "HTTP/1.1 401 Unauthorized", JSON.stringify(as));
      }
      assert.equal(await ask(s.port, "/apps/candidate/api/manifest"), "HTTP/1.1 401 Unauthorized", "nor its manifest");
      assert.equal(s.seen.calls, 0, "nothing ran");
      assert.equal(await firstLine(s.port, post(`Content-Length: ${call.length}`, call, `Authorization: Hewn ${s.session}\r\n`)), "HTTP/1.1 200 OK", "its own page's call runs");
      assert.equal(s.seen.calls, 1);
      assert.equal(await ask(s.port, "/apps/candidate/"), "HTTP/1.1 200 OK", "the page itself is served to the browser as before");
    } finally {
      await s.close();
    }
  });

  test("its browser's proxy port answers nothing and closes a connection once its request has come, not before; one left open doesn't keep the check from ending", async () => {
    const uiDir = pageWith();
    const site = await serveCandidate({ uiDir, manifest: {}, invoke: async () => ({}) });
    const got: string[] = [];
    const opened = async () => {
      const c = connect(site.proxyPort, "127.0.0.1").on("error", (e) => got.push(e.message)).on("data", (d) => got.push(String(d)));
      await once(c, "connect");
      return c;
    };
    const [asks, idle] = [await opened(), await opened()];
    const [asksClosed, idleClosed] = [once(asks, "close"), once(idle, "close")];
    try {
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual([asks.readyState, idle.readyState], ["open", "open"], "not dropped before it has asked");
      asks.write("GET http://example.org/went HTTP/1.1\r\nHost: example.org\r\n\r\n");
      await asksClosed;
      assert.equal(idle.readyState, "open");
    } finally {
      await site.close();
      await idleClosed;
      rmSync(uiDir, { recursive: true, force: true });
    }
    assert.deepEqual(got, [], "no answer, no reset");
  });

  test("the widget sheet's data only to the sheet: without its session, nothing (401)", async () => {
    const uiDir = pageWith();
    const site = await serveCandidate({ uiDir, manifest: {}, widgets: [], invoke: async () => ({}) });
    try {
      const port = Number(new URL(site.url).port);
      const sheet = /hewn_session=([^&]+)/.exec(new URL(site.url).hash)?.[1];
      assert.ok(sheet && sheet.length >= 24, "the sheet is given a session of its own");
      assert.equal(await ask(port, "/api/sheet"), "HTTP/1.1 401 Unauthorized");
      assert.equal(await firstLine(port, `GET /api/sheet HTTP/1.1\r\nHost: x\r\nAuthorization: Hewn ${sheet}\r\nConnection: close\r\n\r\n`), "HTTP/1.1 200 OK");
    } finally {
      await site.close();
      rmSync(uiDir, { recursive: true, force: true });
    }
  });

  test("what its page asks outside its own origin reaches no one else: a listener of another's on port 9 gets nothing", { skip: !browser && "no Chromium-based browser on this machine" }, async (t) => {
    // Port 9 on every address: where an unprivileged account may listen (macOS lets it; Linux needs root for it).
    const nine = createTcpServer((c) => (c.on("error", () => {}), c.once("data", (d) => (seen.push(String(d).split("\r\n")[0]), c.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")))));
    const seen: string[] = [];
    const listening = await new Promise<boolean>((done) => nine.once("error", () => done(false)).listen(9, "0.0.0.0", () => done(true)));
    if (!listening) return t.skip("port 9 can't be listened on here (an unprivileged account can't take it)");
    const uiDir = pageWith(`window.open("http://example.net/opened"); setTimeout(() => (location.href = "http://example.org/went"), 300);`);
    try {
      const r = await chromiumCheck(browser)({ uiDir, manifest: {}, invoke: async () => ({}) });
      assert.equal(r.skipped, undefined);
      assert.deepEqual(seen, [], "nothing reached it");
    } finally {
      nine.close();
      rmSync(uiDir, { recursive: true, force: true });
    }
  });

  test("a real headless browser: a page that asks for what the server can't read is checked to the end", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    // Its own folder, as its policy allows; the last is a navigation, which no policy of the page's covers.
    const uiDir = pageWith(`fetch("%"); fetch("a%00/b"); fetch("x".repeat(300) + "/b"); setTimeout(() => (location.href = location.origin + "//"), 400);`);
    try {
      const r = await chromiumCheck(browser)({ uiDir, manifest: {}, invoke: async () => ({}) });
      assert.equal(r.skipped, undefined);
      assert.ok(r.screenshot && r.screenshotDark, "the check made its pictures");
    } finally {
      rmSync(uiDir, { recursive: true, force: true });
    }
  });
});

describe("the eyes: a candidate checked without promoting it, rendered whole on two screens, its defects measured", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  const screenshot = (buildId: string) => readFileSync(join(t.home.root, "blobs", "screenshots", `${buildId}.png`));

  /** The UI Counter, as a change to version 1 (its name changed, with sample data), in a workspace of its own. */
  const candidateOf = async (platform: Platform, createdBy: string) => {
    const files: Record<string, Uint8Array> = {};
    const dir = join(FIX, "ui-counter");
    for (const f of readdirSync(dir, { recursive: true }) as string[]) if (statSync(join(dir, f)).isFile()) files[f] = readFileSync(join(dir, f));
    files["app.json"] = Buffer.from(JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "app.json"), "utf8")), name: "Tap Counter" }));
    files["sample/calls.json"] = Buffer.from(taps(2));
    const build = { ...platform.registry.getBuild(createdBy)!, id: "eyes-check", kind: "modify" as const, baseVersion: 1, dependsOn: null };
    await platform.workbench.open(build.id, files);
    return build;
  };

  test("validating a candidate without promoting it leaves the tool's version as it was; promoting it later makes it live", async () => {
    const seen: { measure?: boolean; count: unknown }[] = [];
    // Each render's images say which state they were drawn on.
    const fake: VisualCheck = async (req) => {
      const { result } = (await req.invoke({ operation: "get", input: {} })) as { result: { count: number } };
      seen.push({ measure: req.measure, count: result.count });
      const shots = ["desktop-light", "desktop-dark", "mobile-light", "mobile-dark"].map((name) => ({ name, png: Buffer.from(`${name} ${result.count}`) }));
      return { errors: [], screenshot: Buffer.from(`png ${result.count}`), shots, ...(req.measure ? { defects: [`Sticks out on the phone (390 px): count ${result.count}`] } : {}) };
    };
    const platform = platformWith(t.home, () => counter(), { visualCheck: fake, attempts: 1 });
    const created = await platform.settle((await platform.create(USER, { name: "UI Counter", purpose: "x", requirements: "x" })).buildId);
    assert.equal(created.status, "promoted", created.log.join("\n"));
    await platform.invoke(USER, { capabilityId: "ui-counter", operation: "increment", input: {} });
    seen.length = 0;

    const validation = (platform as any).d.validation as Validation;
    const build = await candidateOf(platform, created.buildId);
    const log: string[] = [];
    const candidate = await validation.validate(build, (l) => log.push(l), { measure: true });
    assert.ok(log.some((l) => /empty and with its sample data/.test(l)), log.join("\n"));
    assert.equal(candidate.manifest.name, "Tap Counter");
    assert.deepEqual(candidate.shots?.map((s) => Buffer.from(s.png).toString()), ["desktop-light 2", "desktop-dark 2", "mobile-light 2", "mobile-dark 2"], "the four images, filled with the sample data");
    assert.deepEqual(seen, [{ measure: undefined, count: 0 }, { measure: true, count: 2 }], "measured filled with the sample data, not empty");
    assert.deepEqual(candidate.defects, ["Sticks out on the phone (390 px): count 2"]);
    // Nothing about the tool changed: its version, its name, its data.
    assert.equal(platform.registry.getCapability("ui-counter")?.activeVersion, 1);
    assert.equal(platform.registry.latestVersionNumber("ui-counter"), 1);
    assert.equal(platform.registry.getCapability("ui-counter")?.name, "UI Counter");
    assert.deepEqual((await platform.invoke(USER, { capabilityId: "ui-counter", operation: "get", input: {} })).result, { count: 1 });
    assert.ok(await platform.workbench.file(build.id, "app.json"), "the workspace is still there");
    assert.equal(screenshot(build.id).toString(), "png 2", "the build page shows it");

    // Another check of the build (a later pass) draws over the build page's screenshot; promoting this candidate puts its own back.
    writeFileSync(join(t.home.root, "blobs", "screenshots", `${build.id}.png`), "a later pass");
    assert.deepEqual(await validation.promote(build, candidate, (l) => log.push(l)), { version: 2 });
    assert.equal(screenshot(build.id).toString(), "png 2");
    assert.equal(platform.registry.getCapability("ui-counter")?.activeVersion, 2);
    assert.equal(platform.registry.getCapability("ui-counter")?.name, "Tap Counter");
    assert.deepEqual((await platform.invoke(USER, { capabilityId: "ui-counter", operation: "get", input: {} })).result, { count: 1 }, "its data came along");
    platform.close();
  });

  test("Hewn's checks read a copy of the workspace out of the builder's reach: a link the build left isn't in it", async () => {
    const yours = join(t.home.root, "..", `yours-${process.pid}.txt`);
    writeFileSync(yours, "YOURS");
    const seen: { uiDir: string; files: string[] }[] = [];
    const leaky: CapabilityBuilder = {
      name: "leaky",
      build: async (job) => {
        await counter().build(job);
        symlinkSync(yours, join(job.workspace, "ui", "k.txt"));
      },
    };
    const platform = platformWith(t.home, () => leaky, { visualCheck: async (req) => (seen.push({ uiDir: req.uiDir, files: readdirSync(req.uiDir) }), { errors: [], screenshot: Buffer.from("png") }), attempts: 1 });
    try {
      const b = await platform.settle((await platform.create(USER, { name: "UI Counter", purpose: "x", requirements: "x" })).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
      assert.ok(seen.length && seen.every((s) => s.uiDir.endsWith(`${b.buildId}-validate/ui`)), JSON.stringify(seen));
      assert.ok(seen.every((s) => !s.files.includes("k.txt")), "the link stayed behind");
      assert.ok(!existsSync(join(t.home.builds, `${b.buildId}-validate`)), "the copy goes after");
    } finally {
      platform.close();
      rmSync(yours, { force: true });
    }
  });

  test("a candidate that fails validation says why, and the tool keeps its version", async () => {
    let broken = false;
    const platform = platformWith(t.home, () => counter(), { visualCheck: async () => ({ errors: broken ? ["uncaught: TypeError: x is undefined"] : [], screenshot: Buffer.from("png") }), attempts: 1 });
    const created = await platform.settle((await platform.create(USER, { name: "UI Counter", purpose: "x", requirements: "x" })).buildId);
    assert.equal(created.status, "promoted", created.log.join("\n"));
    broken = true;
    const validation = (platform as any).d.validation as Validation;
    await assert.rejects(validation.validate(await candidateOf(platform, created.buildId), () => {}), /UI didn't render cleanly/);
    assert.equal(platform.registry.latestVersionNumber("ui-counter"), 1);
    platform.close();
  });

  // The visual check on Linux is P2 (#4).
  const browser = process.platform === "darwin" ? findBrowser() : undefined;
  /** The UI Counter's page with `extra` at the end of its <main>, in a folder of its own; its API counts. */
  const counterPage = (extra = "") => {
    const uiDir = mkdtempSync(join(tmpdir(), "hewn-ui-"));
    writeFileSync(join(uiDir, "index.html"), readFileSync(join(FIX, "ui-counter", "ui", "index.html"), "utf8").replace("</main>", `${extra}</main>`));
    let count = 3;
    return { uiDir, manifest: {}, invoke: async (b: { operation: string }) => ({ result: { count: b.operation === "increment" ? ++count : count } }) };
  };
  /** A PNG's size in pixels (its IHDR). */
  const size = (png: Uint8Array) => ({ width: Buffer.from(png).readUInt32BE(16), height: Buffer.from(png).readUInt32BE(20) });

  test("a real headless browser: the render is the whole page at 1280 and 390 px wide, light and dark, a long one in parts a model can read", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const r = await chromiumCheck(browser)(counterPage(`<div style="height: 2400px">tall</div>`));
    assert.deepEqual(r.errors, []);
    const names = ["desktop-light", "desktop-dark", "mobile-light", "mobile-dark"];
    const parts = (name: string) => r.shots!.filter((s) => s.name === name || s.name.startsWith(`${name}-`));
    assert.deepEqual(r.shots?.filter((s) => names.includes(s.name)).map((s) => s.name), names, "each screen and scheme starts with its plain name");
    for (const name of names) {
      // Top to bottom: "desktop-light", then "desktop-light-2" …
      assert.deepEqual(parts(name).map((s) => s.name), parts(name).map((_, i) => (i ? `${name}-${i + 1}` : name)));
      assert.ok(parts(name).length > 1, `${name} comes in parts`);
      for (const s of parts(name)) {
        assert.equal(Buffer.from(s.png).subarray(1, 4).toString(), "PNG", s.name);
        const { width, height } = size(s.png);
        assert.ok(height <= 2000 && width * height <= 1_600_000, `${s.name} is ${width}×${height}: small enough to read as it is`);
      }
    }
    const whole = (name: string) => parts(name).reduce((n, s) => n + size(s.png).height, 0);
    assert.equal(size(parts("desktop-light")[0].png).width, 1280);
    assert.ok(whole("desktop-light") > 2400, `the whole page, not the first screen: ${whole("desktop-light")}`);
    assert.equal(size(parts("mobile-light")[0].png).width, 390 * 2, "the phone, at 2x");
    assert.ok(whole("mobile-light") > 2400 * 2, `${whole("mobile-light")}`);
    assert.deepEqual([whole("desktop-dark"), whole("mobile-dark")], [whole("desktop-light"), whole("mobile-light")]);
    assert.notDeepEqual(parts("desktop-light")[0].png, parts("desktop-dark")[0].png, "light and dark differ");
    // The build page's screenshot is still the first screen.
    assert.deepEqual(size(r.screenshot!), { width: 1280, height: 800 });
    assert.equal(r.defects, undefined, "measured only when asked");
  });

  test("a real headless browser: an error only the phone shows fails the check, and says so", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const r = await chromiumCheck(browser)(counterPage(`<script>if (innerWidth < 500) throw new Error("too narrow")</script>`));
    assert.deepEqual(r.errors, ["on the phone (390 px): uncaught: Error: too narrow"]);
  });

  test("a real headless browser: defects measured on a fixture page (cut off by overflow-x: hidden, an SVG control, confirm(), a button that throws)", { skip: !browser && "no Chromium-based browser on this machine", timeout: 120_000 }, async () => {
    const page = counterPage(
      [
        `<div style="width: 600px; height: 20px">wide</div><style>body { overflow-x: hidden }</style>`,
        `<svg width="40" height="40"><rect id="dot" role="button" aria-label="Dot" width="40" height="40" onclick="document.title = 'dot'"/></svg>`,
        `<button id="stop" onclick="if (confirm('Stop counting?')) document.title = 'stopped'">Stop</button>`,
        `<button id="oops" onclick="null.x">Oops</button>`,
      ].join(""),
    );
    const r = await chromiumCheck(browser)({ ...page, measure: true });
    assert.deepEqual(r.errors, [], "a page that renders cleanly");
    const defects = r.defects ?? [];
    // What sticks out: the outermost element, how far, on the phone only (1280 px holds 600).
    const out = defects.filter((d) => d.startsWith("Sticks out"));
    assert.equal(out.length, 1, defects.join("\n"));
    assert.match(out[0], /^Sticks out on the phone \(390 px\): div \("wide"\): 2\d\dpx past the edge, 600px wide$/);
    // The button that throws is a failed click; the SVG control and the confirm() (dismissed) aren't.
    assert.ok(defects.some((d) => /^Clicking "Oops" broke the page: uncaught: TypeError/.test(d)), defects.join("\n"));
    assert.ok(!defects.some((d) => /"(Dot|Stop|\+1)"/.test(d)), defects.join("\n"));
    assert.deepEqual(r.shots?.filter((s) => !/-\d+$/.test(s.name)).map((s) => s.name), ["desktop-light", "desktop-dark", "mobile-light", "mobile-dark"], "the images too");
  });
});

describe("visual validation: widgets", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());
  const widgetCounter: CapabilityBuilder = { name: "wc", build: async (job) => cpSync(join(FIX, "widget-counter"), job.workspace, { recursive: true }) };
  const build = (platform: Platform) => platform.create(USER, { name: "Widget Counter", purpose: "x", requirements: "x" }).then((b) => platform.settle(b.buildId));

  test("changed widgets are drawn from their test case's view, in every size", async () => {
    let seen: unknown;
    const platform = platformWith(t.home, () => widgetCounter, { attempts: 1, visualCheck: async (req) => ((seen = req.widgets), { errors: [], screenshot: Buffer.from("png") }) });
    const done = await build(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual(seen, [{ name: "count", title: "Count", label: "Count", sizes: ["small", "medium"], view: { template: "stat", value: 1, caption: "taps", buttons: [{ label: "Add one", operation: "increment@1" }] } }]);
    assert.ok(done.log.some((l) => /widgets render in every size/.test(l)));
    assert.equal(done.screenshot, true);
    platform.close();
  });

  test("a fit the check couldn't measure on this machine is said in the build's log, and doesn't fail it", async () => {
    const note = "the widgets' fit, tap sizes and icon corner aren't measured: this machine has none of Arial, Liberation Sans or Arimo (on Linux, install fonts-liberation)";
    const platform = platformWith(t.home, () => widgetCounter, { attempts: 1, visualCheck: async () => ({ errors: [], screenshot: Buffer.from("png"), notes: [note] }) });
    const done = await build(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => l.includes(note)), done.log.join("\n"));
    assert.ok(done.log.some((l) => /widgets render in every size/.test(l)));
    platform.close();
  });

  test("widgets that don't render fail the build, and the build page shows them", async () => {
    const platform = platformWith(t.home, () => widgetCounter, { attempts: 1, visualCheck: async () => ({ errors: ["count (small): the content is cut off"], screenshot: Buffer.from("png") }) });
    const done = await build(platform);
    assert.equal(done.status, "failed");
    assert.match(done.log.join("\n"), /widgets didn't render cleanly/);
    assert.equal(done.screenshot, true);
    platform.close();
  });

  test("with sample data, changed widgets are drawn as they look filled with it", async () => {
    let seen: any;
    const withSample: CapabilityBuilder = {
      name: "wc",
      build: async (job) => {
        cpSync(join(FIX, "widget-counter"), job.workspace, { recursive: true });
        mkdirSync(join(job.workspace, "sample"), { recursive: true });
        writeFileSync(join(job.workspace, "sample", "calls.json"), taps(4));
      },
    };
    const platform = platformWith(t.home, () => withSample, { attempts: 1, visualCheck: async (req) => ((seen = req.widgets), { errors: [], screenshot: Buffer.from("png") }) });
    const done = await build(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(seen[0].view.value, 4, "the sample's four taps, not the test case's one");
    assert.ok(done.log.some((l) => /widgets render in every size \(screenshot attached, with the sample data\)/.test(l)));
    assert.equal(done.screenshot, true, "the build page shows it");
    platform.close();
  });

  test("a tool with a screen whose widgets change gets both: its screen's screenshot, and the widget sheet beside it", async () => {
    const withScreen: CapabilityBuilder = {
      name: "wc",
      build: async (job) => {
        cpSync(join(FIX, "widget-counter"), job.workspace, { recursive: true });
        mkdirSync(join(job.workspace, "ui"), { recursive: true });
        writeFileSync(join(job.workspace, "ui", "index.html"), "<!doctype html><main>Taps</main>");
        editJson(join(job.workspace, "app.json"), (m) => (m.ui = { available: true }));
        mkdirSync(join(job.workspace, "sample"), { recursive: true });
        writeFileSync(join(job.workspace, "sample", "calls.json"), taps(2));
      },
    };
    const drawn: string[] = [];
    const platform = platformWith(t.home, () => withScreen, { attempts: 1, visualCheck: async (req) => (drawn.push(req.widgets ? "sheet" : "ui"), { errors: [], screenshot: Buffer.from(req.widgets ? "sheet" : "ui") }) });
    const done = await build(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(drawn.includes("ui") && drawn.at(-1) === "sheet", drawn.join(", "));
    assert.ok(done.log.some((l) => /widgets render in every size \(widget sheet attached, with the sample data\)/.test(l)), done.log.join("\n"));
    assert.deepEqual([done.screenshot, done.widgetSheet], [true, true]);
    const blob = (name: string) => readFileSync(join(t.home.root, "blobs", "screenshots", name), "utf8");
    assert.deepEqual([blob(`${done.buildId}.png`), blob(`${done.buildId}-widgets.png`)], ["ui", "sheet"], "the screen's screenshot stays the screen's");
    // Purged, the tool takes all of them with it.
    platform.archive(USER, done.capabilityId);
    await platform.purge(USER, done.capabilityId, done.capabilityId);
    assert.deepEqual(readdirSync(join(t.home.root, "blobs", "screenshots")).filter((f) => f.startsWith(done.buildId)), []);
    platform.close();
  });

  const browser = process.platform === "darwin" ? findBrowser() : undefined;
  test("a real headless browser draws the widget sheet", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const platform = platformWith(t.home, () => widgetCounter, { attempts: 1, visualCheck: chromiumCheck(browser) });
    const done = await build(platform);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => /widgets render in every size/.test(l)), done.log.join("\n"));
    assert.equal(readFileSync(join(t.home.root, "blobs", "screenshots", `${done.buildId}.png`)).subarray(1, 4).toString(), "PNG");
    platform.close();
  });

  test("a size whose content is cut off fails; one size that fits is fine", { skip: !browser && "no Chromium-based browser on this machine" }, async () => {
    const long = { template: "text", text: "perspicacious: having a ready insight into and understanding of things. ".repeat(3).trim(), reveal: "x ".repeat(130).trim(), buttons: [{ label: "Got it", operation: "mark@1" }] };
    const check = chromiumCheck(browser);
    const sheet = (sizes: string[]) => check({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: [{ name: "word", title: "Word", sizes: sizes as any, view: long }] });
    const bad = await sheet(["small", "large"]);
    assert.ok(bad.errors.some((e) => /Word, small: the content doesn't fit/.test(e)), bad.errors.join("\n"));
    assert.ok(!bad.errors.some((e) => /Word, large/.test(e)), bad.errors.join("\n"));
    const one = await sheet(["large"]);
    assert.deepEqual(one.errors, []);
    // The picture fits the widget with the sheet's margin, not the screen (#684): a large one is 338 × 354.
    const px = (png: Uint8Array) => ({ width: Buffer.from(png).readUInt32BE(16), height: Buffer.from(png).readUInt32BE(20) });
    const { width, height } = px(one.screenshot!);
    assert.ok(width >= 338 && width < 500 && height >= 354 && height < 520, `${width} × ${height}`);
    assert.deepEqual(px(one.screenshotDark!), { width, height }, "dark the same size");
  });

  // On every machine with a browser: #323 is about Linux, where CI runs with the Liberation fonts.
  const anyBrowser = findBrowser();
  test("the fit is measured at least as wide as SF, the same on every machine, not in the machine's system-ui", { skip: !anyBrowser && "no Chromium-based browser on this machine" }, async () => {
    const check = chromiumCheck(anyBrowser);
    const fits = async (view: unknown, size: "small" | "large" = "small") => {
      const r = await check({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: [{ name: "w", title: "Today", sizes: [size], view: view as any }] });
      assert.equal(r.skipped, undefined);
      assert.equal(r.notes, undefined, "the fit's fonts are here: it's measured");
      assert.deepEqual(r.errors.filter((e) => !/doesn't fit/.test(e)), [], "nothing else went wrong");
      return !r.errors.some((e) => /doesn't fit/.test(e));
    };
    // At Home's boxes (#263: small 158 × 158, large 338 × 354), in fonts as wide as SF on every machine (#324): twelve
    // of these fit a small widget, thirteen don't; seventy fit a large one above its buttons, seventy-one don't.
    const text = (n: number) => ({ template: "text", text: "notion ".repeat(n).trim() });
    assert.equal(await fits(text(12)), true, "12 fit");
    assert.equal(await fits(text(13)), false, "13 don't");
    const progress = { template: "progress", value: 0, max: 4, label: "Done", caption: "0 of 4", buttons: [{ label: "Done: Stretch for ten mi", operation: "check_in@1" }] };
    assert.equal(await fits(progress), true);
    const withButtons = (n: number) => ({ ...text(n), buttons: ["Done", "Done"].map((l) => ({ label: l, operation: "x@1" })) });
    assert.equal(await fits(withButtons(70), "large"), true, "70 fit above the buttons");
    assert.equal(await fits(withButtons(71), "large"), false, "71 don't");
  });

  test("a list shows the rows its box holds and counts the rest; in a chat, where the card grows with its rows, its size says how many; a large widget's buttons wrap to a second row (#263); a box that grows gets its rows back (#378)", { skip: !anyBrowser && "no Chromium-based browser on this machine" }, async () => {
    // The chat's page styles its card as tall as its content (#w .jw { height: auto }): its own CSS, with Home's boxes beside it.
    const chat = /<style>([\s\S]*)<\/style>/.exec(await widgetAppHtml(sourceAsset))![1];
    const html = `<!doctype html><meta charset="utf-8"><style>${chat}</style><style>.box { margin: 8px; } .box.small { width: 158px; height: 158px; } .box.medium { width: 338px; height: 158px; } .box.large { width: 338px; height: 354px; } .grows { transition: width .2s ease, height .2s ease; }</style>
<div id="home"></div><div id="w"></div><div id="buttons"></div><div id="shown" class="box small"></div><div id="kept" class="box small grows"></div>
<script type="module">
import { renderWidget } from "/platform-ui/widgets.js";
const view = { template: "list", items: ["One", "Two", "Three", "Four", "Five"].map((title) => ({ title, detail: "A line under it" })) };
for (const size of ["small", "medium", "large"]) {
  const box = document.getElementById("home").appendChild(Object.assign(document.createElement("div"), { className: "box " + size }));
  renderWidget(box, view, { size, title: "List" });
  renderWidget(document.getElementById("w").appendChild(document.createElement("div")), view, { size, title: "List" });
}
const long = { template: "text", text: "A note.", buttons: [1, 2].map((n) => ({ label: "Mark the whole thing as done today", operation: "done@" + n })) };
for (const size of ["medium", "large"]) renderWidget(document.getElementById("buttons").appendChild(Object.assign(document.createElement("div"), { className: "box " + size })), long, { size, title: "Note", onButton: () => {} });
renderWidget(document.getElementById("shown"), { ...view, reveal: "A long answer. ".repeat(30) }, { size: "small", title: "List" });
// A box that changes size over a moment and keeps the widget it has.
renderWidget(document.getElementById("kept"), view, { size: "small", title: "List" });
</script>`;
    // A widget's preview as Info and the add sheet draw it (widgetPreview, web/app/widgets.js), with the web client's
    // own styles: a size switch sets the box's class, which animates its width and height, and draws the widget anew.
    const [ui, app] = [text((await sourceAsset("platform-ui/ui.css"))!), text((await sourceAsset("web/app.css"))!)];
    const previewHtml = `<!doctype html><meta charset="utf-8"><style>${ui}</style><style>${app}</style>
<div class="widget-preview-stage"><div id="preview" class="widget-preview w-small"><div class="widget-slot"></div></div></div>
<script type="module">
import { renderWidget } from "/platform-ui/widgets.js";
const view = { template: "list", items: ["One", "Two", "Three", "Four", "Five"].map((title) => ({ title, detail: "A line under it" })) };
window.draw = (size) => {
  const preview = document.getElementById("preview");
  preview.className = "widget-preview w-" + size;
  renderWidget(preview.firstElementChild, view, { size, title: "List" });
};
draw("small");
</script>`;
    const server = createServer(async (req, res) => {
      const own = req.url === "/" ? html : req.url === "/preview" ? previewHtml : undefined;
      const asset = own ? undefined : await sourceAsset(req.url!.slice(1));
      if (!own && !asset) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": own ? "text/html" : "text/javascript" }).end(asset ? text(asset) : own);
    }).listen(0, "127.0.0.1");
    const b = await launchBrowser(anyBrowser!);
    try {
      const page = await b.page({ name: "lists", width: 800, height: 1400, mobile: false, scale: 1 });
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, 500);
      const shown = (within: string) => page.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${within} .jw`)})].map((w) => w.querySelectorAll(".jw-item").length + " " + (w.querySelector(".jw-more")?.textContent ?? "all"))`);
      assert.deepEqual(page.errors, []);
      // Home's boxes, small, medium, large: a small and a medium one are as tall, and hold two of these two-line rows above the count.
      assert.deepEqual(await shown("#home"), ["2 +3 more", "2 +3 more", "5 all"]);
      // A chat: two rows, three, all five, as before the boxes.
      assert.deepEqual(await shown("#w"), ["2 +3 more", "3 +2 more", "5 all"]);
      // Two buttons too long for one row of a 338 px card: a medium one keeps them on a row and cuts their labels, a
      // large one puts the second under the first, each label whole.
      const rows = await page.eval<[rows: number, cut: boolean][]>(`[...document.querySelectorAll("#buttons .jw")].map((w) => { const all = [...w.querySelectorAll(".jw-buttons .jw-button")]; return [new Set(all.map((b) => b.offsetTop)).size, all.some((b) => b.scrollWidth > b.clientWidth)]; })`);
      assert.deepEqual(rows, [[1, true], [2, false]]);
      // "Show" swaps a list for its hidden text: the fit leaves that text alone, however long, and counts no "+N more"
      // under it.
      await page.eval(`document.querySelector("#shown .jw-show").click()`);
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual(await page.eval(`[!!document.querySelector("#shown .jw-reveal"), document.querySelector("#shown .jw-more")?.textContent ?? null]`), [true, null]);
      // A box that grows over a moment (hewn #378): the list is first fitted while the box is still small; grown, it
      // has every row. Small again, two rows and the count, as before.
      const grow = async (size: string) => {
        await page.eval(`document.getElementById("kept").className = "box grows ${size}"`);
        await new Promise((r) => setTimeout(r, 700));
        return shown("#kept");
      };
      assert.deepEqual(await shown("#kept"), ["2 +3 more"]);
      assert.deepEqual(await grow("large"), ["5 all"]);
      assert.deepEqual(await grow("small"), ["2 +3 more"]);
      // The same in a widget's preview, where the switch draws the widget anew: small to large shows all five rows,
      // back to small two and the count, medium (as tall as small) the same, large all five again.
      const preview = await b.page({ name: "preview", width: 800, height: 600, mobile: false, scale: 1 });
      await preview.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/preview`, 700);
      assert.deepEqual(preview.errors, []);
      const at = async (size?: string) => {
        if (size) await preview.eval(`draw(${JSON.stringify(size)})`), await new Promise((r) => setTimeout(r, 700));
        return preview.eval<string>(`(() => { const w = document.querySelector("#preview .jw"); return w.querySelectorAll(".jw-item").length + " " + (w.querySelector(".jw-more")?.textContent ?? "all") + " in " + w.offsetWidth + "×" + w.offsetHeight; })()`);
      };
      assert.equal(await at(), "2 +3 more in 158×158");
      assert.equal(await at("large"), "5 all in 338×354");
      assert.equal(await at("small"), "2 +3 more in 158×158");
      assert.equal(await at("medium"), "2 +3 more in 338×158");
      assert.equal(await at("large"), "5 all in 338×354");
    } finally {
      await b.close();
      server.close();
    }
  });
});

describe("a start's look for leftover profile folders (#420)", () => {
  /** A profile folder nothing was added to for five minutes, in `dir`. */
  const old = (dir: string, name: string) => {
    const before = new Date(Date.now() - 5 * 60_000);
    mkdirSync(join(dir, name));
    utimesSync(join(dir, name), before, before);
  };
  const left = (dir: string) => readdirSync(dir).sort();

  test("the only old folder is one this process has open: the processes aren't listed, and it stays", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-leftover-"));
    try {
      old(dir, "hewn-browser-mine00");
      let listed = 0;
      removeLeftoverProfiles(dir, new Set(["hewn-browser-mine00"]), () => (listed++, [[1, "init"]]));
      assert.equal(listed, 0, "no listing");
      assert.deepEqual(left(dir), ["hewn-browser-mine00"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a folder whose browser is gone is still removed, one whose browser runs stays, and with no list nothing is removed", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-leftover-"));
    try {
      for (const name of ["hewn-browser-mine00", "hewn-browser-gone00", "hewn-browser-runs00"]) old(dir, name);
      const open = new Set(["hewn-browser-mine00"]);
      removeLeftoverProfiles(dir, open, () => []);
      assert.deepEqual(left(dir), ["hewn-browser-gone00", "hewn-browser-mine00", "hewn-browser-runs00"], "processes that can't be listed: nothing is removed");
      removeLeftoverProfiles(dir, open, () => [[1, "init"], [2, `chrome --user-data-dir=${join(dir, "hewn-browser-runs00")}`]]);
      assert.deepEqual(left(dir), ["hewn-browser-mine00", "hewn-browser-runs00"], "only the folder whose browser is gone");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a real start: its own folder is left out while its browser is open, and is let go by its close()", { skip: !findBrowser() && "no Chromium-based browser on this machine", timeout: 60_000 }, async () => {
    // The browser's folder is in the system's temp folder (no Hewn home here); a folder of the same name, old, in a
    // folder of the test's own stands for it, so other old folders in the temp folder play no part. Other test files
    // start browsers there at the same time: this one's folder is read from the command line of the browser that
    // has this start's own flag, a switch Chromium doesn't know and leaves alone.
    const marker = `--hewn-test-start=${process.pid}-${Date.now()}`;
    const dir = mkdtempSync(join(tmpdir(), "hewn-leftover-"));
    const b = await launchBrowser(findBrowser()!, { flags: [marker] });
    let closed = false;
    try {
      const command = processes().find(([, line]) => line.includes(marker))?.[1] ?? "";
      const mine = /--user-data-dir=\S*?(hewn-browser-[^\s/]+)/.exec(command)?.[1] ?? "";
      assert.ok(mine, "the start made its profile folder");
      old(dir, mine);
      let listed = 0;
      const list = (): [number, string][] => (listed++, [[1, "init"]]);
      removeLeftoverProfiles(dir, undefined, list);
      assert.equal(listed, 0, "no listing while its browser is open");
      assert.deepEqual(left(dir), [mine]);
      await b.close();
      closed = true;
      removeLeftoverProfiles(dir, undefined, list);
      assert.equal(listed, 1, "after close() the folder counts again");
      assert.deepEqual(left(dir), [], "and, its browser gone, it is removed");
    } finally {
      if (!closed) await b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the check's browser takes what Hewn asks over its pipe only, and keeps no download", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  /** The TCP ports process `pid` listens on: on Linux from /proc, elsewhere (macOS) from lsof, for that one process. */
  const listening = (pid: number): string[] => {
    if (existsSync("/proc/self/stat")) {
      const inodes = new Set<string>();
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        try {
          const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
          if (m) inodes.add(m[1]);
        } catch {
          // closed meanwhile
        }
      }
      return ["tcp", "tcp6"].flatMap((f) =>
        readFileSync(`/proc/${pid}/net/${f}`, "utf8")
          .split("\n")
          .slice(1)
          .map((l) => l.trim().split(/\s+/))
          .filter((c) => c[3] === "0A" && inodes.has(c[9]))
          .map((c) => c[1]),
      );
    }
    const r = spawnSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
    return (r.stdout ?? "").split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
  };
  /** A wrapper that writes its process id and arguments to `said`, then becomes the browser. */
  const saying = (dir: string) => {
    const said = join(dir, "said");
    const wrapper = join(dir, "browser");
    writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' "$$" "$@" > "${said}"\nexec "${browser}" "$@"\n`, { mode: 0o755 });
    return { wrapper, said: () => readFileSync(said, "utf8").trim().split("\n") };
  };

  test("it listens on no port and leaves no port's file: a page is drawn and read all the same", { skip, timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-pipe-"));
    const { wrapper, said } = saying(dir);
    const b = await launchBrowser(wrapper);
    try {
      const [pid, ...args] = said();
      assert.deepEqual(args.filter((a) => a.startsWith("--remote-debugging-port")), [], "no DevTools port asked for");
      const profile = args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length);
      const p = await b.page(PHONE);
      await p.goto(`data:text/html,<p id="x">drawn</p>`, 100);
      assert.equal(await p.eval(`document.getElementById("x").textContent`), "drawn");
      assert.ok((await p.shot()).length > 0, "a picture");
      await p.close();
      assert.deepEqual(listening(Number(pid)), [], "the browser listens on no port");
      assert.equal(existsSync(join(profile, "DevToolsActivePort")), false, "nor says where one is");
    } finally {
      await b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a download its page starts is refused: nothing lands in the home of the account it runs as, nor in its profile", { skip, timeout: 60_000 }, async () => {
    // The check runs in a process of its own, with a home of the test's (a full browser downloads into the home's
    // Downloads; the headless shell has no folder for them and keeps nothing either way).
    const dir = mkdtempSync(join(tmpdir(), "hewn-download-"));
    const home = join(dir, "home");
    const temp = join(dir, "tmp");
    mkdirSync(join(home, "Downloads"), { recursive: true });
    mkdirSync(temp);
    const { wrapper, said } = saying(dir);
    const CHECK = `import { launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
const b = await launchBrowser(process.argv[1]);
const p = await b.page(PHONE);
await p.goto("data:text/html,<a id=d download=hewn-download-probe.txt href=data:text/plain,probe>x</a><script>d.click()</script>", 3000);
const profile = (await import("node:fs")).readFileSync(process.argv[2], "utf8").trim().split("\\n").find((a) => a.startsWith("--user-data-dir=")).slice(16);
console.log(JSON.stringify((await import("node:fs")).readdirSync(profile, { recursive: true }).filter((f) => String(f).includes("hewn-download-probe"))));
await b.close();`;
    try {
      const run = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", CHECK, wrapper, join(dir, "said")], {
        cwd: join(import.meta.dirname, ".."),
        env: { ...process.env, HOME: home, TMPDIR: temp, XDG_DOWNLOAD_DIR: join(home, "Downloads") },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let out = "";
      run.stdout!.on("data", (d) => (out += d));
      assert.deepEqual(await once(run, "exit"), [0, null]);
      assert.ok(said().length > 1, "the browser started");
      assert.deepEqual(JSON.parse(out), [], "nothing in its profile");
      assert.deepEqual((readdirSync(home, { recursive: true }) as string[]).filter((f) => f.includes("hewn-download-probe")), [], "nothing in its home");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the browser ends with the process that started it (#388)", () => {
  // On every machine with a browser: the system closes the browser's pipe on macOS and on Linux alike.
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /**
   * What a process of its own runs: it starts the browser, as a check does. With "close" it says "closing", closes the
   * browser and ends by itself. Otherwise it says "started" and never closes it. Either way it ends after a minute at the latest,
   * so that a test run that is itself killed leaves nothing for long. With "another", it runs as if it were another
   * user.
   */
  const STARTER = `import { launchBrowser } from "@hewntools/cli/visual.ts";
const [, browser, how, user] = process.argv;
const limit = setTimeout(() => process.exit(1), 60_000);
if (how === "close") limit.unref();
const uid = process.getuid();
if (user === "another") process.getuid = () => uid + 1;
const b = await launchBrowser(browser);
if (how === "close") (console.log("closing"), await b.close());
else console.log("started");`;
  /**
   * Start that process with `dir` as its temp folder: a process with no Hewn home (these tests, the bench) has the
   * browser's profile there. It leads a process group of its own, which is stopped after each test: a failing run
   * leaves no browser. `timeout` is spawn's own.
   */
  const groups: number[] = [];
  afterEach(() => {
    for (const group of groups.splice(0)) signalGroup(group, "SIGKILL", true);
  });
  const start = (dir: string, opts: { close?: boolean; timeout?: number; user?: "another"; path?: string; browser?: string } = {}) => {
    const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", STARTER, opts.browser ?? browser!, opts.close ? "close" : "hold", opts.user ?? "this"], {
      cwd: join(import.meta.dirname, ".."),
      env: { ...process.env, TMPDIR: dir, ...(opts.path ? { PATH: opts.path } : {}) },
      stdio: ["ignore", "pipe", "inherit"],
      detached: true,
      ...(opts.timeout ? { timeout: opts.timeout } : {}),
    });
    groups.push(proc.pid!);
    const exit = once(proc, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
    const started = Promise.race([once(proc.stdout!, "data").then(() => true), exit.then(() => false)]);
    // How it ended, or that it hasn't after half a minute: a test never waits for good on a process that hangs.
    const ended = Promise.race([exit, new Promise<"still running">((r) => setTimeout(r, 30_000, "still running").unref())]);
    return { proc, exit, started, ended };
  };
  const scratch = () => mkdtempSync(join(tmpdir(), "hewn-starter-"));
  /**
   * The profile folders in `dir`. A start's close() removes its own, trying for three seconds while something still
   * writes to it (#402); one it couldn't remove by then stays for the next start. So a test of something else names
   * the folders it means.
   */
  const profiles = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("hewn-browser-")).sort();
  /** A profile folder from before, in `dir`: nothing was added to it for five minutes. */
  const settled = (dir: string, name: string) => {
    const before = new Date(Date.now() - 5 * 60_000);
    mkdirSync(join(dir, name), { recursive: true });
    utimesSync(join(dir, name), before, before);
  };
  /** How many running processes have `name` in their command line: a browser and its helpers have their profile folder's. */
  const running = (name: string) => processes().filter(([, command]) => command.includes(name)).length;
  /** Whether no process has `name` in its command line any more, a few seconds on (a full browser takes five to quit). */
  const gone = async (name: string) => {
    for (const until = Date.now() + 20_000; running(name) && Date.now() < until; ) await sleep(200);
    return running(name) === 0;
  };

  test("a SIGKILL to the process: no browser is left a few seconds later, and the next start removes the profile folder it left", { skip, timeout: 120_000 }, async () => {
    const dir = scratch();
    const first = start(dir);
    try {
      assert.equal(await first.started, true, "the browser started");
      const [profile] = profiles(dir);
      assert.ok(running(profile) > 0, "the browser runs");
      first.proc.kill("SIGKILL");
      await first.exit;
      assert.equal(await gone(profile), true, "no browser is left");
      assert.deepEqual(profiles(dir), [profile], "its profile folder stays: nothing was there to remove it");
      settled(dir, profile);
      assert.deepEqual(await start(dir, { close: true }).ended, [0, null], "the next start, and its close()");
      assert.equal(profiles(dir).includes(profile), false, "the next start removed it");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the same when a timeout ends the process (spawn's `timeout`, a SIGTERM: no close() runs)", { skip, timeout: 180_000 }, async () => {
    // The timeout must end a browser that is up: on a machine too busy to start one in 5 s, a longer one is tried.
    for (let timeout = 5_000; ; timeout *= 2) {
      const dir = scratch();
      const starter = start(dir, { timeout });
      try {
        const started = await starter.started;
        const [, signal] = await starter.exit;
        if (!started && timeout < 40_000) continue;
        assert.equal(started, true, "the browser started before the timeout");
        assert.equal(signal, "SIGTERM");
        const [profile] = profiles(dir);
        assert.equal(await gone(profile), true, "no browser is left");
        return;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("a start removes only a profile folder whose browser is gone: not one a browser still runs on, one made a moment ago, or another user's", { skip, timeout: 120_000 }, async () => {
    const dir = scratch();
    const [left, inUse, fresh] = ["hewn-browser-left00", "hewn-browser-inuse0", "hewn-browser-fresh0"];
    /** Which of the three are still there. */
    const kept = () => profiles(dir).filter((name) => [left, inUse, fresh].includes(name));
    // A stand-in for a browser that still runs on its profile folder: a process with the folder in its command line.
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", "--", `--user-data-dir=${join(dir, inUse)}`], { stdio: "ignore" });
    try {
      settled(dir, left);
      settled(dir, inUse);
      mkdirSync(join(dir, fresh));
      assert.deepEqual(await start(dir, { close: true, user: "another" }).ended, [0, null]);
      assert.deepEqual(kept(), [fresh, inUse, left], "another user's start removes none of them");
      // Where the processes are read from `ps` (macOS): a `ps` that prints a line and fails gives no list, and with no
      // list nothing is removed. Linux reads /proc, which is always there.
      if (!existsSync("/proc/self/stat")) {
        const bin = join(dir, "bin");
        mkdirSync(bin);
        writeFileSync(join(bin, "ps"), "#!/bin/sh\necho '    1 /sbin/launchd'\nexit 1\n", { mode: 0o755 });
        assert.deepEqual(await start(dir, { close: true, path: bin }).ended, [0, null]);
        assert.deepEqual(kept(), [fresh, inUse, left], "a start that can't list the processes removes none of them");
      }
      assert.deepEqual(await start(dir, { close: true }).ended, [0, null]);
      assert.deepEqual(kept(), [fresh, inUse]);
    } finally {
      other.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a wrapper that starts the browser as its own child, not with exec: close() still ends the browser, and the process ends by itself", { skip, timeout: 60_000 }, async () => {
    const dir = scratch();
    const wrapper = join(dir, "browser");
    writeFileSync(wrapper, `#!/bin/sh\n"${browser}" "$@"\n`, { mode: 0o755 });
    const starter = start(dir, { close: true, browser: wrapper });
    try {
      assert.deepEqual(await starter.ended, [0, null]);
      assert.equal(await gone(dir), true, "no browser is left");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * Whether a folder without write permission can't be emptied here: not as root, nor on a file system that ignores
   * modes. Where it can, the tests that hold a folder by its mode would pass without what they test.
   */
  const modesHold = (() => {
    const probe = mkdtempSync(join(tmpdir(), "hewn-mode-"));
    try {
      mkdirSync(join(probe, "held"));
      writeFileSync(join(probe, "held", "x"), "");
      chmodSync(join(probe, "held"), 0o555);
      try {
        rmSync(join(probe, "held"), { recursive: true });
        return false;
      } catch {
        return true;
      }
    } finally {
      if (existsSync(join(probe, "held"))) chmodSync(join(probe, "held"), 0o755);
      rmSync(probe, { recursive: true, force: true });
    }
  })();
  const held = !modesHold && "a folder without write permission can still be emptied here (root, or a file system that ignores modes)";

  test("close() removes the profile folder also when it can't be removed for a moment after the browser is gone (#402)", { skip: skip || held, timeout: 60_000 }, async () => {
    const dir = scratch();
    // Like a helper process of the browser that ends a moment after it: a folder in the profile that can't be emptied
    // (no write permission on it) until a second after the browser is gone. Every try in that second fails, on every
    // system; a try after it succeeds.
    const wrapper = join(dir, "browser");
    writeFileSync(
      wrapper,
      `#!/bin/sh
set -e
for a in "$@"; do case "$a" in --user-data-dir=*) profile="\${a#--user-data-dir=}" ;; esac; done
mkdir -p "$profile/held" && : > "$profile/held/x" && chmod 555 "$profile/held"
: > "${join(dir, "holding")}"
( while kill -0 $$ 2>/dev/null; do sleep 0.05; done; sleep 1; chmod 755 "$profile/held" ) </dev/null >/dev/null 2>&1 3>&- 4>&- &
exec "${browser}" "$@"
`,
      { mode: 0o755 },
    );
    const starter = start(dir, { close: true, browser: wrapper });
    try {
      assert.deepEqual(await starter.ended, [0, null]);
      assert.ok(existsSync(join(dir, "holding")), "the wrapper held the folder");
      assert.deepEqual(profiles(dir), [], "close() removed the folder");
      assert.equal(await gone(dir), true, "no browser is left");
    } finally {
      // A failure above can leave the folder held: it is let go, so the failure is what's said.
      for (const name of profiles(dir)) if (existsSync(join(dir, name, "held"))) chmodSync(join(dir, name, "held"), 0o755);
      signalGroup(starter.proc.pid!, "SIGKILL", true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("close() waits for the browser's helpers before it removes the profile folder: one that writes to it after the browser is gone leaves nothing (#402)", { skip, timeout: 60_000 }, async () => {
    const dir = scratch();
    // Like a helper process of the browser, which ends a moment after it and may write to the profile until then: a
    // process with the folder in its command line (a fork of the wrapper keeps the wrapper's) that writes to it half a
    // second after the browser is gone, then ends. Removed at once, the folder would be made again.
    const wrapper = join(dir, "browser");
    writeFileSync(
      wrapper,
      `#!/bin/sh
for a in "$@"; do case "$a" in --user-data-dir=*) profile="\${a#--user-data-dir=}" ;; esac; done
( while kill -0 $$ 2>/dev/null; do sleep 0.05; done; sleep 0.5; mkdir -p "$profile/late" && : > "$profile/late/x"; : > "${join(dir, "wrote")}" ) </dev/null >/dev/null 2>&1 3>&- 4>&- &
exec "${browser}" "$@"
`,
      { mode: 0o755 },
    );
    const starter = start(dir, { close: true, browser: wrapper });
    try {
      assert.deepEqual(await starter.ended, [0, null]);
      // The helper's write, however late it comes after close().
      for (const until = Date.now() + 10_000; !existsSync(join(dir, "wrote")) && Date.now() < until; ) await sleep(50);
      assert.ok(existsSync(join(dir, "wrote")), "the helper wrote to the profile");
      assert.deepEqual(profiles(dir), [], "close() removed the folder after the helper's write");
      assert.equal(await gone(dir), true, "no browser is left");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("close() gives up on a folder it can't remove: it returns in a bounded time and leaves the folder to the next start (#402)", { skip: skip || held, timeout: 60_000 }, async () => {
    const dir = scratch();
    // A folder in the profile that can't be emptied (no write permission on it): every try fails, as with something
    // that never stops writing.
    const wrapper = join(dir, "browser");
    writeFileSync(
      wrapper,
      `#!/bin/sh
for a in "$@"; do case "$a" in --user-data-dir=*) profile="\${a#--user-data-dir=}" ;; esac; done
mkdir -p "$profile/kept" && : > "$profile/kept/x" && chmod 555 "$profile/kept"
exec "${browser}" "$@"
`,
      { mode: 0o755 },
    );
    const starter = start(dir, { close: true, browser: wrapper });
    try {
      // From "closing" on, close() alone: at most 3 s for the browser to go and 3.15 s of tries, with room for a slow machine.
      // ("closing" is its first line; a starter that ends before it says nothing, and the test fails here, not later.)
      assert.equal(await starter.started, true, "it got as far as close()");
      const closing = Date.now();
      assert.deepEqual(await starter.ended, [0, null]);
      const took = Date.now() - closing;
      assert.ok(took < 3000 + 3150 + 4000, `close() returned after ${took} ms`);
      assert.equal(profiles(dir).length, 1, "the folder is left for the next start");
      assert.equal(await gone(dir), true, "no browser is left");
    } finally {
      for (const name of profiles(dir)) if (existsSync(join(dir, name, "kept"))) chmodSync(join(dir, name, "kept"), 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a normal close() works as before: the browser is gone, its profile folder too, and the process ends by itself", { skip, timeout: 60_000 }, async () => {
    const dir = scratch();
    const starter = start(dir, { close: true });
    try {
      assert.deepEqual(await starter.ended, [0, null]);
      assert.deepEqual(profiles(dir), []);
      assert.equal(await gone(dir), true, "no browser is left");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("a test run under a HOME with no login keychain starts no browser from /Applications: macOS would put a Keychain dialog on the screen", () => {
  // What a test run with HOME moved to an empty folder finds: no Playwright cache, no login keychain.
  const home = mkdtempSync(join(tmpdir(), "hewn-nokeychain-"));
  const saved = process.env.HEWN_BROWSER;
  delete process.env.HEWN_BROWSER;
  // As node's test runner sets it in the processes it starts; this file may also run alone (node test/visual.test.ts).
  const context = process.env.NODE_TEST_CONTEXT;
  process.env.NODE_TEST_CONTEXT ??= "child-v8";
  try {
    assert.equal(findBrowser(home, "darwin"), undefined, "no full browser (Microsoft Edge raised the dialog at each launch)");
    // With a login keychain under that HOME, an app from /Applications is found as before, where the machine has one.
    mkdirSync(join(home, "Library", "Keychains"), { recursive: true });
    writeFileSync(join(home, "Library", "Keychains", "login.keychain-db"), "");
    const apps = ["Chromium.app/Contents/MacOS/Chromium", "Google Chrome.app/Contents/MacOS/Google Chrome", "Brave Browser.app/Contents/MacOS/Brave Browser", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"].map((a) => `/Applications/${a}`);
    assert.equal(findBrowser(home, "darwin"), apps.find((a) => existsSync(a)));
  } finally {
    if (saved !== undefined) process.env.HEWN_BROWSER = saved;
    if (context === undefined) delete process.env.NODE_TEST_CONTEXT;
    rmSync(home, { recursive: true, force: true });
  }
});
