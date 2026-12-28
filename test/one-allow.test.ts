// SPDX-License-Identifier: AGPL-3.0-or-later
// One Allow: the owner's Allow on a held build gives exactly the grants its card named and takes the values it goes live
// with (its settings and keys), in one step. Without one of them nothing goes live; a grant it doesn't name stays as it was.
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Agent, USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { ApprovalMode } from "@hewntools/core/agents.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { editJson, FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const code = (c: string, message?: RegExp) => (e: unknown) => e instanceof PlatformError && e.code === c && (!message || message.test(e.message));
/** What a change asks for in its manifest: hosts, keys, settings (settings need ABI 2.1). */
const asking = (add: { hosts?: string[]; secrets?: string[]; config?: { name: string; suggested?: string }[]; dropHosts?: boolean }) => (ws: string) =>
  editJson(join(ws, "capability.json"), (m) => {
    m.requires ??= {};
    if (add.dropHosts) delete m.requires.hosts;
    if (add.hosts) m.requires.hosts = [...(m.requires.hosts ?? []), ...add.hosts];
    if (add.secrets) m.requires.secrets = [...(m.requires.secrets ?? []), ...add.secrets.map((name) => ({ name, description: `The ${name}` }))];
    // Settings need ABI 2.1, a suggested value 2.6.
    if (add.config) (m.config = [...(m.config ?? []), ...add.config.map((c) => ({ name: c.name, description: `The ${c.name}`, ...(c.suggested ? { suggested: c.suggested } : {}) }))]), (m.abi = add.config.some((c) => c.suggested) ? "2.6" : m.abi === "2.0" ? "2.1" : m.abi);
  });
