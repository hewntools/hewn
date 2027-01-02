// SPDX-License-Identifier: AGPL-3.0-or-later
// An ask to use an app that isn't installed has nothing to allow yet, on every screen that draws it: the Allow sheet
// beside asks that can be allowed, an update's Allow card, and a connection's own page. Each row keeps its words, says
// why it waits, and has no switch and no Deny or Allow.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { editJson, FIXTURES, installFrom, SEED, serve, setup } from "./helpers.ts";

const browser = findBrowser();
const RECORD = "capability:running-log/record_run@1";
const SEEDS = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
const until = (expr: string, ms = 10_000) => `new Promise((done, no) => {
  const end = Date.now() + ${ms};
  const look = () => { let v; try { v = ${expr}; } catch {} if (v) return done(v instanceof Node ? true : v); if (Date.now() > end) return no(new Error("never: " + ${JSON.stringify(expr)})); setTimeout(look, 50); };
  look();
})`;
/** A row's words, and what it has to press: switches and buttons. */
const rowOf = (list: string, words: string | RegExp) => `(() => {
  const li = [...document.querySelectorAll(${JSON.stringify(list)})].find((x) => ${typeof words === "string" ? `x.textContent.includes(${JSON.stringify(words)})` : `${words}.test(x.textContent)`});
  return li && { text: li.textContent, switches: li.querySelectorAll("input.switch").length, buttons: [...li.querySelectorAll("button")].map((b) => b.textContent) };
})()`;

