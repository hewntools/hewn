// SPDX-License-Identifier: AGPL-3.0-or-later
// #674 A connection's page: the service's site (`link`, ABI 2.9) under its name, and when its key was set.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    for (const dir of readdirSync(seeds)) {
      let m: CapabilityManifest;
      try {
        m = JSON.parse(readFileSync(join(seeds, dir, "capability.json"), "utf8"));
      } catch {
        continue;
      }
      if (m.kind !== "connection") continue;
      assert.match(m.link ?? "", /^https:\/\/\S+$/, dir);
    }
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
    const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
    writeFileSync(join(dir, "capability.json"), JSON.stringify({ ...m, abi: "2.9", link: "https://example.com/" }));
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
        key: key && { name: key.querySelector(".grow > :first-child")?.textContent, sub: key.querySelector(".sub")?.textContent, button: key.querySelector("button")?.textContent, primary: !!key.querySelector("button.primary") },
        site: allowed?.querySelector(".list > li:nth-child(2) .grow")?.innerText ?? null,
        boxes: [...(settings?.querySelectorAll(".form-grid > label.field") ?? [])].map((f) => [f.querySelector(".label")?.textContent, f.querySelector("input")?.value]),
        buttons: [...(settings?.querySelectorAll("button") ?? [])].map((b) => b.textContent),
      });
    };
    look();
  })`;

  test("in an app's Info order; the key set, with Replace…; the settings as boxes; the service's site under its name; a refused key says Failed", async () => {
    const port = (server.address() as AddressInfo).port;
    const b = await launchBrowser(browser!);
    try {
      const page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);

      t.platform.setSecret(USER, "site-connection", "API_KEY", "good-key-1234");
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      const ok = await page.eval<any>(read);
      assert.deepEqual(ok.cols, [["Operations", "Allowed to", "Agents", "Settings"], ["Used by", "Recent calls"]]);
      assert.equal(ok.link, "example.com ↗");
      assert.match(ok.head, /^Connected/);
      assert.equal(ok.key.name, "API key");
      assert.match(ok.key.sub, /^Set \d{1,2} \w+|^Set \w+ \d{1,2}/);
      assert.deepEqual([ok.key.button, ok.key.primary], ["Replace…", false]);
      assert.equal(ok.site, "example.com");
      assert.deepEqual(ok.boxes, [["Site URL", "https://example.com"]]);
      assert.deepEqual(ok.buttons, []);

      // A box saves when it's left: no Save.
      await page.eval(`(() => { const i = document.querySelector(".form-grid input"); i.value = "https://example.org"; i.dispatchEvent(new Event("change")); })()`);
      for (let i = 0; i < 40 && t.platform.registry.config("site-connection").SITE_URL !== "https://example.org"; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(t.platform.registry.config("site-connection").SITE_URL, "https://example.org");

      // The service refuses the key: Failed under the name, who refused it on the key's row, and Replace… its main button.
      t.platform.setSecret(USER, "site-connection", "API_KEY", "expired");
      await page.goto(`http://hewn.localhost:${port}/#/`, 500);
      await page.goto(`http://hewn.localhost:${port}/#/c/site-connection`, 1000);
      const refused = await page.eval<any>(read);
      assert.equal(refused.head, "Failed");
      assert.equal(refused.key.sub, "Refused by Site Connection");
      assert.deepEqual([refused.key.button, refused.key.primary], ["Replace…", true]);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  });
});
