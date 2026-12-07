// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's screen's session lasts minutes from its ticket and never slides. An open page in the web client gets a new
// one when it runs out: the web client asks for a ticket with the owner's session (as the page's own refresh), and the
// page exchanges it at api/session. The session token alone gets nothing new.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import type { AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { UI_SESSION_MS } from "@hewntools/core/platform/sessions.ts";
import { sha256 } from "@hewntools/core/sha256.ts";
import { editJson, FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

describe("a screen's session", () => {
  test("lasts 5 minutes from its ticket, and its use doesn't stretch it", async (ctx) => {
    const t = setup();
    try {
      await installFrom(t.platform, join(FIXTURES, "ui-counter"));
      assert.equal(UI_SESSION_MS, 5 * 60_000);
      ctx.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      const session = t.platform.redeemUiTicket(t.platform.createUiTicket("ui-counter"), "ui-counter")!;
      assert.ok(t.platform.uiAgent(session, "ui-counter"));
      ctx.mock.timers.tick(UI_SESSION_MS - 1000);
      assert.ok(t.platform.uiAgent(session, "ui-counter"), "used a second before its end");
      ctx.mock.timers.tick(2000);
      assert.equal(t.platform.uiAgent(session, "ui-counter"), undefined, "over, used or not");
      assert.equal(t.platform.uiAgent(session, "running-log"), undefined);
    } finally {
      t.cleanup();
    }
  });
});

describe("an open page whose session ran out gets a new one from the web client", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let port: number;
  let cookie = "";
  const http = (path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown; cookie?: boolean } = {}) =>
    new Promise<{ status: number; body: string; json: any }>((res, rej) => {
      const r = request(
        { host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: `hewn.localhost:${port}`, ...(cookie && o.cookie !== false ? { cookie } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers } },
        (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => {
            let json: unknown;
            try {
              json = JSON.parse(body);
            } catch {}
            res({ status: m.statusCode!, body, json });
          });
        },
      );
      r.on("error", rej);
      r.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
    });
  /** The screen's base, as session.js sees it. */
  const base = (id = "ui-counter") => `/tools/${id}/~${t.platform.uiKey(id)}/`;
  /** What the web client asks for when it opens the tool: a ticket for /auth. */
  const ticket = async (id = "ui-counter") => {
    const r = await http(`/api/capabilities/${id}/open`, { method: "POST", body: {}, headers: { "x-hewn-ui": "1" } });
    assert.equal(r.status, 200, r.body);
    return new URL(r.json.url, "http://x").searchParams.get("ticket")!;
  };
  /** What it asks for when the open page's session ran out, as the page's own: a renewal for api/session. */
  const renewal = async (id = "ui-counter") => {
    const r = await http(`/api/capabilities/${id}/renew`, { method: "POST", headers: { "x-hewn-ui": "1", "x-hewn-refresh": "1" } });
    assert.equal(r.status, 200, r.body);
    return r.json.ticket as string;
  };
  /** The page's call, with its session, as session.js sends it (the frame's opaque origin: Origin null). */
  const call = (session: string, operation = "get", id = "ui-counter") =>
    http(`${base(id)}api/invoke`, { method: "POST", cookie: false, body: { operation, input: {} }, headers: { authorization: `Hewn ${session}`, "x-hewn-ui": "1", origin: "null" } });
  /** session.js's exchange of a renewal for a session. */
  const exchange = (body: unknown, headers: Record<string, string> = { "x-hewn-ui": "1", origin: "null" }) => http(`${base()}api/session`, { method: "POST", cookie: false, body, headers });
  const expire = () => (t.platform.registry as unknown as { db: { prepare(q: string): { run(...a: unknown[]): unknown } } }).db.prepare("UPDATE ui_sessions SET expires_at = ? WHERE kind = 'session'").run(Date.now() - 1);

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    // A counter whose `wait` takes a moment: a call that's still running when its session runs out.
    const dir = mkdtempSync(join(tmpdir(), "hewn-slow-counter-"));
    cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
    editJson(join(dir, "capability.json"), (m) => {
      m.id = "slow-counter";
      m.name = "Slow Counter";
      m.operations.push({ ...structuredClone(m.operations[1]), name: "wait", description: "The count, after a moment" });
    });
    writeFileSync(join(dir, "src", "index.ts"), `import type { DatabaseSync } from "node:sqlite";
const count = (db: DatabaseSync) => (db.prepare("SELECT n FROM counter WHERE id = 1").get() as { n: number }).n;
export const operations = {
  "increment@1": (_: unknown, { db }: { db: DatabaseSync }) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),
  "get@1": (_: unknown, { db }: { db: DatabaseSync }) => ({ count: count(db) }),
  "wait@1": async (_: unknown, { db }: { db: DatabaseSync }) => (await new Promise((r) => setTimeout(r, 400)), { count: count(db) }),
};
`);
    editJson(join(dir, "tests", "cases.json"), (c) => c.push({ name: "wait", operation: "wait", input: {}, expect: { count: 1 } }));
    await installFrom(t.platform, dir, "Slow Counter");
    rmSync(dir, { recursive: true, force: true });
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    cookie = await new Promise<string>((res, rej) =>
      request({ host: "127.0.0.1", port, path: `/auth?ticket=${t.platform.createWebTicket(USER)}`, headers: { host: `hewn.localhost:${port}` } }, (m) => (m.resume(), res(String(m.headers["set-cookie"]).split(";")[0]))).on("error", rej).end(),
    );
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("opened, it calls; run out, 401; the web client's ticket gets it a new session and the call goes through", async () => {
    const auth = await http(`/tools/ui-counter/auth?ticket=${await ticket()}`, { cookie: false });
    const first = /#hewn_session=([^&"]+)/.exec(auth.body)?.[1];
    assert.ok(first, auth.body);
    assert.equal((await call(first)).status, 200);
    expire();
    const lapsed = await call(first);
    assert.equal(lapsed.status, 401);
    const renewed = await exchange({ ticket: await renewal() });
    assert.equal(renewed.status, 200, renewed.body);
    assert.notEqual(renewed.json.session, first);
    assert.equal((await call(renewed.json.session)).status, 200);
    assert.equal((await call(first)).status, 401, "the old one stays over");
  });

  test("the session alone gets nothing new: no renewal, its own token, a used or another tool's renewal, a ticket, another origin", async () => {
    const auth = await http(`/tools/ui-counter/auth?ticket=${await ticket()}`, { cookie: false });
    const session = /#hewn_session=([^&"]+)/.exec(auth.body)![1];
    assert.equal((await exchange({})).status, 401);
    assert.equal((await exchange({ ticket: session })).status, 401, "its own token isn't a renewal");
    const once = await renewal();
    assert.equal((await exchange({ ticket: once })).status, 200);
    assert.equal((await exchange({ ticket: once })).status, 401, "a renewal works once");
    t.platform.registry.insertUiToken(sha256("another-tools-renewal"), "running-log", "renew", Date.now() + 60_000);
    assert.equal((await exchange({ ticket: "another-tools-renewal" })).status, 401, "another tool's renewal");
    assert.equal((await exchange({ ticket: await ticket() })).status, 401, "a ticket for /auth isn't a renewal");
    assert.equal((await exchange({ ticket: await renewal() }, { origin: "null" })).status, 403, "without X-Hewn-UI");
    assert.equal((await exchange({ ticket: await renewal() }, { "x-hewn-ui": "1", origin: "https://elsewhere.example" })).status, 403, "from another site");
    assert.equal((await http(`${base()}api/session`, { cookie: false, headers: { "x-hewn-ui": "1" } })).status, 405);
    // A ticket or a renewal needs the owner's session.
    assert.equal((await http("/api/capabilities/ui-counter/open", { method: "POST", body: {}, cookie: false, headers: { "x-hewn-ui": "1" } })).status, 401);
    assert.equal((await http("/api/capabilities/ui-counter/renew", { method: "POST", cookie: false, headers: { "x-hewn-ui": "1" } })).status, 401);
  });

  test("a renewal opens nothing without the UI key: /auth refuses it (a page the frame was sent to can ask for one)", async () => {
    const r = await renewal();
    const auth = await http(`/tools/ui-counter/auth?ticket=${r}`, { cookie: false });
    assert.equal(auth.status, 401, auth.body);
    assert.doesNotMatch(auth.body, /hewn_session|~/);
    assert.equal((await http(`/tools/ui-counter/api/session`, { method: "POST", cookie: false, body: { ticket: r }, headers: { "x-hewn-ui": "1", origin: "null" } })).status, 404, "without the key there's no API");
    assert.equal((await exchange({ ticket: r })).status, 200, "under the key, once");
  });

  test("the web client's renewal is the page's own: Hewn's idle clock doesn't move for it", async () => {
    await http("/api/capabilities", { headers: { "x-hewn-ui": "1" } });
    const at = t.platform.idleActivity().lastRequestAt;
    assert.ok(at);
    await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 5; i++) await renewal();
    assert.equal(t.platform.idleActivity().lastRequestAt, at);
  });
  test("x-hewn-refresh only leaves the idle clock alone: a renewal still needs the owner's session", async () => {
    const r = await http("/api/capabilities/ui-counter/renew", { method: "POST", cookie: false, headers: { "x-hewn-ui": "1", "x-hewn-refresh": "1" } });
    assert.equal(r.status, 401);
  });

  test("a call that started before its session ran out finishes; the next one needs a new session (the screen's API has no streams)", async () => {
    const auth = await http(`/tools/slow-counter/auth?ticket=${await ticket("slow-counter")}`, { cookie: false });
    const session = /#hewn_session=([^&"]+)/.exec(auth.body)![1];
    const running = call(session, "wait", "slow-counter");
    await new Promise((r) => setTimeout(r, 100));
    expire();
    const done = await running;
    assert.equal(done.status, 200, done.body);
    assert.equal((await call(session, "get", "slow-counter")).status, 401);
  });

  test("hewn open <id>: the sign-in link lands on the tool's page, its screen or, without one, its operations; an id it doesn't know, on Home", async () => {
    const land = async (app: string) => /url=([^"]*)"/.exec((await http(`/auth?ticket=${t.platform.createWebTicket(USER)}&app=${encodeURIComponent(app)}`, { cookie: false })).body)?.[1];
    assert.equal(await land("ui-counter"), "/#/app/ui-counter");
    assert.equal(await land("running-log"), "/#/run/running-log");
    assert.equal(await land("nope"), "/");
    assert.equal(await land("../#/agents"), "/");
  });
});
