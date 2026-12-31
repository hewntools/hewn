// SPDX-License-Identifier: AGPL-3.0-or-later
// The public listener's rate limits: a page load asks for some sixty of the web client's own files, each again on
// every load, and behind a tunnel or a proxy every visitor has the same address. Those files count apart from the
// page's own requests, under a limit that fits many loads (follow-up to #840).
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gatePublic, loggedPath, RateLimiter, RULES } from "@hewntools/host-workerd/surface/public.ts";

const WEB = join(import.meta.dirname, "../packages/host-workerd/web");
const at = (path: string, method = "GET") => new Request(`http://127.0.0.1:7718${path}`, { method, headers: { "x-forwarded-for": "192.0.2.10" } });
const passes = (limiter: RateLimiter, path: string, method = "GET") => gatePublic(at(path, method), limiter, () => {}) instanceof Request;

test("the web client's files don't use up the requests a page makes, and a hundred page loads a minute fit", () => {
  const files = [
    ...readdirSync(join(WEB, "app")).filter((f) => f.endsWith(".js")).map((f) => `/app/${f}`),
    ...["/boot.js", "/app.js", "/kit.js", "/passkey.js", "/app.css", "/hewn-mark.svg", "/manifest.webmanifest", "/icons/hewn-192.png", "/logos/claude.svg"],
    ...["/_platform/ui.css", "/_platform/parts.css", "/_platform/ascii.js"],
  ];
  assert.ok(files.length > 50, `${files.length} files`);
  const limiter = new RateLimiter();
  // A hundred loads of the page, every file each time: none refused.
  for (let load = 0; load < 100; load++) {
    assert.ok(passes(limiter, "/"), `the page, load ${load + 1}`);
    for (const f of files) assert.ok(passes(limiter, f), `${f}, load ${load + 1}`);
  }
  // The requests of the page still have all but the hundred page loads of their own limit.
  for (let i = 0; i < RULES.web.perClient - 100; i++) assert.ok(passes(limiter, "/api/home"), `request ${i + 1}`);
  assert.equal(passes(limiter, "/api/home"), false);
  // And the files go on.
  assert.ok(passes(limiter, "/app/home.js"));
});

test("only a read of a web client file counts as one: a write, the page, the API and the other paths keep their limits", () => {
  const limiter = new RateLimiter({ ...RULES, web: { perClient: 2, total: 100, windowMs: 60_000 } });
  for (const path of ["/", "/api/home"]) assert.ok(passes(limiter, path));
  const others = [
    ["/app.js", "POST"],
    ["/app.js", "OPTIONS"],
    // Names no file of the web client has: a made-up one is a request like any other.
    ["/made-up.js", "GET"],
    ["/app/made-up.js", "GET"],
    ["/_platform/made-up.css", "GET"],
    ["/index.html", "GET"],
    // Paths that only look like one, as the gate reads them.
    ["/app/../api/home", "GET"],
    ["/app/%2e%2e/api/home", "GET"],
    ["//app.js", "GET"],
    ["/app.js/", "GET"],
    ["/app/home.js/x", "GET"],
    ["/api/app.js", "GET"],
    ["/apps/x/app.js", "GET"],
    ["/tools/x/app.js", "GET"],
  ];
  for (const [path, method] of others) assert.equal(passes(limiter, path, method), false, `${method} ${path}`);
  assert.ok(passes(limiter, "/app/home.js", "HEAD"));
});

test("the public log hides a page's key: under /apps/<id>/, the old /tools/<id>/ (until 0.6.0) and a Try it's /try/", () => {
  assert.equal(loggedPath("/apps/habits/~s3cretK3y_-/api/invoke"), "/apps/habits/~…/api/invoke");
  assert.equal(loggedPath("/tools/habits/~s3cretK3y_-/app.js"), "/tools/habits/~…/app.js");
  assert.equal(loggedPath("/try/b-abc123/~s3cretK3y_-/"), "/try/b-abc123/~…/");
  assert.equal(loggedPath("/apps/habits/~s3cretK3y_-"), "/apps/habits/~…");
});
