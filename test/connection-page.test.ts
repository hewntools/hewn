// SPDX-License-Identifier: AGPL-3.0-or-later
// #674 A connection's page: the service's site (`link`, ABI 2.9) under its name, and when its key was set.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { type CapabilityManifest, validateManifest } from "@hewntools/core/manifest.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const op = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: { type: "object" }, sideEffect: "read", ...extra });
const healthOp = op("health", { outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "expired", "broken"] } } } });
const connection = (extra: Record<string, unknown> = {}): CapabilityManifest =>
  ({ id: "x", name: "X", purpose: "p", abi: "2.9", kind: "connection", requires: { secrets: [{ name: "API_TOKEN", description: "t" }] }, operations: [healthOp, op("get")], ...extra }) as CapabilityManifest;

describe("a connection's link", () => {
  test("an https address is taken from ABI 2.9", () => {
    assert.deepEqual(validateManifest(connection({ link: "https://telegram.org" }), "x"), []);
  });

  test("an older ABI is told to declare 2.9", () => {
    assert.match(validateManifest(connection({ abi: "2.8", link: "https://telegram.org" }), "x").join("\n"), /"link".*2\.9/);
  });

  test("anything but an https address is refused", () => {
    for (const link of ["http://telegram.org", "telegram.org", "javascript:alert(1)", "https://a b.org"]) assert.notDeepEqual(validateManifest(connection({ link }), "x"), [], link);
  });

  test("each Official connection names its service's site", () => {
    const seeds = join(import.meta.dirname, "..", "seeds");
    const checked: string[] = [];
    for (const dir of readdirSync(seeds)) {
      // A folder without a manifest isn't an app; a manifest that doesn't read fails here.
      const file = join(seeds, dir, "app.json");
      if (!existsSync(file)) continue;
      const m: CapabilityManifest = JSON.parse(readFileSync(file, "utf8"));
      if (m.kind !== "connection") continue;
      assert.match(m.link ?? "", /^https:\/\/\S+$/, dir);
      checked.push(dir);
    }
    // With no connection read (a manifest renamed, say), nothing was checked.
    assert.ok(checked.length > 0, "no Official connection was read");
  });
});

describe("when a connection's key was set", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  const keyItem = () => t.platform.authorization("secret-echo").items.find((i) => i.kind === "secret")!;

  test("never set: null; set: the time of the last time, never the value", async () => {
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    assert.equal(keyItem().setAt, null);
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok-12345678");
    const first = keyItem().setAt;
    assert.ok(first && !Number.isNaN(Date.parse(first)), String(first));
    await new Promise((r) => setTimeout(r, 5));
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok-87654321");
    const second = keyItem().setAt!;
    assert.ok(second > first, `${second} after ${first}`);
    assert.ok(!JSON.stringify(t.platform.authorization("secret-echo")).includes("tok-8765"));
  });
});

const browser = process.platform === "darwin" ? findBrowser() : undefined;

