// SPDX-License-Identifier: AGPL-3.0-or-later
// A site a live tool tried and Hewn blocked shows on its Info page, counted, with Allow (a version that declares it)
// and Ignore. A bare * or a pattern is never allowed.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { editJson, FIXTURES } from "./helpers.ts";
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

type Blocked = { host: string; today: number; lastAt: string; allowable: boolean };

describe("a site a live tool tried and Hewn blocked", () => {
  let h: TestHost;
  let api: Awaited<ReturnType<typeof owner>>;
  const probe = async (what: string, extra = {}) => (await h.sv.admin("invoke", { capabilityId: "probe", operation: "probe", input: { what, ...extra } })).result;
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
    const v0 = (await h.sv.admin("status", {})).capabilities.find((c: { id: string }) => c.id === "probe").version;

    // Allow: a new version that declares the site, its ask approved.
    const allowed = await api("/capabilities/probe/sites/allow", { host: "example.com" });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    // The build, answered at once: waited for as the web client waits.
    let built: { status: string; resultVersion?: number } = allowed.json;
    for (let i = 0; i < 100 && built.status !== "promoted" && built.status !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      built = (await api(`/builds/${allowed.json.buildId}`)).json;
    }
    assert.equal(built.status, "promoted");
    assert.equal(built.resultVersion, v0 + 1);
    const now = await info("probe");
    assert.deepEqual(now.blockedSites, [], "allowed: no longer listed as blocked");
    assert.deepEqual(
      now.authorization.items.filter((i) => i.grant === "host:example.com").map((i) => ({ kind: i.kind, approved: i.approved })),
      [{ kind: "host", approved: true }],
      "a declared host like any other",
    );
    // Its next call passes the gate (what the site answers, or that this machine is offline, is the site's business).
    assert.notDeepEqual(await probe("undeclared"), { ok: true, value: "denied" }, "reached past the gate");
    assert.equal((await h.sv.admin("status", {})).capabilities.find((c: { id: string }) => c.id === "probe").ready, true);
    // Revoke on it stops the tool, as for any declared host (its version asks for it); approving it again brings it back.
    assert.equal((await api("/capabilities/probe/grants/revoke", { grant: "host:example.com" })).status, 200);
    assert.equal((await h.sv.admin("status", {})).capabilities.find((c: { id: string }) => c.id === "probe").ready, false);
    assert.equal((await api("/capabilities/probe/grants/approve", { grant: "host:example.com" })).status, 200);
    assert.equal((await h.sv.admin("status", {})).capabilities.find((c: { id: string }) => c.id === "probe").ready, true);

    // Going back to the version before undoes it: blocked again, and listed again once it tries.
    await h.sv.admin("call", { method: "rollback", args: ["probe", v0] });
    assert.deepEqual(await probe("undeclared"), { ok: true, value: "denied" });
    assert.equal((await info("probe")).blockedSites[0]?.host, "example.com");
  });

  test("a call that tries the same site again and again counts once", async () => {
    const before = (await info("probe")).blockedSites.find((b) => b.host === "example.com")?.today ?? 0;
    assert.deepEqual(await probe("undeclared-again"), { ok: true, value: "denied" });
    assert.equal((await info("probe")).blockedSites.find((b) => b.host === "example.com")?.today, before + 1, "four refusals, one call: one");
  });

  test("a site it can reach now isn't listed; an address can't be allowed, only ignored", async () => {
    // site-connection reaches the host its SITE_URL names: one it tried before the setting named it drops off.
    assert.equal((await site("https://example.net/")).status, 403);
    assert.ok((await info("site-connection")).blockedSites.some((b) => b.host === "example.net"));
    await h.sv.admin("call", { method: "setConfig", args: ["site-connection", "SITE_URL", "https://example.net"] });
    assert.ok(!(await info("site-connection")).blockedSites.some((b) => b.host === "example.net"), "reachable now: not blocked");
    await h.sv.admin("call", { method: "setConfig", args: ["site-connection", "SITE_URL", "https://example.com"] });
    // Each save named another site, so the Allow was taken off (its row waits in Allowed to, not here): allowed again.
    await h.sv.admin("approve", { capabilityId: "site-connection" });
    // The probe's fetch to Hewn's own admin port is to an address: listed, with no Allow.
    assert.deepEqual(await probe("admin", { port: h.port }), { ok: true, value: 403 });
    const row = (await info("probe")).blockedSites.find((b) => b.host === "127.0.0.1");
    assert.equal(row?.allowable, false);
    assert.equal((await api("/capabilities/probe/sites/allow", { host: "127.0.0.1" })).status, 400);
    assert.equal((await info("probe")).blockedSites.find((b) => b.host === "example.com")?.allowable, true);
  });

  test("never counted on a tool that didn't try it: two tools from the same files, both with calls running, each count only their own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-twin-"));
    cpSync(join(FIXTURES, "probe"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "probe-twin", name: "Probe Twin" }));
    const twin = await h.sv.admin("install", { name: "Probe Twin", purpose: "Twin", dir, wait: true });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(twin.status, "promoted", twin.log?.join("\n"));
    await h.sv.admin("approve", { capabilityId: "probe-twin" });
    const before = (await info("probe")).blockedSites.find((b) => b.host === "example.com")?.today ?? 0;
    // The twin's call is running (and listed first) when the probe's fetch is refused. Their isolates' keys differ: the
    // code's hash covers its manifest, and so its id.
    const waiting = h.sv.admin("invoke", { capabilityId: "probe-twin", operation: "probe", input: { what: "wait", port: 1500 } });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await probe("undeclared"), { ok: true, value: "denied" });
    await waiting;
    assert.deepEqual((await info("probe-twin")).blockedSites, [], "never on the twin");
    assert.equal((await info("probe")).blockedSites.find((b) => b.host === "example.com")?.today, before + 1, "on the tool that tried it");
  });

  test("a build's refusals go to its own report, never to Info", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-blocked-"));
    try {
      cpSync(join(FIXTURES, "probe"), dir, { recursive: true });
      editJson(join(dir, "app.json"), (m) => Object.assign(m, { id: "probe-tested", name: "Probe Tested" }));
      editJson(join(dir, "tests/cases.json"), (c) => c.push({ name: "tries a site", operation: "probe", input: { what: "undeclared" } }));
      const b = await h.sv.admin("install", { name: "Probe Tested", purpose: "Tested", dir, wait: true });
      assert.equal(b.status, "promoted", b.log?.join("\n"));
      assert.match(b.log.join("\n"), /tried to reach example\.com, a host it doesn't declare/);
      assert.deepEqual((await info("probe-tested")).blockedSites, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Ignore puts the row away, and it stays away when the tool tries again; other tools' rows are their own", async () => {
    const listed = async (id: string) => (await info(id)).blockedSites.some((b) => b.host === "example.org");
    assert.equal((await site("https://example.org/")).status, 403);
    assert.ok(await listed("site-connection"));
    assert.ok(!(await listed("probe")), "only the tool that tried it");
    assert.equal((await api("/capabilities/site-connection/sites/ignore", { host: "example.org" })).status, 200);
    assert.ok(!(await listed("site-connection")));
    assert.equal((await site("https://example.org/")).status, 403, "still blocked");
    assert.ok(!(await listed("site-connection")), "and still put away");
  });
});

describe("a Hewn whose network mode refuses a fetch (HEWN_NETWORK=get)", () => {
  let h: TestHost;
  let api: Awaited<ReturnType<typeof owner>>;
  before(async () => {
    h = await startTestHost({ network: "get" });
    api = await owner(h);
    const built = await h.sv.admin("install", { name: "Probe", purpose: "Probe", dir: join(FIXTURES, "probe"), wait: true });
    assert.equal(built.status, "promoted", built.log?.join("\n"));
    await h.sv.admin("approve", { capabilityId: "probe" });
  });
  after(() => h?.stop());

  test("a refusal by the network mode isn't a blocked site, whatever the host; a GET to a host it may not reach is", async () => {
    const probe = async (what: string) => (await h.sv.admin("invoke", { capabilityId: "probe", operation: "probe", input: { what } })).result;
    // A POST to its declared host: refused here, as this Hewn sends only GET and HEAD.
    assert.deepEqual(await probe("post"), { ok: true, value: "denied" });
    await probe("undeclared");
    const hosts = ((await api("/capabilities/probe")).json as { blockedSites: Blocked[] }).blockedSites.map((b) => b.host);
    assert.deepEqual(hosts, ["example.com"]);
  });
});