describe("an ask to an app that isn't installed, on each screen", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let b: Awaited<ReturnType<typeof launchBrowser>>;
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>["page"]>>;
  let port: number;
  let held: string;

  const open = async (hash: string) => {
    page.clear();
    await page.goto(`http://hewn.localhost:${port}/${hash}`, 1500);
    await page.eval(until(`document.querySelector("main") && !document.querySelector("main .skeleton")`));
  };

  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    await installFrom(t.platform, SEED);
    // Run Feeder, which calls Running Log, with a site it also asks for.
    const feeder = mkdtempSync(join(tmpdir(), "hewn-feeder-"));
    cpSync(join(FIXTURES, "run-feeder"), feeder, { recursive: true });
    editJson(join(feeder, "app.json"), (m) => (m.requires.hosts = ["api.example.com"]));
    await installFrom(t.platform, feeder);
    // A connection that calls Running Log, set up and allowed.
    const conn = mkdtempSync(join(tmpdir(), "hewn-conn-"));
    cpSync(join(FIXTURES, "site-connection"), conn, { recursive: true });
    editJson(join(conn, "app.json"), (m) => {
      m.abi = "2.9";
      m.requires.apps = [{ id: "running-log", operations: ["record_run@1"] }];
    });
    await installFrom(t.platform, conn);
    t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://blog.example.com");
    t.platform.setSecret(USER, "site-connection", "API_KEY", "k");
    t.platform.approveGrants(USER, "site-connection");
    // Telegram, the Official connection.
    const preview = await t.platform.hubStage(USER, SEEDS, "telegram");
    const tg = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Telegram", sample: true })).buildId);
    assert.equal(tg.status, "promoted", tg.log.join("\n"));
    // An agent's change to UI Counter that asks to call Running Log and Telegram and reach a site, held for the owner.
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => (m.requires = { ...m.requires, apps: [{ id: "running-log", operations: ["record_run@1", "list_runs@1"] }, { id: "telegram", operations: ["send_message@2"] }], hosts: ["api.example.com"] })));
    const view = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "ui-counter", request: "feed runs" })).buildId);
    assert.equal(view.status, "review", view.log.join("\n"));
    held = view.buildId;
    // Then Running Log and Telegram removed for good.
    for (const id of ["running-log", "telegram"]) {
      t.platform.archive(USER, id);
      await t.platform.purge(USER, id, id);
    }
    b = await launchBrowser(browser!);
    page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
    await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 1000);
  });
  after(async () => {
    await b?.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a connection that signs in for its secret is set up through the Allow sheet: its secret is allowed with the rest", async () => {
    await installFrom(t.platform, join(FIXTURES, "login-connection"));
    await open("#/");
    await page.eval(`import("/app/grants.js").then((g) => { g.grantsSheet("login-connection"); return true; })`);
    await page.eval(until(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow" && !b.disabled)`));
    await page.eval(`([...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow").click(), true)`);
    // Its sign-in opens next, with what it fills allowed: nothing is left to ask.
    await page.eval(until(`[...document.querySelectorAll("dialog[open] input")].some((i) => i.type === "password" || /mail/i.test(i.name + i.getAttribute("aria-label")))`));
    assert.deepEqual([...t.platform.granted("login-connection")].sort(), ["host:login.example.com", "secret:TOKENS"]);
    assert.deepEqual(t.platform.leftAsked("login-connection"), []);
    await page.eval(`(document.querySelector("dialog[open]")?.close(), true)`);
  });

  test("the Allow sheet: the waiting rows in Info's order, no switch, why under each; the site beside them keeps its switch", async () => {
    await open("#/");
    await page.eval(`import("/app/grants.js").then((g) => { g.grantsSheet("run-feeder"); return true; })`);
    await page.eval(until(`document.querySelector("dialog[open] .request-rows")`));
    const rows = await page.eval<{ text: string; switches: number }[]>(
      `[...document.querySelectorAll("dialog[open] .request-rows > li")].map((li) => ({ text: li.textContent, switches: li.querySelectorAll("input.switch").length }))`,
    );
    assert.equal(rows.length, 3, JSON.stringify(rows));
    assert.match(rows[0].text, /Record run.*The app isn't installed\./);
    assert.match(rows[1].text, /List runs.*The app isn't installed\./);
    assert.match(rows[2].text, /api\.example\.com/);
    assert.deepEqual(rows.map((r) => r.switches), [0, 0, 1]);
    assert.equal(await page.eval<string>(`[...document.querySelectorAll("dialog[open] .sheet-title")].pop().textContent`), "Allow Run Feeder");
  });

  test("an update's Allow card: the waiting rows have no switch and say why, a connection as one; the site keeps its switch", async () => {
    page.clear();
    await page.goto(`http://hewn.localhost:${port}/#/b/${held}`, 1500);
    await page.eval(until(rowOf("li", "api.example.com"), 20_000));
    const site = await page.eval<{ switches: number }>(rowOf("li", "api.example.com"));
    const waits = await page.eval<{ text: string; switches: number; buttons: string[] }>(rowOf("li", "Record run"));
    assert.equal(site.switches, 1);
    assert.match(waits.text, /Use Running Log.*The app isn't installed\./, "named, not by its id");
    assert.deepEqual([waits.switches, waits.buttons], [0, []]);
    const connection = await page.eval<{ text: string; switches: number }>(rowOf("li", "Send message"));
    assert.match(connection.text, /Telegram.*The connection isn't installed\./);
    assert.doesNotMatch(connection.text, /telegram/, "named, not by its id");
    assert.equal(connection.switches, 0);
  });

  test("a connection's page: the waiting row has no Deny or Allow, and says the app isn't installed", async () => {
    await open("#/c/site-connection");
    await page.eval(until(rowOf(".allowed-rows > li", /running log|running-log/i)));
    const row = await page.eval<{ text: string; buttons: string[] }>(rowOf(".allowed-rows > li", /running log|running-log/i));
    assert.match(row.text, /Running Log.*The app isn't installed\./, "named, not by its id");
    assert.deepEqual(row.buttons, [], "nothing to press");
  });

  test("Running Log installed while the sheet and the card are open: Allow gives only what they showed", async () => {
    // The sheet: drawn with the site to allow and Running Log waiting, then Running Log comes back, then Allow.
    await open("#/");
    await page.eval(`import("/app/grants.js").then((g) => { g.grantsSheet("run-feeder"); return true; })`);
    await page.eval(until(`document.querySelector("dialog[open] .request-rows")`));
    await installFrom(t.platform, SEED);
    await page.eval(`([...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow").click(), true)`);
    const said = await page.eval<string>(until(`[...document.querySelectorAll(".toast")].map((x) => x.textContent.trim()).find((x) => x.includes("asks for more"))`));
    assert.match(said, /Run Feeder asks for more now\.$/);
    assert.deepEqual([...t.platform.granted("run-feeder")], ["host:api.example.com"], "only the site it showed");
    // The sheet opens again with what it asks now: Running Log's rows, each with its switch.
    const reopened = await page.eval<number[]>(until(`(() => { const rows = [...document.querySelectorAll("dialog[open] .request-rows > li")]; return rows.length === 2 && rows.map((li) => li.querySelectorAll("input.switch").length); })()`));
    assert.deepEqual(reopened, [1, 1]);
    await page.eval(`([...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow").click(), true)`);
    await page.eval(until(`!document.querySelector("dialog[open]")`));
    assert.ok(t.platform.granted("run-feeder").has(RECORD), "allowed once shown");
    // The card: drawn with Running Log waiting, then Running Log comes back, then Allow.
    t.platform.archive(USER, "running-log");
    await t.platform.purge(USER, "running-log", "running-log");
    page.clear();
    await page.goto(`http://hewn.localhost:${port}/#/b/${held}`, 1500);
    await page.eval(until(rowOf("li", "Record run"), 20_000));
    await installFrom(t.platform, SEED);
    await page.eval(`([...document.querySelectorAll("button.primary")].find((b) => b.textContent === "Allow").click(), true)`);
    const refused = await page.eval<string>(until(`[...document.querySelectorAll(".toast")].map((x) => x.textContent.trim()).find((x) => x.includes("asks for changed"))`));
    assert.equal(refused, "What it asks for changed.");
    assert.equal(t.platform.getBuild(USER, held).status, "review", "nothing went live");
    // Drawn again from now: Running Log's row has its switch.
    const again = await page.eval<{ switches: number }>(until(`(() => { const r = ${rowOf("li", "Record run")}; return r && r.switches === 1 && r; })()`));
    assert.equal(again.switches, 1);
  });

  test("an update's Allow refused for another reason says it, and the card isn't fetched and drawn again", async () => {
    // Another change, held; turned down elsewhere while its card is open.
    t.queue((ws) => editJson(join(ws, "app.json"), (m) => (m.requires = { ...m.requires, hosts: ["api.example.net"] })));
    const other = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "ui-counter", request: "reach another site" })).buildId);
    assert.equal(other.status, "review", other.log.join("\n"));
    page.clear();
    await page.goto(`http://hewn.localhost:${port}/#/b/${other.buildId}`, 1500);
    await page.eval(until(rowOf("li", "api.example.net"), 20_000));
    await t.platform.rejectBuild(USER, other.buildId);
    // Its fetches of the build from here on.
    await page.eval(`(() => { const f = window.fetch; window.__builds = 0; window.fetch = (u, o) => (String(u).endsWith(${JSON.stringify(`/api/builds/${other.buildId}`)}) && window.__builds++, f(u, o)); return true; })()`);
    await page.eval(`([...document.querySelectorAll("button.primary")].find((b) => b.textContent === "Allow").click(), true)`);
    const said = await page.eval<string>(until(`[...document.querySelectorAll(".toast")].map((x) => x.textContent.trim()).find((x) => x.includes("isn't waiting for review"))`));
    assert.match(said, /isn't waiting for review/);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(await page.eval<number>("window.__builds"), 0, "not fetched again: only \"What it asks for changed.\" draws it again");
  });
});
