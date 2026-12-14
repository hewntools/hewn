// SPDX-License-Identifier: AGPL-3.0-or-later
// A site a live tool tried and Hewn blocked shows on its Info page, counted, with Allow (a grant beyond what it was
// built for, revoked like the others) and Ignore. A bare * or a pattern is never allowed.
import assert from "node:assert/strict";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { FIXTURES } from "./helpers.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

/** The web client's /api, signed in as the owner. */
async function owner(h: TestHost) {
  const send = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port: h.port, path, method: body === undefined ? "GET" : "POST", headers: { host: `hewn.localhost:${h.port}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } }, (m) => {
        let out = "";
        m.on("data", (d) => (out += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body: out }));
      });
      r.on("error", rej);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const { ticket } = await h.sv.admin("web-ticket", {});
  const cookie = String([(await send(`/auth?ticket=${ticket}`)).headers["set-cookie"]].flat()[0]).split(";")[0];
  return async (path: string, body?: unknown) => {
    const r = await send(`/api${path}`, { cookie, "x-hewn-ui": "1" }, body);
    return { status: r.status, json: JSON.parse(r.body) };
  };
}

type Blocked = { host: string; today: number; lastAt: string };

describe("a site a live tool tried and Hewn blocked", () => {
  let h: TestHost;
  let api: Awaited<ReturnType<typeof owner>>;
  const probe = async (what: string) => (await h.sv.admin("invoke", { capabilityId: "probe", operation: "probe", input: { what } })).result;
  const site = async (url: string) => (await h.sv.admin("invoke", { capabilityId: "site-connection", operation: "site", input: { fetch: url } })).result;
  const info = async (id: string) => (await api(`/capabilities/${id}`)).json as { blockedSites: Blocked[]; authorization: { items: { grant: string; kind: string; approved: boolean }[] } };
  before(async () => {
    h = await startTestHost();
    api = await owner(h);
    for (const [name, dir] of [["Probe", "probe"], ["Site Connection", "site-connection"]]) {
      const built = await h.sv.admin("install", { name, purpose: name, dir: join(FIXTURES, dir), wait: true });
      assert.equal(built.status, "promoted", built.log?.join("\n"));
    }
    await h.sv.admin("approve", { capabilityId: "probe" });
    const call = (method: string, ...args: unknown[]) => h.sv.admin("call", { method, args });
    await call("setConfig", "site-connection", "SITE_URL", "https://example.com");
    await call("setSecret", "site-connection", "API_KEY", "k");
    await h.sv.admin("approve", { capabilityId: "site-connection" });
  });
  after(() => h?.stop());

  test("shows on Info with its count; Allow lets the next call through, as a grant revoked like the others", async () => {
    assert.deepEqual((await info("probe")).blockedSites, [], "nothing tried yet");
    assert.deepEqual(await probe("undeclared"), { ok: true, value: "denied" });
    assert.deepEqual(await probe("undeclared"), { ok: true, value: "denied" });
    const [row, ...rest] = (await info("probe")).blockedSites;
    assert.equal(row.host, "example.com");
    assert.equal(row.today, 2, "counted for today");
    assert.ok(Date.now() - Date.parse(row.lastAt) < 60_000);
    assert.deepEqual(rest, []);

    // Never a bare *, a pattern, or anything that isn't a site's name.
    for (const host of ["*", "*.example.com", "example.com/path", "", "exa mple.com"]) {
      const r = await api("/capabilities/probe/sites/allow", { host });
      assert.equal(r.status, 400, host);
    }
    assert.ok(!(await info("probe")).authorization.items.some((i) => i.kind === "site"), "nothing was allowed");

    assert.equal((await api("/capabilities/probe/sites/allow", { host: "example.com" })).status, 200);
    const now = await info("probe");
    assert.deepEqual(now.blockedSites, [], "allowed: no longer listed as blocked");
    assert.deepEqual(
      now.authorization.items.filter((i) => i.kind === "site"),
      [{ grant: "site:example.com", kind: "site", approved: true, label: "connect to example.com", host: "example.com" }],
    );
    // Its next call passes the gate (what the site answers, or that this machine is offline, is the site's business).
    assert.notDeepEqual(await probe("undeclared"), { ok: true, value: "denied" }, "reached past the gate");
    assert.equal((await h.sv.admin("status", {})).capabilities.find((c: { id: string }) => c.id === "probe").ready, true, "still ready: nothing it asks for changed");

    // Revoked like the others: blocked again.
    assert.equal((await api("/capabilities/probe/grants/revoke", { grant: "site:example.com" })).status, 200);
    assert.deepEqual(await probe("undeclared"), { ok: true, value: "denied" });
    assert.equal((await info("probe")).blockedSites[0]?.host, "example.com");
  });

  test("Ignore puts the row away, and it stays away when the tool tries again; other tools' rows are their own", async () => {
    assert.equal((await site("https://example.org/")).status, 403);
    assert.deepEqual((await info("site-connection")).blockedSites.map((b) => b.host), ["example.org"]);
    assert.ok(!(await info("probe")).blockedSites.some((b) => b.host === "example.org"), "only the tool that tried it");
    assert.equal((await api("/capabilities/site-connection/sites/ignore", { host: "example.org" })).status, 200);
    assert.deepEqual((await info("site-connection")).blockedSites, []);
    assert.equal((await site("https://example.org/")).status, 403, "still blocked");
    assert.deepEqual((await info("site-connection")).blockedSites, [], "and still put away");
  });
});