const reword = (ws: string) => editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} (reworded)`));

describe("one Allow", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());
  const mode = (m: ApprovalMode) => t.platform.updateAgent(USER, "claude-code", { approvalMode: m });
  const modify = async (agent: Agent, edit: (ws: string) => void, capabilityId = "running-log") => {
    t.queue(edit);
    return t.platform.settle((await t.platform.modify(agent, { capabilityId, request: "change" })).buildId);
  };
  const active = (id = "running-log") => t.platform.registry.getCapability(id)?.activeVersion ?? null;
  const ready = (id = "running-log") => t.platform.readiness(id);

  test("Auto Mode, a host and a setting: the card names both; Allow without the setting changes nothing; with it, live and ready in one step", async () => {
    mode("live");
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"], config: [{ name: "CITY", suggested: "Umeå" }] }));
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.grants, ["host:api.example.com"]);
    assert.deepEqual(held.review!.allow?.settings, [{ name: "CITY", description: "The CITY", suggested: "Umeå" }]);
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId), code("invalid_request", /fill in CITY to allow it/));
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "   " } }), code("invalid_request", /CITY/));
    assert.equal(t.platform.getBuild(USER, held.buildId).status, "review", "still waiting");
    assert.equal(active(), 1);
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: " Umeå " } });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.some((l) => l === "allowed with it: host:api.example.com"), done.log.join("\n"));
    assert.ok(done.log.some((l) => l === "set with it: CITY"));
    assert.equal(ready().ready, true, JSON.stringify(ready()));
    assert.equal(t.platform.registry.config("running-log").CITY, "Umeå");
    assert.ok(t.platform.registry.grants("running-log").has("host:api.example.com"));
  });

  test("Checking required, a change that adds a host: Allow gives it too, nothing else to do", async () => {
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal(held.status, "review");
    assert.deepEqual(held.review!.allow, { grants: ["host:api.example.com"], settings: [], keys: [] });
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.equal(ready().ready, true);
  });

  test("a secret with a name of its own: the card is given it (secretLabels), and the others are named without it", async () => {
    t.queue((ws) => {
      cpSync(join(FIXTURES, "secret-echo"), ws, { recursive: true });
      editJson(join(ws, "capability.json"), (m) => {
        m.abi = "2.9";
        m.requires.secrets.push({ name: "HOOK_TOKEN", description: "The hook", label: "Webhook token" });
      });
      editJson(join(ws, "tests", "cases.json"), (c) => c.forEach((x: { expect?: { secretNames?: unknown } }) => x.expect?.secretNames && (x.expect.secretNames = "$any")));
    });
    const held = await t.platform.settle((await t.platform.create(t.claude, { name: "Secret Echo", purpose: "Echo.", requirements: "A connection.", kind: "connection" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.secretLabels, { HOOK_TOKEN: "Webhook token" });
    assert.equal(held.review!.allow?.secretNames, undefined, "one without a label: nothing to tell apart");
  });

  test("a new tool with a key: Allow without it changes nothing; with it, live with its key (and its grant) set", async () => {
    t.queue((ws) => cpSync(join(FIXTURES, "secret-echo"), ws, { recursive: true }));
    const held = await t.platform.settle((await t.platform.create(t.claude, { name: "Secret Echo", purpose: "Echo.", requirements: "A connection.", kind: "connection" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.grants, ["secret:API_TOKEN"]);
    assert.deepEqual(held.review!.allow?.keys, [{ name: "API_TOKEN", description: "Token for the fake API" }]);
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId), code("invalid_request", /fill in API_TOKEN/));
    assert.equal(active("secret-echo"), null);
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_TOKEN: "tok-123" } });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(ready("secret-echo").ready, true, JSON.stringify(ready("secret-echo")));
    assert.equal(t.platform.secrets.get("secret-echo", "API_TOKEN"), "tok-123");
    assert.ok(!done.log.join("\n").includes("tok-123"), "the key never in the log");
  });

  test("never more than the card named: what the live version asked for and nobody granted stays pending", async () => {
    // v2 asks for a host the owner hasn't answered (the owner's own change).
    assert.equal((await modify(WEB_USER, asking({ hosts: ["a.example.com"] }))).status, "promoted");
    const held = await modify(t.claude, asking({ hosts: ["b.example.com"] }));
    assert.deepEqual(held.review!.allow?.grants, ["host:b.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    const r = ready();
    assert.deepEqual(r.pendingGrants, ["host:a.example.com"]);
    assert.ok(t.platform.registry.grants("running-log").has("host:b.example.com"));
  });

  test("said no before: one it doesn't name stays said no to; one it names (asked again after a version without it) is allowed", async () => {
    assert.equal((await modify(WEB_USER, asking({ hosts: ["a.example.com"] }))).status, "promoted");
    t.platform.declineGrant(USER, "running-log", "host:a.example.com");
    // Still asks for a.example.com (not new, not named), and adds b.example.com.
    const held = await modify(t.claude, asking({ hosts: ["b.example.com"] }));
    assert.deepEqual(held.review!.allow?.grants, ["host:b.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.deepEqual([ready().pendingGrants, ready().declinedGrants], [["host:a.example.com"], ["host:a.example.com"]], "still said no to");
    // A version without it, then the agent asks for it again: named on the card, so Allow allows it.
    assert.equal((await modify(WEB_USER, (ws) => editJson(join(ws, "capability.json"), (m) => (m.requires.hosts = ["b.example.com"])))).status, "promoted");
    const again = await modify(t.claude, asking({ hosts: ["a.example.com"] }));
    assert.deepEqual(again.review!.allow?.grants, ["host:a.example.com"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, again.buildId)).status, "promoted");
    assert.equal(ready().ready, true, JSON.stringify(ready()));
  });

  test("a setting a host comes from must name a host, before anything goes live; a model that can't run yet is said, and doesn't hold Allow", async () => {
    mode("live");
    const host = await modify(t.claude, (ws) => (asking({ config: [{ name: "FEED" }] })(ws), editJson(join(ws, "capability.json"), (m) => (m.requires.hosts = ["config:FEED"]))));
    assert.equal(host.status, "review", host.log.join("\n"));
    await assert.rejects(t.platform.approveBuild(WEB_USER, host.buildId, { settings: { FEED: "not a host!" } }), code("invalid_request", /FEED must be a URL or host name/));
    assert.equal(active(), 1);
    await t.platform.rejectBuild(USER, host.buildId);
    const model = await modify(t.claude, (ws) => editJson(join(ws, "capability.json"), (m) => ((m.abi = "2.2"), (m.requires ??= {}), (m.requires.model = { tier: "light" }))));
    assert.equal(model.status, "review", model.log.join("\n"));
    assert.deepEqual(model.review!.allow?.grants, ["model:light"]);
    assert.equal((await t.platform.approveBuild(WEB_USER, model.buildId)).status, "promoted", "Hewn's model setup isn't one of its values");
    assert.ok(t.platform.registry.grants("running-log").has("model:light"));
  });

  test("a value it already has isn't asked again; an agent sees no allow on another's build", async () => {
    mode("live");
    const first = await modify(t.claude, asking({ config: [{ name: "CITY" }] }));
    assert.equal((await t.platform.approveBuild(WEB_USER, first.buildId, { settings: { CITY: "Umeå" } })).status, "promoted");
    // Its wording changes: held again (a changed setting), with CITY already set.
    const second = await modify(t.claude, (ws) => editJson(join(ws, "capability.json"), (m) => (m.config[0].description = "Your city, for the weather")));
    assert.equal(second.status, "review");
    assert.deepEqual(t.platform.getBuild(USER, second.buildId).review!.allow?.settings, [], "already set");
    assert.equal((await t.platform.approveBuild(WEB_USER, second.buildId)).status, "promoted");
    assert.equal(t.platform.registry.config("running-log").CITY, "Umeå");
    const store = t.platform.agentStore;
    const other = store.authenticate(store.issue(store.approveDirect("second-agent", ["discover", "invoke", "create", "modify"], "*")).access_token)!;
    const held = await modify(t.claude, asking({ hosts: ["c.example.com"] }));
    assert.equal(t.platform.getBuild(other, held.buildId).review!.allow, undefined);
    assert.ok(t.platform.getBuild(t.claude, held.buildId).review!.allow);
    await assert.rejects(t.platform.approveBuild(t.claude, held.buildId), code("forbidden"));
  });

  test("the owner's own change that adds access isn't held, and gives nothing by itself: the Authorize sheet does that", async () => {
    const own = await modify(WEB_USER, asking({ hosts: ["api.example.com"] }));
    assert.equal(own.status, "promoted");
    assert.deepEqual(ready().pendingGrants, ["host:api.example.com"]);
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const reworded = await modify(WEB_USER, reword, "ui-counter");
    assert.equal(reworded.status, "promoted");
  });
  test("only the values the card asks for are taken: other names and non-strings are left out, a key is trimmed, a blank one refused", async () => {
    // Keys live in connections: Secret Echo, its token set and allowed.
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    mode("live");
    const held = await modify(t.claude, (ws) => {
      asking({ config: [{ name: "CITY" }], secrets: ["API_KEY"] })(ws);
      editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.secretNames = ["API_TOKEN", "API_KEY"]));
    }, "secret-echo");
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(held.review!.allow?.keys, [{ name: "API_KEY", description: "The API_KEY" }]);
    // Both, in order, for the card to name the one it asks for ("Secret Echo secret (API key)").
    assert.deepEqual(held.review!.allow?.secretNames, ["API_TOKEN", "API_KEY"]);
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: 42 }, keys: { API_KEY: "k" } }), code("invalid_request", /fill in CITY to/));
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { settings: "CITY", keys: ["k"] } as never), code("invalid_request", /fill in CITY, API_KEY/));
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå" }, keys: { API_KEY: " \n " } }), code("invalid_request", /fill in API_KEY/));
    assert.equal(active("secret-echo"), 1);
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), undefined, "nothing stored on a refusal");
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå", OTHER: "x" }, keys: { API_KEY: "  k-123\n", NOPE: "n" } });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.deepEqual(t.platform.registry.config("secret-echo"), { CITY: "Umeå" });
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), "k-123", "trimmed");
    assert.equal(t.platform.secrets.get("secret-echo", "NOPE"), undefined);
    assert.equal(ready("secret-echo").ready, true, JSON.stringify(ready("secret-echo")));
  });

  test("the web route: a body that isn't JSON, or a value that isn't text, takes nothing; names the card didn't ask for are left out", async () => {
    mode("live");
    const held = await modify(t.claude, asking({ config: [{ name: "CITY" }] }));
    const server = await serve(t.platform, t.home);
    try {
      const port = (server.address() as AddressInfo).port;
      const http = (path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
        new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
          const r = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: `hewn.localhost:${port}`, ...o.headers } }, (m) => {
            let body = "";
            m.on("data", (d) => (body += d));
            m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
          });
          r.on("error", rej);
          r.end(o.body);
        });
      const cookie = String((await http(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
      const r = await http(`/api/builds/${held.buildId}/approve`, { method: "POST", headers: { cookie, "x-hewn-ui": "1", "content-type": "application/json" }, body: "{not json" });
      assert.equal(r.status, 400, r.body);
      assert.match(r.body, /fill in CITY/);
      assert.equal(t.platform.getBuild(USER, held.buildId).status, "review");
      const odd = await http(`/api/builds/${held.buildId}/approve`, { method: "POST", headers: { cookie, "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ settings: { CITY: ["Umeå"], OTHER: "x" } }) });
      assert.equal(odd.status, 400, odd.body);
      assert.equal(active(), 1);
      const ok = await http(`/api/builds/${held.buildId}/approve`, { method: "POST", headers: { cookie, "x-hewn-ui": "1", "content-type": "application/json" }, body: JSON.stringify({ settings: { CITY: "Umeå", OTHER: "x" }, keys: { NOPE: "n" } }) });
      assert.equal(ok.status, 200, ok.body);
      assert.equal(active(), 2);
      assert.deepEqual(t.platform.registry.config("running-log"), { CITY: "Umeå" }, "the card's names only");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  test("a host from a setting already set: the card is told the host it gives (an address on the owner's network too), and Allow gives that", async () => {
    // The owner's own version with a FEED setting, set to an address on their network.
    assert.equal((await modify(WEB_USER, asking({ config: [{ name: "FEED" }] }))).status, "promoted");
    t.platform.setConfig(USER, "running-log", "FEED", "http://10.0.0.5:8080/admin");
    mode("live");
    const held = await modify(t.claude, (ws) => editJson(join(ws, "capability.json"), (m) => ((m.requires ??= {}), (m.requires.hosts = ["config:FEED"]))));
    assert.equal(held.status, "review", held.log.join("\n"));
    const view = t.platform.getBuild(USER, held.buildId).review!.allow!;
    assert.deepEqual([view.grants, view.hosts, view.settings, view.ownNetwork], [["host:config:FEED"], { FEED: "10.0.0.5" }, [], ["10.0.0.5"]]);
    // The agent that asked sees what it asked for, never what the owner's setting holds.
    const theirs = t.platform.getBuild(t.claude, held.buildId).review!.allow!;
    assert.deepEqual(theirs.grants, ["host:config:FEED"]);
    assert.equal(JSON.stringify(theirs).includes("10.0.0.5"), false, JSON.stringify(theirs));
    assert.deepEqual([theirs.hosts, theirs.ownNetwork, theirs.ops, theirs.modelProblem], [undefined, undefined, undefined, undefined]);
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId)).status, "promoted");
    assert.ok(t.platform.registry.grants("running-log").has("host:config:FEED"));
  });

  test("a key asked for again after a version without it, still stored: the card names it as stored, and Allow lets it use it", async () => {
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    const original = JSON.parse(readFileSync(join(FIXTURES, "secret-echo", "tests", "cases.json"), "utf8"));
    // The owner's version without it.
    const without = await modify(WEB_USER, (ws) => {
      editJson(join(ws, "capability.json"), (m) => delete m.requires.secrets);
      writeFileSync(join(ws, "tests", "cases.json"), JSON.stringify([{ name: "no token", operation: "health", input: {}, expect: { status: "broken" } }]));
    }, "secret-echo");
    assert.equal(without.status, "promoted", without.log.join("\n"));
    assert.equal(t.platform.secrets.get("secret-echo", "API_TOKEN"), "tok", "still stored");
    // An agent's change asks for it again.
    const again = await modify(t.claude, (ws) => {
      editJson(join(ws, "capability.json"), (m) => (m.requires = { ...(m.requires ?? {}), secrets: [{ name: "API_TOKEN", description: "Token for the fake API" }] }));
      writeFileSync(join(ws, "tests", "cases.json"), JSON.stringify(original));
    }, "secret-echo");
    assert.equal(again.status, "review", again.log.join("\n"));
    const view = t.platform.getBuild(USER, again.buildId).review!.allow!;
    assert.deepEqual([view.grants, view.keys], [["secret:API_TOKEN"], []], "named, with no field: it's stored");
    assert.equal((await t.platform.approveBuild(WEB_USER, again.buildId)).status, "promoted");
    assert.equal(ready("secret-echo").ready, true);
  });

  test("a version that moved before the Allow: it fails, and gives nothing it named", async () => {
    const held = await modify(t.claude, asking({ hosts: ["api.example.com"] }));
    assert.equal((await modify(WEB_USER, reword)).status, "promoted");
    const done = await t.platform.approveBuild(WEB_USER, held.buildId);
    assert.equal(done.status, "failed", done.log.join("\n"));
    assert.ok(!t.platform.registry.grants("running-log").has("host:api.example.com"));
  });
  test("all or nothing: when going live fails (a migration on the tool's data), nothing named is given, nothing set, and the key stored first is taken out again", async () => {
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    const held = await modify(t.claude, (ws) => {
      asking({ hosts: ["api.example.com"], config: [{ name: "CITY" }], secrets: ["API_KEY"] })(ws);
      editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.secretNames = ["API_TOKEN", "API_KEY"]));
    }, "secret-echo");
    assert.equal(held.status, "review", held.log.join("\n"));
    const rt = (t.platform as any).runtime;
    const migrate = rt.migrate.bind(rt);
    rt.migrate = async (state: { scratch?: string }, ...rest: unknown[]) => {
      if (!state.scratch) throw new Error("no such column: x");
      return migrate(state, ...rest);
    };
    let done;
    try {
      done = await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå" }, keys: { API_KEY: "k-123" } });
    } finally {
      rt.migrate = migrate;
    }
    assert.equal(done.status, "failed", done.log.join("\n"));
    assert.match(done.log.join("\n"), /a migration failed on the tool's data/);
    assert.equal(active("secret-echo"), 1);
    assert.ok(!t.platform.registry.grants("secret-echo").has("host:api.example.com"));
    assert.ok(!t.platform.registry.grants("secret-echo").has("secret:API_KEY"));
    assert.deepEqual(t.platform.registry.config("secret-echo"), {});
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), undefined, "taken out again");
    assert.equal(t.platform.secrets.get("secret-echo", "API_TOKEN"), "tok", "what it had stays");
    assert.equal(ready("secret-echo").ready, true);
  });
  test("two Allows at once (a double click, another tab): the second is refused and touches nothing; the first goes live with its key", async () => {
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    const held = await modify(t.claude, (ws) => {
      asking({ secrets: ["API_KEY"] })(ws);
      editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.secretNames = ["API_TOKEN", "API_KEY"]));
    }, "secret-echo");
    assert.equal(held.status, "review", held.log.join("\n"));
    const first = t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_KEY: "k-1" } });
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_KEY: "k-2" } }), code("conflict", /being allowed right now/));
    await assert.rejects(t.platform.rejectBuild(USER, held.buildId), code("conflict", /being allowed right now/));
    const done = await first;
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), "k-1");
    assert.equal(ready("secret-echo").ready, true, JSON.stringify(ready("secret-echo")));
    await assert.rejects(t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_KEY: "k-2" } }), code("conflict", /isn't waiting for review/));
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), "k-1", "the later one changed nothing");
  });

  test("a failure inside the transaction that makes it live: nothing live, nothing given or set, and the tool's data back to before its migrations", async () => {
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { date: "2026-12-01", distanceKm: 5, durationSeconds: 1500 } });
    mode("live");
    const held = await modify(t.claude, (ws) => {
      asking({ hosts: ["api.example.com"], config: [{ name: "CITY" }] })(ws);
      writeFileSync(join(ws, "migrations", "002_note.sql"), "ALTER TABLE runs ADD COLUMN note_text TEXT;\n");
    });
    assert.equal(held.status, "review", held.log.join("\n"));
    const reg = t.platform.registry;
    const setConfig = reg.setConfig.bind(reg);
    reg.setConfig = () => {
      throw new Error("disk I/O error");
    };
    let done;
    try {
      done = await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå" } });
    } finally {
      reg.setConfig = setConfig;
    }
    assert.equal(done.status, "failed", done.log.join("\n"));
    assert.ok(done.log.some((l) => /migrations applied: 002_note/.test(l)), done.log.join("\n"));
    assert.ok(done.log.some((l) => UNDONE.test(l)), done.log.join("\n"));
    assert.equal(active(), 1);
    assert.ok(!reg.grants("running-log").has("host:api.example.com"));
    assert.deepEqual(reg.config("running-log"), {});
    const state = await (t.platform as any).runtime.dumpState({ capabilityId: "running-log" });
    assert.equal(state.runs.length, 1, "its run is there");
    assert.ok(!("note_text" in state.runs[0]), `the column its migration added is gone: ${JSON.stringify(state.runs[0])}`);
    const runs = (await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result as { runs: unknown[] };
    assert.equal(runs.runs.length, 1, "the live version still works on it");
  });

  test("a switch left off: said no to, as on the Authorize sheet; it goes live, not ready for it, and what's on is given", async () => {
    const held = await modify(t.claude, asking({ hosts: ["a.example.com", "b.example.com"] }));
    // Only what the card named, and never a key: the others are left out.
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { declined: ["host:b.example.com", "host:c.example.com", "secret:API_KEY", 7] });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.includes("allowed with it: host:a.example.com"), done.log.join("\n"));
    assert.ok(done.log.includes("said no with it: host:b.example.com"), done.log.join("\n"));
    const r = ready();
    assert.deepEqual([r.ready, r.pendingGrants, r.declinedGrants, r.onlySaidNo], [false, ["host:b.example.com"], ["host:b.example.com"], true]);
    assert.ok(t.platform.registry.grants("running-log").has("host:a.example.com"));
  });
  /** What an update that went back to its backup says: never a count (calls aren't transactional), always the time. */
  const UNDONE = /^the update failed: its data went back to the backup from just before it, so calls that changed Running Log while it was updating \(\d\d:\d\d:\d\d–\d\d:\d\d:\d\d UTC\) may have been undone$/;
  /** ui-counter plus a destructive `reset` whose code sets the count to `to` plus `add`. */
  const counterWithReset = (add = 0) => (ws: string) => {
    editJson(join(ws, "capability.json"), (m) => {
      if (!m.operations.some((o: { name: string }) => o.name === "reset")) m.operations.push({ name: "reset", description: "Set the count back", version: 1, sideEffect: "destructive", inputSchema: { type: "object", additionalProperties: false, properties: { to: { type: "integer" } } }, outputSchema: { type: "object", required: ["count"], properties: { count: { type: "integer" } } } });
    });
    writeFileSync(
      join(ws, "src", "index.ts"),
      `import type { DatabaseSync } from "node:sqlite";
