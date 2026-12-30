// SPDX-License-Identifier: AGPL-3.0-or-later
// Each Official App (seeds/) installs fresh through the full validation, as on an owner's Hewn: manifest, bundle,
// contracts, migrations, its own test cases, its sample data, and its page and widgets drawn in a browser from that
// sample data. A widget that doesn't fit, or a page with errors, fails its install here (#979).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { chromiumCheck, findBrowser } from "@hewntools/cli/visual.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");

describe("each Official App installs fresh, its page and widgets drawn in a browser", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup({ visualCheck: chromiumCheck(browser) })));
  afterEach(() => t.cleanup());
  const ids = readdirSync(SEEDS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  test("that is every Official App, each with the new names: app.json, its requires.apps (#997)", () => {
    assert.deepEqual(ids.toSorted(), (JSON.parse(readFileSync(join(SEEDS, "shelf.json"), "utf8")).tools as string[]).toSorted());
    assert.equal(ids.length, 22);
    for (const id of ids) assert.ok(existsSync(join(SEEDS, id, "app.json")) && !existsSync(join(SEEDS, id, "capability.json")), id);
  });
  for (const id of ids) {
    test(`${id} installs and passes its own tests`, { skip }, async () => {
      // The tools it needs are installed first, as on the shelf; one it can do without (optional) isn't.
      const needs = ((JSON.parse(readFileSync(join(SEEDS, id, "app.json"), "utf8")).requires?.apps ?? []) as { id: string; optional?: boolean }[]).filter((d) => !d.optional);
      for (const d of needs) assert.equal((await installFrom(t.platform, join(SEEDS, d.id))).status, "promoted", d.id);
      const r = await installFrom(t.platform, join(SEEDS, id));
      assert.equal(r.status, "promoted");
      // The page and the widgets were drawn, not skipped.
      assert.doesNotMatch(r.log.join("\n"), /(visual|widget) check skipped/);
    });
  }
});
