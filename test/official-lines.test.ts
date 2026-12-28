// SPDX-License-Identifier: AGPL-3.0-or-later
// The Change drawer's note of apps a reply found in Official Apps: a line for each, never a run-on list (#834).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

test("officialLines: one line a card, each its own sentence", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  const { officialLines } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { officialLines: (cards: { name: string }[], named: (c: { name: string }) => string) => string[][] };
  const said = (names: string[]) => officialLines(names.map((name) => ({ name })), (c) => `◎ ${c.name}`).map((l) => l.join(""));
  assert.deepEqual(said(["Habits"]), ["◎ Habits is in Official Apps."]);
  assert.deepEqual(said(["Habits", "Plant Log", "Reading List"]), ["◎ Habits is in Official Apps.", "◎ Plant Log is in Official Apps.", "◎ Reading List is in Official Apps."]);
  assert.deepEqual(said([]), []);
});
