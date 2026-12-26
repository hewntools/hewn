// SPDX-License-Identifier: AGPL-3.0-or-later
// Back goes to the page the owner came from (web/app/trail.js, hewn #661); a page with nothing before it goes to its parent.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Entry = { page: string; hash: string; y?: number };
type Store = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
const { step, backTo, pageOf, scrollBack, tabTrail } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/trail.js"))) as {
  step: (trail: Entry[], hash: string, y?: number) => Entry[];
  scrollBack: (trail: Entry[], hash: string) => number | null;
  backTo: (trail: Entry[], label: string, href: string) => { label: string; href: string };
  pageOf: (hash: string) => string;
  tabTrail: (store: () => Store) => { read: () => Entry[]; moved: (hash: string, y?: number) => number | null };
};

const memory = (): Store & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};
const walk = (...hashes: string[]) => hashes.reduce<Entry[]>((trail, hash) => step(trail, hash), []);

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

test("Back to a page returns to where it was scrolled, and a page new to the trail opens at its top (#662)", () => {
  const store = memory();
  const tab = tabTrail(() => store);
  assert.equal(tab.moved("#/"), null, "the first page opens at its top");
  // Official Tools, scrolled 2362 px down to a tool, then that tool's page: new to the trail, at its top.
  assert.equal(tab.moved("#/new/tools", 0), null);
  assert.equal(tab.moved("#/new/tools/reading-list", 2362), null, "a page new to the trail opens at its top");
  // Back to Official Tools: where the list was.
  assert.equal(tab.moved("#/new/tools", 120), 2362);
  // On to another tool and back again: the list's scroll as it was when it was left the second time.
  tab.moved("#/new/tools/plant-log", 1800);
  assert.equal(tab.moved("#/new/tools", 0), 1800);
  // Home, further back: where Home was left.
  assert.equal(tab.moved("#/", 0), 0);
});

test("the same page again, with a new query or rewritten in place, isn't a way back: nothing to restore (#662)", () => {
  let trail = step(walk("#/", "#/activity"), "#/activity?view=builds", 640);
  assert.equal(scrollBack(trail, "#/activity?view=builds"), null);
  trail = step(trail, "#/c/habits", 300);
  assert.equal(scrollBack(trail, "#/activity"), 300, "the scroll kept for Activity, with its query");
  assert.equal(scrollBack(trail, "#/c/plant-log"), null, "a page not in the trail");
});

test("a store that refuses writes: nothing is restored, and nothing throws (#662)", () => {
  const tab = tabTrail(() => ({ getItem: () => null, setItem: () => { throw new Error("full"); } }));
  assert.equal(tab.moved("#/", 0), null);
  assert.equal(tab.moved("#/c/habits", 500), null);
});
