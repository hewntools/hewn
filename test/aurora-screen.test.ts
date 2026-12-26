// SPDX-License-Identifier: AGPL-3.0-or-later
// Aurora Watch's screen in a real browser (hewn #274): it has no Refresh, so opening it is how tonight's forecast
// updates between scheduled fetches. A forecast over half an hour old is fetched again, quietly; one that fails to
// update stays on screen and says so; a fresh one is left alone.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, serveCandidate } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEED = resolve(import.meta.dirname, "../seeds/aurora-watch");
const MIN = 60_000;

describe("aurora watch's screen: opening it updates a stale forecast", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup()));
  afterEach(() => t.cleanup());
  // Its start may take a while on a busy machine (the suite starts other browsers at the same time): it's given that
  // time, and each test with it, where a start once had 30 s.
  const START_MS = 90_000;
  const TEST_MS = START_MS + 60_000;
  const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: "aurora-watch", operation, input })).result as any;

  /**
   * The screen, served by the visual check's own server, with tonight stored as fetched `ageMin` minutes ago. Its
   * fetch_tonight answers as `fetch` says (a fresh forecast, or the sources unreachable); every other call is the
   * tool's own. Returns the fetch_tonight inputs the screen sent and what it shows once it has settled.
   */
  const open = async (ageMin: number, fetch: "ok" | "fails") => {
    await installFrom(t.platform, SEED);
    t.platform.approveGrants(USER, "aurora-watch");
    await call("set_place", { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" });
    const { date } = await call("dark_window");
    // NOAA's 3-hour Kp and MET Norway's hourly cloud from the night's 12:00 UTC, as fetch_tonight takes them in replays.
    const start = Date.parse(`${date}T12:00:00Z`);
    const iso = (ms: number) => new Date(ms).toISOString();
    const noaa = [["time_tag", "kp", "observed", "noaa_scale"], ...[2.3, 3.7, 4.7, 5.3, 4.3, 3.3, 2.7, 2.3, 2].map((k, i) => [iso(start + i * 3 * 3_600_000).replace("T", " ").slice(0, 19), k.toFixed(2), "predicted", null])];
    const met = { properties: { timeseries: Array.from({ length: 27 }, (_, h) => ({ time: iso(start + h * 3_600_000).replace(".000", ""), data: { instant: { details: { cloud_area_fraction: 15 } } } })) } };
    const stored = await call("fetch_tonight", { date, noaa, met });
    const fetched: unknown[] = [];
    const site = await serveCandidate({
      uiDir: resolve(SEED, "ui"),
      manifest: {},
      invoke: async ({ operation, input }) => {
        const op = operation.replace(/@\d+$/, "");
        if (op === "get_tonight") return { result: { ...(await call("get_tonight", input as any)), fetched_at: iso(Date.now() - ageMin * MIN) } };
        if (op === "fetch_tonight") {
          fetched.push(input);
          return fetch === "ok" ? { result: { ...stored, fetched_at: iso(Date.now()), reason: "Fetched again on open." } } : { error: "operation_failed", message: "NOAA didn't answer" };
        }
        try {
          return { result: await call(op, (input ?? {}) as any) };
        } catch (e) {
          return { error: "operation_failed", message: (e as Error).message };
        }
      },
    });
    const b = await launchBrowser(browser!, { startTimeoutMs: START_MS });
    try {
      const page = await b.page({ name: "desk", width: 1000, height: 900, mobile: false, scale: 1 });
      await page.goto(site.url, 800);
      const shown = () => page.eval<{ word: string; fetched: string; reason: string }>(`(() => ({ word: document.querySelector(".verdict .word")?.textContent ?? "", fetched: document.querySelector(".verdict .fetched")?.textContent ?? "", reason: document.querySelector(".verdict .reason")?.textContent ?? "" }))()`);
      // Settled: tonight is drawn, and not updating. The screen decides to fetch as it first draws tonight (a stale one
      // is drawn updating), so a drawn tonight that isn't updating is the end: one fetched, failed, or left alone.
      // Waited for as long as the test may take, not a count of tries.
      let seen = await shown();
      // The line reads "Fetched …", then "Updating…" or "Couldn't update" on a line of its own (textContent runs them together).
      while (!seen.fetched || /updating/i.test(seen.fetched)) {
        await new Promise((r) => setTimeout(r, 100));
        seen = await shown();
      }
      return { fetched, seen, errors: page.errors };
    } finally {
      await b.close();
      await site.close();
    }
  };

  test("fetched over half an hour ago: fetch_tonight runs quietly on open, and the new forecast is shown", { skip, timeout: TEST_MS }, async () => {
    const r = await open(120, "ok");
    assert.deepEqual(r.fetched.map((i: any) => i.quiet), [true], "one quiet fetch");
    assert.equal(r.seen.word, "Good");
    assert.equal(r.seen.reason, "Fetched again on open.");
    assert.doesNotMatch(r.seen.fetched, /couldn't|updating/i);
    assert.deepEqual(r.errors, []);
  });

  test("an update that fails keeps the forecast on screen and says it couldn't update", { skip, timeout: TEST_MS }, async () => {
    const r = await open(120, "fails");
    assert.equal(r.fetched.length, 1);
    assert.equal(r.seen.word, "Good", "the stored forecast stays");
    assert.match(r.seen.fetched, /^Fetched .+Couldn't update$/);
  });

  test("fetched a few minutes ago: nothing is fetched on open", { skip, timeout: TEST_MS }, async () => {
    const r = await open(5, "ok");
    assert.deepEqual(r.fetched, []);
    assert.doesNotMatch(r.seen.fetched, /couldn't|updating/i);
  });
});
