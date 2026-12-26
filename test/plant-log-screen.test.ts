// SPDX-License-Identifier: AGPL-3.0-or-later
// Plant Log's plant page in a real browser (#720): the ⋯ menu in the plant's head starts closed, opens on ⋯, closes
// again, and holds the plant's delete. The page has no `.hidden` rule of its own, so the menu uses the attribute.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, serveCandidate } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEED = resolve(import.meta.dirname, "../seeds/plant-log");

describe("plant log's plant page: the ⋯ menu", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    // Plant Log needs a model to be ready (it identifies plants); nothing here calls one.
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
  });
  afterEach(() => t.cleanup());
  const START_MS = 90_000;
  const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: "plant-log", operation, input })).result as any;

  test("starts hidden; ⋯ opens it with the plant's delete, and ⋯ again closes it", { skip, timeout: START_MS + 60_000 }, async () => {
    await installFrom(t.platform, SEED);
    t.platform.approveGrants(USER, "plant-log");
    const plant = await call("add_plant", { name: "Monstera", water_every_days: 7 });
    const site = await serveCandidate({
      uiDir: resolve(SEED, "ui"),
      manifest: {},
      invoke: async ({ operation, input }) => {
        try {
          return { result: await call(operation.replace(/@\d+$/, ""), (input ?? {}) as any) };
        } catch (e) {
          return { error: "operation_failed", message: (e as Error).message };
        }
      },
    });
    const b = await launchBrowser(browser!, { startTimeoutMs: START_MS });
    try {
      const page = await b.page({ name: "desk", width: 1000, height: 900, mobile: false, scale: 1 });
      await page.goto(site.url, 800);
      await page.eval(`location.hash = "#plant-${plant.id}"`);
      const menu = () =>
        page.eval<{ shown: boolean; expanded: string | null; items: string[] } | null>(`(() => {
          const m = document.querySelector("#plant-menu");
          if (!m) return null;
          return { shown: m.getClientRects().length > 0, expanded: document.querySelector("#plant-more").getAttribute("aria-expanded"), items: [...m.querySelectorAll("button")].map((x) => x.textContent.replace(/\\s+/g, " ").trim()) };
        })()`);
      let m = await menu();
      for (let i = 0; !m && i < 100; i++) {
        await new Promise((r) => setTimeout(r, 100));
        m = await menu();
      }
      assert.ok(m, "the plant's page is drawn");
      assert.equal(m.shown, false, "the menu starts hidden");
      assert.deepEqual(m.items, ["Add a photo…", "Delete Monstera…"]);
      await page.eval(`document.querySelector("#plant-more").click()`);
      m = await menu();
      assert.deepEqual([m!.shown, m!.expanded], [true, "true"], "⋯ opens it");
      await page.eval(`document.querySelector("#plant-more").click()`);
      m = await menu();
      assert.deepEqual([m!.shown, m!.expanded], [false, "false"], "⋯ again closes it");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });
});
