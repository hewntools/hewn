// SPDX-License-Identifier: AGPL-3.0-or-later
// What the pages draw for hewn #1015: a failed first install with its glyph (the Inbox, its build's page), an Official
// App deleted for good with its glyph and name (the Inbox's Recent), a hosted model call's cost in the host's unit
// (Activity), the review card that names an operation a change takes HITL off (in the danger colour, with Approve), and
// two lists that ran on as one line: the agents coming soon, and the operations named when a Restore is refused.
// Pictures for the pull request: PICTURES=<folder> writes each scene in light and dark, on a desktop and a phone.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { findBrowser, launchBrowser, PHONE, type Screen } from "@hewntools/cli/visual.ts";
import { editJson, editText, FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const PICTURES = process.env.PICTURES;
const PREFIX = process.env.PICTURES_PREFIX ?? "";
const binary = findBrowser();
const SEEDS_DIR = resolve(import.meta.dirname, "../seeds");
const SEEDS = readShelf(SEEDS_DIR).tools;
const DESKTOP: Screen = { name: "desktop", width: 1280, height: 860, mobile: false, scale: 1 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>["page"]>>;

/** Each scene on both screens and in both schemes, once PICTURES is set: `show` puts it on the page. */
async function shots(b: Awaited<ReturnType<typeof launchBrowser>>, base: string, name: string, show: (p: Page, phone: boolean) => Promise<void>) {
  if (!PICTURES) return;
  mkdirSync(PICTURES, { recursive: true });
  for (const screen of [DESKTOP, PHONE]) {
    const p = await b.page(screen);
    await p.goto(`${base}/auth?ticket=${(globalThis as any).__ticket()}`, 2000);
    for (const scheme of ["light", "dark"] as const) {
      await p.scheme(scheme);
      await show(p, screen === PHONE);
      await wait(600);
      writeFileSync(join(PICTURES, `${PREFIX}${name} · ${screen === PHONE ? "phone" : "desktop"} ${scheme}.png`), await p.shot());
    }
  }
}

test("hewn #1015 on the page: glyphs for a failed install and an Official App deleted for good, the review card's HITL line, the two lists", { skip: !binary && "no Chromium-based browser on this machine", timeout: 300_000 }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home, { shelfDir: SEEDS_DIR });
  const base = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
  (globalThis as any).__ticket = () => t.platform.createWebTicket(USER);
  const install = async (id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, SEEDS, id);
    return t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
  };
  const poster = mkdtempSync(join(tmpdir(), "hewn-poster-"));
  const feeder = mkdtempSync(join(tmpdir(), "hewn-run-feeder-"));
  const b = await launchBrowser(binary!);
  try {
    // An Official App deleted for good that another app was allowed to use; then a first install that fails.
    for (const [id, name] of [["habits", "Habits"], ["telegram", "Telegram"], ["daily-brief", "Daily Brief"]]) assert.equal((await install(id, name)).status, "promoted", id);
    t.platform.approveGrants(USER, "daily-brief");
    // A model call it made: kept in Hewn's own log after the app's call log goes with it.
    t.platform.registry.reserveModelSpend({ id: "m-habits", capabilityId: "habits", model: "anthropic/claude-haiku-5-5", month: new Date().toISOString().slice(0, 7), usd: 0.01, caller: "user" }, { total: Infinity });
    t.platform.registry.settleModelSpend("m-habits", { costUsd: 0.004, inputTokens: 900, outputTokens: 80 });
    t.platform.archive(USER, "habits");
    await t.platform.purge(USER, "habits", "habits");
    t.platform.archive(USER, "telegram");
    await t.platform.purge(USER, "telegram", "telegram");
    t.platform.archive(USER, "daily-brief");
    await t.platform.purge(USER, "daily-brief", "daily-brief");
    const failed = await install("daily-brief", "Daily Brief");
    assert.equal(failed.status, "failed", failed.log.join("\n"));

    const p = await b.page(DESKTOP);
    await p.goto(`${base}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    const inbox = async (pg: Page, tab: "needs" | "activity" = "needs") => {
      await pg.goto(`${base}/#/`, 2500);
      await pg.eval(`document.querySelector(".inbox-btn").click()`);
      await wait(1200);
      if (tab === "activity") await pg.eval(`[...document.querySelectorAll(".inbox-head .segmented button")].find((b) => b.textContent === "Activity").click()`), await wait(1200);
    };
    const icons = (sel: string) => p.eval<string>(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map((r) => ({ text: r.textContent.replace(/\\s+/g, " ").trim(), icons: [...r.querySelectorAll(".app-icon")].map((i) => (i.querySelector("svg") ? "glyph" : i.textContent)) })))`).then((s) => JSON.parse(s) as { text: string; icons: string[] }[]);

    // The Inbox: the failed install's row has its glyph, not letters.
    await inbox(p);
    const need = (await icons(".inbox-row")).find((r) => r.text.startsWith("Daily Brief"));
    assert.deepEqual(need?.icons, ["glyph"], JSON.stringify(need));
    // Recent: the Official Apps deleted for good, each with its glyph and name; none by a letter and its id.
    await inbox(p, "activity");
    const recent = await icons(".inbox-recent > li");
    assert.ok(recent.length, "Recent has rows");
    for (const r of recent) assert.ok(r.icons.every((i) => i === "glyph"), `a glyph on every row: ${JSON.stringify(recent)}`);
    assert.ok(!recent.some((r) => /\b(habits|telegram|daily-brief)\b/.test(r.text)), `no id: ${JSON.stringify(recent)}`);
    // Activity: every row about an app deleted for good, its model call too, has its glyph.
    await p.goto(`${base}/#/activity`, 2500);
    const gone = (await icons(".list.activity > li")).filter((r) => r.text.includes("Habits"));
    assert.ok(gone.some((r) => r.text.startsWith("Model")), JSON.stringify(gone));
    for (const r of gone) assert.equal(r.icons[0], "glyph", JSON.stringify(r));
    await shots(b, base, "Inbox, a failed install", (pg) => inbox(pg));
    await shots(b, base, "Inbox, Recent with apps deleted for good", (pg) => inbox(pg, "activity"));
    // Its build's page: the glyph beside the title.
    await p.goto(`${base}/#/b/${failed.buildId}`, 2500);
    const head = await icons(".card");
    assert.ok(head.some((r) => r.icons[0] === "glyph" && r.text.includes("Daily Brief")), JSON.stringify(head));
    await shots(b, base, "Build page, a failed install", (pg) => pg.goto(`${base}/#/b/${failed.buildId}`, 2500));

    // The review card: an agent's change that takes HITL off Post (post@2 without the mark) names it, in the danger colour.
    cpSync(join(FIXTURES, "ui-counter"), poster, { recursive: true });
    rmSync(join(poster, "sample"), { recursive: true, force: true });
    editJson(join(poster, "app.json"), (m) => {
      m.abi = "2.9";
      m.id = "poster";
      m.name = "Poster";
      const inc = m.operations.find((o: any) => o.name === "increment");
      m.operations.push({ ...structuredClone(inc), name: "post", description: "Post the count somewhere public", hitl: true });
    });
    const postCode = (v: number) => `  "post@${v}": (_: unknown, { db }: Ctx) => (db.prepare("UPDATE counter SET n = n + 1 WHERE id = 1").run(), { count: count(db) }),\n`;
    editText(join(poster, "src", "index.ts"), (s) => s.replace('  "get@1"', `${postCode(1)}  "get@1"`));
    editJson(join(poster, "tests", "cases.json"), (c) => c.push({ name: "post", operation: "post", input: {}, expect: { count: "$any" } }));
    await installFrom(t.platform, poster);
    t.platform.updateAgent(USER, t.claude.id, { approvalMode: "live" });
    // Queued, not t.build: that approves a held build at once.
    t.queue(
      (ws) => {
        editJson(join(ws, "app.json"), (m) => {
          const next = { ...structuredClone(m.operations.find((o: any) => o.name === "post")), version: 2 };
          delete next.hitl;
          m.operations.push(next);
        });
        editText(join(ws, "src", "index.ts"), (s) => s.replace('  "get@1"', `${postCode(2)}  "get@1"`));
      },
    );
    const held = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "poster", request: "post without asking" })).buildId);
    assert.equal(held.status, "review", held.log.join("\n"));
    await p.goto(`${base}/#/b/${held.buildId}`, 3000);
    const card = JSON.parse(
      await p.eval<string>(`(() => { const n = document.querySelector(".review-hitl-off"); const s = n && getComputedStyle(n);
        const probe = document.createElement("span"); probe.style.color = "var(--danger)"; document.body.append(probe); const danger = getComputedStyle(probe).color; probe.remove();
        return JSON.stringify({ text: n?.textContent, danger: n?.classList.contains("danger"), bar: n && getComputedStyle(n, "::before").backgroundColor, dangerColour: danger,
          approve: [...document.querySelectorAll("button")].some((b) => /^(Approve|Allow)/.test(b.textContent.trim())) }); })()`),
    );
    assert.equal(card.text, "This change takes HITL off Post.");
    assert.ok(card.danger && card.bar === card.dangerColour, `the danger colour: ${JSON.stringify(card)}`);
    assert.ok(card.approve, "Approve is there as on any review");
    // Its Changes list leaves out "Existing operations unchanged"; the other ticks, and every other review, keep theirs.
    const ticks = JSON.parse(await p.eval<string>(`JSON.stringify([...document.querySelectorAll("li, div")].filter((n) => !n.children.length).map((n) => n.textContent.trim()).filter((s) => /unchanged|No change to how data|No new access/.test(s)))`)) as string[];
    assert.ok(ticks.some((s) => s.includes("Page unchanged")) && ticks.some((s) => s.includes("No new access")), JSON.stringify(ticks));
    assert.ok(!ticks.some((s) => s.includes("Existing operations unchanged")), JSON.stringify(ticks));
    const words = JSON.parse(
      await p.eval<string>(`import("/app/review.js").then((m) => {
        const changes = { ui: false, migrations: [], newGrants: [], changedOperations: [], removedOperations: [] };
        const said = (r) => m.reviewChanges(r).map(([, s]) => s);
        return JSON.stringify({ off: said({ changes, hitlRemoved: ["post"] }), other: said({ changes }), none: said({ changes, hitlRemoved: [] }) });
      })`),
    );
    assert.deepEqual(words.off, ["Page unchanged", "No change to how data is stored", "No new access"]);
    assert.deepEqual(words.other, [...words.off, "Existing operations unchanged"]);
    assert.deepEqual(words.none, words.other);
    await shots(b, base, "Review card, HITL taken off", (pg) => pg.goto(`${base}/#/b/${held.buildId}`, 3000));

    // The agents coming soon: a list, an agent a line.
    const connect = async (pg: Page) => {
      await pg.goto(`${base}/#/agents`, 2000);
      await pg.eval(`import("/app/connect.js").then((m) => (m.connectDialog(), 1))`);
      await wait(1200);
    };
    await connect(p);
    const soon = JSON.parse(await p.eval<string>(`JSON.stringify([...document.querySelectorAll("dialog .sub-list li")].map((li) => li.textContent))`));
    assert.deepEqual(soon, ["Antigravity", "Pi Harness", "Cursor"]);
    await shots(b, base, "Connect an agent, Coming soon", connect);

    // A refused Restore: Running Log's v2 adds two operations another app calls; each is on a line of its own.
    await installSeed(t.platform);
    const v2 = await t.build(
      () => t.platform.modify(USER, { capabilityId: "running-log", request: "v2" }),
      (ws) => {
        editJson(join(ws, "app.json"), (m) => {
          for (const name of ["get_summary", "list_runs"]) m.operations.push({ ...m.operations.find((o: any) => o.name === name && o.version === 1), version: 2 });
        });
        const src = join(ws, "src/index.ts");
        writeFileSync(src, readFileSync(src, "utf8").replace("export const operations = {", 'export const operations = {\n  "get_summary@2"(input: Range, ctx: Ctx) {\n    return operations["get_summary@1"](input, ctx);\n  },\n  "list_runs@2"(input: any, ctx: Ctx) {\n    return operations["list_runs@1"](input, ctx);\n  },'));
      },
    );
    assert.equal(v2.status, "promoted", v2.log.join("\n"));
    cpSync(join(FIXTURES, "run-feeder"), feeder, { recursive: true });
    editJson(join(feeder, "app.json"), (m) => (m.requires.apps = [{ id: "running-log", operations: ["record_run@1", "list_runs@1", "list_runs@2", "get_summary@2"] }]));
    await installFrom(t.platform, feeder);
    const refuse = async (pg: Page) => {
      await pg.goto(`${base}/#/c/running-log/v/1`, 2500);
      const restore = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Restore…")`;
      if (!(await pg.eval<boolean>(`!!${restore}`))) throw new Error(`no Restore: ${await pg.eval<string>(`location.hash + " " + [...document.querySelectorAll("button, a.btn")].map((b) => b.textContent.trim()).join(" | ")`)}`);
      await pg.eval(`${restore}.click()`);
      await wait(600);
      await pg.eval(`[...document.querySelectorAll("dialog button")].find((b) => b.textContent.trim() === "Restore").click()`);
      await wait(1500);
    };
    await refuse(p);
    const toast = JSON.parse(await p.eval<string>(`JSON.stringify([...document.querySelectorAll(".toast .refused-words")].map((w) => ({ lead: (() => { const c = w.firstElementChild.cloneNode(true); c.querySelectorAll(".app-icon").forEach((x) => x.remove()); return c.textContent; })(), leadGlyph: !!w.firstElementChild.querySelector(".cap-ref .app-icon"), items: [...w.querySelectorAll(":scope > ul > li")].map((li) => { const c = li.cloneNode(true); c.querySelectorAll(".app-icon, ul").forEach((x) => x.remove()); return { text: c.textContent, glyph: !!li.querySelector(".cap-ref .app-icon"), ops: [...li.querySelectorAll("ul li")].map((x) => x.textContent) }; }) })))`));
    assert.deepEqual(toast, [{ lead: "Running Log can't go back to v1:", leadGlyph: true, items: [{ text: "Run Feeder uses operations that version doesn't have:", glyph: true, ops: ["List runs", "Get summary"] }] }]);
    await shots(b, base, "Restore refused", refuse);
  } finally {
    await b.close();
    server.close();
    t.cleanup();
    rmSync(poster, { recursive: true, force: true });
    rmSync(feeder, { recursive: true, force: true });
  }
});

