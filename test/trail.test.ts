// SPDX-License-Identifier: AGPL-3.0-or-later
// Back goes to the page the owner came from (web/app/trail.js, hewn #661); a page with nothing before it goes to its parent.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Entry = { page: string; hash: string };
type Store = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
const { step, backTo, pageOf, tabTrail } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/trail.js"))) as {
  step: (trail: Entry[], hash: string) => Entry[];
  backTo: (trail: Entry[], label: string, href: string) => { label: string; href: string };
  pageOf: (hash: string) => string;
  tabTrail: (store: () => Store) => { read: () => Entry[]; moved: (hash: string) => void };
};

const memory = (): Store & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const walk = (...hashes: string[]) => hashes.reduce<Entry[]>(step, []);

test("Home, then Info, then Versions: Back goes to Info under its name, and Back again to Home (#661)", () => {
  let trail = walk("#/", "#/c/habits", "#/c/habits/versions");
  // Versions names Info as its parent.
  assert.deepEqual(backTo(trail, "Habits", "#/c/habits"), { label: "Habits", href: "#/c/habits" });
  trail = step(trail, "#/c/habits");
  // Info names Home.
  assert.deepEqual(backTo(trail, "Home", "#/"), { label: "Home", href: "#/" });
  trail = step(trail, "#/");
  assert.deepEqual(trail.map((x) => x.page), ["#/"]);
});

test("a page reached from somewhere other than its parent goes back there, as Back", () => {
  // Official Tools, then a tool's Info: Info's parent is Home, but the owner came from Official Tools.
  const trail = walk("#/", "#/new/tools", "#/c/aurora-watch");
  assert.deepEqual(backTo(trail, "Home", "#/"), { label: "Back", href: "#/new/tools" });
});

test("a page opened from a link, with nothing before it, goes to its parent (#661)", () => {
  assert.deepEqual(backTo(walk("#/c/habits/versions"), "Habits", "#/c/habits"), { label: "Habits", href: "#/c/habits" });
  assert.deepEqual(backTo([], "Home", "#/"), { label: "Home", href: "#/" });
});

test("the query a page rewrites as it's used is the same page; Back returns with the query it had", () => {
  let trail = walk("#/", "#/new/tools?guide=1", "#/new/tools/habits");
  assert.deepEqual(backTo(trail, "Official Tools", "#/new/tools"), { label: "Official Tools", href: "#/new/tools?guide=1" });
  trail = step(trail, "#/run/habits?op=add_habit");
  trail = step(trail, "#/run/habits?op=check_in");
  assert.deepEqual(trail.map((x) => x.hash), ["#/", "#/new/tools?guide=1", "#/new/tools/habits", "#/run/habits?op=check_in"]);
  assert.equal(pageOf("#/run/habits?op=check_in"), "#/run/habits");
  assert.equal(pageOf(""), "#/");
});

test("the tab's trail survives a reload, stays bounded, and a broken one reads as empty", () => {
  const store = memory();
  const tab = tabTrail(() => store);
  tab.moved("#/");
  tab.moved("#/c/habits");
  // A reload: the same address again changes nothing.
  tabTrail(() => store).moved("#/c/habits");
  assert.deepEqual(tabTrail(() => store).read().map((x) => x.page), ["#/", "#/c/habits"]);
  for (let i = 0; i < 80; i++) tab.moved(`#/c/tool-${i}`);
  assert.equal(tab.read().length, 50);
  store.setItem("hewn.trail", "{ not json");
  assert.deepEqual(tab.read(), []);
  // Storage that refuses: nothing breaks, Back goes to the parent.
  const refusing = tabTrail(() => ({ getItem: () => null, setItem: () => { throw new Error("quota"); } }));
  refusing.moved("#/");
  assert.deepEqual(refusing.read(), []);
  // Storage turned off: reading sessionStorage itself throws. Nothing breaks.
  const off = tabTrail(() => {
    throw new Error("SecurityError");
  });
  off.moved("#/");
  assert.deepEqual(off.read(), []);
  assert.deepEqual(backTo(off.read(), "Home", "#/"), { label: "Home", href: "#/" });
});

test("Hewn opened at / (after sign-in, no hash) is Home: Back to it is #/, never an empty link that reloads the page", () => {
  const trail = walk("", "#/c/habits");
  assert.deepEqual(trail, [{ page: "#/", hash: "#/" }, { page: "#/c/habits", hash: "#/c/habits" }]);
  assert.deepEqual(backTo(trail, "Home", "#/"), { label: "Home", href: "#/" });
});

test("a page already in the trail cuts it back to there: Info, Versions, a version, Restore… back on Info, then Back goes Home", () => {
  let trail = walk("#/", "#/c/habits", "#/c/habits/versions", "#/c/habits/v/1");
  trail = step(trail, "#/c/habits");
  assert.deepEqual(trail.map((x) => x.page), ["#/", "#/c/habits"]);
  assert.deepEqual(backTo(trail, "Home", "#/"), { label: "Home", href: "#/" });
});

test("a page that rewrites its own query (replaceState, no hashchange) tells the trail, and Back returns with that query", () => {
  const store = memory();
  const tab = tabTrail(() => store);
  tab.moved("#/");
  tab.moved("#/settings");
  // Settings › AI's tab, written by the page itself (frame.js rewriter).
  tab.moved("#/settings?tab=ai");
  tab.moved("#/c/habits");
  assert.deepEqual(backTo(tab.read(), "Home", "#/"), { label: "Back", href: "#/settings?tab=ai" });
});
