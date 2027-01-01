// SPDX-License-Identifier: AGPL-3.0-or-later
// A site that comes from a setting (`requires.hosts: ["config:NAME"]`) is allowed by name (the owner, 2027-01-01): when
// the value changes to another host, the Allow is taken off and the site waits for Allow again. A call reaches a host
// only while its Allow stands, a call that waited for the owner's yes too.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { PlatformError } from "@hewntools/core/errors.ts";
import { editJson, FIXTURES, installFrom, setup } from "./helpers.ts";

const ID = "site-connection";
const GRANT = "host:config:SITE_URL";

/** site-connection at ABI 2.9, with a plain host beside its setting's, and `send`: a hitl write that reaches a host. */
function siteCopy() {
  const dir = mkdtempSync(join(tmpdir(), "hewn-site-allow-"));
  cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
  const copy = { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
  editJson(join(dir, "app.json"), (m) => {
    m.abi = "2.9";
    m.requires.hosts = ["config:SITE_URL", "api.example.org"];
    m.operations.push({ ...m.operations.find((o: { name: string }) => o.name === "site"), name: "send", description: "Send to the site", sideEffect: "write", hitl: true });
  });
  const src = join(copy.dir, "src", "index.ts");
  writeFileSync(src, readFileSync(src, "utf8").replace(/\};\s*$/, `  "send@1"(input: { fetch?: string }, ctx: Ctx) {\n    return operations["site@1"](input, ctx);\n  },\n};\n`));
  return copy;
}