/** Activity's rows, on a hosted Hewn that charged one model call `amount` Credits (with pictures when `shoot`). */
/** Activity's rows on a hosted Hewn after one call charged `amount`, and the app's model card's spend line on its page. */
async function hostedRows(amount: number, shoot: boolean): Promise<string[] & { card?: string }> {
  const t = setup({ hostModels: async () => ({ text: JSON.stringify({ explanation: "Pleased." }), usage: { inputTokens: 900, outputTokens: 80 }, model: "claude-haiku-5-5", charge: { amount, unit: "Credits" } }) });
  const server = await serve(t.platform, t.home);
  const base = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
  (globalThis as any).__ticket = () => t.platform.createWebTicket(USER);
  const b = await launchBrowser(binary!);
  try {
    await installFrom(t.platform, join(FIXTURES, "word-explainer"));
    t.platform.approveGrants(USER, "word-explainer");
    await t.platform.invoke(USER, { capabilityId: "word-explainer", operation: "explain", input: { word: "gruntled" } });
    const p = await b.page(DESKTOP);
    await p.goto(`${base}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
    await p.goto(`${base}/#/activity`, 2500);
    const rows = JSON.parse(await p.eval<string>(`JSON.stringify([...document.querySelectorAll(".list.activity > li .grow")].map((g) => g.textContent.replace(/\\s+/g, " ").trim()))`)) as string[];
    if (shoot) await shots(b, base, "Activity, a hosted model call", (pg) => pg.goto(`${base}/#/activity`, 2500));
    await p.goto(`${base}/#/c/word-explainer`, 2500);
    const card = await p.eval<string>(`new Promise((done) => { const end = Date.now() + 10000; const look = () => { const s = [...document.querySelectorAll(".info-section .sub")].map((x) => x.textContent).find((x) => x.includes("this month")); if (s || Date.now() > end) return done(s ?? ""); setTimeout(look, 50); }; look(); })`);
    return Object.assign(rows, { card });
  } finally {
    await b.close();
    server.close();
    t.cleanup();
  }
}

test("hewn #1015 on the page: on a hosted Hewn, Activity says a model call's cost in the host's unit, not in dollars, and a tiny one as under 0.01", { skip: !binary && "no Chromium-based browser on this machine", timeout: 180_000 }, async () => {
  const rows = await hostedRows(0.37, true);
  assert.ok(rows.find((r) => r.includes("Explain"))?.includes("model 0.37 Credits"), JSON.stringify(rows));
  assert.ok(!rows.some((r) => r.includes("$0")), JSON.stringify(rows));
  const tiny = await hostedRows(0.002, false);
  assert.ok(tiny.find((r) => r.includes("Explain"))?.includes("model under 0.01 Credits"), JSON.stringify(tiny));
  assert.ok(!tiny.some((r) => r.includes("0 Credits") && !r.includes("0.01 Credits")), JSON.stringify(tiny));
  // The app's model card gives the same words for the same sum (#1025's follow-up: it said "0 Credits").
  assert.equal(rows.card, "0.37 Credits this month");
  assert.equal(tiny.card, "under 0.01 Credits this month");
});