type Ctx = { db: DatabaseSync };
const count = (db: DatabaseSync) => (db.prepare("SELECT n FROM counter WHERE id = 1").get() as { n: number }).n;
export const operations = {
  "increment@1": (_: unknown, { db }: Ctx) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),
  "get@1": (_: unknown, { db }: Ctx) => ({ count: count(db) }),
  "reset@1": (i: { to?: number }, { db }: Ctx) => (db.prepare("UPDATE counter SET n = ? WHERE id = 1").run((i.to ?? 0) + ${add}), { count: count(db) }),
};
`,
    );
  };
  /** Hold a call on its first `loadVersion` (and its second, with `twice`) until released. */
  const holdLoad = () => {
    const inv = (t.platform as any).d.invocation;
    const load = inv.loadVersion.bind(inv);
    const gates: { release: () => void; reached: Promise<void> }[] = [];
    let n = 0;
    const next = () => {
      let release!: () => void;
      let reach!: () => void;
      const g = { release: () => {}, reached: new Promise<void>((r) => (reach = r)), gate: new Promise<void>((r) => (release = r)) };
      g.release = release;
      gates.push(g);
      return { g, reach };
    };
    const pending = [next(), next()];
    inv.loadVersion = async (...a: unknown[]) => {
      const v = await load(...a);
      const p = pending[n++];
      if (p) p.reach(), await (p.g as any).gate;
      return v;
    };
    return { first: gates[0], second: gates[1], undo: () => (inv.loadVersion = load) };
  };

  /** Hold the next migration of a tool's live data until released (a change's own data checks run on copies). */
  const holdMigration = () => {
    const rt = (t.platform as any).runtime;
    const migrate = rt.migrate.bind(rt);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const migrating = new Promise<void>((r) => (started = r));
    let once = false;
    rt.migrate = async (state: { scratch?: string }, ...rest: unknown[]) => {
      if (!state.scratch && !once) (once = true), started(), await gate;
      return migrate(state, ...rest);
    };
    return { release, migrating, undo: () => (rt.migrate = migrate) };
  };
  const withColumn = (ws: string) => writeFileSync(join(ws, "migrations", "002_note.sql"), "ALTER TABLE runs ADD COLUMN note_text TEXT;\n");

  test("while an Allow makes it live, a cancel (the agent's), a Stop (the owner's) and a fix replacing it are refused; it goes live", async () => {
    const held = await modify(t.claude, (ws) => (asking({ hosts: ["api.example.com"] })(ws), withColumn(ws)));
    assert.equal(held.status, "review", held.log.join("\n"));
    const hold = holdMigration();
    try {
      const allowing = t.platform.approveBuild(WEB_USER, held.buildId);
      await hold.migrating;
      assert.throws(() => t.platform.cancelBuild(t.claude, held.buildId), code("conflict", /being allowed right now/));
      assert.throws(() => t.platform.cancelBuild(USER, held.buildId), code("conflict", /being allowed right now/));
      t.queue(() => {});
      await assert.rejects(t.platform.modify(USER, { capabilityId: "running-log", request: "fix its warnings", held: held.buildId } as never), code("conflict", /being allowed right now/));
      hold.release();
      const done = await allowing;
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.ok(!done.log.some((l) => /CANCELLED|REPLACED|marked/.test(l)), done.log.join("\n"));
      assert.equal(active(), 2);
    } finally {
      hold.undo();
    }
  });

  test("calls aren't held while it goes live: when the step that makes it live then fails, the data goes back, and the build, the tool's log and Activity say how many calls that changed it were undone", async () => {
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { date: "2026-12-01", distanceKm: 5, durationSeconds: 1500 } });
    mode("live");
    const held = await modify(t.claude, (ws) => (asking({ config: [{ name: "CITY" }] })(ws), withColumn(ws)));
    assert.equal(held.status, "review", held.log.join("\n"));
    const reg = t.platform.registry;
    const setConfig = reg.setConfig.bind(reg);
    reg.setConfig = () => {
      throw new Error("disk I/O error");
    };
    const hold = holdMigration();
    let done;
    try {
      const allowing = t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå" } });
      await hold.migrating;
      // Not held: it runs now, on the version live, after the backup was taken.
      await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { date: "2026-12-02", distanceKm: 7, durationSeconds: 2100 } });
      await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
      hold.release();
      done = await allowing;
    } finally {
      hold.undo();
      reg.setConfig = setConfig;
    }
    assert.equal(done.status, "failed", done.log.join("\n"));
    const said = done.log.find((l) => UNDONE.test(l))!;
    assert.ok(said, done.log.join("\n"));
    assert.ok(reg.capabilityLogHeaders("running-log", 20).some((l) => l.endsWith(`hewn ${said}`)), "the tool's log says it");
    assert.ok((reg as any).db.prepare("SELECT detail FROM lifecycle_events WHERE capability_id = ? AND action = 'update-undone'").all("running-log").some((r: { detail: string }) => r.detail === said), "Activity says it");
    const runs = ((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result as { runs: unknown[] }).runs;
    assert.equal(runs.length, 1, "the run made during the update was undone");
  });

  test("a call that loaded its version before another one went live starts again on the new one, once, and isn't a failure", async () => {
    const inv = (t.platform as any).d.invocation;
    const load = inv.loadVersion.bind(inv);
    const exec = inv.execute.bind(inv);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let loading!: () => void;
    const started = new Promise<void>((r) => (loading = r));
    let first = true;
    inv.loadVersion = async (...a: unknown[]) => {
      const v = await load(...a);
      if (first) (first = false), loading(), await gate;
      return v;
    };
    const ran: string[] = [];
    // Calls on the live data only (a build's checks run on copies).
    inv.execute = (manifest: unknown, target: { code: { hash: string }; state: { scratch?: string } }, ...rest: unknown[]) => (target.state.scratch || ran.push(target.code.hash), exec(manifest, target, ...rest));
    try {
      const call = t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
      await started;
      // The owner's change goes live while the call holds v1's code.
      assert.equal((await modify(WEB_USER, (ws) => (reword(ws), withColumn(ws)))).status, "promoted");
      release();
      const r = await call;
      assert.ok(Array.isArray((r.result as { runs: unknown[] }).runs));
    } finally {
      inv.loadVersion = load;
      inv.execute = exec;
    }
    assert.deepEqual(ran, [t.platform.registry.getVersion("running-log", 2)!.contentHash], "it ran v2's code only");
    assert.deepEqual(await t.platform.recentFailures(USER, "running-log"), [], "not the tool's failure");
  });

  test("a key the owner stored while the Allow got going is put back as it was when it fails, not deleted", async () => {
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    const held = await modify(t.claude, (ws) => {
      asking({ secrets: ["API_KEY"] })(ws);
      editJson(join(ws, "tests", "cases.json"), (c) => (c[0].expect.secretNames = ["API_TOKEN", "API_KEY"]));
    }, "secret-echo");
    assert.equal(held.status, "review", held.log.join("\n"));
    const rt = (t.platform as any).runtime;
    const migrate = rt.migrate.bind(rt);
    rt.migrate = async (state: { scratch?: string }, ...rest: unknown[]) => {
      if (!state.scratch) throw new Error("no such column: x");
      return migrate(state, ...rest);
    };
    let done;
    try {
      const allowing = t.platform.approveBuild(WEB_USER, held.buildId, { keys: { API_KEY: "from-the-card" } });
      // The Allow reads what it needs, then loads its candidate: a value for the key lands meanwhile (straight in the
      // store: the live version doesn't declare it, so nothing the owner can reach sets it today).
      t.platform.secrets.set("secret-echo", "API_KEY", "the-owners");
      done = await allowing;
    } finally {
      rt.migrate = migrate;
    }
    assert.equal(done.status, "failed", done.log.join("\n"));
    assert.equal(t.platform.secrets.get("secret-echo", "API_KEY"), "the-owners", "put back, not deleted");
  });

  test("switched off: another tool's operation and a model are said no to too, and the tool goes live not ready", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const held = await modify(t.claude, (ws) =>
      editJson(join(ws, "capability.json"), (m) => ((m.abi = "2.2"), (m.requires = { ...(m.requires ?? {}), model: { tier: "light" }, capabilities: [{ id: "ui-counter", operations: ["increment@1"] }] }))),
    );
    assert.equal(held.status, "review", held.log.join("\n"));
    const done = await t.platform.approveBuild(WEB_USER, held.buildId, { declined: ["capability:ui-counter/increment@1", "model:light"] });
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(done.log.includes("said no with it: capability:ui-counter/increment@1, model:light"), done.log.join("\n"));
    const r = ready();
    assert.equal(r.ready, false);
    assert.deepEqual([...(r.declinedGrants ?? [])].sort(), ["capability:ui-counter/increment@1", "model:light"]);
  });
  test("a write still running when an update goes back to its backup lands after it: the log says calls may have been undone, never how many", async () => {
    mode("live");
    const held = await modify(t.claude, (ws) => (asking({ config: [{ name: "CITY" }] })(ws), withColumn(ws)));
    assert.equal(held.status, "review", held.log.join("\n"));
    const reg = t.platform.registry;
    const setConfig = reg.setConfig.bind(reg);
    reg.setConfig = () => {
      throw new Error("disk I/O error");
    };
    const rt = (t.platform as any).runtime;
    const run = rt.invoke.bind(rt);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inFlight!: () => void;
    const started = new Promise<void>((r) => (inFlight = r));
    rt.invoke = async (target: { state: { scratch?: string } }, key: string, ...rest: unknown[]) => {
      if (!target.state.scratch && key === "record_run@1") inFlight(), await gate;
      return run(target, key, ...rest);
    };
    const hold = holdMigration();
    let done;
    let write;
    try {
      const allowing = t.platform.approveBuild(WEB_USER, held.buildId, { settings: { CITY: "Umeå" } });
      await hold.migrating;
      write = t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { date: "2026-12-03", distanceKm: 3, durationSeconds: 900 } });
      await started;
      hold.release();
      done = await allowing;
      release();
      await write;
    } finally {
      hold.undo();
      rt.invoke = run;
      reg.setConfig = setConfig;
    }
    assert.equal(done.status, "failed", done.log.join("\n"));
    assert.ok(done.log.some((l) => UNDONE.test(l)), done.log.join("\n"));
    const runs = ((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" })).result as { runs: unknown[] }).runs;
    assert.equal(runs.length, 1, "the write that finished after the restore is there: a count would have said 0");
  });

  test("a call reloaded once whose version changes again meanwhile is refused, to be called again; not the tool's failure", async () => {
    const hold = holdLoad();
    try {
      const call = t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
      const settled = call.then(
        () => null,
        (e) => e,
      );
      await hold.first.reached;
      assert.equal((await modify(WEB_USER, reword)).status, "promoted");
      hold.first.release();
      await hold.second.reached;
      assert.equal((await modify(WEB_USER, (ws) => editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} Again.`)))).status, "promoted");
      hold.second.release();
      const e = await settled;
      assert.ok(e instanceof PlatformError && e.code === "conflict" && /^running-log was updated twice while this call waited; call it again$/.test(e.message), String(e));
    } finally {
      hold.undo();
    }
    assert.equal(active(), 3);
    assert.deepEqual(await t.platform.recentFailures(USER, "running-log"), [], "not the tool's failure");
  });

  test("an agent's destructive call: the owner's yes stands on a reload only for the same code; new code asks again", async () => {
    t.platform.confirmWaitMs = 5000;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    assert.equal((await modify(WEB_USER, counterWithReset(0), "ui-counter")).status, "promoted");
    t.platform.approveGrants(USER, "ui-counter");
    const call = t.platform.invoke(t.claude, { capabilityId: "ui-counter", operation: "reset", input: { to: 2 } });
    const settled = call.then(
      (r) => r,
      (e) => e,
    );
    let pending: ReturnType<typeof t.platform.confirmations> = [];
    while (!(pending = t.platform.confirmations(USER)).length) await new Promise((r) => setTimeout(r, 10));
    // The owner's change to its reset goes live while the yes is asked for; then the owner says yes (to what they saw).
    assert.equal((await modify(WEB_USER, counterWithReset(100), "ui-counter")).status, "promoted");
    t.platform.confirmWaitMs = 200;
    t.platform.decideConfirmation(WEB_USER, pending[0].id, true);
    const e = await settled;
    assert.ok(e instanceof PlatformError && e.code === "awaiting_confirmation", `asked again: ${String(e)}`);
    assert.equal(t.platform.confirmations(USER).length, 1, "a new request, for the new code");
    assert.equal(((await t.platform.invoke(USER, { capabilityId: "ui-counter", operation: "get" })).result as { count: number }).count, 0, "nothing ran");
  });
});
