// SPDX-License-Identifier: AGPL-3.0-or-later
// Gift Ideas' page in a real browser (follow-up to #843): an occasion for several people under Later reads as the
// occasion, with how many people under it, and an occasion renamed in its sheet is deleted under the new name.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, serveCandidate, type Screen } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const DESK: Screen = { name: "desk", width: 1100, height: 1000, mobile: false, scale: 1 };
const START_MS = 90_000;
const TEST_MS = START_MS + 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Gift Ideas' page: Later rows for several people, and a renamed occasion", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    // Gift Ideas needs a model to be ready (it suggests gifts): no model is reached here.
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light", standard: "test-std" } }, prices: { "anthropic/test-light": { input: 1, output: 5 }, "anthropic/test-std": { input: 1, output: 5 } } });
  });
  afterEach(() => t.cleanup());
  const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: "gift-ideas", operation, input })).result as any;
  const until = async <T>(read: () => Promise<T | null | undefined | false>): Promise<T> => {
    for (;;) {
      const v = await read();
      if (v) return v;
      await sleep(100);
    }
  };

  test("an occasion for three people is the occasion, with \"3 people\" under it, and a renamed occasion asks to be deleted under the new name", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "gift-ideas"));
    t.platform.approveGrants(USER, "gift-ideas");
    // One occasion for three people, 200 days from today, so under Later (past the 90 days of Coming up) on any day.
    const later = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(5, 10);
    for (const name of ["Ada", "Ben", "Maya"]) {
      const { id } = await call("add_person", { name });
      await call("add_occasion", { name: "Housewarming", date: later, person_id: id });
    }
    const anniversary = (await call("add_occasion", { name: "Wedding anniversary", date: "06-08" })).id;
    // One person's own occasion, also under Later: the row names them.
    const ada = (await call("list_people")).people.find((p: any) => p.name === "Ada").id;
    await call("add_occasion", { name: "Graduation", date: later, person_id: ada });
    const site = await serveCandidate({
      uiDir: resolve(SEEDS, "gift-ideas", "ui"),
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
      const page = await b.page(DESK);
      const ev = <T>(js: string) => page.eval<T>(js);
      await page.goto(site.url, 800);
      const rows = await until(() => ev<string[]>(`(() => { const r = [...document.querySelectorAll(".later li .t")].map((n) => n.innerText.replace(/\\s+/g, " ").trim()); return r.some((t) => t.startsWith("Housewarming")) ? r : null; })()`));
      assert.equal(rows.find((r) => r.startsWith("Housewarming")), "Housewarming 3 people", `the row is the occasion, with how many people under it: ${JSON.stringify(rows)}`);
      assert.ok(!rows.some((r) => /Ada, Ben/.test(r)), "no list of names in a title");
      assert.ok(rows.includes("Graduation For Ada"), `one person is named under the occasion: ${JSON.stringify(rows)}`);

      // Renamed in its sheet: the ⋯ item and the confirm say the new name.
      await ev(`document.querySelector('[data-occasion="${anniversary}"]').click()`);
      await until(() => ev<boolean>(`!!document.querySelector("#occasion-form")`));
      await ev(`(() => { const i = document.querySelector('#occasion-form input[name="name"]'); i.focus(); i.value = "Our anniversary"; i.dispatchEvent(new Event("input", { bubbles: true })); i.blur(); i.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); })()`);
      await until(async () => (await call("list_people")).occasions?.find((o: any) => o.id === anniversary)?.name === "Our anniversary");
      await until(() => ev<boolean>(`document.querySelector("#delete-occasion").innerText.replace(/\\s+/g, " ").includes("Our anniversary")`));
      await ev(`document.querySelector("#delete-occasion").click()`);
      assert.equal(await until(() => ev<string>(`document.querySelector("#confirm-dialog").open ? document.querySelector("#cd-title").textContent : ""`)), "Delete Our anniversary?");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });
});