describe("a connection's page in a browser", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let dir: string;
  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    // Site Connection, naming its service's site.
    dir = mkdtempSync(join(tmpdir(), "hewn-site-connection-"));
    cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, abi: "2.9", link: "https://www.example.com/account?ref=Sign%20in%20here" }));
    await installFrom(t.platform, dir);
    t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "site-connection");
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  /** What the page shows, once its health line has been drawn. */
  const read = `new Promise((done) => {
    const look = () => {
      const line = document.querySelector(".info-head .col > .row.tight");
      if (!line || line.querySelector(".skeleton")) return setTimeout(look, 50);
      const cols = [...document.querySelectorAll(".info-sections > .info-col")].map((c) => [...c.querySelectorAll(":scope > section .info-section-head .eyebrow")].map((e) => e.textContent));
      const allowed = [...document.querySelectorAll(".info-section")].find((s) => s.querySelector(".eyebrow")?.textContent === "Allowed to");
      const key = allowed?.querySelector(".list > li");
      const settings = [...document.querySelectorAll(".info-section")].find((s) => s.querySelector(".eyebrow")?.textContent === "Settings");
      done({
        cols,
        head: line.innerText,
        link: document.querySelector(".info-head .connection-link")?.textContent ?? null,
        key: key && { name: key.querySelector(".grow > :first-child")?.textContent, sub: key.querySelector(".sub")?.textContent, button: [...key.querySelectorAll("button")].at(-1)?.textContent, primary: !!key.querySelector("button.primary"), revoke: [...key.querySelectorAll("button")].some((b) => b.textContent === "Revoke") },
        site: allowed?.querySelector(".list > li:nth-child(2) .grow")?.innerText ?? null,
        boxes: [...(settings?.querySelectorAll(".form-grid > label.field") ?? [])].map((f) => [f.querySelector(".label")?.textContent, f.querySelector("input")?.value]),
        buttons: [...(settings?.querySelectorAll("button") ?? [])].map((b) => b.textContent),
      });
    };
    look();
  })`;

  test("Settings right below Allowed to; the key set, with Replace…; the settings as boxes; the service's site under its name; a refused key says Refused", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);

      t.platform.setSecret(USER, "site-connection", "API_KEY", "good-key-1234");
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      const ok = await page.eval<any>(read);
      assert.deepEqual(ok.cols, [["Operations", "Allowed to", "Settings", "Agents"], ["Used by", "Recent calls"]]);
      // Its host, whatever else the address says.
      assert.equal(ok.link, "example.com ↗");
      assert.match(ok.head, /^Connected/);
      assert.equal(ok.key.name, "Site Connection secret");
      assert.match(ok.key.sub, /^Set \d{1,2} \w+|^Set \w+ \d{1,2}/);
      assert.deepEqual([ok.key.button, ok.key.primary, ok.key.revoke], ["Replace…", false, true], "Revoke beside Replace…");
      assert.equal(ok.site, "example.com");
      assert.deepEqual(ok.boxes, [["The site's base URL", "https://example.com"]], "named by its description, not its variable");
      assert.deepEqual(ok.buttons, []);

      // A box saves when it's left: no Save.
      await page.eval(`(() => { const i = document.querySelector(".form-grid input"); i.value = "https://example.org"; i.dispatchEvent(new Event("change")); })()`);
      for (let i = 0; i < 40 && t.platform.registry.config("site-connection").SITE_URL !== "https://example.org"; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.platform.registry.config("site-connection").SITE_URL, "https://example.org");
      // Another site: the save took its Allow off, and the Allow sheet opens at once with the new site (the owner, 2027-01-01).
      await page.eval(until(`[...document.querySelectorAll("dialog[open] button")].some((b) => b.textContent === "Allow")`));
      assert.match(await page.eval<string>(`document.querySelector("dialog[open]").textContent`), /example\.org/);
      assert.equal(t.platform.registry.grants("site-connection").has("host:config:SITE_URL"), false);
      // Under it, the page says so as for any site not allowed: Set up in the head, Allow on the site's row.
      assert.deepEqual(await page.eval<[string, string | undefined]>(`[document.querySelector(".info-head button.primary")?.textContent, [...document.querySelectorAll(".allowed-rows > li")].find((li) => li.textContent.includes("example.org"))?.querySelector("button.primary")?.textContent]`), ["Set up", "Allow"]);
      await page.eval(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow").click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      for (let i = 0; i < 40 && !t.platform.registry.grants("site-connection").has("host:config:SITE_URL"); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.platform.readiness("site-connection").ready, true, "Allow in the sheet allows the new site");
      // The owner left the box for Connections before the save ended: the sheet opens over Connections, and Not now leaves
      // Connections saying the connection needs setup (drawn again, not as it was before the save).
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      await page.eval(until(`document.querySelector(".form-grid input")`));
      await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => (o?.method === "PUT" && String(u).includes("/config/") ? new Promise((r) => setTimeout(r, 800)).then(() => f(u, o)) : f(u, o)); const i = document.querySelector(".form-grid input"); i.value = "https://example.net"; i.dispatchEvent(new Event("change")); location.hash = "#/connections"; })()`);
      await page.eval(until(`location.hash === "#/connections" && [...document.querySelectorAll("dialog[open] button")].some((b) => b.textContent === "Not now")`));
      assert.match(await page.eval<string>(`document.querySelector("dialog[open]").textContent`), /example\.net/);
      await page.eval(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Not now").click()`);
      await page.eval(until(`!document.querySelector("dialog[open]") && /Needs setup/.test(document.querySelector("main")?.innerText ?? "")`));
      assert.equal(t.platform.registry.grants("site-connection").has("host:config:SITE_URL"), false, "Not now: the site waits");
      // A second address typed while the site waits: nothing more to take off, and the sheet asks for the new one.
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      await page.eval(until(`document.querySelector(".form-grid input")`));
      await page.eval(`(() => { const i = document.querySelector(".form-grid input"); i.value = "https://example.info"; i.dispatchEvent(new Event("change")); })()`);
      await page.eval(until(`[...document.querySelectorAll("dialog[open] button")].some((b) => b.textContent === "Not now")`));
      assert.match(await page.eval<string>(`document.querySelector("dialog[open]").textContent`), /example\.info/);
      await page.eval(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Not now").click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.org");
      t.platform.approveGrant(USER, "site-connection", "host:config:SITE_URL");

      // The service refuses the key: Refused under the name, who refused it on the key's row, and Replace… its main button.
      t.platform.setSecret(USER, "site-connection", "API_KEY", "expired");
      await page.goto(`http://hewn.localhost:${port}/#/`, 500);
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      const refused = await page.eval<any>(read);
      // No detail from the check: Refused, then when it ran (an old refusal told from a new one).
      assert.match(refused.head, /^Refused\nCheck again\nChecked .+$/);
      // Said once, under the name: Operations has no health row besides.
      assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".info-section .list > li")].some((li) => li.textContent.startsWith("health"))`), false);
      assert.equal(refused.key.sub, "Refused by Site Connection");
      assert.deepEqual([refused.key.button, refused.key.primary], ["Replace…", true]);
      assert.deepEqual(page.errors, []);
      // Connections says it in the same word.
      await page.goto(`http://hewn.localhost:${port}/#/connections`, 1500);
      await page.eval(`new Promise((done) => { const look = () => { const p = [...document.querySelectorAll(".account-row")].find((r) => r.textContent.includes("Site Connection"))?.querySelector(".account-state"); p ? done(true) : setTimeout(look, 50); }; look(); })`);
      assert.equal(await page.eval<string>(`[...document.querySelectorAll(".account-row")].find((r) => r.textContent.includes("Site Connection")).querySelector(".account-state").textContent`), "Refused");
      // "expired" is in the fixture's code: a stored key that a file holds would stop the next install.
      t.platform.setSecret(USER, "site-connection", "API_KEY", "good-key-1234");
    } finally {
      await b.close();
    }
  });

  test("refused with one secret: what the check said (it can say what to do) and when it ran under Refused; the key's row says who refused it", async () => {
    const one = mkdtempSync(join(tmpdir(), "hewn-one-key-"));
    cpSync(join(FIXTURES, "site-connection"), one, { recursive: true });
    const m = JSON.parse(readFileSync(join(one, "app.json"), "utf8"));
    writeFileSync(join(one, "app.json"), JSON.stringify({ ...m, id: "one-key", name: "One Key" }));
    const src = join(one, "src", "index.ts");
    writeFileSync(src, readFileSync(src, "utf8").replace(`{ status: "expired" }`, `{ status: "expired", detail: "The secret is for @new_bot, not for @old_bot of your chat." }`));
    await installFrom(t.platform, one);
    rmSync(one, { recursive: true, force: true });
    t.platform.setConfig(USER, "one-key", "SITE_URL", "https://example.com");
    t.platform.setSecret(USER, "one-key", "API_KEY", "expired");
    t.platform.approveGrants(USER, "one-key");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/one-key`, 1000);
      const seen = await page.eval<any>(read);
      assert.match(seen.head, /^Refused\nCheck again\nThe secret is for @new_bot, not for @old_bot of your chat\.\nChecked .+$/);
      assert.equal(seen.key.sub, "Refused by One Key");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      // "expired" is in the fixture's code: a stored key that a file holds would stop the next install.
      t.platform.setSecret(USER, "one-key", "API_KEY", "good-key-1234");
    }
  });

  test("refused with two secrets: no row says which, so the head says what the check found under Refused, then when it ran", async () => {
    const two = mkdtempSync(join(tmpdir(), "hewn-two-keys-"));
    cpSync(join(FIXTURES, "site-connection"), two, { recursive: true });
    const m = JSON.parse(readFileSync(join(two, "app.json"), "utf8"));
    writeFileSync(join(two, "app.json"), JSON.stringify({ ...m, id: "two-keys", name: "Two Keys", requires: { ...m.requires, secrets: [...m.requires.secrets, { name: "OTHER_KEY", description: "Another key" }] } }));
    const src = join(two, "src", "index.ts");
    writeFileSync(src, readFileSync(src, "utf8").replace(`{ status: "expired" }`, `{ status: "expired", detail: "The service refused the other key." }`));
    await installFrom(t.platform, two);
    rmSync(two, { recursive: true, force: true });
    t.platform.setConfig(USER, "two-keys", "SITE_URL", "https://example.com");
    t.platform.setSecret(USER, "two-keys", "API_KEY", "expired");
    t.platform.setSecret(USER, "two-keys", "OTHER_KEY", "other-1234");
    t.platform.approveGrants(USER, "two-keys");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/two-keys`, 1000);
      const head = (await page.eval<any>(read)).head;
      assert.match(head, /^Refused\nCheck again\nThe service refused the other key\.\nChecked .+$/);
      assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".info-section .list > li")].some((li) => li.textContent.startsWith("health"))`), false);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      // "expired" is in the fixture's code: a stored key that a file holds would stop the next install.
      t.platform.setSecret(USER, "two-keys", "API_KEY", "good-key-1234");
    }
  });

  /** Waits in the page until an expression is true (or throws after a few seconds). */
  const until = (expr: string) => `new Promise((done, fail) => { const end = Date.now() + 8000; const look = () => { if (${expr}) return done(true); if (Date.now() > end) return fail(new Error("waited for: " + ${JSON.stringify(expr)})); setTimeout(look, 50); }; look(); })`;
  const rowWith = (text: string) => `[...document.querySelectorAll(".info-section .list > li")].find((li) => li.textContent.includes(${JSON.stringify(text)}))`;
  const press = (within: string, name: string) => `[...(${within})?.querySelectorAll("button") ?? []].find((b) => b.textContent === ${JSON.stringify(name)}).click()`;

  test("the owner on an app's page when the save answers: the Allow sheet opens over it, and the app's screen isn't loaded again", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "site-connection");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1500);
      await page.eval(until(`document.querySelector(".form-grid input")`));
      // The save held back until the app's page is up, so it answers there.
      await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => (o?.method === "PUT" && String(u).includes("/config/") ? new Promise((r) => setTimeout(r, 2000)).then(() => f(u, o)) : f(u, o)); const i = document.querySelector(".form-grid input"); i.value = "https://example.net"; i.dispatchEvent(new Event("change")); location.hash = "#/app/ui-counter"; })()`);
      await page.eval(until(`location.hash === "#/app/ui-counter" && document.querySelector("iframe.app-frame")`));
      await page.eval(`window.__frame = document.querySelector("iframe.app-frame")`);
      await page.eval(until(`[...document.querySelectorAll("dialog[open] button")].some((b) => b.textContent === "Not now")`));
      assert.match(await page.eval<string>(`document.querySelector("dialog[open]").textContent`), /example\.net/);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(await page.eval<boolean>(`document.querySelector("iframe.app-frame") === window.__frame`), true, "the same screen under the sheet");
      await page.eval(`[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Not now").click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(await page.eval<boolean>(`document.querySelector("iframe.app-frame") === window.__frame`), true, "and after it closes");
      assert.equal(t.platform.registry.grants("site-connection").has("host:config:SITE_URL"), false, "the site waits");
    } finally {
      await b.close();
      t.platform.setConfig(USER, "site-connection", "SITE_URL", "https://example.org");
      t.platform.approveGrants(USER, "site-connection");
    }
  });

  test("a site from a setting with no address: its row has no Deny, Allow or dot, says so, with Set…, which opens the sheet with the address box; a value that names no site reads the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-no-address-"));
    cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, id: "no-address", name: "No Address" }));
    await installFrom(t.platform, dir);
    rmSync(dir, { recursive: true, force: true });
    t.platform.setSecret(USER, "no-address", "API_KEY", "good-key-1");
    t.platform.approveGrant(USER, "no-address", "secret:API_KEY");
    const site = `document.querySelector(".allowed-rows > li:nth-child(2)")`;
    const box = `document.querySelector("dialog[open] input:not([type=checkbox]):not([type=password])")`;
    const sheetButton = (name: string) => `[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === ${JSON.stringify(name)})`;
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      /** The site's row: its ask, its line, its buttons. */
      const readRow = async () => {
        await page.eval(until(`${site}?.querySelector(".sub")`));
        return page.eval<[string, string, string[]]>(`[${site}.querySelector(".grow > :first-child").textContent, ${site}.querySelector(".sub").textContent, [...${site}.querySelectorAll("button")].map((b) => b.textContent)]`);
      };
      await page.goto(`http://hewn.localhost:${port}/#/c/no-address`, 1500);
      const row = await readRow();
      assert.match(row[0], /^Reach /, "the ask, as the setting names the site");
      assert.deepEqual(row.slice(1), ["No site address is set yet.", ["Set…"]]);
      // Nothing waits on a row, so no row keeps a dot's room: the tags line up under the section's name. The dot is on
      // the setting's box.
      assert.equal(await page.eval<number>(`document.querySelectorAll(".allowed-rows .dot").length`), 0);
      // Set up with the box left empty: nothing to allow, so the button saves, and it waits for a value.
      await page.eval(`[...document.querySelectorAll(".info-head button")].find((b) => b.textContent === "Set up").click()`);
      await page.eval(until(sheetButton("Save")));
      assert.equal(await page.eval<boolean>(`${sheetButton("Save")}.disabled`), true);
      await page.eval(`${sheetButton("Not now")}.click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      assert.ok(!t.platform.registry.grants("no-address").has("host:config:SITE_URL"));
      // Set… on the row: the sheet with the address box; the address and its Allow in one step.
      await page.eval(press(site, "Set…"));
      await page.eval(until(box));
      await page.eval(`(() => { const i = ${box}; i.value = "https://example.com"; i.dispatchEvent(new Event("input")); })()`);
      await page.eval(until(`${sheetButton("Allow")} && !${sheetButton("Allow")}.disabled`));
      await page.eval(`${sheetButton("Allow")}.click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      for (let i = 0; i < 40 && !t.platform.granted("no-address").has("host:config:SITE_URL"); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.platform.registry.config("no-address").SITE_URL, "https://example.com");
      assert.ok(t.platform.granted("no-address").has("host:config:SITE_URL"), "allowed in the same step");
      // A value that names no site (kept from before the site was declared) reads the same, and Set… shows the box.
      t.platform.revokeGrant(USER, "no-address", "host:config:SITE_URL");
      t.platform.registry.setConfig("no-address", "SITE_URL", "not a site", USER.id);
      await page.goto(`http://hewn.localhost:${port}/#/`, 500);
      await page.goto(`http://hewn.localhost:${port}/#/c/no-address`, 1500);
      assert.deepEqual((await readRow()).slice(1), ["No site address is set yet.", ["Set…"]]);
      // Its box holds a value, so it isn't marked: the site's row, where Set… is, has the warn dot instead.
      assert.equal(await page.eval<boolean>(`!!${site}.querySelector(".dot.warn")`), true, "the dot on the site's row");
      assert.equal(await page.eval<number>(`document.querySelectorAll(".form-grid .dot").length`), 0, "none on the box");
      await page.eval(press(site, "Set…"));
      await page.eval(until(box));
      assert.equal(await page.eval<string>(`${box}.value`), "", "an empty box, for the address");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });

  test("an app's page: a site from a setting that is empty says the fact alone under the setting's Set… row; after a no, the notice has Set…, which opens the sheet with the box", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-app-site-"));
    cpSync(join(FIXTURES, "own-widget"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, id: "app-site", name: "App Site", config: [{ name: "SITE_URL", description: "Blog address, e.g. https://example.com" }], requires: { hosts: ["config:SITE_URL"] } }));
    await installFrom(t.platform, dir);
    rmSync(dir, { recursive: true, force: true });
    const rows = `[...document.querySelectorAll(".info-section .list > li")]`;
    const siteRow = `${rows}.find((li) => li.textContent.includes("No site address is set yet."))`;
    const settingRow = `${rows}.find((li) => li.querySelector(".pill")?.textContent === "Setting")`;
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/app-site`, 1500);
      await page.eval(until(siteRow));
      assert.deepEqual(await page.eval<string[]>(`[...${settingRow}.querySelectorAll("button")].map((b) => b.textContent)`), ["Set…"], "the setting's own row, with Set…");
      // The setting and its site are one box to fill: one thing.
      assert.ok(await page.eval<boolean>(`[...document.querySelectorAll(".info-notice")].some((n) => n.textContent.includes("This app needs 1 thing from you before it can run."))`));
      assert.deepEqual(await page.eval<[string[], boolean, boolean]>(`[[...${siteRow}.querySelectorAll("button")].map((b) => b.textContent), !!${siteRow}.querySelector(".dot.slot"), !!${siteRow}.querySelector(".dot.warn")]`), [[], true, false], "the fact alone, with an empty dot's room and no dot");
      // The room lines its tag up under the setting's.
      const x = (row: string) => page.eval<number>(`${row}.querySelector(".pill, .tag").getBoundingClientRect().left`);
      assert.equal(await x(siteRow), await x(settingRow));
      assert.equal(await page.eval<string>(`getComputedStyle(${siteRow}.querySelector(".dot.slot")).visibility`), "hidden", "room, not a dot");
      // A value that names no site: the setting's Set… row shows for it too, as readiness counts it missing.
      t.platform.registry.setConfig("app-site", "SITE_URL", "not a site", USER.id);
      await page.goto(`http://hewn.localhost:${port}/#/`, 500);
      await page.goto(`http://hewn.localhost:${port}/#/c/app-site`, 1500);
      await page.eval(until(`${siteRow} && ${settingRow}`));
      // After a no to the site: the notice keeps its words, with Set… in place of Allow.
      t.platform.declineGrant(USER, "app-site", "host:config:SITE_URL");
      await page.goto(`http://hewn.localhost:${port}/#/`, 500);
      await page.goto(`http://hewn.localhost:${port}/#/c/app-site`, 1500);
      const notice = `[...document.querySelectorAll(".info-notice")].find((n) => n.textContent.includes("isn't allowed, so this app can't run."))`;
      await page.eval(until(notice));
      // The site named as its row names it ("Reach your blog"), not by its state.
      const ask = await page.eval<string>(`${siteRow}.querySelector(".grow > :first-child").textContent`);
      assert.equal(ask, "Reach your blog");
      assert.equal(await page.eval<string>(`${notice}.querySelector(".grow").textContent`), `Reaching ${ask.slice(6)} isn't allowed, so this app can't run.`);
      assert.deepEqual(await page.eval<string[]>(`[...${notice}.querySelectorAll("button")].map((b) => b.textContent)`), ["Ask builder to work without it", "Set…"]);
      assert.equal(await page.eval<boolean>(`[...${notice}.querySelectorAll("button")].at(-1).classList.contains("primary")`), true);
      await page.eval(press(notice, "Set…"));
      const box = `document.querySelector("dialog[open] input:not([type=checkbox]):not([type=password])")`;
      await page.eval(until(box));
      // A no to no site isn't a no to the site typed now: its switch is on, the button allows, and the site is allowed.
      assert.equal(await page.eval<boolean>(`[...document.querySelectorAll("dialog[open] input.switch")].every((s) => s.checked)`), true);
      await page.eval(`(() => { const i = ${box}; i.value = "https://blog.example.com"; i.dispatchEvent(new Event("input")); })()`);
      const allow = `[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow")`;
      await page.eval(until(`${allow} && !${allow}.disabled`));
      await page.eval(`${allow}.click()`);
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      for (let i = 0; i < 40 && !t.platform.granted("app-site").has("host:config:SITE_URL"); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(t.platform.granted("app-site").has("host:config:SITE_URL"), "allowed, not said no to");
      assert.deepEqual(t.platform.readiness("app-site").declinedGrants ?? [], []);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });

  describe("an Allow given before any address covers no site: the setup sheet lists the site, and only an Allow with its row on allows it", () => {
    /** A connection allowed before it had an address (grant stored, box empty); `plain`: a second, plain host beside it. */
    const make = async (id: string, plain: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-sheet-sites-"));
      cpSync(join(FIXTURES, "site-connection"), dir, { recursive: true });
      const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
      writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, id, name: id, requires: { ...m.requires, hosts: [...m.requires.hosts, ...(plain ? ["api.example.net"] : [])] } }));
      await installFrom(t.platform, dir);
      rmSync(dir, { recursive: true, force: true });
      // Kept from before 0.5.1, when an Allow could be given with the address box empty.
      t.platform.registry.approveGrant(id, "host", "config:SITE_URL", USER.id);
      t.platform.setSecret(USER, id, "API_KEY", "good-key-1");
      t.platform.approveGrant(USER, id, "secret:API_KEY");
    };
    const siteRow = `[...document.querySelectorAll("dialog[open] li")].find((li) => li.querySelector("input.switch") && !li.textContent.includes("api.example.net"))`;
    const button = `[...document.querySelectorAll("dialog[open] button")].find((b) => /^(Allow|Deny|Save)$/.test(b.textContent))`;
    /** Set up opened, the address typed; `off`: the switches turned off first. What the button said, then pressed. */
    const press = async (id: string, off: ("site" | "plain")[]) => {
      const port = (server.address() as AddressInfo).port;
      const b = await launchBrowser(browser!);
      try {
        const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
        await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
        await page.goto(`http://hewn.localhost:${port}/#/c/${id}`, 1500);
        await page.eval(until(`[...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Set up")`));
        await page.eval(`[...document.querySelectorAll(".info-head button")].find((b) => b.textContent === "Set up").click()`);
        await page.eval(until(`document.querySelector("dialog[open] input:not([type=checkbox]):not([type=password])")`));
        const listed = await page.eval<boolean>(`!!${siteRow}`);
        await page.eval(`(() => { const i = document.querySelector("dialog[open] input:not([type=checkbox]):not([type=password])"); i.value = "https://example.com"; i.dispatchEvent(new Event("input")); })()`);
        if (off.includes("site") && listed) await page.eval(`${siteRow}.querySelector("input.switch").click()`);
        if (off.includes("plain")) await page.eval(`[...document.querySelectorAll("dialog[open] li")].find((li) => li.textContent.includes("api.example.net")).querySelector("input.switch").click()`);
        await page.eval(until(`${button} && !${button}.disabled`));
        const said = await page.eval<string>(`${button}.textContent`);
        await page.eval(`${button}.click()`);
        await page.eval(until(`!document.querySelector("dialog[open]")`));
        assert.equal(t.platform.registry.config(id).SITE_URL, "https://example.com", "the address is saved, whatever the press");
        return { said, listed };
      } finally {
        await b.close();
      }
    };
    const allowed = (id: string) => t.platform.granted(id).has("host:config:SITE_URL");

    test("Deny, every switch off: the site isn't allowed", async () => {
      await make("sheet-deny", true);
      assert.deepEqual(await press("sheet-deny", ["site", "plain"]), { said: "Deny", listed: true });
      assert.equal(allowed("sheet-deny"), false);
    });
    test("only the setting to fill, as the sheet saw it before: the site's row is there, so the button asks, and no Save allows it", async () => {
      await make("sheet-save", false);
      assert.deepEqual(await press("sheet-save", []), { said: "Allow", listed: true });
      assert.equal(allowed("sheet-save"), true, "allowed by the Allow press, with its row on");
    });
    test("Allow with the site's row off: the plain host is allowed, the site waits", async () => {
      await make("sheet-off", true);
      assert.deepEqual(await press("sheet-off", ["site"]), { said: "Allow", listed: true });
      assert.equal(allowed("sheet-off"), false);
      assert.ok(t.platform.granted("sheet-off").has("host:api.example.net"));
      assert.equal(t.platform.readiness("sheet-off").ready, false);
    });
    test("Allow with the site's row on: allowed in one step, and ready", async () => {
      await make("sheet-on", true);
      assert.deepEqual(await press("sheet-on", []), { said: "Allow", listed: true });
      assert.equal(allowed("sheet-on"), true);
      assert.equal(t.platform.readiness("sheet-on").ready, true);
    });
  });

  test("Replace… sets the key alone: a site the owner said no to stays so; Deny and Allow on a site's row; a setting that can't be saved says so; a phone stacks it left column first: Operations, Allowed to, Settings, Agents, then Used by, Recent calls", async () => {
    const two = mkdtempSync(join(tmpdir(), "hewn-two-sites-"));
    cpSync(join(FIXTURES, "site-connection"), two, { recursive: true });
    const m = JSON.parse(readFileSync(join(two, "app.json"), "utf8"));
    writeFileSync(join(two, "app.json"), JSON.stringify({ ...m, id: "two-sites", name: "Two Sites", requires: { ...m.requires, hosts: [...m.requires.hosts, "api.example.net"] } }));
    await installFrom(t.platform, two);
    rmSync(two, { recursive: true, force: true });
    t.platform.setConfig(USER, "two-sites", "SITE_URL", "https://example.com");
    t.platform.approveGrant(USER, "two-sites", "host:config:SITE_URL");
    t.platform.setSecret(USER, "two-sites", "API_KEY", "good-key-1");
    // Set as Set up sets it: allowed too (a stored secret that isn't allowed says "Not allowed", with Allow).
    t.platform.approveGrant(USER, "two-sites", "secret:API_KEY");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/two-sites`, 1500);
      const site = rowWith("api.example.net");
      // The page's draws from here, a new Settings grid each, for the snapshot below.
      await page.eval(`(() => { window.__draws = 0; let grid = null; new MutationObserver(() => { const now = document.querySelector(".form-grid"); if (now && now !== grid) (grid = now), window.__draws++; }).observe(document.body, { subtree: true, childList: true }); })()`);

      // Deny: the row says so, and nothing is allowed. Pressed once the page is drawn: a slow first draw left no Deny to
      // press.
      await page.eval(until(`[...(${site})?.querySelectorAll("button") ?? []].some((b) => b.textContent === "Deny")`));
      await page.eval(press(site, "Deny"));
      await page.eval(until(`${site}?.textContent.includes("Not allowed")`));
      assert.ok(!t.platform.granted("two-sites").has("host:api.example.net"));
      assert.equal(await page.eval<boolean>(`!!${site}?.querySelector(".dot.warn")`), false, "a no has no dot, as on Info");

      // Replace… opens the key's sheet; saving a new key leaves the site as the owner left it.
      await page.eval(`window.__beforeReplace = document.querySelector(".form-grid")`);
      await page.eval(press(rowWith("Two Sites secret"), "Replace…"));
      await page.eval(until(`document.querySelector("dialog[open] input[type=password]")`));
      await page.eval(`(() => { const i = document.querySelector("dialog[open] input[type=password]"); i.value = "good-key-2"; i.dispatchEvent(new Event("input")); [...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Save").click(); })()`);
      // Not ready while a site it asks for is refused, so its health can't check the secret: it's saved, the toast says
      // so, and the sheet closes.
      await page.eval(until(`[...document.querySelectorAll(".toast")].some((x) => x.textContent.includes("Two Sites secret saved"))`));
      await page.eval(until(`!document.querySelector("dialog[open]")`));
      assert.equal(t.platform.readiness("two-sites").pendingGrants.join(), "host:api.example.net");
      // The sheet draws the page again as it closes: that draw is in before Allow is pressed, so it can't land over the
      // page Allow draws, and what's typed in it after.
      await page.eval(until(`document.querySelector(".form-grid") !== window.__beforeReplace && ${site}?.textContent.includes("Not allowed")`));
      assert.ok(!t.platform.granted("two-sites").has("host:api.example.net"), "replacing the key allowed a site the owner said no to");

      // Allow, from the row. It ends by drawing the whole page again, and what's typed in a box before that draw lands
      // is lost with the page it was typed in: the box is typed in once Allow's draw is in.
      await page.eval(`window.__beforeAllow = document.querySelector(".form-grid")`);
      await page.eval(press(site, "Allow"));
      for (let i = 0; i < 80 && !t.platform.granted("two-sites").has("host:api.example.net"); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(t.platform.granted("two-sites").has("host:api.example.net"));
      await page.eval(until(`document.querySelector(".form-grid") !== window.__beforeAllow && ${site} && !${site}.textContent.includes("Not allowed")`));

      // A setting a site is read from that names no site isn't saved: its box turns red, with Try again.
      await page.eval(until(`document.querySelector(".form-grid input")`));
      await page.eval(`(() => { const i = document.querySelector(".form-grid input"); window.__typedIn = i; i.value = "not a site"; i.dispatchEvent(new Event("change")); })()`);
      // No red box in time: what the page and Hewn show then, to tell the cases apart.
      // The text in a connected box with no error: not saved, or no answer.
      // The stored value back, the typed box gone: drawn again. The text in another box: typed in the wrong one.
      await page.eval(until(`document.querySelector(".form-grid .field.failed .field-error")`)).catch(async (e) => {
        const seen = await page.eval<unknown>(`({
          boxes: [...document.querySelectorAll(".form-grid input")].map((i) => ({ value: i.value, field: i.closest(".field")?.className, typedIn: i === window.__typedIn })),
          typedInConnected: !!window.__typedIn?.isConnected,
          typedInField: window.__typedIn?.closest(".field")?.className,
          forms: document.querySelectorAll(".form-grid").length,
          open: [...document.querySelectorAll("dialog[open]")].map((d) => d.textContent.trim().slice(0, 60)),
          toasts: [...document.querySelectorAll(".toast")].map((x) => x.textContent.trim()),
          head: document.querySelector(".info-head")?.innerText,
          draws: window.__draws,
        })`).catch((x) => ({ snapshotFailed: String(x) }));
        throw new Error(`${String(e.message).split("\n")[0]}: ${JSON.stringify({ seen, stored: t.platform.registry.config("two-sites"), errors: page.errors })}`, { cause: e });
      });
      const said = await page.eval<string[]>(`[document.querySelector(".field-error > span").textContent, ...[...document.querySelectorAll(".field-error button")].map((b) => b.textContent)]`);
      assert.match(said[0], /^Couldn't save/);
      assert.deepEqual(said.slice(1), ["Try again"]);
      assert.equal(t.platform.registry.config("two-sites").SITE_URL, "https://example.com");
      assert.deepEqual(page.errors, []);

      // A phone: one column, the left column's sections first, then the right's.
      const phone = await b.page({ name: "phone", width: 390, height: 844, mobile: true, scale: 2 });
      await phone.goto(`http://hewn.localhost:${port}/#/c/two-sites`, 1500);
      const order = await phone.eval<string[]>(`[...document.querySelectorAll(".info-section")].map((s) => [s.getBoundingClientRect().top, s.querySelector(".eyebrow").textContent]).sort((a, b) => a[0] - b[0]).map((x) => x[1])`);
      assert.deepEqual(order, ["Operations", "Allowed to", "Settings", "Agents", "Used by", "Recent calls"]);
    } finally {
      await b.close();
    }
  });

  test("Revoke beside Replace…: the value is kept, the row says Not allowed with Allow, and Allow gives it back", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/two-sites`, 1500);
      const key = rowWith("Two Sites secret");
      await page.eval(until(`${key}?.querySelector("button")`));
      await page.eval(press(key, "Revoke"));
      await page.eval(until(`${key}?.textContent.includes("Not allowed")`));
      assert.ok(!t.platform.granted("two-sites").has("secret:API_KEY"));
      assert.equal(t.platform.authorization("two-sites").items.find((i) => i.grant === "secret:API_KEY")?.set, true, "the value is kept");
      assert.deepEqual(await page.eval<string[]>(`[...${key}.querySelectorAll("button")].map((b) => b.textContent)`), ["Allow"]);
      await page.eval(press(key, "Allow"));
      await page.eval(until(`${key}?.textContent.includes("Set ")`));
      assert.ok(t.platform.granted("two-sites").has("secret:API_KEY"));
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });

  test("Needs setup: a setting still missing has a warn dot and Not set yet, a suggested one Not saved yet until its box is left, and no example in an empty box; saved, the mark goes", async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "hewn-settings-"));
    cpSync(join(FIXTURES, "site-connection"), dir2, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir2, "app.json"), "utf8"));
    const config = [...m.config, { name: "REGION", description: "The account's region, e.g. eu", suggested: "eu" }, { name: "TEAM", description: "The team to read, e.g. docs" }];
    writeFileSync(join(dir2, "app.json"), JSON.stringify({ ...m, id: "three-settings", name: "Three Settings", abi: "2.9", config }));
    await installFrom(t.platform, dir2);
    rmSync(dir2, { recursive: true, force: true });
    t.platform.setConfig(USER, "three-settings", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "three-settings");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/three-settings`, 1000);
      const boxes = () =>
        page.eval<string[][]>(`[...document.querySelectorAll(".info-section .form-grid > label.field")].map((f) => [f.querySelector(".label").textContent, f.querySelector("input").value, f.querySelector("input").placeholder, f.querySelector(".setting-missing")?.textContent ?? "", !!f.querySelector(".label > .dot.warn")])`);
      const head = await page.eval<any>(read);
      assert.match(head.head, /^Needs setup$/m, "the head names nothing");
      // The secret, missing too, is marked as a missing setting is: the warn dot in its slot, its words in warn text.
      const secret = await page.eval<string>(`(() => { const li = ${rowWith("Three Settings secret")}; return [li.querySelector(":scope > .dot")?.className, li.querySelector(".sub").textContent, getComputedStyle(li.querySelector(".sub")).color === getComputedStyle(li.querySelector(":scope > .dot")).backgroundColor].join(" | "); })()`);
      assert.equal(secret, "dot warn | Not set yet | true", "the words in the dot's warn colour, not a row's grey");
      assert.deepEqual(await boxes(), [
        ["The site's base URL", "https://example.com", "https://example.com", "", false],
        ["The account's region", "eu", "", "Not saved yet", true],
        ["The team to read", "", "", "Not set yet", true],
      ]);
      // Saved, each line goes: the suggestion as the box is left, the other once it's filled in.
      const box = (n: number) => `document.querySelectorAll(".info-section .form-grid > label.field input")[${n}]`;
      await page.eval(`(() => { const i = ${box(1)}; i.focus(); i.blur(); })()`);
      // Saving redraws the page (a skeleton first): wait for the boxes again, the second unmarked.
      await page.eval(until(`document.querySelectorAll(".info-section .form-grid > label.field").length === 3 && !document.querySelectorAll(".info-section .form-grid > label.field")[1].querySelector(".setting-missing")`));
      await page.eval(`(() => { const i = ${box(2)}; i.value = "docs"; i.dispatchEvent(new Event("change")); })()`);
      await page.eval(until(`document.querySelectorAll(".info-section .form-grid .setting-missing, .info-section .form-grid .dot").length === 0 && document.querySelectorAll(".info-section .form-grid > label.field").length === 3`));
      assert.deepEqual(t.platform.registry.config("three-settings"), { SITE_URL: "https://example.com", REGION: "eu", TEAM: "docs" });
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });

  test("a connection that signs in: the Sign-in row, where the owner acts, has the mark; the secret it fills is left plain", async () => {
    const dir3 = mkdtempSync(join(tmpdir(), "hewn-signs-in-"));
    cpSync(join(FIXTURES, "site-connection"), dir3, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir3, "app.json"), "utf8"));
    const connect = { name: "connect", description: "Signs in", version: 1, sideEffect: "write", inputSchema: { type: "object", additionalProperties: false, properties: {} }, outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "needs_input"] } } } };
    writeFileSync(join(dir3, "app.json"), JSON.stringify({ ...m, id: "signs-in", name: "Signs In", abi: "2.9", operations: [...m.operations, connect] }));
    const src = readFileSync(join(dir3, "src", "index.ts"), "utf8");
    writeFileSync(join(dir3, "src", "index.ts"), src.replace("export const operations = {", 'export const operations = {\n  "connect@1"() {\n    return { status: "needs_input" };\n  },'));
    await installFrom(t.platform, dir3);
    rmSync(dir3, { recursive: true, force: true });
    t.platform.setConfig(USER, "signs-in", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "signs-in");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/signs-in`, 1000);
      await page.eval<any>(read);
      const mark = (li: string) =>
        page.eval<string>(`(() => { const li = ${li}; const sub = li.querySelector(".sub"); return [!!li.querySelector(":scope > .dot.warn"), sub.textContent, sub.classList.contains("warn-text")].join(" | "); })()`);
      assert.equal(await mark(rowWith("Signs In secret")), "false | Not set yet | false", "the secret the sign-in fills: plain, nothing to press there");
      assert.equal(await mark(rowWith("Sign-in")), "true | Not signed in | true", "Sign-in: the warn dot, its words in warn text");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });

  test("a secret with its own sign-in keeps the mark on its row, beside Sign in…", async () => {
    const dir4 = mkdtempSync(join(tmpdir(), "hewn-own-sign-in-"));
    cpSync(join(FIXTURES, "site-connection"), dir4, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir4, "app.json"), "utf8"));
    const connect = { name: "connect", description: "Signs in", version: 1, sideEffect: "write", inputSchema: { type: "object", additionalProperties: false, properties: {} }, outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "needs_input"] } } } };
    const secrets = m.requires.secrets.map((x: any) => ({ ...x, signIn: true, operations: [...(x.operations ?? []), "connect@1"] }));
    writeFileSync(join(dir4, "app.json"), JSON.stringify({ ...m, id: "own-sign-in", name: "Own Sign In", abi: "2.9", operations: [...m.operations, connect], requires: { ...m.requires, secrets } }));
    const src = readFileSync(join(dir4, "src", "index.ts"), "utf8");
    writeFileSync(join(dir4, "src", "index.ts"), src.replace("export const operations = {", 'export const operations = {\n  "connect@1"() {\n    return { status: "needs_input" };\n  },'));
    // A secret signed in for gets no test value, so the health test (which needs one) goes.
    const tests = join(dir4, "tests", "cases.json");
    writeFileSync(tests, JSON.stringify(JSON.parse(readFileSync(tests, "utf8")).filter((x: { operation: string }) => x.operation !== "health")));
    await installFrom(t.platform, dir4);
    rmSync(dir4, { recursive: true, force: true });
    t.platform.setConfig(USER, "own-sign-in", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "own-sign-in");
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/own-sign-in`, 1000);
      await page.eval<any>(read);
      const row = rowWith("Own Sign In secret");
      assert.equal(
        await page.eval<string>(`(() => { const li = ${row}; const sub = li.querySelector(".sub"); return [!!li.querySelector(":scope > .dot.warn"), sub.textContent, sub.classList.contains("warn-text"), li.querySelector("button")?.textContent].join(" | "); })()`),
        "true | Not signed in | true | Sign in…",
      );
      assert.equal(await page.eval<number>(`[...document.querySelectorAll(".list > li")].filter((li) => li.querySelector(".grow > span")?.textContent === "Sign-in").length`), 0, "no Settings › Sign-in row");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });
});

