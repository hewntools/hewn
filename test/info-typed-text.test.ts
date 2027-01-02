// SPDX-License-Identifier: AGPL-3.0-or-later
// #1014 Info and connections: what is typed into a setting's box or the Monthly cap box stays when the page draws again,
// with its "Couldn't save"; a draw that started earlier never lands over the page the owner moved to; Check again by a
// connection that isn't working; an http:// address in its line links to that address; the deprecated tag says what
// replaces the operation; an operation's row on a phone has room for its tags; Add a connection offers the Official
// connections.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const browser = findBrowser();

/** A fixture copied with its manifest changed (`edit`), and its code (`code`) when given. */
const copy = (root: string, from: string, id: string, edit: (m: any) => void, code?: (src: string) => string) => {
  const dir = join(root, id);
  cpSync(from, dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
  Object.assign(m, { id });
  edit(m);
  writeFileSync(join(dir, "app.json"), JSON.stringify(m));
  if (code) writeFileSync(join(dir, "src", "index.ts"), code(readFileSync(join(dir, "src", "index.ts"), "utf8")));
  return dir;
};

/** Waits in the page until `expr` is truthy, and returns it. */
const until = (expr: string, ms = 10_000) => `new Promise((done, no) => {
  const end = Date.now() + ${ms};
  const look = () => { let v; try { v = ${expr}; } catch {} if (v) return done(v instanceof Node ? true : v); if (Date.now() > end) return no(new Error("never: " + ${JSON.stringify(expr)})); setTimeout(look, 50); };
  look();
})`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The setting box named `label` under Settings. */
const boxOf = (label: string) => `[...document.querySelectorAll(".form-grid > label.field")].find((f) => f.querySelector(".label")?.textContent.includes(${JSON.stringify(label)}))`;
/** Types `text` into the box `input` as the owner does (input events, no change). */
const typeInto = (input: string, text: string) => `(() => { const i = ${input}; i.focus(); i.select(); document.execCommand("insertText", false, ${JSON.stringify(text)}); })()`;
/** Presses the button named `name` inside `el`. */
const press = (el: string, name: string) => `[...(${el}).querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(name)}).click()`;
/** The row in Allowed to whose text has `text`. */
const rowWith = (text: string) => `[...document.querySelectorAll(".info-section .list > li")].find((li) => li.textContent.includes(${JSON.stringify(text)}))`;

describe("Info and connections keep what's typed, and say what to do (#1014)", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let root: string;
  let b: Awaited<ReturnType<typeof launchBrowser>>;
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>["page"]>>;
  let port: number;
  const open = async (p: typeof page, hash: string) => {
    p.clear();
    await p.goto(`http://hewn.localhost:${port}/${hash}`, 1500);
    await p.eval(until(`document.querySelector("main") && !document.querySelector("main .skeleton")`));
  };
  // The fixture's hostile widget is refused by the widget frame's policy, as it should be: not a fault of the page.
  const errors = (p: typeof page) => p.errors.filter((e) => !/^security: .*\(\/_platform\/widget-own\.js\)$/.test(e));

  before(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    server = await serve(t.platform, t.home, { shelfDir: SEEDS });
    port = (server.address() as AddressInfo).port;
    root = mkdtempSync(join(tmpdir(), "hewn-1014-"));
    // Typed Sites: a setting a site is read from (saving it draws the page again) and a plain one; its check isn't
    // working while its secret is "down", with an http:// address and one with a bare "/" in its line.
    await installFrom(
      t.platform,
      copy(
        root,
        join(FIXTURES, "site-connection"),
        "typed-sites",
        (m) => Object.assign(m, { name: "Typed Sites", config: [...m.config, { name: "LABEL", description: "A label for it, e.g. Home" }] }),
        (src) => src.replace(`if (!ctx.secrets.API_KEY) return { status: "broken", detail: "no key" };`, `if (!ctx.secrets.API_KEY) return { status: "broken", detail: "no key" };\n    if (ctx.secrets.API_KEY === "down") return { status: "broken", detail: "The page at http://status.example.com/admin didn't answer, see example.com/ for more." };`),
      ),
    );
    t.platform.setConfig(USER, "typed-sites", "SITE_URL", "https://example.com");
    t.platform.setConfig(USER, "typed-sites", "LABEL", "Home");
    t.platform.approveGrants(USER, "typed-sites");
    t.platform.setSecret(USER, "typed-sites", "API_KEY", "good-key-1");
    // Capped: an app with a model (so a Monthly cap box) and a site to revoke (a draw of its page).
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
    await installFrom(t.platform, copy(root, join(FIXTURES, "ui-counter"), "capped", (m) => Object.assign(m, { name: "Capped", abi: "2.9", requires: { ...m.requires, model: { tier: "light" }, hosts: ["example.com"] } })));
    t.platform.approveGrants(USER, "capped");
    // A second app with a model, for a cap set on its page while another app's toast is up.
    await installFrom(t.platform, copy(root, join(FIXTURES, "ui-counter"), "capped-too", (m) => Object.assign(m, { name: "Capped Too", abi: "2.9", requires: { ...m.requires, model: { tier: "light" } } })));
    t.platform.approveGrants(USER, "capped-too");
    // Running Log with an operation that is HITL and deprecated for another, with a note, and a long name.
    await installFrom(
      t.platform,
      copy(
        root,
        join(FIXTURES, "running-log"),
        "running-log",
        (m) => {
          m.abi = "2.9";
          const rec = m.operations.find((o: any) => o.name === "record_run");
          m.operations.push({ ...rec, name: "record_run_by_splits", description: "Record one run from its splits.", hitl: true, deprecated: { replacement: "record_run@1", note: "The same run, with its splits in the notes." } });
          // Replaced in another app: one this Hewn has, and one it doesn't.
          m.operations.push({ ...rec, name: "check_site", description: "Check the site.", deprecated: { replacement: "typed-sites/site@1" } });
          m.operations.push({ ...rec, name: "find_old", description: "Find a run.", deprecated: { replacement: "no-such-app/find@1" } });
        },
        (src) => src.replace(`export const operations = {`, `export const operations = {\n  "record_run_by_splits@1"(input: any, ctx: any) { return (operations as any)["record_run@1"](input, ctx); },\n  "check_site@1"(input: any, ctx: any) { return (operations as any)["record_run@1"](input, ctx); },\n  "find_old@1"(input: any, ctx: any) { return (operations as any)["record_run@1"](input, ctx); },`),
      ),
    );
    b = await launchBrowser(browser!);
    page = await b.page({ name: "desktop", width: 1280, height: 900, mobile: false, scale: 1 });
    await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
  });
  after(async () => {
    await b?.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(root, { recursive: true, force: true });
  });

  test("a setting typed into stays when another box's save draws the page again, with the focus and the caret", async () => {
    await open(page, "#/c/typed-sites");
    await page.eval(until(`${boxOf("label")}?.querySelector("input")`));
    await page.eval(`window.__grid = document.querySelector(".form-grid")`);
    // Half typed in Label, and the site's box saved (it draws the page again) while Label's text isn't saved. Another path on
    // the same site: no Allow sheet opens (another site would open it, setting-host-allow.test.ts and connection-page.test.ts).
    await page.eval(typeInto(`${boxOf("label")}.querySelector("input")`, "Half typ"));
    await page.eval(`(() => { const i = ${boxOf("base URL")}.querySelector("input"); i.value = "https://example.com/blog"; i.dispatchEvent(new Event("change")); ${boxOf("label")}.querySelector("input").focus(); })()`);
    await page.eval(until(`document.querySelector(".form-grid") !== window.__grid && ${boxOf("label")}`));
    await sleep(200);
    const seen = await page.eval<{ value: string; focused: boolean; caret: number | null }>(`(() => { const i = ${boxOf("label")}.querySelector("input"); return { value: i.value, focused: document.activeElement === i, caret: i.selectionStart }; })()`);
    assert.deepEqual(seen, { value: "Half typ", focused: true, caret: 8 });
    assert.equal(t.platform.registry.config("typed-sites").SITE_URL, "https://example.com/blog");
    assert.equal(t.platform.registry.config("typed-sites").LABEL, "Home", "nothing saved that wasn't left");
    // Left: saved, as a change to it would be.
    await page.eval(`${boxOf("label")}.querySelector("input").blur()`);
    for (let i = 0; i < 40 && t.platform.registry.config("typed-sites").LABEL !== "Half typ"; i++) await sleep(50);
    assert.equal(t.platform.registry.config("typed-sites").LABEL, "Half typ");
    // Saved, nothing of it is kept: the next draw shows what's stored.
    await open(page, "#/c/typed-sites");
    assert.equal(await page.eval<string>(until(`${boxOf("label")}?.querySelector("input").value`)), "Half typ");
    assert.deepEqual(errors(page), []);
  });

  test("going Back while typing in a setting saves it, as leaving the box would", async () => {
    await open(page, "#/connections");
    await page.eval(`location.hash = "#/c/typed-sites"`);
    await page.eval(until(`${boxOf("label")}?.querySelector("input")`));
    await page.eval(typeInto(`${boxOf("label")}.querySelector("input")`, "Office"));
    // Back with the box still focused: the box goes with the page, and what's in it is saved.
    await page.eval(`history.back()`);
    await page.eval(until(`location.hash === "#/connections"`));
    for (let i = 0; i < 40 && t.platform.registry.config("typed-sites").LABEL !== "Office"; i++) await sleep(50);
    assert.equal(t.platform.registry.config("typed-sites").LABEL, "Office");
    t.platform.setConfig(USER, "typed-sites", "LABEL", "Half typ");
  });

  test("a save that fails after going Back says so in a toast that stays, with the reason under Why and Try again; a try that goes through says it's saved", async () => {
    /** The toasts on the page: their words (the glyph's letters left out), the Why under them, and their buttons. */
    const toasts = `[...document.querySelectorAll(".toast")].map((x) => { const c = (x.querySelector(".fail-fold > span") ?? x.querySelector(":scope > span:not(.dot)")).cloneNode(true); c.querySelectorAll(".app-icon").forEach((i) => i.remove()); return { words: c.textContent, why: x.querySelector(".fail-fold details p")?.textContent ?? null, buttons: [...x.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent), danger: !!x.querySelector(".dot.danger"), glyph: !!x.querySelector(".cap-ref .app-icon") }; })`;
    const clearToasts = `document.querySelectorAll(".toast").forEach((x) => x.remove())`;
    // A setting the server refuses ("not a site" names no site), then Back with its box still focused.
    await open(page, "#/connections");
    await page.eval(`location.hash = "#/c/typed-sites"`);
    await page.eval(until(`${boxOf("base URL")}?.querySelector("input")`));
    await page.eval(clearToasts);
    const stored = t.platform.registry.config("typed-sites").SITE_URL;
    await page.eval(typeInto(`${boxOf("base URL")}.querySelector("input")`, "not a site"));
    await page.eval(`history.back()`);
    await page.eval(until(`location.hash === "#/connections"`));
    type Toast = { words: string; why: string | null; buttons: string[]; danger: boolean; glyph: boolean };
    const [site] = await page.eval<Toast[]>(until(`(${toasts}).filter((x) => x.words.endsWith("wasn't saved.")).length && ${toasts}`));
    assert.equal(site.words, "The site's base URL for the Typed Sites connection wasn't saved.");
    assert.ok(site.why && site.why.length > 0, "the server's reason under Why");
    assert.deepEqual(site.buttons, ["Try again", "Dismiss"]);
    assert.ok(site.danger && site.glyph, "the danger dot, and the app with its glyph");
    // It stays: no timer takes it away.
    await sleep(4500);
    assert.equal((await page.eval<Toast[]>(toasts)).length, 1);
    // Tried again and refused again: the same words.
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    await page.eval(until(`(${toasts}).length === 1 && !!document.querySelector(".toast .fail-fold")`));
    assert.equal((await page.eval<Toast[]>(toasts))[0].words, site.words);
    assert.equal(t.platform.registry.config("typed-sites").SITE_URL, stored);
    await page.eval(clearToasts);
    // A setting whose save fails once, then goes through on Try again: the connection named as one.
    await page.eval(`location.hash = "#/c/typed-sites"`);
    await page.eval(until(`${boxOf("label")}?.querySelector("input")`));
    const labelBefore = t.platform.registry.config("typed-sites").LABEL;
    await page.eval(`(() => { const f = window.fetch; window.__cfgFails = true; window.fetch = (u, o) => (window.__cfgFails && /\\/config\\//.test(String(u)) && o?.method === "PUT" ? Promise.resolve(new Response("{}", { status: 500 })) : f(u, o)); })()`);
    await page.eval(typeInto(`${boxOf("label")}.querySelector("input")`, "Cabin"));
    await page.eval(`history.back()`);
    await page.eval(until(`location.hash === "#/connections" && document.querySelector(".toast")`));
    const [label] = await page.eval<Toast[]>(toasts);
    assert.match(label.words, /^\S.* for the Typed Sites connection wasn't saved\.$/);
    await page.eval(`window.__cfgFails = false`);
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    const [labelDone] = await page.eval<Toast[]>(until(`(${toasts}).some((x) => x.words.endsWith("is saved.")) && ${toasts}`));
    assert.equal(labelDone.words, label.words.replace("wasn't saved.", "is saved."));
    for (let i = 0; i < 40 && t.platform.registry.config("typed-sites").LABEL !== "Cabin"; i++) await sleep(50);
    assert.equal(t.platform.registry.config("typed-sites").LABEL, "Cabin");
    t.platform.setConfig(USER, "typed-sites", "LABEL", labelBefore);
    await page.eval(clearToasts);
    // The Monthly cap: its saves fail, then Back; Try again once they go through.
    await open(page, "#/connections");
    await page.eval(`location.hash = "#/c/capped"`);
    const box = `document.querySelector("input.model-cap")`;
    await page.eval(until(box));
    await page.eval(`(() => { const f = window.fetch; window.__capFails = true; window.fetch = (u, o) => (window.__capFails && /\\/api\\/models/.test(String(u)) && o?.method && o.method !== "GET" ? Promise.resolve(new Response("{}", { status: 500 })) : f(u, o)); })()`);
    await page.eval(typeInto(box, "9"));
    await page.eval(`history.back()`);
    await page.eval(until(`location.hash === "#/connections"`));
    const [cap] = await page.eval<Toast[]>(until(`(${toasts}).length && ${toasts}`));
    assert.deepEqual(cap, { words: "Monthly cap for Capped wasn't saved.", why: null, buttons: ["Try again", "Dismiss"], danger: true, glyph: true });
    // Back on the app's page, Try again on the toast still says how it went: the box drawn there isn't the one left.
    await page.eval(`location.hash = "#/c/capped"`);
    await page.eval(until(box));
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    await page.eval(until(`(${toasts}).length === 1 && (${toasts})[0].words === "Monthly cap for Capped wasn't saved."`));
    // A cap set for another app meanwhile (the caps are saved as one map) stays when the toast tries again.
    const caps = () => (t.platform.models(USER) as any).capabilityCapsUsd ?? {};
    t.platform.setModelSettings(USER, { capabilityCapsUsd: { ...caps(), "typed-sites": 3 } } as any);
    await page.eval(`window.__capFails = false`);
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    const [done] = await page.eval<Toast[]>(until(`(${toasts}).some((x) => x.words.endsWith("is saved.")) && ${toasts}`));
    assert.equal(done.words, "Monthly cap for Capped is saved.");
    assert.equal(done.danger, false);
    assert.equal((await page.eval<Toast[]>(toasts)).length, 1, "the failed one went");
    for (let i = 0; i < 40 && caps().capped !== 9; i++) await sleep(50);
    assert.equal(caps().capped, 9);
    assert.equal(caps()["typed-sites"], 3, "the other app's cap kept");
    // The page is drawn again: its box shows the cap now stored.
    await page.eval(until(`${box}?.value === "9"`));
    await page.eval(clearToasts);
    // Two failed saves of the same box: one toast, and its Try again sends the later value.
    const failAfterBack = async (value: string) => {
      await page.eval(`location.hash = "#/c/capped"`);
      await page.eval(until(box));
      await page.eval(typeInto(box, value));
      // The toast of this failure, not one shown before it.
      await page.eval(`window.__before = [...document.querySelectorAll(".toast")]`);
      await page.eval(`history.back()`);
      await page.eval(until(`location.hash !== "#/c/capped" && [...document.querySelectorAll(".toast")].some((x) => !window.__before.includes(x))`));
    };
    await page.eval(`window.__capFails = true`);
    await failAfterBack("11");
    await failAfterBack("12");
    await sleep(300);
    assert.equal((await page.eval<Toast[]>(toasts)).length, 1, "one toast for the box");
    await page.eval(`window.__capFails = false`);
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    await page.eval(until(`(${toasts}).some((x) => x.words.endsWith("is saved."))`));
    for (let i = 0; i < 40 && caps().capped !== 12; i++) await sleep(50);
    assert.equal(caps().capped, 12);
    await page.eval(clearToasts);
    // Back right after Enter: the save was on its way while the page was still on screen, and fails after the move.
    await page.eval(`location.hash = "#/c/capped"`);
    await page.eval(until(box));
    await page.eval(`(() => { const f = window.fetch; window.__capLate = true; const moved = new Promise((r) => addEventListener("hashchange", r, { once: true })); window.fetch = async (u, o) => { if (window.__capLate && /\\/api\\/models/.test(String(u)) && o?.method === "PUT") { await moved; return new Response("{}", { status: 500 }); } return f(u, o); }; })()`);
    await page.eval(typeInto(box, "15"));
    await page.eval(`(() => { ${box}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); history.back(); })()`);
    const [late] = await page.eval<Toast[]>(until(`(${toasts}).length && ${toasts}`));
    assert.equal(late.words, "Monthly cap for Capped wasn't saved.");
    await page.eval(`window.__capLate = false`);
    await page.eval(clearToasts);
    // Back on the page with a failed save of its own: Try again on the older toast leaves that box's "Couldn't save".
    await page.eval(`window.__capFails = true`);
    await failAfterBack("16");
    await page.eval(`location.hash = "#/c/capped"`);
    await page.eval(until(box));
    await page.eval(typeInto(box, "17"));
    await page.eval(`${box}.blur()`);
    await page.eval(until(`${box}.closest("li").classList.contains("failed")`));
    await page.eval(`window.__capFails = false`);
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    await page.eval(until(`(${toasts}).some((x) => x.words.endsWith("is saved."))`));
    for (let i = 0; i < 40 && caps().capped !== 16; i++) await sleep(50);
    assert.equal(caps().capped, 16);
    await sleep(500);
    assert.deepEqual(await page.eval<[string, boolean]>(`[${box}.value, ${box}.closest("li").classList.contains("failed")]`), ["17", true]);
    await page.eval(clearToasts);
    // Another app's page, opened while the toast is up, read the caps before Try again saved: a cap set there after
    // keeps the one Try again saved.
    await page.eval(`window.__capFails = true`);
    await failAfterBack("21");
    await page.eval(`window.__capFails = false`);
    // Its own box, not one of a page still on screen while it loads.
    await page.eval(`window.__oldBox = ${box}`);
    await page.eval(`location.hash = "#/c/capped-too"`);
    await page.eval(until(`location.hash === "#/c/capped-too" && ${box} && ${box} !== window.__oldBox`));
    await page.eval(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Try again").click()`);
    await page.eval(until(`(${toasts}).some((x) => x.words.endsWith("is saved."))`));
    for (let i = 0; i < 40 && caps().capped !== 21; i++) await sleep(50);
    assert.equal(caps().capped, 21);
    await page.eval(typeInto(box, "4"));
    await page.eval(`${box}.blur()`);
    for (let i = 0; i < 40 && caps()["capped-too"] !== 4; i++) await sleep(50);
    assert.equal(caps()["capped-too"], 4);
    assert.equal(caps().capped, 21, "the cap Try again saved stays");
    await page.eval(clearToasts);
    // Off any app's page, so the next one's box isn't this page's, still on screen while it loads.
    await page.eval(`location.hash = "#/connections"`);
    await page.eval(until(`!${box}`));
    // A save of the box that goes through on the page takes an older toast of it away.
    await page.eval(`window.__capFails = true`);
    await failAfterBack("13");
    await page.eval(`window.__capFails = false`);
    await page.eval(`location.hash = "#/c/capped"`);
    await page.eval(until(box));
    await page.eval(typeInto(box, "14"));
    await page.eval(`${box}.blur()`);
    await page.eval(until(`document.querySelectorAll(".toast").length === 0`));
    for (let i = 0; i < 40 && caps().capped !== 14; i++) await sleep(50);
    assert.equal(caps().capped, 14);
    await page.eval(clearToasts);
    // A failed save on the page itself says it on its box, as before: no toast.
    await open(page, "#/c/typed-sites");
    await page.eval(until(`${boxOf("base URL")}?.querySelector("input")`));
    await page.eval(`(() => { const i = ${boxOf("base URL")}.querySelector("input"); i.value = "not a site"; i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`${boxOf("base URL")}?.classList.contains("failed")`));
    assert.equal((await page.eval<Toast[]>(toasts)).length, 0);
    await page.eval(`(() => { const i = ${boxOf("base URL")}.querySelector("input"); i.value = ${JSON.stringify(stored)}; i.dispatchEvent(new Event("input")); i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`!${boxOf("base URL")}.classList.contains("failed")`));
  });

  test("a setting that couldn't save keeps its text and \"Couldn't save\" through a draw of the page, until the next try", async () => {
    await open(page, "#/c/typed-sites");
    await page.eval(until(`${boxOf("base URL")}?.querySelector("input")`));
    // A site setting that names no site isn't saved.
    await page.eval(`(() => { const i = ${boxOf("base URL")}.querySelector("input"); i.value = "not a site"; i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`${boxOf("base URL")}?.classList.contains("failed")`));
    // Revoke on the secret's row draws the page again.
    await page.eval(`window.__grid = document.querySelector(".form-grid")`);
    await page.eval(`(${press(rowWith("Typed Sites secret"), "Revoke")})`);
    await page.eval(until(`document.querySelector(".form-grid") !== window.__grid && ${boxOf("base URL")}`));
    const seen = await page.eval<{ value: string; failed: boolean; said: string[] }>(`(() => { const f = ${boxOf("base URL")}; return { value: f.querySelector("input").value, failed: f.classList.contains("failed"), said: [...f.querySelectorAll(".field-error span, .field-error button")].map((x) => x.textContent) }; })()`);
    assert.equal(seen.value, "not a site");
    assert.equal(seen.failed, true);
    assert.match(seen.said[0], /^Couldn't save/);
    assert.equal(seen.said.at(-1), "Try again");
    // Typed back to what's stored: nothing failed, and nothing is kept.
    await page.eval(`(() => { const i = ${boxOf("base URL")}.querySelector("input"); i.value = "https://example.com/blog"; i.dispatchEvent(new Event("input")); i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`!${boxOf("base URL")}.classList.contains("failed")`));
    t.platform.approveGrant(USER, "typed-sites", "secret:API_KEY");
    await open(page, "#/c/typed-sites");
    assert.equal(await page.eval<string>(until(`${boxOf("base URL")}?.querySelector("input").value`)), "https://example.com/blog");
  });

  test("not working: Check again by its status checks again, and keeps what's typed; its http:// address goes to that address", async () => {
    t.platform.setSecret(USER, "typed-sites", "API_KEY", "down");
    await open(page, "#/c/typed-sites");
    await page.eval(until(`[...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Check again")`));
    const links = await page.eval<[string, string][]>(`[...document.querySelectorAll(".info-head a.link")].map((a) => [a.textContent, a.getAttribute("href")])`);
    assert.deepEqual(links, [
      ["http://status.example.com/admin", "http://status.example.com/admin"],
      ["example.com/", "https://example.com/"],
    ]);
    // The health checks from here, counted as the page asks for them (api() looks fetch up at each call).
    await page.eval(`(() => { window.__checks = 0; const f = window.fetch; window.fetch = (u, o) => (String(u).endsWith("/api/capabilities/typed-sites/health") && window.__checks++, f(u, o)); })()`);
    await page.eval(typeInto(`${boxOf("label")}.querySelector("input")`, "Not saved"));
    // Coming back to the page while a box holds what was typed checks nothing (#989): Check again does.
    await page.eval(`window.dispatchEvent(new Event("focus"))`);
    await sleep(500);
    assert.equal(await page.eval<number>(`window.__checks`), 0);
    // A click moves the focus to the button first: the box is left while it's still on the page, so what's typed is
    // saved, and the page checks again.
    const label = t.platform.registry.config("typed-sites").LABEL;
    // A pointer's press and its click are two tasks: the focus moves on the press.
    await page.eval(`[...document.querySelectorAll(".info-head button")].find((x) => x.textContent === "Check again").focus()`);
    await page.eval(`[...document.querySelectorAll(".info-head button")].find((x) => x.textContent === "Check again").click()`);
    await page.eval(until(`window.__checks >= 1 && [...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Check again")`));
    for (let i = 0; i < 40 && t.platform.registry.config("typed-sites").LABEL !== "Not saved"; i++) await sleep(50);
    assert.equal(t.platform.registry.config("typed-sites").LABEL, "Not saved");
    assert.equal(await page.eval<string>(until(`${boxOf("label")}?.querySelector("input").value`)), "Not saved");
    t.platform.setConfig(USER, "typed-sites", "LABEL", label);
    // The button takes one press: a second one before the page is drawn again would start a second draw and check.
    await page.eval(until(`[...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Check again")`));
    await page.eval(`window.__checks = 0`);
    assert.equal(await page.eval<boolean>(`(() => { const b = [...document.querySelectorAll(".info-head button")].find((x) => x.textContent === "Check again"); b.click(); const off = b.disabled; b.click(); return off; })()`), true, "off after the first press");
    await page.eval(until(`window.__checks >= 1 && [...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Check again" && !b.disabled)`));
    await sleep(500);
    assert.equal(await page.eval<number>(`window.__checks`), 1);
    // Connected: no button.
    t.platform.setSecret(USER, "typed-sites", "API_KEY", "good-key-1");
    await page.eval(`(${press(`document.querySelector(".info-head")`, "Check again")})`);
    await page.eval(until(`document.querySelector(".info-head").innerText.includes("Connected")`));
    assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".info-head button")].some((b) => b.textContent === "Check again")`), false);
    assert.deepEqual(errors(page), []);
  });

  test("a connection's page that waits for Official Apps doesn't land over the page the owner moved to", async () => {
    await open(page, "#/connections");
    // As one installed from Official Apps: its page asks for their later version, and that answer is slow.
    await page.eval(`(() => { const f = window.fetch; window.fetch = async (u, o) => {
      const url = String(u);
      if (url.endsWith("/api/hub-updates")) return new Promise((done) => setTimeout(() => done(f(u, o)), 1500));
      const r = await f(u, o);
      if (!url.endsWith("/api/capabilities/typed-sites")) return r;
      const body = await r.json();
      return new Response(JSON.stringify({ ...body, origin: "Official App" }), { status: r.status, headers: r.headers });
    }; })()`);
    await page.eval(`location.hash = "#/c/typed-sites"`);
    await sleep(500);
    await page.eval(`location.hash = "#/connections"`);
    await sleep(2000);
    assert.equal(await page.eval<string>(`document.querySelector("main h1")?.textContent ?? ""`), "Connections");
    assert.equal(await page.eval<boolean>(`!!document.querySelector(".info-head")`), false);
    assert.deepEqual(errors(page), []);
  });

  test("the Monthly cap box keeps what's typed, and a save that failed, through a draw of the page", async () => {
    await open(page, "#/c/capped");
    const box = `document.querySelector("input.model-cap")`;
    await page.eval(until(box));
    // Its saves fail from here.
    await page.eval(`(() => { const f = window.fetch; window.__capFails = true; window.fetch = (u, o) => (window.__capFails && /\\/api\\/models/.test(String(u)) && o?.method && o.method !== "GET" ? Promise.resolve(new Response("{}", { status: 500 })) : f(u, o)); })()`);
    await page.eval(typeInto(box, "7"));
    await page.eval(`${box}.blur()`);
    await page.eval(until(`${box}.closest("li").classList.contains("failed")`));
    await page.eval(typeInto(box, "8"));
    // Revoke on the site's row draws the page again.
    await page.eval(`window.__box = ${box}`);
    await page.eval(`(${press(rowWith("example.com"), "Revoke")})`);
    await page.eval(until(`${box} && ${box} !== window.__box`));
    const seen = await page.eval<{ value: string; failed: boolean; said: string }>(`(() => { const i = ${box}; const li = i.closest("li"); return { value: i.value, failed: li.classList.contains("failed"), said: li.querySelector(".field-error")?.textContent ?? "" }; })()`);
    assert.deepEqual(seen, { value: "8", failed: true, said: "Couldn't saveTry again" });
    // The next try that goes through: saved, and "Couldn't save" goes.
    await page.eval(`window.__capFails = false`);
    await page.eval(`${box}.closest("li").querySelector(".field-error button").click()`);
    await page.eval(until(`!${box}.closest("li").classList.contains("failed")`));
    for (let i = 0; i < 40 && (t.platform.models(USER) as any).capabilityCapsUsd?.capped !== 8; i++) await sleep(50);
    assert.equal((t.platform.models(USER) as any).capabilityCapsUsd?.capped, 8);
    t.platform.approveGrants(USER, "capped");
  });

  test("on an app's Info, Ask for a change, Add a rule and a value pasted under Replace keep what's typed through a draw", async () => {
    // A secret allowed and set, as an app from before only connections held secrets has one: its row has Replace. Put
    // in the page's answers, the page reached by its address in the same document.
    await open(page, "#/");
    await page.eval(`(() => { const f = window.fetch; window.fetch = async (u, o) => {
      const r = await f(u, o);
      if (!String(u).endsWith("/api/capabilities/capped") || (o?.method && o.method !== "GET")) return r;
      const body = await r.json();
      body.authorization.items.push({ kind: "secret", grant: "secret:OLD_TOKEN", label: "Old token", approved: true, set: true });
      return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
    }; })()`);
    await page.eval(`location.hash = "#/c/capped"`);
    const ask = `document.querySelector(".composer-card input")`;
    const rule = `document.querySelector(".info-rule input")`;
    const paste = `document.querySelector(".info-section .list input[type=password]")`;
    await page.eval(until(`${ask} && ${rule}`));
    await page.eval(typeInto(ask, "Make the button bigger"));
    await page.eval(typeInto(rule, "Keep it blue"));
    await page.eval(until(`${rowWith("Capped secret")}?.querySelector("button")`));
    await page.eval(`(${press(rowWith("Capped secret"), "Replace")})`);
    await page.eval(until(paste));
    await page.eval(typeInto(paste, "new-token-1"));
    // Revoke on the site's row draws the page again.
    await page.eval(`window.__ask = ${ask}`);
    await page.eval(`(${press(rowWith("example.com"), "Revoke")})`);
    await page.eval(until(`${ask} && ${ask} !== window.__ask && ${paste}`));
    assert.deepEqual(await page.eval<string[]>(`[${ask}.value, ${rule}.value, ${paste}.value]`), ["Make the button bigger", "Keep it blue", "new-token-1"]);
    // The pasted box keeps the focus it had.
    await sleep(300);
    assert.equal(await page.eval<boolean>(`document.activeElement === ${paste}`), true);
    // Added, the rule's box is empty, and stays so on the next draw.
    await page.eval(`${rule}.closest("form").requestSubmit()`);
    await page.eval(until(`[...document.querySelectorAll(".info-section li")].some((li) => li.textContent.startsWith("Keep it blue")) && ${rule}.value === ""`));
    // Allow on the site's row (revoked above) draws the page again.
    await page.eval(`window.__ask = ${ask}`);
    await page.eval(`(${press(rowWith("example.com"), "Allow")})`);
    await page.eval(until(`${ask} && ${ask} !== window.__ask`));
    assert.deepEqual(await page.eval<string[]>(`[${ask}.value, ${rule}.value]`), ["Make the button bigger", ""]);
    t.platform.approveGrants(USER, "capped");
  });

  test("the deprecated tag says what replaces the operation", async () => {
    await open(page, "#/c/running-log");
    // The tags' words, an app's glyph left out.
    const tagsOf = (name: string) => `[...document.querySelectorAll(".op-row")].find((r) => r.querySelector(".mono").textContent === ${JSON.stringify(name)})?.querySelectorAll(".op-tags .pill")`;
    const words = (name: string) => `${tagsOf(name)} && [...${tagsOf(name)}].map((p) => { const c = p.cloneNode(true); c.querySelectorAll(".app-icon").forEach((i) => i.remove()); return c.textContent; })`;
    assert.deepEqual(await page.eval<string[]>(until(words("record_run_by_splits"))), ["write", "HITL", "deprecated, use record_run"]);
    // No tooltip for it: the tag says it, on a phone too.
    assert.equal(await page.eval<number>(`${tagsOf("record_run_by_splits")}[2].closest(".op-tags").querySelectorAll(".tip").length`), 1, "HITL's only");
    // One in another app: by its glyph and name; in one this Hewn doesn't have, "deprecated" alone ("another app" names nothing).
    assert.deepEqual(await page.eval<string[]>(until(words("check_site"))), ["write", "deprecated, use site in Typed Sites"]);
    assert.equal(await page.eval<boolean>(`!!${tagsOf("check_site")}[1].querySelector(".cap-ref .app-icon")`), true, "the app's glyph");
    await page.eval(`(${press(`document.querySelector(".list-more")`, "Show all 6")})`);
    assert.deepEqual(await page.eval<string[]>(until(words("find_old"))), ["write", "deprecated"]);
    // On the Run page's list too.
    await open(page, "#/run/running-log");
    const runTag = `[...document.querySelectorAll(".side-list > button[title='record_run_by_splits'] .pill")].map((x) => x.textContent).find((x) => x.startsWith("deprecated"))`;
    assert.equal(await page.eval<string>(until(runTag)), "deprecated, use record_run");
    // There its tags go on a line under the name, within the list; the name keeps its room (96 px at least), and a button
    // without such a tag stays one line.
    const sideShape = (name: string) => `(() => { const b = document.querySelector(".side-list > button[title='${name}']"); const box = (e) => e.getBoundingClientRect().toJSON(); return { name: box(b.querySelector(".mono")), pills: [...b.querySelectorAll(".pill")].map(box), list: box(b.closest(".side-list")) }; })()`;
    type Side = { name: DOMRect; pills: DOMRect[]; list: DOMRect };
    for (const name of ["record_run_by_splits", "check_site"]) {
      const m = await page.eval<Side>(until(`document.querySelector(".side-list > button[title='${name}']") && ${sideShape(name)}`));
      assert.ok(m.name.width >= 96, `${name}: the name keeps its room`);
      assert.ok(m.pills.every((p) => p.top >= m.name.bottom - 1), `${name}: the tags under the name`);
      assert.ok(m.pills.every((p) => p.right <= m.list.right + 0.5), `${name}: no tag past the list`);
    }
    const plain = await page.eval<Side>(sideShape("record_run"));
    assert.ok(plain.pills.every((p) => p.top < plain.name.bottom), "a button without such a tag stays one line");
  });

  test("on a phone an operation's row has room for its tags: they go on a line of their own under the text, and Run stays by the name", async () => {
    const phone = await b.page({ name: "phone", width: 390, height: 844, mobile: true, scale: 2 });
    await phone.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    for (const [hash, name] of [["#/c/running-log", "record_run_by_splits"]] as const) {
      await open(phone, hash);
      const row = `[...document.querySelectorAll(".op-row")].find((r) => r.querySelector(".mono").textContent === ${JSON.stringify(name)})`;
      await phone.eval(until(row));
      const m = await phone.eval<{ name: DOMRect; text: DOMRect; tags: DOMRect; run: DOMRect; row: DOMRect; lines: number; tagLines: number }>(`(() => { const r = ${row}; const box = (e) => e.getBoundingClientRect().toJSON(); const n = r.querySelector(".mono"); const pills = [...r.querySelectorAll(".op-tags .pill")]; return { name: box(n), text: box(r.querySelector(".op-first")), tags: box(r.querySelector(".op-tags")), run: box(r.querySelector("button")), row: box(r), lines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)), tagLines: new Set(pills.map((p) => Math.round(p.getBoundingClientRect().top))).size }; })()`);
      assert.equal(m.lines, 1, "the name on one line");
      assert.ok(m.tags.top >= m.text.bottom, "the tags under the description");
      assert.equal(m.tagLines, 1, "the three tags on one line");
      assert.ok(m.run.top < m.tags.top && m.run.left > m.name.right, "Run at the right of the name");
      assert.ok(m.tags.right <= m.row.right + 0.5, "the tags within the row");
    }
    assert.deepEqual(errors(phone), []);
  });

  test("a long tag wraps before the name breaks: on a desktop the name stays whole, at 320 px the tag wraps in itself and Run stays", async () => {
    const shape = `(name) => { const r = [...document.querySelectorAll(".op-row")].find((x) => x.querySelector(".mono").textContent === name); const box = (e) => e.getBoundingClientRect().toJSON(); const n = r.querySelector(".mono"); const pills = [...r.querySelectorAll(".op-tags .pill")]; return { lines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)), pills: pills.map(box), tags: box(r.querySelector(".op-tags")), run: box(r.querySelector("button")), row: box(r) }; }`;
    type Shape = { lines: number; pills: DOMRect[]; tags: DOMRect; run: DOMRect; row: DOMRect };
    const desk = await b.page({ name: "desk", width: 1280, height: 900, mobile: false, scale: 1 });
    await desk.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    await open(desk, "#/c/running-log");
    await desk.eval(until(`[...document.querySelectorAll(".op-row .mono")].some((m) => m.textContent === "record_run_by_splits")`));
    const d = await desk.eval<Shape>(`(${shape})("record_run_by_splits")`);
    assert.equal(d.lines, 1, "the name whole");
    assert.ok(d.pills[2].top > d.pills[0].bottom - 1, "the long tag on a line under write and HITL");
    assert.ok(Math.abs(d.pills[2].right - d.tags.right) < 1, "right-aligned");
    assert.ok(d.run.left >= d.tags.right, "Run at the end");
    // A name with underscores that doesn't fit breaks after one: its <wbr>s.
    assert.equal(await desk.eval<number>(`[...document.querySelectorAll(".op-row .mono")].find((m) => m.textContent === "record_run_by_splits").querySelectorAll("wbr").length`), 3);
    const phone = await b.page({ name: "phone320", width: 320, height: 844, mobile: true, scale: 2 });
    await phone.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    await open(phone, "#/c/running-log");
    await phone.eval(until(`document.querySelector(".list-more")`));
    await phone.eval(`(${press(`document.querySelector(".list-more")`, "Show all 6")})`);
    await phone.eval(until(`[...document.querySelectorAll(".op-row .mono")].some((m) => m.textContent === "check_site")`));
    const p = await phone.eval<Shape>(`(${shape})("check_site")`);
    assert.ok(p.run.right <= p.row.right + 0.5, "Run on the row");
    assert.ok(p.pills[1].right <= p.row.right + 0.5, "the tag within the row");
    assert.deepEqual([...errors(desk), ...errors(phone)], []);
  });

  test("Add a connection offers the Official connections, each opening its page in Official Apps; a service typed by hand goes on as before", async () => {
    await open(page, "#/connections");
    await page.eval(`(${press(`document.querySelector("main")`, "Add a connection")})`);
    const chips = `[...document.querySelectorAll("dialog[open] .chip")]`;
    await page.eval(until(`${chips}.length >= 6`));
    const names = await page.eval<string[]>(`${chips}.map((c) => c.textContent)`);
    assert.deepEqual([...names].sort(), ["Garmin", "Ghost", "GitHub", "Notion", "Telegram", "Todoist"]);
    assert.equal(await page.eval<number>(`${chips}.filter((c) => c.querySelector(".app-icon, svg, img")).length`), 6, "each with its glyph");
    await page.eval(`${chips}.find((c) => c.textContent === "Ghost").click()`);
    await page.eval(until(`location.hash === "#/new/apps/ghost" && !document.querySelector("dialog[open]")`));
    // By hand: the intake, in connection mode.
    await open(page, "#/connections");
    await page.eval(`(${press(`document.querySelector("main")`, "Add a connection")})`);
    await page.eval(until(`document.querySelector("dialog[open] input")`));
    await page.eval(`(() => { const i = document.querySelector("dialog[open] input"); i.value = "Strava"; i.dispatchEvent(new Event("input")); document.querySelector("dialog[open] form").requestSubmit(); })()`);
    await page.eval(until(`location.hash.startsWith("#/new?connection=Strava")`));
  });
});
