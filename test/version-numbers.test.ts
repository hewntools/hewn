// SPDX-License-Identifier: AGPL-3.0-or-later
// #672 The number a version of an app from Official Apps shows in the web client (kit.js `verOf`): the list's labels,
// and for a version still to come, a change of the live one counted on as the server will count it (versionLabels).
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

// kit.js reaches for the page as it loads: no page here, and verOf draws nothing.
Object.assign(globalThis, { document: { addEventListener() {}, createElement: () => ({}) }, window: { addEventListener() {} } });
const { verOf } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { verOf: (c: unknown, n: number | string) => number | string };

describe("a version's number in the web client (#672)", () => {
  test("an app none of whose versions came from Official Apps shows its own numbers", () => {
    assert.equal(verOf({ version: 2, labels: null }, 3), 3);
    assert.equal(verOf(null, 3), 3);
  });

  test("installed from Official Apps at 3 and changed once: 3, 3.1, and the next change is 3.2", () => {
    const c = { version: 2, labels: { 1: "3", 2: "3.1" } };
    assert.deepEqual([verOf(c, 1), verOf(c, 2), verOf(c, 3)], ["3", "3.1", "3.2"]);
  });

  test("updated to 4, rolled back to 3, then changed: the change counts on from 3, after its changes there are", () => {
    // v1 = 3 (the install), v2 = 3.1 (a change), v3 = 4 (an update); live: v1 again after a rollback.
    const c = { version: 1, labels: { 1: "3", 2: "3.1", 3: "4" } };
    assert.equal(verOf(c, 4), "3.2");
  });

  test("a version that isn't a number is shown as it is", () => {
    assert.equal(verOf({ version: 1, labels: { 1: "3" } }, "?"), "?");
  });
});
