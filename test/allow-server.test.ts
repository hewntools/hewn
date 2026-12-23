// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Allow (#497), kept by Hewn itself: Get started's screen has Hewn record its ask through its own UI session,
// only Get started as shipped may, and only the owner's web session reads the record back (for the frame's load it has
// open) and confirms it, once. What's set is what was recorded.
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { GET_STARTED, USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { installGetStarted } from "@hewntools/host-workerd/surface/get-started.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const shelf = readShelf(resolve(import.meta.dirname, "../seeds"));

describe("Hewn's Allow, recorded and set by Hewn", () => {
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
  const web = { "x-hewn-ui": "1" };
  /** The web client opens a tool's screen: its way in, and the frame's load it says. Then the frame's session. */
  const open = async (id = GET_STARTED) => {
    const o = await http(`/api/capabilities/${id}/open`, { method: "POST", body: {}, headers: web });
    assert.equal(o.status, 200, o.body);
    const auth = await http(new URL(o.json.url).pathname + new URL(o.json.url).search, { cookie: false });
    const session = /#hewn_session=([^&"]+)/.exec(auth.body)?.[1];
    assert.ok(session, auth.body);
    return { session, load: o.json.load as string };
  };
  /** The screen's ask, as session.js sends it with its session (its opaque origin). */
  const ask = (session: string, change: unknown, id = GET_STARTED) =>
    http(`/tools/${id}/~${t.platform.uiKey(id)}/api/allow`, { method: "POST", cookie: false, body: { change }, headers: { authorization: `Hewn ${session}`, "x-hewn-ui": "1", origin: "null" } });
  const read = (askId: string, load: string) => http(`/api/allow/${askId}?load=${load}`, { headers: web });
  const confirm = (askId: string, load: string, agents: string[] = [], o: { cookie?: boolean; headers?: Record<string, string>; settings?: string[] } = {}) =>
    http(`/api/allow/${askId}/confirm`, { method: "POST", body: { load, agents, settings: o.settings ?? ["codeReading", "secondLook"] }, headers: { ...web, ...o.headers }, cookie: o.cookie });
  const settings = async () => (await http("/api/settings", { headers: web })).json;
  const agent = async (id: string) => (await http("/api/agents", { headers: web })).json.find((a: any) => a.id === id);
  const reset = async () => {
    await http("/api/settings", { method: "PUT", body: { codeReading: "always", buildPasses: ["critique", "craft"] }, headers: web });
    await http("/api/agents/codex", { method: "PUT", body: { approvalMode: "wait" }, headers: web });
  };

  before(async () => {
    t = setup();
    await installGetStarted(t.platform, { shelf: { tools: async () => shelf, image: async () => undefined } });
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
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

  test("Get started as shipped: its ask is recorded, read back for its load, and Allow sets exactly it, once", async () => {
    await reset();
    const { session, load } = await open();
    const change = { area: "agents", set: { approvalMode: "live", codeReading: "asked", secondLook: "off" } };
    const asked = await ask(session, change);
    assert.equal(asked.status, 200, asked.body);
    const id = asked.json.ask as string;
    // Nothing set by the ask.
    assert.equal((await settings()).codeReading ?? "always", "always");
    assert.equal((await settings()).agentApprovalMode, undefined);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
    const r = await read(id, load);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json, { capabilityId: GET_STARTED, change });
    const done = await confirm(id, load, ["codex"], { settings: ["codeReading", "secondLook", "agentApprovalMode"] });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(done.json.agents, [{ id: "codex", ok: true }]);
    assert.equal((await settings()).codeReading, "asked");
    assert.deepEqual((await settings()).buildPasses, []);
    assert.equal((await agent("codex")).approvalMode, "live");
    // The agents that connect later start from the same style (#506).
    assert.equal((await settings()).agentApprovalMode, "live");
    // Used: replayed, it's not there.
    await reset();
    assert.equal((await confirm(id, load, ["codex"])).status, 404, "a replayed ask");
    assert.equal((await read(id, load)).status, 404);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
  });

  test("an agent the confirm didn't list is left as it is, and the recorded value is set, whatever the page sends", async () => {
    await reset();
    const { session, load } = await open();
    const id = (await ask(session, { area: "agents", set: { codeReading: "asked" } })).json.ask;
    // The page can't add a change: no approvalMode was asked, so no agent is touched.
    const done = await http(`/api/allow/${id}/confirm`, { method: "POST", body: { load, agents: ["codex"], settings: ["codeReading", "approvalMode"], set: { approvalMode: "live" } }, headers: web });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(done.json.agents, []);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
    assert.equal((await settings()).codeReading, "asked");
  });

  test("Allow sets only the settings its confirm listed: a recorded one it didn't show is left as it is now", async () => {
    await reset();
    const { session, load } = await open();
    const id = (await ask(session, { area: "agents", set: { codeReading: "asked", secondLook: "off" } })).json.ask;
    // The confirm showed the second look only (reading code was already so when it opened, then changed since).
    const done = await confirm(id, load, [], { settings: ["secondLook", "approvalMode", 7 as unknown as string] });
    assert.equal(done.status, 200, done.body);
    assert.equal((await settings()).codeReading ?? "always", "always");
    assert.deepEqual((await settings()).buildPasses, []);
    // A style's approval sets where later agents start only when the confirm listed that row.
    await reset();
    await http("/api/settings", { method: "PUT", body: { agentApprovalMode: "wait" }, headers: web });
    const l = await open();
    const style = (await ask(l.session, { area: "agents", set: { approvalMode: "live" } })).json.ask;
    assert.equal((await confirm(style, l.load, [], { settings: [] })).status, 200);
    assert.equal((await settings()).agentApprovalMode, "wait");
    // Nothing listed: nothing set (the ask is used up all the same).
    await reset();
    const b = await open();
    const none = (await ask(b.session, { area: "agents", set: { codeReading: "asked" } })).json.ask;
    assert.deepEqual((await confirm(none, b.load, [], { settings: [] })).json, { settings: null, agents: [] });
    assert.equal((await settings()).codeReading ?? "always", "always");
    assert.equal((await confirm(none, b.load)).status, 404);
  });

  test("another tool's screen can't ask", async () => {
    const { session } = await open("ui-counter");
    const r = await ask(session, { area: "agents", set: { approvalMode: "live" } }, "ui-counter");
    // 400, as for any call a screen may not make (spec/tools.md).
    assert.equal(r.status, 400, r.body);
    assert.equal(r.json.error, "forbidden");
  });

  test("an ask Hewn doesn't know is refused, and nothing is recorded", async () => {
    const { session } = await open();
    for (const change of [null, { area: "agents", set: {} }, { area: "agents", set: { approvalMode: "yolo" } }, { area: "agents", set: { sandbox: "off" } }, { area: "models", set: { approvalMode: "live" } }, { area: "agents", set: { approvalMode: "live" }, extra: 1 }])
      assert.equal((await ask(session, change)).status, 400, JSON.stringify(change));
  });

  test("an ask is read back only for the frame's load that made it: another load, or none, finds nothing", async () => {
    await reset();
    const a = await open();
    const b = await open();
    const id = (await ask(a.session, { area: "agents", set: { approvalMode: "live" } })).json.ask;
    assert.equal((await read(id, b.load)).status, 404, "another frame's load");
    assert.equal((await read(id, "")).status, 404, "no load");
    assert.equal((await confirm(id, b.load, ["codex"])).status, 404);
    // Tried with the wrong load, it's used up too.
    assert.equal((await confirm(id, a.load, ["codex"])).status, 404);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
  });

  test("a renewed session keeps its frame's load; a renewal the page didn't name a load for can't ask", async () => {
    const { load } = await open();
    const renew = async (body: unknown) => (await http(`/api/capabilities/${GET_STARTED}/renew`, { method: "POST", body, headers: { ...web, "x-hewn-refresh": "1" } })).json.ticket as string;
    const exchange = async (ticket: string) =>
      (await http(`/tools/${GET_STARTED}/~${t.platform.uiKey(GET_STARTED)}/api/session`, { method: "POST", cookie: false, body: { ticket }, headers: { "x-hewn-ui": "1", origin: "null" } })).json.session as string;
    const kept = await exchange(await renew({ load }));
    const asked = await ask(kept, { area: "agents", set: { codeReading: "asked" } });
    assert.equal(asked.status, 200, asked.body);
    assert.equal((await read(asked.json.ask, load)).status, 200);
    const unbound = await exchange(await renew({}));
    assert.equal((await ask(unbound, { area: "agents", set: { codeReading: "asked" } })).status, 400);
  });

  test("only the owner's web session confirms: a screen's session token gets nothing", async () => {
    await reset();
    const { session, load } = await open();
    const id = (await ask(session, { area: "agents", set: { approvalMode: "live" } })).json.ask;
    const byScreen = await confirm(id, load, ["codex"], { cookie: false, headers: { authorization: `Hewn ${session}`, origin: "null" } });
    assert.ok(byScreen.status === 401 || byScreen.status === 403, `${byScreen.status} ${byScreen.body}`);
    // Not from the owner's page either without its header (a form or a link from elsewhere).
    const noHeader = await http(`/api/allow/${id}/confirm`, { method: "POST", body: { load, agents: ["codex"] } });
    assert.equal(noHeader.status, 403);
    // The screen's own API has no such way: under its key, only its own calls.
    const own = await http(`/tools/${GET_STARTED}/~${t.platform.uiKey(GET_STARTED)}/api/allow/${id}/confirm`, { method: "POST", cookie: false, body: { load }, headers: { authorization: `Hewn ${session}`, "x-hewn-ui": "1", origin: "null" } });
    assert.equal(own.status, 404);
    // And Hewn's settings and agents aren't reached with a screen's session either.
    for (const [path, body] of [["/api/settings", { codeReading: "asked" }], ["/api/agents/codex", { approvalMode: "live" }]] as const)
      assert.ok([401, 403].includes((await http(path, { method: "PUT", cookie: false, body, headers: { authorization: `Hewn ${session}`, "x-hewn-ui": "1" } })).status), path);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
    // Still there for the owner.
    assert.equal((await confirm(id, load, ["codex"])).status, 200);
    assert.equal((await agent("codex")).approvalMode, "live");
  });

  test("Get started changed by the owner can't ask, and an ask it made as shipped can't be allowed once it's changed", async () => {
    await reset();
    const { session, load } = await open();
    const id = (await ask(session, { area: "agents", set: { approvalMode: "live" } })).json.ask;
    const b = await t.platform.settle((await t.platform.setSample(USER, GET_STARTED, JSON.stringify([{ operation: "save_progress", input: { screen: "start" } }]))).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), null);
    assert.equal((await read(id, load)).status, 404, "asked as shipped, read once changed");
    assert.equal((await confirm(id, load, ["codex"])).status, 404);
    assert.equal((await agent("codex")).approvalMode ?? "wait", "wait");
    const changed = await open();
    assert.equal((await ask(changed.session, { area: "agents", set: { approvalMode: "live" } })).status, 400, "a changed copy's ask");
  });
});
