// SPDX-License-Identifier: AGPL-3.0-or-later
// The Official Apps' own pages in a real browser (#653): times follow the browser's locale, in a US and a European one,
// and a call that fails shows one plain line, not the operation's name and the raw error. A line of the app's own that
// says what to do (a photo that's too large, a secret Garmin refused) comes through as it is.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, PHONE, serveCandidate, type Screen } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const DESK: Screen = { name: "desk", width: 1000, height: 900, mobile: false, scale: 1 };
const START_MS = 90_000;
const TEST_MS = START_MS + 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the Official Apps' pages: times in the browser's locale, and one plain line when a call fails", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    // Plant Log needs a model to be ready (it identifies plants): no model is reached here.
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
  });
  afterEach(() => t.cleanup());
  const call = async (id: string, operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: id, operation, input })).result as any;
  /** What Hewn says when a call fails, as the page gets it: the operation's name, then the tool's own words. */
  const failure = async (id: string, operation: string, input: Record<string, unknown>) => {
    try {
      await call(id, operation, input);
    } catch (e) {
      return { error: "operation_failed", message: (e as Error).message };
    }
    throw new Error(`${operation} didn't fail`);
  };

  /** An app's page, served with the visual check's server, its calls answered by `answer` or else the app itself. */
  const serve = (id: string, answer: (op: string, input: any) => Promise<unknown> | undefined = () => undefined) =>
    serveCandidate({
      uiDir: resolve(SEEDS, id, "ui"),
      manifest: {},
      invoke: async ({ operation, input }) => {
        const op = operation.replace(/@\d+$/, "");
        const own = answer(op, input);
        if (own) return (await own) as any;
        try {
          return { result: await call(id, op, (input ?? {}) as any) };
        } catch (e) {
          return { error: "operation_failed", message: (e as Error).message };
        }
      },
    });
  /** Waits for `read` to give something, for as long as the test may take. */
  const until = async <T>(read: () => Promise<T | null | undefined>): Promise<T> => {
    for (;;) {
      const v = await read();
      if (v) return v;
      await sleep(100);
    }
  };

  /**
   * A browser in `lang`: the headless shell and Windows take `--lang`, and on Linux Chromium takes it from the
   * environment (LANGUAGE, LANG), so both are given while it starts, then put back. A full browser on macOS takes neither.
   */
  const launchIn = async (lang: string) => {
    const was = { LANGUAGE: process.env.LANGUAGE, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
    Object.assign(process.env, { LANGUAGE: lang.replace("-", "_"), LANG: `${lang.replace("-", "_")}.UTF-8`, LC_ALL: `${lang.replace("-", "_")}.UTF-8` });
    try {
      return await launchBrowser(browser!, { flags: [`--lang=${lang}`], startTimeoutMs: START_MS });
    } finally {
      for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  };
  /**
   * Whether a browser started in `lang` writes dates in it. A full browser on macOS (Chrome, Edge) doesn't: it takes the
   * system's languages and ignores `--lang`, as GitHub's macOS runner does with its Chrome. A test can't set the system's
   * languages, so there the checks that need `lang` are skipped, saying so. Any other browser that doesn't take `lang`
   * fails the test: there `launchIn` is what's wrong.
   */
  const fullMacBrowser = process.platform === "darwin" && !/headless/i.test(browser ?? "");
  // The answer for each language, once known. A try that fails (a browser that started too slowly, say) isn't kept:
  // it fails the test that asked, and the next test that asks tries again.
  const takes = new Map<string, Promise<boolean>>();
  const takesLang = (lang: string) => {
    if (!takes.has(lang)) {
      const trying = (async () => {
        const b = await launchIn(lang);
        try {
          const page = await b.page(DESK);
          const got = await page.eval<string>(`[navigator.language, Intl.DateTimeFormat().resolvedOptions().locale].join(" ")`);
          if (got !== `${lang} ${lang}` && !fullMacBrowser) assert.fail(`a browser started in ${lang} writes dates in ${got}`);
          return got === `${lang} ${lang}`;
        } finally {
          await b.close();
        }
      })();
      takes.set(lang, trying);
      trying.catch(() => takes.get(lang) === trying && takes.delete(lang));
    }
    return takes.get(lang)!;
  };
  const notTaken = (lang: string) => `this browser doesn't take --lang=${lang} (a full browser on macOS writes dates in the system's languages)`;
  /** Aurora Watch's tonight, fetched a few minutes ago so nothing is fetched on open, in a browser in `lang`. */
  const aurora = async (lang: string, screen: Screen, samplePlace = false) => {
    await installFrom(t.platform, resolve(SEEDS, "aurora-watch"));
    t.platform.approveGrants(USER, "aurora-watch");
    await call("aurora-watch", "set_place", { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" });
    const { date } = await call("aurora-watch", "dark_window");
    const start = Date.parse(`${date}T12:00:00Z`);
    const iso = (ms: number) => new Date(ms).toISOString();
    const noaa = [["time_tag", "kp", "observed", "noaa_scale"], ...[2.3, 3.7, 4.7, 5.3, 4.3, 3.3, 2.7, 2.3, 2].map((k, i) => [iso(start + i * 3 * 3_600_000).replace("T", " ").slice(0, 19), k.toFixed(2), "predicted", null])];
    const met = { properties: { timeseries: Array.from({ length: 27 }, (_, h) => ({ time: iso(start + h * 3_600_000).replace(".000", ""), data: { instant: { details: { cloud_area_fraction: 15 } } } })) } };
    await call("aurora-watch", "fetch_tonight", { date, noaa, met });
    const site = await serve("aurora-watch", (op, input) => (samplePlace && op === "get_place" ? call("aurora-watch", op, input).then((r) => ({ result: { ...r, sample: true } })) : op === "get_tonight" ? call("aurora-watch", op, input).then((r) => ({ result: { ...r, fetched_at: iso(Date.now() - 5 * 60_000) } })) : undefined));
    const b = await launchIn(lang);
    try {
      const page = await b.page(screen);
      await page.goto(site.url, 800);
      const seen = await until(() =>
        page.eval<{ dark: string; best: string; ticks: string[]; overflow: string[] } | null>(`(() => {
          // The hours along the bottom (the Kp scale up the side is ticks too, at the end of its line).
          const ticks = [...document.querySelectorAll('#r-tonight .rb-tick[text-anchor="middle"]')].map((x) => x.textContent);
          const dark = document.querySelector("#r-tonight .f-dark .fact-value")?.textContent;
          if (!ticks.length || !dark) return null;
          // A fact that runs past its own box, or past the card's edge.
          const card = document.querySelector("#r-tonight .facts").getBoundingClientRect();
          const overflow = [...document.querySelectorAll("#r-tonight .fact-value")].filter((v) => v.scrollWidth > v.clientWidth + 1 || v.getBoundingClientRect().right > card.right + 1).map((v) => v.textContent);
          return { dark, best: document.querySelector("#r-tonight .f-best .fact-value")?.textContent ?? "", ticks, overflow };
        })()`),
      );
      return { ...seen, sampleLine: await page.eval<string>(`document.querySelector(".place-sample")?.textContent ?? ""`), errors: page.errors };
    } finally {
      await b.close();
      await site.close();
    }
  };

  test("Aurora Watch in the US, on a phone: 9:10 PM, and the hours along the night as 9 PM, all inside their boxes", { skip, timeout: TEST_MS + START_MS }, async (ctx) => {
    if (!(await takesLang("en-US"))) return ctx.skip(notTaken("en-US"));
    const r = await aurora("en-US", PHONE);
    assert.match(r.dark, /^\d{1,2}:\d\d\s[AP]M–\d{1,2}:\d\d\s[AP]M$/);
    assert.match(r.best, /^\d{1,2}:\d\d\s[AP]M–\d{1,2}:\d\d\s[AP]M$/);
    for (const tick of r.ticks) assert.match(tick, /^\d{1,2}\s[AP]M$/);
    assert.deepEqual(r.overflow, [], "the times wrap after the dash on a phone, not past the card");
    assert.deepEqual(r.errors, []);
  });

  test("Aurora Watch in Britain: 21:10, and the hours along the night as 21", { skip, timeout: TEST_MS + START_MS }, async (ctx) => {
    if (!(await takesLang("en-GB"))) return ctx.skip(notTaken("en-GB"));
    const r = await aurora("en-GB", DESK);
    assert.match(r.dark, /^\d\d:\d\d–\d\d:\d\d$/);
    assert.match(r.best, /^\d\d:\d\d–\d\d:\d\d$/);
    for (const tick of r.ticks) assert.match(tick, /^\d{1,2}$/);
    assert.deepEqual(r.overflow, []);
    assert.equal(r.sampleLine, "", "your own place: no sample line");
    assert.deepEqual(r.errors, []);
  });

  test("Aurora Watch on the sample place: a line under it says so until you choose yours (#844)", { skip, timeout: TEST_MS }, async () => {
    const r = await aurora("en-GB", PHONE, true);
    assert.equal(r.sampleLine, "Tromsø is the sample place until you choose yours.");
    assert.deepEqual(r.errors, []);
  });

  test("Plant Log: a failed add says one plain line, a photo that's too large says so, and a future date is caught before the call", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "plant-log"));
    t.platform.approveGrants(USER, "plant-log");
    // The app's own words for a photo over its limit, as Hewn passes them on.
    const tooLarge = await failure("plant-log", "identify_plant", { image: "A".repeat(8 * 1024 * 1024), media_type: "image/jpeg" });
    assert.match(tooLarge.message, /That photo is over \d+ MB, so try a smaller one\./);
    const asked: string[] = [];
    const site = await serve("plant-log", (op) => {
      if (op === "identify_plant") return Promise.resolve(tooLarge);
      if (op !== "add_plant") return undefined;
      asked.push(op);
      return Promise.resolve({ error: "operation_failed", message: "plant-log/add_plant@1 failed: SQLITE_BUSY: database is locked" });
    });
    const b = await launchIn("en-US");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      await until(() => page.eval<boolean>(`!!document.querySelector("#add-form")`));
      const said = (sel: string) => until(() => page.eval<string>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e && !e.hidden ? e.textContent : ""; })()`));

      // A photo: the page makes a small one and sends it, and the app's own line comes back as it is.
      await page.eval(`(async () => {
        const c = document.createElement("canvas");
        c.width = c.height = 8;
        const blob = await new Promise((r) => c.toBlob(r, "image/png"));
        const input = document.querySelector('[data-photo="add"]');
        const dt = new DataTransfer();
        dt.items.add(new File([blob], "plant.png", { type: "image/png" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change"));
      })()`);
      assert.equal(await said("#identify-error"), tooLarge.message.replace(/^.*?@\d+ failed: /, ""));
      assert.match(await said("#identify-error"), /^That photo is over \d+ MB, so try a smaller one\.$/);

      // Watered tomorrow: the page says what the app would, and asks nothing.
      await page.eval(`(() => {
        const f = document.querySelector("#add-form");
        f.querySelector('[name="name"]').value = "Monstera";
        const d = new Date(Date.now() + 2 * 86400000);
        f.querySelector('[name="last_watered"]').value = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
        f.requestSubmit();
      })()`);
      assert.equal(await said("#add-error"), "Last watered can't be in the future.");
      assert.deepEqual(asked, []);

      // A call that fails: its plain line, not "add_plant@1 failed: SQLITE_BUSY…".
      await page.eval(`(() => {
        const f = document.querySelector("#add-form");
        f.querySelector('[name="last_watered"]').value = "";
        f.requestSubmit();
      })()`);
      await until(() => Promise.resolve(asked.length > 0));
      await until(() => page.eval<boolean>(`document.querySelector("#add-error").textContent !== "Last watered can't be in the future."`));
      assert.equal(await said("#add-error"), "The plant couldn't be added.");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Notion Backlog: a database not shared with the connection says so, with the step in Notion folded under it and none of its words drawn or linked (follow-up to #761)", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "notion"));
    t.platform.setSecret(USER, "notion", "NOTION_TOKEN", "ntn_1234567890test0token0only0abcdef");
    t.platform.approveGrants(USER, "notion");
    await installFrom(t.platform, resolve(SEEDS, "notion-backlog"));
    t.platform.approveGrants(USER, "notion-backlog");
    const base = await call("notion-backlog", "backlog", {});
    const NOT_SHARED = "The database isn't shared with the Notion connection, or is gone.";
    let error = NOT_SHARED;
    const database = { id: "11111111111111111111111111111111", title: "Groceries", url: "https://www.notion.so/11111111111111111111111111111111", title_property: "Name", done_property: "Status", tag_property: null };
    let read: string | null = null;
    const site = await serve("notion-backlog", (op) => (op === "backlog" || op === "refresh" ? Promise.resolve({ result: { ...base, database, saved: false, refreshed_at: read, error } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const seen = () => until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); if (!e || e.hidden) return ""; const f = document.querySelector("#fetch-share"); return JSON.stringify([document.querySelector("#fetch-error-text").textContent, f.hidden, f.querySelector("summary").textContent, f.querySelector("p").textContent, f.querySelectorAll("a, .cap-ref").length]); })()`));
      await page.goto(site.url, 800);
      assert.deepEqual(JSON.parse(await seen()), [NOT_SHARED, false, "How to share the database", "In Notion, open the database, then ••• › Connections, and add the connection.", 0]);
      // The eyebrow names the service: Notion's own mark, as on the head's link, not the connection glyph.
      assert.equal(await page.eval<string>(`[document.querySelector("#from").textContent, !!document.querySelector("#from svg.mark"), !!document.querySelector("#from .cap-ref")].join(" ")`), "From Notion true false");
      // Nothing ever read: no "0 open" or "Nothing open." it never read.
      const empty = () => page.eval<string>(`[document.querySelector("#count").parentElement.hidden, document.querySelector("#calm").hidden].join(" ")`);
      assert.equal(await empty(), "true true");
      error = "Notion couldn't be read.";
      await page.goto(site.url, 800);
      assert.deepEqual(JSON.parse(await seen()).slice(0, 2), ["Notion couldn't be read.", true], "the step only for a database not shared");
      // Read empty before, then a read fails: the list read keeps its count and its empty line, with the notice.
      read = new Date().toISOString();
      await page.goto(site.url, 800);
      await seen();
      assert.equal(await empty(), "false false");
      assert.equal(await page.eval<string>(`document.querySelector("#count").parentElement.textContent`), "0 open");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Daily Brief: a failed send reads first, with the line about Change… under it; Suggest lines… answered refused turns into that line (#840 follow-up)", { skip, timeout: TEST_MS }, async () => {
    const preview = { date: "2026-12-27", html: "Your brief\n\n<b>Habits</b>\n• a", tools: [], lines: [] };
    const sent = [{ id: 1, at: "2026-12-27T12:00:00.000Z", text: "Your brief\n\n• a", lines: 1, by: "schedule", to: null, error: "Telegram didn't take the brief." }];
    const site = await serve("daily-brief", (op) => (op === "preview" ? Promise.resolve({ result: preview }) : op === "list_sent" ? Promise.resolve({ result: { sent } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      for (const screen of [DESK, PHONE]) {
        const page = await b.page(screen);
        await page.goto(site.url, 800);
        const shown = (id: string) => `!document.querySelector("#${id}").hidden`;
        await until(() => page.eval<boolean>(`${shown("last-failed")} || null`));
        // What happened and why, a line each, then Go to Telegram connection (the Refresh notice's way, #895).
        assert.match(
          await page.eval<string>(`[document.querySelector("#last-failed-text").textContent, document.querySelector("#last-failed-why").textContent, document.querySelector("#last-failed-step").hidden, document.querySelector("#last-failed-go").getAttribute("href")].join(" | ")`),
          /^The brief of .+ wasn't sent\. \| Telegram didn't take the brief\. \| true \| \/#\/c\/telegram$/,
        );
        // What needs you comes first: the failed send, then the line about lines.
        assert.equal(await page.eval<boolean>(`${shown("suggest-band")} && !!(document.querySelector("#last-failed").compareDocumentPosition(document.querySelector("#suggest-band")) & Node.DOCUMENT_POSITION_FOLLOWING) && document.querySelector("#last-failed").getBoundingClientRect().bottom <= document.querySelector("#suggest-band").getBoundingClientRect().top`), true);
        // The button path: Suggest lines… whose ask Hewn refuses (a changed copy, or here a page outside the web client) is
        // the plain line at once, with no button left that can't.
        await page.eval(`(document.querySelector("#suggest").hidden = false, document.querySelector("#suggest-line").textContent = "The brief gets better with lines from your other apps.", document.querySelector("#suggest").click())`);
        await until(() => page.eval<boolean>(`document.querySelector("#suggest").hidden || null`));
        assert.equal(await page.eval<string>(`document.querySelector("#suggest-line").textContent`), "Add lines from your other apps with Change…");
        assert.deepEqual(page.errors, []);
      }
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Daily Brief: beside Send now, when the last brief went and to whom, or where it goes before any; Suggest lines… only where Change can open with it (#840)", { skip, timeout: TEST_MS + START_MS }, async (ctx) => {
    // The day and time of a send are written in en-GB; where the browser can't be started in en-GB, only that they're there.
    const gb = await takesLang("en-GB");
    if (!gb) ctx.diagnostic(`the day and time aren't checked as en-GB: ${notTaken("en-GB")}`);
    const preview = { date: "2026-12-27", html: "Your brief\n\n<b>Notion Backlog</b>\n• 3 open", tools: [], lines: [] };
    let sent: unknown[] = [];
    const site = await serve("daily-brief", (op) => (op === "preview" ? Promise.resolve({ result: preview }) : op === "list_sent" ? Promise.resolve({ result: { sent } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const where = () => until(() => page.eval<string>(`(() => { const s = document.querySelector("#send"); return s && !s.disabled ? document.querySelector("#where").textContent : ""; })()`));
      await page.goto(site.url, 800);
      assert.equal(await where(), "Goes to your own chat on Telegram.");
      // Outside the web client (no frame), Change can't open from here: one line says how, with the app bar's Change…, and
      // no button that can't.
      assert.equal(await page.eval<string>(`[document.querySelector("#suggest-band").hidden, document.querySelector("#suggest").hidden, document.querySelector("#suggest-line").textContent].join(" | ")`), "false | true | Add lines from your other apps with Change…");
      sent = [
        { id: 2, at: "2026-12-27T09:40:00.000Z", text: "Your brief\n\n• b", lines: 1, by: "schedule", to: null, error: "The brief wasn't sent." },
        { id: 1, at: "2026-12-27T12:00:00.000Z", text: "Your brief\n\n• a", lines: 1, by: "you", to: "Ada", error: null },
      ];
      await page.goto(site.url, 800);
      // Noon UTC: the same day wherever the test runs.
      assert.match(await where(), gb ? /^Last sent to Ada on Telegram on Sun 27 Dec at \d\d:\d\d\.$/ : /^Last sent to Ada on Telegram on .*\b27\b.* at \D*\d{1,2}[:.]\d\d\b.*\.$/);
      // One sent without a name for the chat: your own chat.
      sent = [{ id: 3, at: "2026-12-28T12:00:00.000Z", text: "Your brief\n\n• c", lines: 1, by: "schedule", to: null, error: null }, ...sent];
      await page.goto(site.url, 800);
      assert.match(await where(), gb ? /^Last sent to your own chat on Telegram on Mon 28 Dec at \d\d:\d\d\.$/ : /^Last sent to your own chat on Telegram on .*\b28\b.* at \D*\d{1,2}[:.]\d\d\b.*\.$/);
      // Only the sample data's briefs: never the last send, never a schedule that ran, and each one tagged Sample (#844).
      sent = [{ id: 9, at: "2026-12-28T07:00:00.000Z", text: "Your brief\n\n• s", lines: 1, by: "schedule", to: "your chat", error: null, sample: true }];
      await page.goto(site.url, 800);
      assert.equal(await where(), "Goes to your own chat on Telegram.");
      assert.equal(await page.eval<string>(`[document.querySelector("#morning").hidden, document.querySelector("#sent .sent-sample")?.textContent, document.querySelector("#sent .sent-to")?.textContent].join(" | ")`), "false | Sample | This sample brief was never sent to Telegram.");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Daily Brief: each app with no lines yet has a group of its own with its line, and one that answered with none says Nothing today", { skip, timeout: TEST_MS }, async () => {
    const tools = [
      { id: "habits", name: "Habits", answered: false },
      { id: "issue-tracker", name: "Issue Tracker", answered: true },
      { id: "todoist-today", name: "Todoist Today", answered: false },
      { id: "garmin-trend", name: "Garmin Trend", answered: false },
      { id: "notion-backlog", name: "Notion Backlog", answered: true },
    ];
    const lines = [{ tool: "notion-backlog", id: "open", label: "Open", text: "3 open", on: true }];
    const preview = { date: "2026-12-27", html: "Your brief\n\n<b>Notion Backlog</b>\n• 3 open", tools, lines };
    const site = await serve("daily-brief", (op) => (op === "preview" ? Promise.resolve({ result: preview }) : op === "list_sent" ? Promise.resolve({ result: { sent: [] } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      const groups = await until(() =>
        page.eval<{ head: string; none: string }[] | null>(`(() => {
          const g = [...document.querySelectorAll("#groups .group")];
          return g.length ? g.map((x) => ({ head: x.querySelector(".group-name").textContent.replace(/\\s+/g, " ").trim(), none: x.querySelector(".group-none")?.textContent ?? "" })) : null;
        })()`),
      );
      assert.deepEqual(groups, [
        { head: "Issue Tracker", none: "Nothing today." },
        { head: "Notion Backlog", none: "" },
        // Each app that gave no lines has a group of its own: names are never joined in one heading.
        { head: "Habits", none: "Install or update this app from Official Apps, then allow Daily Brief to read it." },
        { head: "Todoist Today", none: "Install this app from Official Apps, then allow Daily Brief to read it." },
        { head: "Garmin Trend", none: "Install this app from Official Apps, then allow Daily Brief to read it." },
      ]);
      // Each link carries its place: that app in Official Apps, and Allowed to on Daily Brief's own Info.
      const links = await page.eval<string[][]>(`[...document.querySelectorAll("#groups .group-none")].filter((p) => p.querySelector("a")).map((p) => [...p.querySelectorAll("a")].map((a) => a.getAttribute("href")))`);
      assert.deepEqual(links.map((l) => l[0]), ["/#/new/apps/habits", "/#/new/apps/todoist-today", "/#/new/apps/garmin-trend"]);
      for (const l of links) assert.match(l[1], /^\/#\/c\/[a-z0-9-]+\?at=allowed$/);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Todoist Today: a failed read with nothing ever read shows the notice only, with no ring of 0 left, no empty Today and no Set up line on the page; a list read empty before keeps them", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "todoist"));
    t.platform.setSecret(USER, "todoist", "TODOIST_TOKEN", "todoist-page-words-token-test-only");
    t.platform.approveGrants(USER, "todoist");
    await installFrom(t.platform, resolve(SEEDS, "todoist-today"));
    t.platform.approveGrants(USER, "todoist-today");
    const base = await call("todoist-today", "list_today", {});
    let read: string | null = null;
    const site = await serve("todoist-today", (op) => (op === "list_today" || op === "refresh" ? Promise.resolve({ result: { ...base, refreshed_at: read, saved: false, error: "Todoist couldn't be read." } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      const seen = () => until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); if (!e || e.hidden) return ""; return ["ring", "today-group", "calm"].map((id) => id + "=" + document.getElementById(id).hidden).join(" "); })()`));
      assert.equal(await seen(), "ring=true today-group=true calm=true");
      // Read empty before, then a read fails: the ring, Today and "Nothing left for today." stay, with the notice.
      read = new Date().toISOString();
      await page.goto(site.url, 800);
      assert.equal(await seen(), "ring=false today-group=false calm=false");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Kid Quotes: a kid's delete stopped by a quote added meanwhile says why, not That didn't work", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "kid-quotes"));
    t.platform.approveGrants(USER, "kid-quotes");
    await call("kid-quotes", "add_kid", { name: "Juno" });
    // A quote comes in between the question and the delete: the delete names 0 quotes, so the app stops it.
    const site = await serve("kid-quotes", (op, input) =>
      op === "delete_kid" ? call("kid-quotes", "add_quote", { kid: "Juno", text: "The moon follows our car." }).then(() => failure("kid-quotes", "delete_kid", input)) : undefined,
    );
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      await until(() => page.eval<boolean>(`!!document.querySelector('#kid-list [aria-label="More for Juno"]')`));
      await page.eval(`document.querySelector('#kid-list [aria-label="More for Juno"]').click()`);
      await page.eval(`document.querySelector("#kid-list .menu-item.danger").click()`);
      await until(() => page.eval<boolean>(`document.querySelector("#confirm").open`));
      await page.eval(`document.querySelector("#confirm-yes").click()`);
      const said = await until(() => page.eval<string>(`[...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent).join(" | ")`));
      assert.equal(said, "Juno has 1 quote now, so delete Juno again to delete that quote too.", JSON.stringify(await call("kid-quotes", "list_kids", {})));
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  /** Hewn Feedback's page with Post from Hewn shown, `answer` taking calls first; what post_issue was called with. */
  const feedback = async (answer: (op: string, input: any) => Promise<unknown> | undefined = () => undefined) => {
    await installFrom(t.platform, resolve(SEEDS, "hewn-feedback"));
    t.platform.approveGrants(USER, "hewn-feedback");
    const posts: any[] = [];
    const site = await serve("hewn-feedback", (op, input) => {
      const own = answer(op, input);
      if (own) return own;
      if (op === "post_issue") return posts.push(input), Promise.resolve({ error: "operation_failed", message: "not here" });
      if (op === "list_feedback") return call("hewn-feedback", op, {}).then((r) => ({ result: { ...r, post: { ...r.post, direct: true } } }));
      return undefined;
    });
    return { site, posts };
  };
  /** Types into one of the boxes as the owner does. */
  const type = (id: string, value: string) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`;

  test("Hewn Feedback: GitHub with no GitHub secret (Token) says which secret, with Go to GitHub connection; a refused one draws the glyph once, in place of the square", { skip, timeout: TEST_MS }, async () => {
    let github: Record<string, unknown> = { status: "not_ready", error: null };
    const { site } = await feedback((op) =>
      op === "list_feedback" ? call("hewn-feedback", op, {}).then((r) => ({ result: { ...r, github } })) : op === "refresh" ? Promise.resolve({ result: { github, issues: 0, changed: 0, matched: 0 } }) : undefined,
    );
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      await until(() => page.eval<boolean>(`!document.querySelector("#github").hidden || null`));
      assert.deepEqual(await page.eval<string[]>(`[document.querySelector("#github p").textContent, document.querySelector("#github .cap-ref") ? "glyph" : "bare", document.querySelector("#github a").textContent]`), ["There's no GitHub secret (Token) yet.", "glyph", "Go to GitHub connection"]);
      github = { status: "failed", error: "GitHub refused the GitHub secret (Token).", checked_at: new Date().toISOString(), read_at: new Date(Date.now() - 3 * 86_400_000).toISOString() };
      await page.goto(site.url, 800);
      assert.equal(
        await until(() => page.eval<string>(`(() => { const n = document.querySelector("#github"); return n.classList.contains("danger") ? [n.querySelector("p").textContent, n.querySelectorAll("p .cap-ref").length, n.classList.contains("named")].join(" | ") : null; })()`)),
        "GitHub refused the GitHub secret (Token). | 1 | true",
      );
      // Under the notice, the foot says when GitHub was last read through: a look that failed just now doesn't count.
      assert.match(await page.eval<string>(`document.querySelector("#fetched").textContent`), /^GitHub read 3 days ago\.$/);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Hewn Feedback: the confirm shows a title as it is, $& and $1 too", { skip, timeout: TEST_MS }, async () => {
    const { site } = await feedback();
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      await until(() => page.eval<boolean>(`!document.querySelector("#post-direct").hidden`));
      await page.eval(type("subject", "Price $& and $1 b"));
      await page.eval(`document.querySelector("#post-direct").click()`);
      await until(() => page.eval<boolean>(`document.querySelector("#confirm").open`));
      assert.deepEqual(await page.eval<string[]>(`[document.querySelector("#confirm-title").textContent, document.querySelector("#confirm-text").textContent]`), ["Post issue on hewntools/hewn?", "“Price $& and $1 b”"]);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Hewn Feedback: a draft that couldn't be kept as the confirm showed it posts nothing, not the older text kept before", { skip, timeout: TEST_MS }, async () => {
    // The first title is kept; keeping the change fails, so the stored draft is the older one.
    const { site, posts } = await feedback((op) => (op === "update_draft" ? Promise.resolve({ error: "operation_failed", message: "disk full" }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      await page.goto(site.url, 800);
      await until(() => page.eval<boolean>(`!document.querySelector("#post-direct").hidden`));
      await page.eval(type("subject", "Older title"));
      await until(async () => (await call("hewn-feedback", "list_feedback", {})).drafts.some((d: any) => d.title === "Older title"));
      await page.eval(type("subject", "Newer title"));
      await page.eval(`document.querySelector("#post-direct").click()`);
      await until(() => page.eval<boolean>(`document.querySelector("#confirm").open`));
      await page.eval(`document.querySelector("#confirm-yes").click()`);
      await until(() => page.eval<boolean>(`[...document.querySelectorAll("#toasts .toast")].some((t) => t.textContent.includes("The draft couldn't be kept."))`));
      assert.deepEqual(posts, [], "nothing posts");
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Ghost Deck: a stored read error shows as kept, Ghost drawn with its glyph, with Go to Ghost connection, and a line kept before 0.5.0 reads as the new one", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "ghost"));
    t.platform.setConfig(USER, "ghost", "GHOST_API_URL", "https://blog.example.com");
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", `${"a".repeat(24)}:${"0f".repeat(32)}`);
    t.platform.approveGrants(USER, "ghost");
    await installFrom(t.platform, resolve(SEEDS, "ghost-deck"));
    t.platform.approveGrants(USER, "ghost-deck");
    const base = await call("ghost-deck", "get_deck", {});
    let error = "Ghost asks to slow down for a minute.";
    const site = await serve("ghost-deck", (op) => (op === "get_deck" || op === "refresh" ? Promise.resolve({ result: { ...base, refreshed_at: new Date().toISOString(), saved: false, error } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const shown = () => until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); return e && !e.hidden ? document.querySelector("#fetch-error-text").textContent : ""; })()`));
      await page.goto(site.url, 800);
      assert.equal(await shown(), "Ghost asks to slow down for a minute.", "the connection's reason shows as it was kept");
      assert.equal(await page.eval<string>(`(() => { const a = document.querySelector("#go-connection"); return a.hidden ? "" : a.getAttribute("href"); })()`), "/#/c/ghost", "with a way to the connection");
      // A line kept before 0.5.0, with its step: the line that replaced it, and Go to Ghost connection is the way to act.
      error = "Ghost refused the secret, so replace it in Connections.";
      await page.goto(site.url, 800);
      assert.equal(await shown(), "Ghost refused the secret.");
      const drawn = await page.eval<string>(`(() => { const n = document.querySelector("#fetch-error"); return [n.classList.contains("named"), !!n.querySelector("#fetch-error-text .cap-ref .app-icon svg"), !!n.querySelector("#go-connection .cap-ref"), document.querySelector("#go-connection").hidden].join(" "); })()`);
      assert.equal(drawn, "true true true false", "the notice names Ghost with its glyph, without the square, and Go to Ghost connection shows");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Issue Tracker over sample follows: the sample line, no notice from a quiet read before GitHub is set up, and the notice by hand", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "github"));
    t.platform.approveGrants(USER, "github");
    await installFrom(t.platform, resolve(SEEDS, "issue-tracker"));
    t.platform.approveGrants(USER, "issue-tracker");
    const notSetUp = "The GitHub connection isn't set up yet.";
    let error: string | null = null;
    let reads = 0;
    const follows = () => ({ follows: [{ repo: "hewntools/hewn", number: null, added_at: "2026-12-28T08:00:00.000Z", refreshed_at: null, error, unread: false, issues: 0, sample: "followed" }] });
    const site = await serve("issue-tracker", (op) =>
      op === "list_follows" ? Promise.resolve({ result: follows() }) : op === "refresh" ? ((reads++, (error = notSetUp)), Promise.resolve({ result: { follows: [] } })) : undefined,
    );
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const state = () => page.eval<string>(`[document.querySelector("#fetch-error").hidden, document.querySelector("#fetched").textContent].join(" | ")`);
      await page.goto(site.url, 800);
      // The quiet read on open found GitHub not set up: the sample line stays, and no notice.
      await until(async () => reads === 1 || null);
      await sleep(500);
      assert.equal(await state(), "true | These are sample issues until GitHub is read.");
      await page.eval(`document.querySelector("#refresh").click()`);
      await until(async () => reads === 2 || null);
      assert.equal(await until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); return e.hidden ? "" : document.querySelector("#fetch-error-text").textContent; })()`)), notSetUp);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Ghost Deck's Refresh (#912): the loader while it reads, sample posts read quietly before Ghost is set up show no notice, Refresh by hand does, and saved posts say so", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "ghost"));
    t.platform.approveGrants(USER, "ghost");
    await installFrom(t.platform, resolve(SEEDS, "ghost-deck"));
    t.platform.approveGrants(USER, "ghost-deck");
    const base = await call("ghost-deck", "get_deck", {});
    let answer: (() => void) | null = null;
    let reads = 0;
    let deck = { ...base, refreshed_at: null, saved: true, sample: true, error: null };
    const notSetUp = () => ({ result: { ...deck, error: "The Ghost connection isn't set up yet." } });
    const site = await serve("ghost-deck", (op) => (op === "get_deck" ? Promise.resolve({ result: deck }) : op === "refresh" ? (reads++, new Promise((ok) => (answer = () => ok(notSetUp())))) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const state = () => page.eval<string>(`(() => { const r = document.querySelector("#refresh"); return [r.getAttribute("aria-disabled"), !!r.querySelector(".loader svg"), r.textContent, document.querySelector("#wait-status").textContent, document.querySelector("#fetch-error").hidden, document.querySelector("#fetched").textContent].join(" | "); })()`);
      await page.goto(site.url, 800);
      assert.equal(await until(() => page.eval<boolean>(`!!document.querySelector("#refresh .loader")`).then((x) => x || null)), true);
      assert.equal(await state(), "true | true | Reading… | Reading… | true | These are sample posts until Ghost is read.");
      answer!();
      assert.equal(await until(() => state().then((x) => (x.startsWith("false") ? x : null))), "false | false | Refresh |  | true | These are sample posts until Ghost is read.");
      await page.eval(`document.querySelector("#refresh").click()`);
      // By hand: the read is asked for, then answered.
      await until(async () => reads === 2 || null);
      answer!();
      assert.equal(await until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); return e.hidden ? "" : document.querySelector("#fetch-error-text").textContent; })()`)), "The Ghost connection isn't set up yet.");
      // Posts saved here, not the sample: they say so, and the page doesn't read Ghost over them on open.
      deck = { ...base, refreshed_at: null, saved: true, sample: false, error: null };
      await page.goto(site.url, 800);
      assert.equal(await until(() => page.eval<string>(`document.querySelector("#fetched").textContent || null`)), "These posts were saved here, not read from Ghost.");
      assert.equal(await page.eval<string>(`document.querySelector("#refresh").textContent`), "Refresh");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Garmin Trend's Refresh (#912): it waits with the loader, keeps focus and takes no second press; a quiet read over sample data before Garmin is set up shows no notice, and Refresh by hand does", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "garmin"));
    t.platform.approveGrants(USER, "garmin");
    await installFrom(t.platform, resolve(SEEDS, "garmin-trend"));
    t.platform.approveGrants(USER, "garmin-trend");
    const base = await call("garmin-trend", "trend", {});
    let reads = 0;
    let answer: (() => void) | null = null;
    const notSetUp = { result: { ...base, refreshed_at: null, saved: true, sample: true, error: "The Garmin connection isn't set up yet." } };
    let trend = { ...base, refreshed_at: null, saved: true, sample: true, error: null };
    const site = await serve("garmin-trend", (op) =>
      op === "trend" ? Promise.resolve({ result: trend }) : op === "refresh" ? (reads++, new Promise((ok) => (answer = () => ok(notSetUp)))) : undefined,
    );
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const state = () => page.eval<string>(`(() => { const r = document.querySelector("#refresh"); return [r.getAttribute("aria-disabled"), r.getAttribute("aria-busy"), !!r.querySelector(".loader svg"), r.textContent, document.querySelector("#wait-status").textContent, document.querySelector("#fetch-error").hidden, document.querySelector("#fetched").textContent].join(" | "); })()`);
      await page.goto(site.url, 800);
      // The quiet read on open, waiting: the loader in Refresh, and the status says so.
      assert.equal(await until(() => page.eval<boolean>(`!!document.querySelector("#refresh .loader")`).then((x) => x || null)), true);
      assert.equal(await state(), "true | true | true | Reading… | Reading… | true | These are sample numbers until Garmin is read.");
      answer!();
      // Not set up, over sample data, read quietly: the sample line stays, and no notice.
      assert.equal(await until(() => state().then((x) => (x.startsWith("false") ? x : null))), "false |  | false | Refresh |  | true | These are sample numbers until Garmin is read.");
      // By hand: focus stays on Refresh, a second press while it reads does nothing, and the failure is the notice.
      await page.eval(`(() => { const r = document.querySelector("#refresh"); r.focus(); r.click(); r.click(); })()`);
      assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector("#refresh")`), true, "Refresh keeps focus");
      // The press's read reaches here a moment after the click; a second one would come as soon.
      await until(async () => reads >= 2 || null);
      await sleep(300);
      assert.equal(reads, 2, "one read on open, one by hand");
      answer!();
      assert.equal(await until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); return e.hidden ? "" : document.querySelector("#fetch-error-text").textContent; })()`)), "The Garmin connection isn't set up yet.");
      // Days an agent saved here, not the sample: they say so, not "sample numbers" (follow-up to #834).
      trend = { ...base, refreshed_at: null, saved: true, sample: false, error: null };
      await page.goto(site.url, 800);
      assert.equal(await until(() => page.eval<string>(`document.querySelector("#fetched").textContent || null`)), "These days were saved here, not read from Garmin.");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });

  test("Garmin Trend: a stored read error shows as the plain line, a refused secret says where to replace it, and days read still show", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "garmin"));
    t.platform.setSecret(USER, "garmin", "GARMIN_API_KEY", "garmin-personal-api-key-test-only");
    t.platform.approveGrants(USER, "garmin");
    await installFrom(t.platform, resolve(SEEDS, "garmin-trend"));
    t.platform.approveGrants(USER, "garmin-trend");
    const base = await call("garmin-trend", "trend", {});
    let error = "Garmin answered 500 for sleep: upstream boom.";
    let read: string | null = new Date().toISOString();
    const site = await serve("garmin-trend", (op) => (op === "trend" || op === "refresh" ? Promise.resolve({ result: { ...base, refreshed_at: read, saved: false, error } }) : undefined));
    const b = await launchIn("en-GB");
    try {
      const page = await b.page(DESK);
      const shown = () => until(() => page.eval<string>(`(() => { const e = document.querySelector("#fetch-error"); return e && !e.hidden ? document.querySelector("#fetch-error-text").textContent : ""; })()`));
      await page.goto(site.url, 800);
      assert.equal(await shown(), "Garmin couldn't be read.", "a line kept before #653, in the connection's words, isn't shown");
      error = "Garmin refused the secret.";
      await page.goto(site.url, 800);
      assert.equal(await shown(), "Garmin refused the secret.");
      // Garmin drawn with its glyph in place of the notice's square, and Connections a link to the connection's page.
      const drawn = await page.eval<string>(`(() => { const n = document.querySelector("#fetch-error"); return [n.classList.contains("named"), !!n.querySelector(".cap-ref .app-icon svg"), n.querySelector("a")?.getAttribute("href"), getComputedStyle(n, "::before").display].join(" "); })()`);
      assert.equal(drawn, "true true /#/c/garmin none", "the notice names Garmin with its glyph, without the square, and links Connections");
      // Hidden: the headline, and every section but last night's.
      const hidden = () => page.eval<string>(`[document.querySelector("#headline").hidden, [...document.querySelectorAll("main section:not(#night)")].every((s) => s.hidden)].join(" ")`);
      assert.equal(await hidden(), "false false", "days were read (a part failed, or a read before): they show, with the notice");
      // Part of Garmin read: the line names the part that wasn't, Garmin with its glyph, a block below the heading.
      error = "Heart rate variability and Body Battery couldn't be read from Garmin.";
      await page.goto(site.url, 800);
      assert.equal(await shown(), "Heart rate variability and Body Battery couldn't be read from Garmin.");
      const gap = await page.eval<string>(`String(document.querySelector("#fetch-error").getBoundingClientRect().top - document.querySelector(".hero").getBoundingClientRect().bottom >= 20)`);
      assert.equal(gap, "true", "the notice sits a block apart from the heading");
      read = null;
      await page.goto(site.url, 800);
      await shown();
      assert.equal(await hidden(), "true true", "nothing read yet: the notice only, no empty rows or charts");
      assert.equal(await page.eval<boolean>(`!document.querySelector("#unread")`), true, "the failure notice alone, with no Set up Garmin line on the page");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });
});

describe("the line at the foot after a Refresh: one way to say how long ago, in every app (DS › Refresh)", () => {
  const APPS = ["garmin-trend", "todoist-today", "notion-backlog", "issue-tracker", "hewn-feedback", "ghost-deck", "aurora-watch"];
  const source = (app: string) => {
    const s = readFileSync(resolve(import.meta.dirname, "..", "seeds", app, "ui", "app.js"), "utf8");
    const at = s.indexOf("  function readAgo(at) {");
    assert.ok(at >= 0, `${app} has readAgo`);
    return s.slice(at, s.indexOf("\n  }\n", at) + 4);
  };

  test("the same words in all seven: minutes, hours, days up to 6, then the day with no clock time", () => {
    const one = source(APPS[0]);
    for (const app of APPS) assert.equal(source(app), one, `${app} says it as the others do`);
    const readAgo = new Function("globalThis", `${one}; return readAgo;`)({ hewn: { locale: "en-US", timeZone: "UTC" } }) as (at: number) => string;
    const MIN = 60_000;
    const back = (ms: number) => readAgo(Date.now() - ms);
    assert.deepEqual(
      [back(40 * MIN), back(60 * MIN), back(5 * 60 * MIN), back(24 * 60 * MIN), back(3 * 1440 * MIN), back(6 * 1440 * MIN)],
      ["40 min ago", "1 hour ago", "5 hours ago", "1 day ago", "3 days ago", "6 days ago"],
    );
    assert.equal(readAgo(Date.UTC(2026, 0, 2, 17, 44)), "on Jan 2");
  });
});