describe("a site from a setting is allowed by name", () => {
  let t: ReturnType<typeof setup>;
  let copy: ReturnType<typeof siteCopy>;
  before(async () => {
    t = setup();
    copy = siteCopy();
    await installFrom(t.platform, copy.dir);
  });
  after(() => {
    t.cleanup();
    copy.remove();
  });

  /** Set up as the setup sheet does: the address first, then Allow. */
  const setUp = (url: string) => {
    t.platform.setConfig(USER, ID, "SITE_URL", url);
    t.platform.setSecret(USER, ID, "API_KEY", "k");
    t.platform.approveGrants(USER, ID);
  };
  /** The hosts the runtime is given for each call, while `run` runs. */
  const hostsOf = async (run: () => Promise<unknown>) => {
    const runtime = t.platform.runtime;
    const invoke = runtime.invoke.bind(runtime);
    const seen: string[][] = [];
    runtime.invoke = (target, ...rest) => (seen.push(target.hosts ?? []), invoke(target, ...rest));
    try {
      await run();
    } finally {
      runtime.invoke = invoke;
    }
    return seen;
  };

  test("the first value in the setup sheet stays one step: the address saved, then Allow, ends allowed", () => {
    // As grants.js's sheet does it in one press: the settings, the secret, then Allow.
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "https://example.com"), { revoked: [], waits: [], host: "example.com" }, "nothing to take off, and nothing for the page to ask");
    t.platform.setSecret(USER, ID, "API_KEY", "k");
    t.platform.approveGrants(USER, ID);
    assert.equal(t.platform.readiness(ID).ready, true);
    assert.ok(t.platform.registry.grants(ID).has(GRANT));
  });

  test("an Allow given before any site was named covers none: the first site typed after it waits for Allow", () => {
    // The setup sheet allows whatever is set: here with the address box left empty.
    t.platform.registry.deleteConfig(ID, "SITE_URL");
    if (t.platform.registry.grants(ID).has(GRANT)) t.platform.revokeGrant(USER, ID, GRANT);
    t.platform.approveGrant(USER, ID, GRANT);
    // Stored, but it counts as no Allow: not for readiness, the sheet's rows, or what a call may reach.
    assert.ok(t.platform.registry.grants(ID).has(GRANT));
    assert.ok(!t.platform.granted(ID).has(GRANT));
    assert.ok(t.platform.readiness(ID).pendingGrants.includes(GRANT));
    assert.equal(t.platform.authorization(ID).items.find((i: { grant: string }) => i.grant === GRANT)?.approved, false);
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "https://example.net"), { revoked: [GRANT], waits: [GRANT], host: "example.net" });
    assert.ok(t.platform.readiness(ID).pendingGrants.includes(GRANT));
    t.platform.approveGrant(USER, ID, GRANT);
  });

  test("same host, another path or scheme: the Allow stays", async () => {
    setUp("https://example.com");
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "http://example.com/blog/"), { revoked: [], waits: [], host: "example.com" });
    assert.equal(t.platform.readiness(ID).ready, true);
    assert.ok(t.platform.registry.grants(ID).has(GRANT));
  });

  test("another host: the Allow is taken off, calls are refused until Allow, and the trail says both", async () => {
    setUp("https://example.com");
    const out = t.platform.setConfig(USER, ID, "SITE_URL", "https://other.example.net/ghost");
    assert.deepEqual(out, { revoked: [GRANT], waits: [GRANT], host: "other.example.net" });
    const r = t.platform.readiness(ID);
    assert.equal(r.ready, false);
    assert.deepEqual(r.pendingGrants, [GRANT]);
    assert.ok(!t.platform.registry.grants(ID).has(GRANT));
    const row = t.platform.authorization(ID).items.find((i) => i.grant === GRANT)!;
    assert.deepEqual([row.approved, row.host], [false, "other.example.net"], "the row waits, with the new site");
    // Readiness is the one gate: a call that didn't wait is refused before any code runs, naming the site that waits.
    const none = await hostsOf(() =>
      assert.rejects(t.platform.invoke(t.claude, { capabilityId: ID, operation: "site", input: {} }), (e: PlatformError) => e.code === "not_ready" && !!(e.details as { pendingGrants?: string[] })?.pendingGrants?.includes(GRANT)),
    );
    assert.deepEqual(none, [], "no code ran");
    const set = t.platform.registry.authorityEvents().find((e) => e.action === "config_set" && e.capabilityId === ID);
    assert.equal(set?.detail, "host other.example.net");
    const [last] = t.platform.registry.grantEvents().filter((e) => e.capabilityId === ID);
    assert.deepEqual([last.action, last.grant, last.actor], ["revoke", GRANT, USER.id]);
    t.platform.approveGrant(USER, ID, GRANT);
    assert.equal(t.platform.readiness(ID).ready, true);
    const [hosts] = await hostsOf(() => t.platform.invoke(t.claude, { capabilityId: ID, operation: "site", input: {} }));
    assert.deepEqual(hosts, ["other.example.net", "api.example.org"]);
  });

  test("a second address typed while the site waits: nothing more to take off, and the new site waits (the page asks again)", () => {
    setUp("https://example.com");
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "https://example.net").revoked, [GRANT]);
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "https://example.org"), { revoked: [], waits: [GRANT], host: "example.org" });
    assert.deepEqual(t.platform.setConfig(USER, ID, "SITE_URL", "https://example.org/blog"), { revoked: [], waits: [], host: "example.org" }, "same site: nothing new to ask");
  });

  test("a hitl call that waited while the address moved to another site is refused after the yes: not_ready, naming the site, and nothing runs", async () => {
    setUp("https://example.com");
    t.platform.confirmWaitMs = 5000;
    let refused: PlatformError | undefined;
    const seen = await hostsOf(async () => {
      const call = t.platform.invoke(t.claude, { capabilityId: ID, operation: "send", input: {} }).catch((e) => (refused = e));
      await new Promise((r) => setTimeout(r, 50));
      const [c] = t.platform.confirmations(USER);
      assert.equal(c?.operation, "send@1");
      t.platform.setConfig(USER, ID, "SITE_URL", "https://other.example.net");
      t.platform.decideConfirmation(WEB_USER, c.id, true);
      await call;
    });
    assert.equal(refused?.code, "not_ready");
    assert.ok((refused?.details as { pendingGrants?: string[] })?.pendingGrants?.includes(GRANT), "it names the site that waits");
    assert.deepEqual(seen, [], "no code ran, so no fetch was tried");
    t.platform.approveGrant(USER, ID, GRANT);
  });

  test("a plain host taken off while a hitl call waits refuses it after the yes, the same way", async () => {
    setUp("https://example.com");
    t.platform.confirmWaitMs = 5000;
    let refused: PlatformError | undefined;
    const seen = await hostsOf(async () => {
      const call = t.platform.invoke(t.claude, { capabilityId: ID, operation: "send", input: {} }).catch((e) => (refused = e));
      await new Promise((r) => setTimeout(r, 50));
      const [c] = t.platform.confirmations(USER);
      t.platform.revokeGrant(USER, ID, "host:api.example.org");
      t.platform.decideConfirmation(WEB_USER, c.id, true);
      await call;
    });
    assert.equal(refused?.code, "not_ready");
    assert.ok((refused?.details as { pendingGrants?: string[] })?.pendingGrants?.includes("host:api.example.org"));
    assert.deepEqual(seen, []);
    t.platform.approveGrant(USER, ID, "host:api.example.org");
  });
});

describe("a site from a setting, set by an update's Allow", () => {
  let t: ReturnType<typeof setup>;
  before(() => (t = setup()));
  after(() => t.cleanup());

  test("an update's Allow never changes a value set while its card waited: the Allow for that site stays, for that site", async () => {
    await installFrom(t.platform, join(FIXTURES, "site-connection"));
    // The card asks for SITE_URL: it isn't set when the agent's change is held.
    t.platform.setSecret(USER, ID, "API_KEY", "k");
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "wait" });
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => (m.purpose = `${m.purpose} (reworded)`)));
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: ID, request: "change" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.deepEqual(t.platform.getBuild(USER, held.buildId).review!.allow!.settings.map((s) => s.name), ["SITE_URL"]);
    // Meanwhile, on the connection's page: the address, then Allow.
    t.platform.setConfig(USER, ID, "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, ID);
    // A card still showing its box sends another site: the Allow doesn't write it (builds.ts allowNeeds reads what is set now).
    assert.equal((await t.platform.approveBuild(WEB_USER, held.buildId, { settings: { SITE_URL: "https://other.example.net" } })).status, "promoted");
    assert.equal(t.platform.registry.config(ID).SITE_URL, "https://example.com");
    assert.ok(t.platform.registry.grants(ID).has(GRANT));
    assert.equal(t.platform.readiness(ID).ready, true);
  });
});
