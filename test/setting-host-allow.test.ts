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
    // Kept from before 0.5.1, when the setup sheet allowed the site with the address box left empty.
    t.platform.registry.deleteConfig(ID, "SITE_URL");
    if (t.platform.registry.grants(ID).has(GRANT)) t.platform.revokeGrant(USER, ID, GRANT);
    t.platform.registry.approveGrant(ID, "host", "config:SITE_URL", USER.id);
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
    const revokes = () => t.platform.registry.grantEvents().filter((e) => e.capabilityId === ID && e.action === "revoke" && e.grant === GRANT && e.actor === USER.id).length;
    const revokedBefore = revokes();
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
    // Counted, not taken first: events in the same millisecond come in either order (ORDER BY at).
    assert.equal(revokes(), revokedBefore + 1, "the trail shows the revoke, by the owner");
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

  test("a no to one site isn't a no to another: site B saved after a no to site A is asked for", () => {
    setUp("https://example.com");
    t.platform.revokeGrant(USER, ID, GRANT);
    t.platform.declineGrant(USER, ID, GRANT);
    assert.deepEqual(t.platform.readiness(ID).declinedGrants, [GRANT]);
    t.platform.setConfig(USER, ID, "SITE_URL", "https://other.example.net");
    const r = t.platform.readiness(ID);
    assert.ok(!(r.declinedGrants ?? []).includes(GRANT), "B isn't listed as said no to");
    assert.ok(!r.onlySaidNo);
    assert.ok(r.pendingGrants.includes(GRANT));
    t.platform.approveGrant(USER, ID, GRANT);
  });

  test("a call that didn't wait is checked again right before its code gets its sites: the address moved while its code loaded", async () => {
    setUp("https://example.com");
    const inv = (t.platform as unknown as { d: { invocation: { loadVersion: (...a: unknown[]) => Promise<unknown> } } }).d.invocation;
    const load = inv.loadVersion;
    inv.loadVersion = async (...a: unknown[]) => {
      const v = await load.apply(inv, a);
      t.platform.setConfig(USER, ID, "SITE_URL", "https://other.example.net");
      return v;
    };
    let refused: PlatformError | undefined;
    try {
      const seen = await hostsOf(() => t.platform.invoke(t.claude, { capabilityId: ID, operation: "site", input: {} }).catch((e) => (refused = e)));
      assert.deepEqual(seen, [], "no code ran");
    } finally {
      delete (inv as { loadVersion?: unknown }).loadVersion;
    }
    assert.equal(refused?.code, "not_ready");
    assert.ok((refused?.details as { pendingGrants?: string[] })?.pendingGrants?.includes(GRANT));
    t.platform.approveGrant(USER, ID, GRANT);
  });

  test("the gate's other half after a wait: an app deleted while its hitl call waited isn't run after the yes", async () => {
    setUp("https://example.com");
    t.platform.confirmWaitMs = 5000;
    let refused: PlatformError | undefined;
    const seen = await hostsOf(async () => {
      const call = t.platform.invoke(t.claude, { capabilityId: ID, operation: "send", input: {} }).catch((e) => (refused = e));
      await new Promise((r) => setTimeout(r, 50));
      const [c] = t.platform.confirmations(USER);
      t.platform.archive(USER, ID);
      t.platform.decideConfirmation(WEB_USER, c.id, true);
      await call;
    });
    assert.ok(refused, "refused");
    assert.deepEqual(seen, [], "no code ran");
    t.platform.restore(USER, ID);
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
    // The owner's yes ended in nothing run: the call's log says so, naming the site that waits (Activity reads it). Agents
    // read the log too: the site by its setting, never the host the owner set there.
    const [line] = t.platform.registry.capabilityLogHeaders(ID, 1);
    assert.match(line, / send(@1)? ERROR not_ready: not run after the yes, since it waits for the site in SITE_URL \d+ms$/);
    assert.doesNotMatch(line, /example\.(net|com)/);
    t.platform.approveGrant(USER, ID, GRANT);
  });

  test("the log line of a refused yes names no other app: a grant to one taken off while the call waited is \"another app\"", async () => {
    // A copy that also calls Secret Lookup, whose grant is taken off while `send` waits for the owner's yes.
    await installFrom(t.platform, join(FIXTURES, "secret-lookup"));
    const calls = siteCopy();
    editJson(join(calls.dir, "app.json"), (m) => Object.assign(m, { id: "site-calls", name: "Site Calls", requires: { ...m.requires, apps: [{ id: "secret-lookup", operations: ["find@1"] }] } }));
    await installFrom(t.platform, calls.dir);
    calls.remove();
    t.platform.setConfig(USER, "site-calls", "SITE_URL", "https://example.com");
    t.platform.setSecret(USER, "site-calls", "API_KEY", "k");
    t.platform.approveGrants(USER, "site-calls");
    assert.equal(t.platform.readiness("site-calls").ready, true);
    t.platform.confirmWaitMs = 5000;
    let refused: PlatformError | undefined;
    const call = t.platform.invoke(t.claude, { capabilityId: "site-calls", operation: "send", input: {} }).catch((e) => (refused = e));
    await new Promise((r) => setTimeout(r, 50));
    const [c] = t.platform.confirmations(USER);
    t.platform.revokeGrant(USER, "site-calls", "capability:secret-lookup/find@1");
    t.platform.decideConfirmation(WEB_USER, c.id, true);
    await call;
    assert.equal(refused?.code, "not_ready");
    const [line] = t.platform.registry.capabilityLogHeaders("site-calls", 1);
    assert.match(line, / send(@1)? ERROR not_ready: not run after the yes, since it waits for another app \d+ms$/);
    assert.doesNotMatch(line, /secret-lookup|find@1/, "agents that can see this app read its log");
  });

  test("the same when the other app is deleted while the call waited: \"another app\", never its id", async () => {
    t.platform.approveGrants(USER, "site-calls");
    assert.equal(t.platform.readiness("site-calls").ready, true);
    let refused: PlatformError | undefined;
    const call = t.platform.invoke(t.claude, { capabilityId: "site-calls", operation: "send", input: {} }).catch((e) => (refused = e));
    await new Promise((r) => setTimeout(r, 50));
    const [c] = t.platform.confirmations(USER);
    t.platform.archive(USER, "secret-lookup");
    t.platform.decideConfirmation(WEB_USER, c.id, true);
    await call;
    assert.equal(refused?.code, "not_ready");
    assert.ok(t.platform.readiness("site-calls").missingDependencies.length > 0, "missing now, not only not allowed");
    const [line] = t.platform.registry.capabilityLogHeaders("site-calls", 1);
    assert.match(line, / send(@1)? ERROR not_ready: not run after the yes, since it waits for another app \d+ms$/);
    assert.doesNotMatch(line, /secret-lookup|Secret Lookup|find@1/);
    t.platform.restore(USER, "secret-lookup");
  });

  test("a late allow (the agent stopped waiting) refused at the start, the site moved meanwhile: the same line in the log", async () => {
    setUp("https://example.com");
    t.platform.confirmWaitMs = 50;
    await assert.rejects(t.platform.invoke(t.claude, { capabilityId: ID, operation: "send", input: {} }), (e: PlatformError) => e.code === "awaiting_confirmation");
    const [c] = t.platform.confirmations(USER);
    t.platform.setConfig(USER, ID, "SITE_URL", "https://other.example.net");
    t.platform.decideConfirmation(WEB_USER, c.id, true);
    let line = "";
    for (let i = 0; i < 40 && !/not run after the yes/.test(line); i++) (await new Promise((r) => setTimeout(r, 50)), ([line = ""] = t.platform.registry.capabilityLogHeaders(ID, 1)));
    assert.match(line, / send(@1)? #[\w-]+ ERROR not_ready: not run after the yes, since it waits for the site in SITE_URL \d+ms$/);
    t.platform.confirmWaitMs = 5000;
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

describe("a site from a setting that names none yet: there's nothing to allow", () => {
  let t: ReturnType<typeof setup>;
  let copy: ReturnType<typeof siteCopy>;
  before(async () => {
    t = setup();
    copy = siteCopy();
    await installFrom(t.platform, copy.dir);
    t.platform.setSecret(USER, ID, "API_KEY", "k");
  });
  after(() => {
    t.cleanup();
    copy.remove();
  });
  const approves = () => t.platform.registry.grantEvents().filter((e) => e.capabilityId === ID && e.action === "approve" && e.grant === GRANT).length;

  test("the row's Allow with the address empty is refused, saying to set the address first: nothing is stored or logged", () => {
    assert.ok(t.platform.readiness(ID).pendingGrants.includes(GRANT), "asked for");
    assert.throws(() => t.platform.approveGrant(USER, ID, GRANT), (e: PlatformError) => e.code === "invalid_request" && /SITE_URL names no site yet, so set the address first/.test(e.message));
    assert.ok(!t.platform.registry.grants(ID).has(GRANT), "nothing stored");
    assert.equal(approves(), 0, "no approve event");
    // A value that names no host counts as none (one from before the host was declared).
    t.platform.registry.setConfig(ID, "SITE_URL", "not a site", USER.id);
    assert.throws(() => t.platform.approveGrant(USER, ID, GRANT), /names no site yet/);
    t.platform.registry.deleteConfig(ID, "SITE_URL");
  });

  test("approve-all (the setup sheet with the box empty, hewn grants approve) skips the site and allows the rest", () => {
    const approved = t.platform.approveGrants(USER, ID);
    assert.ok(!approved.includes(GRANT), "not said to be allowed");
    assert.ok(approved.includes("secret:API_KEY") && approved.includes("host:api.example.org"), approved.join());
    assert.ok(!t.platform.registry.grants(ID).has(GRANT), "nothing stored for the site");
    assert.equal(approves(), 0);
    assert.deepEqual(t.platform.readiness(ID).pendingGrants, [GRANT], "the site still waits");
  });

  test("once the address is set, the site asks, and Allow allows it", () => {
    t.platform.setConfig(USER, ID, "SITE_URL", "https://example.com");
    assert.deepEqual(t.platform.readiness(ID).pendingGrants, [GRANT]);
    t.platform.approveGrant(USER, ID, GRANT);
    assert.ok(t.platform.granted(ID).has(GRANT));
    assert.equal(approves(), 1);
    assert.equal(t.platform.readiness(ID).ready, true);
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

  /**
   * A copy of site-connection as `id` with an Allow for its site stored while no address was set (dormant), and an agent's
   * change held with a card. `listed`: the live version doesn't declare the site yet and the change adds it, so the card
   * asks for it (the Allow kept from a version that had it); otherwise the live version has it and the card doesn't.
   */
  const heldCard = async (id: string, listed: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-card-site-"));
    cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
    editJson(join(dir, "app.json"), (m) => Object.assign(m, { id, name: id, requires: { ...m.requires, hosts: listed ? [] : m.requires.hosts } }));
    await installFrom(t.platform, dir);
    rmSync(dir, { recursive: true, force: true });
    t.platform.setSecret(USER, id, "API_KEY", "k");
    t.platform.approveGrant(USER, id, "secret:API_KEY");
    t.platform.registry.approveGrant(id, "host", "config:SITE_URL", USER.id);
    assert.ok(!t.platform.granted(id).has(GRANT), "dormant: no site named");
    t.platform.updateAgent(USER, "claude-code", { approvalMode: "wait" });
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => ((m.purpose = `${m.purpose} (reworded)`), listed && (m.requires.hosts = ["config:SITE_URL"]))));
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: id, request: "change" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    const card = t.platform.getBuild(USER, held.buildId);
    assert.equal(card.review!.allow!.grants.includes(GRANT), listed, listed ? "the card lists the site" : "the card doesn't list the site");
    return card;
  };

  test("an update's card with an Allow given before any address, the site's row switched off: the first address doesn't wake it", async () => {
    const card = await heldCard("card-off", true);
    await t.platform.approveBuild(WEB_USER, card.buildId, { settings: { SITE_URL: "https://example.com" }, declined: [GRANT] });
    assert.equal(t.platform.registry.config("card-off").SITE_URL, "https://example.com");
    assert.ok(!t.platform.granted("card-off").has(GRANT), "a no on the card stays a no");
    assert.equal(t.platform.readiness("card-off").ready, false);
    assert.deepEqual(t.platform.readiness("card-off").declinedGrants, [GRANT]);
  });

  test("the same card with the site's row left on: allowed for the site it showed, and ready, in the one press", async () => {
    const card = await heldCard("card-on", true);
    await t.platform.approveBuild(WEB_USER, card.buildId, { settings: { SITE_URL: "https://example.com" } });
    assert.ok(t.platform.granted("card-on").has(GRANT));
    assert.equal(t.platform.readiness("card-on").ready, true);
  });

  test("the card's Allow with no address for a site it lists: refused, asking for the address, and nothing is allowed for the site", async () => {
    const card = await heldCard("card-empty", true);
    t.platform.revokeGrant(USER, "card-empty", GRANT);
    await assert.rejects(t.platform.approveBuild(WEB_USER, card.buildId, {}), (e: PlatformError) => e.code === "invalid_request" && /fill in SITE_URL/.test(e.message));
    assert.ok(!t.platform.registry.grants("card-empty").has(GRANT), "nothing stored for the site");
    assert.equal(t.platform.getBuild(USER, card.buildId).status, "review", "the card still waits");
  });

  test("the card's Allow for a site whose setting holds no host (kept from before the site was declared): it goes live, and the site waits", async () => {
    const card = await heldCard("card-nohost", true);
    t.platform.revokeGrant(USER, "card-nohost", GRANT);
    // A value, so the card asks nothing for it, but one that names no site.
    t.platform.registry.setConfig("card-nohost", "SITE_URL", "not a site", USER.id);
    const done = await t.platform.approveBuild(WEB_USER, card.buildId, {});
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.ok(!t.platform.registry.grants("card-nohost").has(GRANT), "nothing stored for the site");
    assert.ok(!done.log.some((l) => l.includes("allowed with it") && l.includes(GRANT)), done.log.join("\n"));
    assert.ok(t.platform.readiness("card-nohost").pendingGrants.includes(GRANT), "the site waits");
  });

  test("a dormant Allow the card doesn't list: the first address typed on the card leaves the site waiting", async () => {
    const card = await heldCard("card-unlisted", false);
    await t.platform.approveBuild(WEB_USER, card.buildId, { settings: { SITE_URL: "https://example.com" } });
    assert.equal(t.platform.registry.config("card-unlisted").SITE_URL, "https://example.com");
    assert.ok(!t.platform.granted("card-unlisted").has(GRANT));
    assert.ok(t.platform.readiness("card-unlisted").pendingGrants.includes(GRANT), "the site waits for Allow");
  });
});

test("a quick change's Allow leaves a site whose setting names none waiting, and allows the rest it lists", async () => {
  const t = setup();
  const copy = siteCopy();
  try {
    await installFrom(t.platform, copy.dir);
    const builds = (t.platform as unknown as { d: { builds: { manifestOnlyModify(...a: unknown[]): Promise<{ buildId: string }> } } }).d.builds;
    const view = await builds.manifestOnlyModify(USER, ID, (m: { purpose: string }) => (m.purpose = `${m.purpose} Reworded.`), "reword", { approve: [GRANT, "host:api.example.org"] });
    assert.equal((await t.platform.settle(view.buildId)).status, "promoted");
    const stored = t.platform.registry.storedGrants(ID);
    assert.ok(stored.has("host:api.example.org"), "the plain site is allowed");
    assert.ok(!stored.has(GRANT), "no Allow for a site not named yet");
    assert.ok(t.platform.readiness(ID).pendingGrants.includes(GRANT), "it waits for the address");
  } finally {
    t.cleanup();
    copy.remove();
  }
});
