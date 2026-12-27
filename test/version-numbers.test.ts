// SPDX-License-Identifier: AGPL-3.0-or-later
// #672 The number a version of an app from Official Apps shows in the web client (kit.js `verOf`): the list's labels.
// #731 A change keeps the Official number it was made from and is marked changed (`changeOf`): the owner's ruling,
// "Official number plus Changed tag", with no number of the owner's own. A version still to come is a change of the
// live one.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

// kit.js reaches for the page as it loads: no page here, and verOf draws nothing.
Object.assign(globalThis, { document: { addEventListener() {}, createElement: () => ({}) }, window: { addEventListener() {} } });
const { verOf, changeOf } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
  verOf: (c: unknown, n: number | string) => number | string;
  changeOf: (c: unknown, n: number | string) => boolean;
};

describe("a version's number in the web client (#672, #731)", () => {
  test("an app none of whose versions came from Official Apps shows its own numbers, none a change", () => {
    assert.equal(verOf({ version: 2, labels: null }, 3), 3);
    assert.equal(verOf(null, 3), 3);
    assert.equal(changeOf({ version: 2, labels: null }, 3), false);
  });

  test("installed from Official Apps at 3 and changed once: 3 both, the second a change, and the next change too", () => {
    const c = { version: 2, labels: { 1: "3", 2: "3" }, changes: [2] };
    assert.deepEqual([verOf(c, 1), verOf(c, 2), verOf(c, 3)], ["3", "3", "3"]);
    assert.deepEqual([changeOf(c, 1), changeOf(c, 2), changeOf(c, 3)], [false, true, true]);
  });

  test("updated to 4, rolled back to 3, then changed: the change keeps 3", () => {
    // v1 = 3 (the install), v2 = 3 changed, v3 = 4 (an update); live: v1 again after a rollback.
    const c = { version: 1, labels: { 1: "3", 2: "3", 3: "4" }, changes: [2] };
    assert.equal(verOf(c, 4), "3");
    assert.equal(changeOf(c, 4), true);
    assert.equal(changeOf(c, 3), false, "an update from Official Apps isn't a change");
  });

  test("a version that isn't a number is shown as it is, and isn't a change", () => {
    assert.equal(verOf({ version: 1, labels: { 1: "3" } }, "?"), "?");
    assert.equal(changeOf({ version: 1, labels: { 1: "3" } }, "?"), false);
  });
});