describe("Connections' word for a connection the service refused", () => {
  test("Refused when a pasted secret is there, though the connection signs in for another (the GitHub secret (Post)); Expired only when it signs in for every secret", async () => {
    Object.assign(globalThis, { document: globalThis.document ?? { addEventListener() {}, hidden: false }, window: globalThis.window ?? { addEventListener() {} } });
    const { signsIn } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { signsIn: (s?: { signIn?: boolean }[]) => boolean };
    // GitHub: the pasted GITHUB_TOKEN, and the optional GitHub secret (Post) its sign-in fills.
    assert.equal(signsIn([{}, { signIn: true }]), false);
    // A connection whose sign-in fills its one secret (or all of them).
    assert.equal(signsIn([{ signIn: true }]), true);
    assert.equal(signsIn([{ signIn: true }, { signIn: true }]), true);
    // No secret, or none signed in for.
    assert.equal(signsIn([]), false);
    assert.equal(signsIn([{}]), false);
  });
});

describe("an app's own monthly cap on Info", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  before(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
    const dir = mkdtempSync(join(tmpdir(), "hewn-capped-"));
    cpSync(join(FIXTURES, "ui-counter"), dir, { recursive: true });
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    writeFileSync(join(dir, "app.json"), JSON.stringify({ ...m, id: "capped", name: "Capped", abi: "2.9", requires: { ...m.requires, model: { tier: "light" } } }));
    await installFrom(t.platform, dir);
    rmSync(dir, { recursive: true, force: true });
    t.platform.approveGrants(USER, "capped");
    // One pinned to another provider's model, with no secret for that provider (Anthropic has its secret).
    const pin = mkdtempSync(join(tmpdir(), "hewn-pinned-"));
    cpSync(join(FIXTURES, "ui-counter"), pin, { recursive: true });
    writeFileSync(join(pin, "app.json"), JSON.stringify({ ...m, id: "pinned", name: "Pinned", abi: "2.9", requires: { ...m.requires, model: { model: "openai/gpt-test" } } }));
    await installFrom(t.platform, pin);
    rmSync(pin, { recursive: true, force: true });
    t.platform.approveGrants(USER, "pinned");
    server = await serve(t.platform, t.home);
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });
  const own = () => (t.platform.models(USER) as any).capabilityCapsUsd?.capped;
  const box = `document.querySelector("input.model-cap")`;
  const settle = async (want: unknown) => {
    for (let i = 0; i < 40 && own() !== want; i++) await new Promise((r) => setTimeout(r, 50));
  };

  test("an app pinned to another provider's model: Info says that provider's secret isn't set, in its own words", async () => {
    assert.match(t.platform.readiness("pinned").missingModel ?? "", /OpenAI secret/);
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/pinned`, 1500);
      const notice = await page.eval<string>(`new Promise((done) => { const look = () => { const n = document.querySelector(".info-notice"); n ? done(n.innerText) : setTimeout(look, 50); }; look(); })`);
      assert.match(notice, /^No OpenAI secret is set yet\.\s*Go to Settings › AI$/);
    } finally {
      await b.close();
    }
  });

  test("saved on leaving the box or Enter, with no Save button; a half-typed number or a change not left yet saves nothing", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/c/capped`, 1500);
      await page.eval(`new Promise((done) => { const look = () => (${box} ? done(true) : setTimeout(look, 50)); look(); })`);
      assert.equal(await page.eval<boolean>(`!!${box}.closest("li").querySelector("button")`), false, "no Save button");
      // Typed and left: saved, in place. The page isn't drawn again (the same box, no skeleton).
      await page.eval(`(${box}.dataset.mark = "kept")`);
      await page.eval(`(() => { const i = ${box}; i.focus(); document.execCommand("insertText", false, "3"); i.dispatchEvent(new Event("change")); i.blur(); })()`);
      await settle(3);
      assert.equal(own(), 3);
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual(await page.eval<[string, number]>(`[${box}.dataset.mark ?? "", document.querySelectorAll(".skeleton").length]`), ["kept", 0], "saved in place");
      // Enter saves and keeps the box focused, so the next number can be typed at once.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "4"); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
      await settle(4);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(await page.eval<boolean>(`document.activeElement === ${box}`), true, "focus stays in the box");
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "3"); i.blur(); })()`);
      await settle(3);
      await page.goto(`http://hewn.localhost:${port}/#/c/capped`, 1500);
      await page.eval(`new Promise((done) => { const look = () => (${box}?.value === "3" ? done(true) : setTimeout(look, 50)); look(); })`);
      // A change event alone (a spin arrow's click) saves nothing until the box is left.
      await page.eval(`(() => { const i = ${box}; i.value = "7"; i.dispatchEvent(new Event("change")); })()`);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(own(), 3);
      // Half typed ("3e"): the box reads empty, and leaving it doesn't take that as no cap.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "3e"); })()`);
      assert.equal(await page.eval<boolean>(`${box}.validity.valid`), false, "the browser marks it bad input");
      await page.eval(`${box}.blur()`);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(own(), 3);
      // The box shows the cap there is again, not what can't be saved; so does one below 0 or with part of a cent.
      assert.equal(await page.eval<string>(`${box}.value`), "3");
      for (const bad of ["-1", "2.555"]) {
        await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, ${JSON.stringify(bad)}); i.blur(); })()`);
        await new Promise((r) => setTimeout(r, 300));
        assert.deepEqual([own(), await page.eval<string>(`${box}.value`)], [3, "3"], bad);
      }
      // Cents are a cap.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "2.5"); i.blur(); })()`);
      await settle(2.5);
      assert.equal(own(), 2.5);
      // Enter saves.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "5"); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
      await settle(5);
      assert.equal(own(), 5);
      // The page drawn again after that save, with the cap saved.
      await page.goto(`http://hewn.localhost:${port}/#/c/capped`, 1500);
      await page.eval(`new Promise((done) => { const look = () => (${box}?.value === "5" ? done(true) : setTimeout(look, 50)); look(); })`);
      // One Hewn refuses (above the most a cap can be): a red border, and "Couldn't save" with Try again under it; the box
      // keeps what was typed.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "2000000"); i.blur(); })()`);
      await page.eval(`new Promise((done, fail) => { const end = Date.now() + 8000; const look = () => (${box}.closest("li").classList.contains("failed") ? done(true) : Date.now() > end ? fail(new Error("no failure shown")) : setTimeout(look, 50)); look(); })`);
      const failed = await page.eval<any>(`(() => { const li = ${box}.closest("li"); return { error: li.querySelector(".field-error")?.textContent ?? "", retry: [...li.querySelectorAll(".field-error button")].map((b) => b.textContent), value: ${box}.value }; })()`);
      // Only "Couldn't save": not the server's own line, with the app's id in it.
      assert.equal(await page.eval<string>(`${box}.closest("li").querySelector(".field-error > span").textContent`), "Couldn't save");
      assert.deepEqual([failed.retry, failed.value, own()], [["Try again"], "2000000", 5]);
      // The cap there is typed back: nothing to save, and the failure goes.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "5"); i.blur(); })()`);
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(await page.eval<[boolean, number]>(`[${box}.closest("li").classList.contains("failed"), ${box}.closest("li").querySelectorAll(".field-error").length]`), [false, 0], "the failure goes with the cap there is");
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "2000000"); i.blur(); })()`);
      await page.eval(`new Promise((done) => { const look = () => (${box}.closest("li").classList.contains("failed") ? done(true) : setTimeout(look, 50)); look(); })`);
      // Fixed and left: saved, and the failure is gone.
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "6"); i.blur(); })()`);
      await settle(6);
      assert.equal(own(), 6);
      // One the box can't hold, typed while a save is on its way: once that save is done, the box shows the cap saved
      // again, not what can't be saved.
      await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => (o?.method === "PUT" ? new Promise((r) => setTimeout(r, 800)).then(() => f(u, o)) : f(u, o)); })()`);
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "8"); i.blur(); })()`);
      await page.eval(`(() => { const i = ${box}; i.focus(); i.select(); document.execCommand("insertText", false, "3e"); i.blur(); })()`);
      await settle(8);
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual([own(), await page.eval<string>(`${box}.value`), await page.eval<boolean>(`${box}.closest("li").classList.contains("failed")`)], [8, "8", false], "the cap saved shows again");
      // Saved without a word, as a form that saves as you edit is.
      assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".toast")].some((t) => t.textContent.includes("At most"))`), false);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });
});
