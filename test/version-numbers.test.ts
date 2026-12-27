// SPDX-License-Identifier: AGPL-3.0-or-later
// #672 The number a version of an installed app shows in the web client (kit.js `verOf`): the list's labels.
// #731 The owner's changes of an installed app are a fork's, with numbers of its own (v1, v2) and a Forked tag
// (`forkOf`): the owner's ruling on #784, no minor numbers. A version still to come is the live one's next (`next`).
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

// kit.js reaches for the page as it loads: no page here, and verOf draws nothing.
Object.assign(globalThis, { document: { addEventListener() {}, createElement: () => ({}) }, window: { addEventListener() {} } });
const { verOf, forkOf } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
  verOf: (c: unknown, n: number | string) => number | string;
  forkOf: (c: unknown, n: number | string) => boolean;
};

describe("a version's number in the web client (#672, #731)", () => {
  test("an app none of whose versions was installed shows its own numbers, none a fork's", () => {
    assert.equal(verOf({ version: 2, labels: null }, 3), 3);
    assert.equal(verOf(null, 3), 3);
    assert.equal(forkOf({ version: 2, labels: null }, 3), false);
  });

  test("installed at 4 and changed once: v4, then the fork's v1, and the next change is the fork's v2", () => {
    const c = { version: 2, labels: { 1: "4", 2: "1" }, forks: [2], next: "2" };
    assert.deepEqual([verOf(c, 1), verOf(c, 2), verOf(c, 3), verOf(c, 4)], ["4", "1", "2", "3"]);
    assert.deepEqual([forkOf(c, 1), forkOf(c, 2), forkOf(c, 3)], [false, true, true]);
  });

  test("an update from Official Apps isn't a fork's", () => {
    // v1 = 4 (the install), v2 = 5 (an update); live: v2.
    const c = { version: 2, labels: { 1: "4", 2: "5" }, forks: [], next: "1" };
    assert.equal(forkOf(c, 2), false);
    assert.equal(verOf(c, 3), "1");
  });

  test("a version that isn't a number is shown as it is, and isn't a fork's", () => {
    assert.equal(verOf({ version: 1, labels: { 1: "3" } }, "?"), "?");
    assert.equal(forkOf({ version: 1, labels: { 1: "3" } }, "?"), false);
  });
});
