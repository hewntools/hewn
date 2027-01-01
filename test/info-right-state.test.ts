// SPDX-License-Identifier: AGPL-3.0-or-later
// Info, Home and the Inbox show the right state and the right next step (hewn #980, 0.5.0 smoke round 3): an optional
// secret that is set, "Uses" and "Used by", a deprecated operation, an Official connection that isn't installed, the
// Inbox after Deny, Start over's words, a connection that isn't working, and a widget whose app it needs is gone.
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
/** The row in Allowed to whose text has `text`. */
const rowWith = (text: string) => `[...document.querySelectorAll(".allowed-rows > li")].find((li) => li.textContent.includes(${JSON.stringify(text)}))`;
/** Presses the button named `name` inside `el`. */
const press = (el: string, name: string) => `[...(${el}).querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(name)}).click()`;

describe("Info, Home and the Inbox show the right state (#980)", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let root: string;
  let b: Awaited<ReturnType<typeof launchBrowser>>;
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>["page"]>>;
  let port: number;
  const open = async (hash: string) => {
    page.clear();
    await page.goto(`http://hewn.localhost:${port}/${hash}`, 1500);
    await page.eval(until(`document.querySelector("main") && !document.querySelector("main .skeleton")`));
  };

  // What went wrong in the page. The fixture's hostile widget (Info › Widgets draws it) is refused by the widget frame's
  // policy, as it should be: not a fault of the page.
  const errors = () => page.errors.filter((e) => !/^security: .*\(\/_platform\/widget-own\.js\)$/.test(e));

  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    root = mkdtempSync(join(tmpdir(), "hewn-980-"));
    // Running Log, its summary deprecated with no replacement (as Hewn Feedback's link_issue@1).
    await installFrom(t.platform, copy(root, join(FIXTURES, "running-log"), "running-log", (m) => {
      m.abi = "2.1";
      m.operations.find((o: any) => o.name === "get_summary").deprecated = { note: "The list has the totals now." };
    }));
    // Own Brief uses Running Log and draws its own widget; Own Reader uses Own Brief.
    await installFrom(t.platform, copy(root, join(FIXTURES, "own-widget"), "own-brief", (m) => Object.assign(m, { name: "Own Brief", requires: { capabilities: [{ id: "running-log", operations: ["list_runs@1"] }] } })));
    await installFrom(t.platform, copy(root, join(FIXTURES, "own-widget"), "own-reader", (m) => Object.assign(m, { name: "Own Reader", requires: { capabilities: [{ id: "own-brief", operations: ["add@1"] }] } })));
    t.platform.approveGrants(USER, "own-brief");
    t.platform.approveGrants(USER, "own-reader");
    // An app that asks to reach a site, for Deny.
    await installFrom(t.platform, copy(root, join(FIXTURES, "own-widget"), "site-asker", (m) => Object.assign(m, { name: "Site Asker", requires: { hosts: ["example.com"] } })));
    // A connection that isn't working, its line with an address to act on, until its secret is "ok".
    await installFrom(t.platform, copy(root, join(FIXTURES, "site-connection"), "pair-connection", (m) => Object.assign(m, { name: "Pair Connection" }), (src) => src.replace(`if (!ctx.secrets.API_KEY) return { status: "broken", detail: "no key" };`, `if (!ctx.secrets.API_KEY) return { status: "broken", detail: "no key" };\n    if (ctx.secrets.API_KEY === "pair") return { status: "broken", detail: "Open t.me/fixture_bot?start=K3X9 in Telegram and press Start." };`)));
    t.platform.setConfig(USER, "pair-connection", "SITE_URL", "https://example.com");
    t.platform.approveGrants(USER, "pair-connection");
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "pair");
    // GitHub with its optional secret (Post) set; Daily Brief, which needs Telegram, Telegram then removed for good.
    await installFrom(t.platform, join(SEEDS, "github"));
    t.platform.setSecret(USER, "github", "GITHUB_POST", "gho_test");
    await installFrom(t.platform, join(SEEDS, "telegram"));
    await installFrom(t.platform, join(SEEDS, "daily-brief"));
    t.platform.archive(USER, "telegram");
    await t.platform.purge(USER, "telegram", "telegram");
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

  test("an optional secret that is set reads Signed in, with Sign in again…, not Not allowed with Allow", async () => {
    await open("#/c/github");
    const row = rowWith("GitHub secret (Post)");
    await page.eval(until(`${row}?.querySelector("button")`));
    const said = await page.eval<{ sub: string; buttons: string[] }>(`({ sub: ${row}.querySelector(".sub").textContent, buttons: [...${row}.querySelectorAll("button")].map((b) => b.textContent) })`);
    assert.deepEqual(said, { sub: "Signed in", buttons: ["Sign in again…"] });
    assert.deepEqual(errors(), []);
  });

  test("an app's Info head: what it uses and what uses it, each on a line of its own", async () => {
    await open("#/c/own-brief");
    const lines = await page.eval<string[]>(until(`[...document.querySelectorAll(".info-head > .grow > div.muted")].slice(1).map((d) => [d.firstChild.textContent, ...[...d.querySelectorAll(".cap-ref")].map((r) => r.lastChild.textContent)].join(" "))`));
    assert.deepEqual(lines, ["Uses Running Log", "Used by Own Reader"]);
    assert.deepEqual(errors(), []);
  });

  test("a deprecated operation says so on Info and on Operations, and still runs", async () => {
    const tags = (sel: string) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((r) => [r.querySelector(".mono").textContent, [...r.querySelectorAll(".pill")].map((p) => p.textContent)])`;
    await open("#/c/running-log");
    const info = await page.eval<[string, string[]][]>(until(tags(".op-row")));
    assert.deepEqual(Object.fromEntries(info), { record_run: ["write"], list_runs: ["read"], get_summary: ["read", "deprecated"] });
    assert.ok(await page.eval<boolean>(`[...document.querySelectorAll(".op-row")].find((r) => r.textContent.includes("get_summary")).querySelector("button").textContent === "Run"`));
    await open("#/run/running-log");
    const ops = await page.eval<[string, string[]][]>(until(tags(".side-list > button")));
    assert.deepEqual(Object.fromEntries(ops).get_summary, ["read", "deprecated"]);
    // In the warning colour, as the owner asked; and its whole name on hover, as a long one ends in ….
    const look = await page.eval<{ warn: boolean; title: string }>(`(() => { const b = [...document.querySelectorAll(".side-list > button")].find((x) => x.textContent.includes("get_summary")); return { warn: [...b.querySelectorAll(".pill")].find((p) => p.textContent === "deprecated").classList.contains("warn"), title: b.title }; })()`);
    assert.deepEqual(look, { warn: true, title: "get_summary" });
    assert.deepEqual(errors(), []);
  });

  test("an Official connection that isn't installed: its own glyph and its name, in the Info head and in the Allow sheet", async () => {
    await open("#/c/daily-brief");
    const ref = `[...document.querySelectorAll(".info-head .cap-ref")].find((r) => r.textContent === "Telegram connection")`;
    assert.ok(await page.eval<boolean>(until(`!!${ref}?.querySelector(".app-icon svg.glyph rect")`)), "the head draws its glyph");
    // The Allow sheet, as Home's tile opens it.
    await page.eval(`import("/app/grants.js").then((g) => { g.grantsSheet("daily-brief"); return true; })`);
    const row = `[...document.querySelectorAll(".modal .cap-ref, dialog .cap-ref")].find((r) => r.textContent.includes("Telegram"))`;
    const said = await page.eval<{ text: string; glyph: boolean }>(until(`${row} && { text: ${row}.textContent, glyph: !!${row}.querySelector("svg.glyph rect") }`));
    assert.deepEqual(said, { text: "Telegram connection", glyph: true });
    assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".modal .cap-ref, dialog .cap-ref")].some((r) => r.textContent === "telegram")`), false, "never by its id");
    // It isn't installed, so there's nothing to allow yet: its row says why, with nothing to press.
    const waits = await page.eval<{ text: string; buttons: number; switches: number }>(`(() => { const li = [...document.querySelectorAll(".modal li, dialog li")].find((x) => x.textContent.includes("Telegram connection")); return { text: li.textContent, buttons: li.querySelectorAll("button").length, switches: li.querySelectorAll("input.switch").length }; })()`);
    assert.match(waits.text, /The connection isn't installed\.$/);
    assert.deepEqual([waits.buttons, waits.switches], [0, 0]);
    // Asked, not allowed: the sheet's usual title.
    assert.equal(await page.eval<string>(`[...document.querySelectorAll("dialog[open] .sheet-title")].pop()?.textContent`), "Allow Daily Brief");
    assert.deepEqual(errors(), []);
  });

  test("Deny on Info: the Inbox count goes down at once, not on its next poll", async () => {
    await open("#/c/site-asker");
    // Info has no Inbox button: the count is the one Home's bar shows, kept up to date while Info is open.
    await page.eval(`import("/app/inbox.js").then((m) => (window.inboxCount = m.inboxBtn.querySelector(".inbox-count"), true))`);
    const count = `(inboxCount.hidden ? 0 : Number(inboxCount.textContent))`;
    const needs = () => page.eval<number>(`import("/kit.js").then((k) => k.api("/inbox")).then((r) => r.needs.length)`);
    const before = await needs();
    await page.eval(until(`${count} === ${before}`));
    const notice = `[...document.querySelectorAll(".info-ask-notice")].find((n) => n.textContent.includes("example.com"))`;
    await page.eval(until(notice));
    await page.eval(press(notice, "Deny"));
    assert.equal(await needs(), before - 1, "Deny takes its row away");
    await page.eval(until(`${count} === ${before - 1}`, 3000));
    assert.deepEqual(errors(), []);
  });

  test("Start over says that you started it over", async () => {
    await open("#/c/own-reader");
    await page.eval(until(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Start over…")`));
    await page.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Start over…").click()`);
    await page.eval(until(`document.querySelector('input[aria-label="Type own-reader to confirm"]')`));
    await page.eval(`(() => { const i = document.querySelector('input[aria-label="Type own-reader to confirm"]'); i.value = "own-reader"; i.dispatchEvent(new Event("input")); [...document.querySelectorAll("button")].find((b) => b.textContent === "Delete the data").click(); })()`);
    const toast = await page.eval<string>(until(`[...document.querySelectorAll(".toast")].map((x) => x.textContent.trim()).find((x) => x.includes("over"))`));
    assert.equal(toast, "You started Own Reader over.");
    assert.deepEqual(errors(), []);
  });

  test("a connection that isn't working: an address in its line is a link, and the page checks again when you come back to it", async () => {
    await open("#/c/pair-connection");
    const link = await page.eval<{ text: string; href: string; target: string }>(until(`(() => { const a = document.querySelector(".info-head a[href*='t.me']"); return a && { text: a.textContent, href: a.href, target: a.target }; })()`));
    assert.deepEqual(link, { text: "t.me/fixture_bot?start=K3X9", href: "https://t.me/fixture_bot?start=K3X9", target: "_blank" });
    // Paired in Telegram meanwhile: back on the page, it says so without a reload.
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "ok");
    await page.eval(`document.dispatchEvent(new Event("visibilitychange"))`);
    await page.eval(until(`document.querySelector(".info-head").innerText.includes("Connected")`, 5000));
    assert.deepEqual(errors(), []);
  });

  test("a secret the service refused, replaced at the service meanwhile: back on the page, its row is drawn anew, not left Refused", async () => {
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "expired");
    await open("#/c/pair-connection");
    const key = rowWith("Pair Connection secret");
    await page.eval(until(`${key}?.querySelector(".sub")?.textContent === "Refused by Pair Connection"`));
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "ok");
    // The window taking the focus again counts as coming back (the tab may have stayed in view).
    await page.eval(`window.dispatchEvent(new Event("focus"))`);
    await page.eval(until(`document.querySelector(".info-head").innerText.includes("Connected")`, 5000));
    const row = await page.eval<{ sub: string; primary: boolean }>(until(`${key} && { sub: ${key}.querySelector(".sub").textContent, primary: !!${key}.querySelector("button.primary") }`));
    assert.match(row.sub, /^Set /);
    assert.equal(row.primary, false);
    assert.deepEqual(errors(), []);
  });

  test("a connection that isn't working: what you typed into a setting's box and haven't saved stays when you come back, and so does an open sheet; with nothing unsaved, even with the focus in a box, coming back checks again", async () => {
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "pair");
    const box = `document.querySelector(".form-grid input")`;
    // Opens the page and, once its check has said Not working, counts from there: the page's draws (a new Settings
    // grid each) and its health checks.
    const fresh = async () => {
      await open("#/c/pair-connection");
      await page.eval(until(`document.querySelector(".info-head").innerText.includes("Not working")`));
      await page.eval(`(() => {
        window.__draws = 0; window.__checks = 0; let grid = document.querySelector(".form-grid");
        new MutationObserver(() => { const now = document.querySelector(".form-grid"); if (now && now !== grid) (grid = now), window.__draws++; }).observe(document.body, { subtree: true, childList: true });
        const of = window.fetch; window.fetch = (...a) => (String(a[0]?.url ?? a[0]).includes("/health") && window.__checks++, of(...a));
        // A return that goes on stops listening for the next one before it draws, in the same turn: counted here, so a
        // return that draws nothing is known at once, without waiting to see that no draw came.
        window.__stops = 0;
        for (const [on, type] of [[window, "focus"], [document, "visibilitychange"]]) {
          const off = on.removeEventListener.bind(on);
          on.removeEventListener = (t, ...r) => (t === type && window.__stops++, off(t, ...r));
        }
      })()`);
    };
    // Coming back: the window takes the focus again, and the tab is shown again. Says whether the return went on.
    const comeBack = () => page.eval<boolean>(`(window.__stops = 0, window.dispatchEvent(new Event("focus")), document.dispatchEvent(new Event("visibilitychange")), window.__stops > 0)`);
    const seen = () => page.eval<{ draws: number; checks: number; value: string; failed: boolean; said: string | null }>(`({ draws: window.__draws, checks: window.__checks, value: ${box}.value, failed: ${box}.closest(".field").classList.contains("failed"), said: document.querySelector(".form-grid .field-error > span")?.textContent ?? null })`);

    // Typed and not saved: kept. Typed back as it's stored, the next return checks again.
    await fresh();
    await page.eval(`(() => { const i = ${box}; i.value = "https://typed.example.com"; i.dispatchEvent(new Event("input")); })()`);
    assert.equal(await comeBack(), false, "the return draws nothing");
    assert.deepEqual(await seen(), { draws: 0, checks: 0, value: "https://typed.example.com", failed: false, said: null });
    await page.eval(`(() => { const i = ${box}; i.value = "https://example.com"; i.dispatchEvent(new Event("input")); })()`);
    await page.eval(`window.dispatchEvent(new Event("focus"))`);
    await page.eval(until(`window.__draws === 1 && window.__checks === 1`, 5000));

    // Couldn't save: the box keeps what was typed, and its line stays.
    await fresh();
    await page.eval(`(() => { const i = ${box}; i.value = "not a site"; i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`document.querySelector(".form-grid .field.failed .field-error")`));
    assert.equal(await comeBack(), false, "the return draws nothing");
    const failed = await seen();
    assert.equal(failed.said?.startsWith("Couldn't save"), true, String(failed.said));
    assert.deepEqual({ ...failed, said: null }, { draws: 0, checks: 0, value: "not a site", failed: true, said: null });
    // Typed back as it's stored: nothing to save, and nothing failed. Before, the line stayed and Try again did nothing.
    // The next return checks again.
    await page.eval(`(() => { const i = ${box}; i.value = "https://example.com"; i.dispatchEvent(new Event("change")); })()`);
    await page.eval(until(`!document.querySelector(".form-grid .field.failed, .form-grid .field-error")`, 5000));
    assert.deepEqual(await seen(), { draws: 0, checks: 0, value: "https://example.com", failed: false, said: null });
    await page.eval(`window.dispatchEvent(new Event("focus"))`);
    await page.eval(until(`window.__draws === 1 && window.__checks === 1`, 5000));

    // The focus in a box with nothing unsaved in it (saved with Enter, it stays there): a draw takes only the caret, so a
    // return checks again.
    await fresh();
    await page.eval(`${box}.focus()`);
    assert.equal(await comeBack(), true, "the return checks again");
    await page.eval(until(`window.__draws === 1 && window.__checks === 1`, 5000));

    // An open sheet: nothing is drawn under it, and it draws the page once as it closes.
    await fresh();
    await page.eval(press(rowWith("Pair Connection secret"), "Replace…"));
    await page.eval(until(`document.querySelector("dialog[open]")`));
    assert.equal(await comeBack(), false, "the return draws nothing");
    assert.deepEqual(await page.eval(`[window.__draws, window.__checks]`), [0, 0]);
    await page.eval(press(`document.querySelector("dialog[open]")`, "Not now"));
    await page.eval(until(`!document.querySelector("dialog[open]") && window.__draws === 1`, 5000));
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(await page.eval<number>(`window.__draws`), 1);

    // Nothing unsaved: coming back checks again, and the page is drawn with what the check says.
    await fresh();
    t.platform.setSecret(USER, "pair-connection", "API_KEY", "ok");
    await page.eval(`window.dispatchEvent(new Event("focus"))`);
    await page.eval(until(`document.querySelector(".info-head").innerText.includes("Connected")`, 5000));
    assert.deepEqual(await page.eval(`[window.__draws, window.__checks]`), [1, 1]);
    assert.deepEqual(errors(), []);
  });

  test("a widget whose app it needs is gone: its mark opens the next step (Restore), and its menu offers no builder fix", async () => {
    const tile = `document.querySelector('.tile-widget[aria-label="Notes, Own Brief widget"]')`;
    const menu = `(() => { const r = ${tile}.getBoundingClientRect(); ${tile}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + 20 })); })()`;
    await page.eval(`import("/kit.js").then((k) => k.api("/home/widgets", { method: "POST", body: { id: "own-brief", widget: "notes", size: "small" } })).then(() => true)`);
    await open("#/");
    await page.eval(until(`${tile}?.querySelector(".jw-own:not(.loading)")`, 20_000));
    t.platform.archive(USER, "running-log");
    await open("#/");
    // Refreshed by hand (its own refresh isn't due): it can't be read now.
    await page.eval(menu);
    await page.eval(until(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === "Refresh")`));
    await page.eval(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === "Refresh").click()`);
    await page.eval(until(`${tile}?.querySelector(".tile-mark:not([hidden])")`, 20_000));
    await page.eval(`${tile}.querySelector(".tile-mark").click()`);
    await page.eval(until(`[...document.querySelectorAll(".modal button, dialog button")].find((b) => b.textContent === "Restore")`));
    assert.equal(await page.eval<number>(`document.querySelectorAll('[role="menuitem"]').length`), 0, "the mark opens no menu");
    await page.eval(`[...document.querySelectorAll(".modal button, dialog button")].find((b) => b.textContent === "Done").click()`);
    await page.eval(until(`![...document.querySelectorAll(".modal button, dialog button")].some((b) => b.textContent === "Restore")`));
    await page.eval(menu);
    await page.eval(until(`document.querySelectorAll('[role="menuitem"]').length`));
    const more = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === "More")`;
    if (await page.eval<boolean>(`!!${more}`)) await page.eval(`${more}.click()`);
    assert.equal(await page.eval<boolean>(`[...document.querySelectorAll('[role="menuitem"]')].some((b) => b.textContent.includes("Ask builder to fix"))`), false);
    assert.deepEqual(errors(), []);
  });
});
