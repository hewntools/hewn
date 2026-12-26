// SPDX-License-Identifier: AGPL-3.0-or-later
// Aurora Watch's place form in a real browser (#690): one tap on a found place or a spot saves it and closes the form;
// a move that clears nights asks first; typed coordinates get their zone from find_timezone; a wrong value is said
// under its field. Open-Meteo is stubbed: search_places and find_timezone answer here.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, serveCandidate } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEED = resolve(import.meta.dirname, "../seeds/aurora-watch");
const START_MS = 90_000;
const TROMSO = { name: "Tromsø", region: "Troms, Norway", latitude: 69.6496, longitude: 18.957, timezone: "Europe/Oslo" };

describe("aurora watch's place form", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup()));
  afterEach(() => t.cleanup());
  const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: "aurora-watch", operation, input })).result as any;

  /** The screen with `stored` as the place (and one night kept there), or none; runs `body` and returns the calls made. */
  const withScreen = async (stored: boolean, body: (ui: { eval: <T>(js: string) => Promise<T>; until: (js: string) => Promise<void> }) => Promise<void>) => {
    await installFrom(t.platform, SEED);
    t.platform.approveGrants(USER, "aurora-watch");
    if (stored) {
      await call("set_place", { name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "Europe/Oslo" });
      const { date } = await call("dark_window");
      const start = Date.parse(`${date}T12:00:00Z`);
      const iso = (ms: number) => new Date(ms).toISOString();
      const noaa = [["time_tag", "kp", "observed", "noaa_scale"], ...[2, 3, 4, 3, 2, 2, 2, 2, 2].map((k, i) => [iso(start + i * 3 * 3_600_000).replace("T", " ").slice(0, 19), k.toFixed(2), "predicted", null])];
      const met = { properties: { timeseries: Array.from({ length: 27 }, (_, h) => ({ time: iso(start + h * 3_600_000).replace(".000", ""), data: { instant: { details: { cloud_area_fraction: 15 } } } })) } };
      await call("fetch_tonight", { date, noaa, met });
    }
    const calls: { op: string; input: any }[] = [];
    const site = await serveCandidate({
      uiDir: resolve(SEED, "ui"),
      manifest: {},
      invoke: async ({ operation, input }) => {
        const op = operation.replace(/@\d+$/, "");
        calls.push({ op, input });
        if (op === "search_places") return { result: { places: [TROMSO] } };
        if (op === "find_timezone") return { result: { timezone: "America/Anchorage" } };
        if (op === "fetch_tonight") return { error: "operation_failed", message: "not in this test" };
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
      const until = async (js: string) => {
        for (let i = 0; i < 200; i++) {
          if (await page.eval<boolean>(`!!(${js})`)) return;
          await new Promise((r) => setTimeout(r, 50));
        }
        assert.fail(`never true: ${js}`);
      };
      await until(`document.querySelector("form.place-form") || document.querySelector("[data-act=change-place]")`);
      if (stored) {
        await page.eval(`document.querySelector("[data-act=change-place]").click()`);
        await until(`document.querySelector("form.place-form")`);
      }
      await body({ eval: (js) => page.eval(js), until });
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
    return calls;
  };
  const type = (name: string, value: string) => `(() => { const i = document.querySelector("form.place-form [name=${name}]"); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`;
  const saved = (calls: { op: string; input: any }[]) => calls.filter((c) => c.op === "set_place").map((c) => c.input);

  test("a found place is saved with one tap, and the form closes", { skip, timeout: START_MS + 60_000 }, async () => {
    const calls = await withScreen(false, async (ui) => {
      await ui.eval(type("q", "Tromsø"));
      await ui.eval(`document.querySelector("form.place-form [data-act=search]").click()`);
      await ui.until(`document.querySelector(".found-place")`);
      await ui.eval(`document.querySelector(".found-place").click()`);
      await ui.until(`!document.querySelector("form.place-form")`);
    });
    assert.deepEqual(saved(calls), [{ name: "Tromsø", latitude: 69.6496, longitude: 18.957, timezone: "Europe/Oslo" }]);
    assert.deepEqual(calls.find((c) => c.op === "search_places")?.input.query, "Tromsø");
  });

  test("a spot that would clear the stored nights asks first, and saves on Move", { skip, timeout: START_MS + 60_000 }, async () => {
    const calls = await withScreen(true, async (ui) => {
      await ui.eval(`[...document.querySelectorAll("form.place-form [data-act=pick]")].find((b) => b.textContent.includes("Abisko")).click()`);
      await ui.until(`!document.querySelector(".move-confirm").hidden`);
      assert.match(await ui.eval<string>(`document.querySelector(".move-warn").textContent`), /^Moving to Abisko clears the 1 night stored for Tromsø\.$/);
      await ui.eval(`document.querySelector("[data-act=move]").click()`);
      await ui.until(`!document.querySelector("form.place-form")`);
    });
    assert.deepEqual(saved(calls), [{ name: "Abisko", latitude: 68.35, longitude: 18.83, timezone: "Europe/Stockholm" }]);
  });

  test("typed coordinates get their zone from find_timezone; a zone that changed alone asks first", { skip, timeout: START_MS + 60_000 }, async () => {
    const calls = await withScreen(true, async (ui) => {
      await ui.eval(`document.querySelector("details.coords").open = true`);
      // Tromsø's own coordinates: the button says nothing is cleared, but the zone comes back as another.
      await ui.eval(type("latitude", "69.65"));
      await ui.eval(type("longitude", "18.96"));
      await ui.eval(`document.querySelector("form.place-form button[type=submit]").click()`);
      await ui.until(`!document.querySelector(".move-confirm").hidden`);
      assert.match(await ui.eval<string>(`document.querySelector(".move-warn").textContent`), /^These coordinates are in another time zone, so saving them clears the 1 night stored for Tromsø\.$/);
      await ui.eval(`document.querySelector("[data-act=move]").click()`);
      await ui.until(`!document.querySelector("form.place-form")`);
    });
    assert.deepEqual(calls.find((c) => c.op === "find_timezone")?.input, { latitude: 69.65, longitude: 18.96 });
    assert.deepEqual(saved(calls), [{ name: "Tromsø", latitude: 69.65, longitude: 18.96, timezone: "America/Anchorage" }]);
  });

  test("a wrong value is said under its field, and nothing is sent", { skip, timeout: START_MS + 60_000 }, async () => {
    const calls = await withScreen(false, async (ui) => {
      await ui.eval(`document.querySelector("details.coords").open = true`);
      await ui.eval(type("latitude", "north"));
      await ui.eval(type("longitude", "200"));
      await ui.eval(`document.querySelector("form.place-form button[type=submit]").click()`);
      await ui.until(`document.querySelector("[name=latitude]").getAttribute("aria-invalid") === "true"`);
      const said = await ui.eval<string[]>(`["latitude", "longitude"].map((n) => document.querySelector("[name=" + n + "]").closest("label").querySelector(".field-error").textContent)`);
      assert.deepEqual(said, ["Write a number in decimal degrees, north positive, e.g. 69.65.", "Longitude goes from -180 to 180."]);
    });
    assert.deepEqual(calls.filter((c) => c.op === "find_timezone" || c.op === "set_place"), []);
  });
});
