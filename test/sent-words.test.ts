// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

test("what a call waiting for the owner sends: every field, one sent empty says so; a commandBlock with no text is nothing", async () => {
  // Just enough of a DOM for h(): an element is its tag and what's put in it.
  const createElement = (tag: string) => ({ tag, kids: [] as unknown[], append(...c: unknown[]) { this.kids.push(...c); }, appendChild(c: unknown) { this.kids.push(c); return c; }, setAttribute() {}, addEventListener() {}, classList: { add() {} }, style: {} });
  Object.assign(globalThis, { Node: class {}, document: { addEventListener() {}, hidden: false, createElement, createTextNode: (t: string) => t }, window: { addEventListener() {} } });
  const { sentWords, inputWords, commandBlock } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
    sentWords: (i: unknown) => string;
    inputWords: (i: unknown) => string;
    commandBlock: (t?: string) => unknown;
  };
  const input = { id: 42, note: "", reason: null, tags: [], ids: [1, 2], where: { a: 1 } };
  assert.equal(sentWords(input), 'id: 42, note: empty, reason: empty, tags: empty, ids: 1, 2, where: {"a":1}');
  // Elsewhere (Activity, a schedule's row) the empty ones are left out, as before.
  assert.equal(inputWords(input), 'id: 42, tags: , ids: 1, 2, where: {"a":1}');
  for (const none of [{}, undefined, null]) assert.equal(sentWords(none), "");
  for (const none of [undefined, ""]) assert.ok(!commandBlock(none));
  assert.ok(commandBlock("hewn upgrade"));
});
