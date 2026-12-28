// SPDX-License-Identifier: AGPL-3.0-or-later
// What an agent may do, on its row on Agents: a sentence a line, one app by name and more as how many (#834).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

test("scopeLines: a sentence a line, one app named, more counted", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  type Line = string | (string | { name: string })[];
  const { scopeLines } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { scopeLines: (a: object, all: Map<string, object>, named: (c: { name: string }) => string) => Line[] };
  const all = new Map(["gift-ideas", "habits", "plant-log", "reading-list", "gone"].map((id) => [id, { id, name: id === "gift-ideas" ? "Gift Ideas" : id === "habits" ? "Habits" : id, version: id === "gone" ? null : 1 }]));
  const said = (a: object) => scopeLines(a, all, (c) => `◎ ${c.name}`).map((l) => [l].flat().join(""));
  assert.deepEqual(said({ scopes: ["discover", "invoke", "create"], capabilities: "*", except: ["gift-ideas"] }), ["Sees and uses every app except ◎ Gift Ideas.", "Makes new apps."]);
  assert.deepEqual(said({ scopes: ["discover", "invoke", "modify", "create", "inbox"], capabilities: "*" }), ["Sees, uses and changes apps.", "Makes new apps.", "Reads your inbox."]);
  assert.deepEqual(said({ scopes: ["discover", "invoke"], capabilities: ["habits", "plant-log", "reading-list"] }), ["Sees and uses only 3 apps."]);
  assert.deepEqual(said({ scopes: ["discover", "invoke"], capabilities: ["habits", "gone"] }), ["Sees and uses only ◎ Habits."], "a deleted app isn't counted");
  assert.deepEqual(said({ scopes: ["discover", "invoke"], capabilities: "*", except: ["gift-ideas", "habits"] }), ["Sees and uses every app except 2 apps."]);
  assert.deepEqual(said({ scopes: ["discover", "invoke"], capabilities: [] }), ["Sees and uses no apps."]);
  assert.deepEqual(said({ scopes: ["create"], capabilities: "*" }), ["Makes new apps."]);
  assert.deepEqual(said({ scopes: [], capabilities: "*" }), ["No access."]);
  for (const a of [{ scopes: ["discover", "invoke", "modify", "create", "inbox"], capabilities: "*", except: ["gift-ideas"] }]) for (const l of said(a)) assert.equal(l.split(/[.!?] /).length, 1, `one sentence: ${l}`);
});
