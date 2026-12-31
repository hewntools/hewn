// SPDX-License-Identifier: AGPL-3.0-or-later
// What the screen in a tool's frame is, for Get started's asks (#627, screen-gate.js): it changes on the way in's
// second load only. A sheet or Allow is answered as the screen that is there; the setup read as the screen a Reload in
// place brings, so an Undo back to Get started as shipped reads its setup on its first ask.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Screen = { version: number; getStarted: boolean; load: string };
const { screenGate } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/screen-gate.js"))) as {
  screenGate: (waitMs: number) => { readonly opened: Screen | null; way(s: Screen): void; load(): void; now(): Promise<Screen | null>; settled(): Promise<Screen | null> };
};
const WAIT = 60;
const shipped: Screen = { version: 1, getStarted: true, load: "a" };
const changed: Screen = { version: 2, getStarted: false, load: "b" };
const undone: Screen = { version: 3, getStarted: true, load: "c" };
const tick = () => new Promise((r) => setTimeout(r, 5));

test("the first screen: asks wait for it, and it's there on the way in's second load, not its first", async () => {
  const g = screenGate(WAIT);
  g.way(shipped);
  const asked = g.now();
  const read = g.settled();
  g.load();
  assert.equal(g.opened, null, "the way in's own page");
  g.load();
  assert.equal(g.opened, shipped);
  assert.equal(await asked, shipped);
  assert.equal(await read, shipped);
});

test("no screen came in time: nothing to answer as", async () => {
  const g = screenGate(WAIT);
  g.way(shipped);
  assert.equal(await g.now(), null);
  assert.equal(await g.settled(), null);
});

test("an Undo back to Get started as shipped: its first setup read, asked before its load is counted, is answered as it", async () => {
  const g = screenGate(WAIT);
  g.way(changed);
  g.load();
  g.load();
  assert.equal(g.opened, changed);
  // Reload in place on to the shipped version: the new page asks as it starts, before the frame's load event.
  g.way(undone);
  g.load();
  const read = g.settled();
  const sheet = g.now();
  await tick();
  g.load();
  assert.equal(await read, undone, "the setup read waits for the screen the Reload brings");
  assert.equal(await sheet, changed, "a sheet or Allow asked in that window is the screen that was there");
  assert.equal(g.opened, undone);
});

test("a Reload in place on to a changed version: a setup read in the window is answered as the changed one", async () => {
  const g = screenGate(WAIT);
  g.way(shipped);
  g.load();
  g.load();
  g.way(changed);
  g.load();
  const read = g.settled();
  await tick();
  g.load();
  assert.equal(await read, changed);
});

test("a way in that failed (no second load): the setup read falls back to the screen that is there, after the wait", async () => {
  const g = screenGate(WAIT);
  g.way(shipped);
  g.load();
  g.load();
  g.way(changed);
  g.load();
  const started = Date.now();
  assert.equal(await g.settled(), shipped);
  assert.ok(Date.now() - started >= WAIT - 5, "it waited");
  assert.equal(await g.now(), shipped, "no wait for a sheet");
});

test("a second Reload before the first's screen came: only the latest way in counts its loads", async () => {
  const g = screenGate(WAIT);
  g.way(shipped);
  g.load();
  g.load();
  g.way(changed);
  g.load();
  g.way(undone);
  g.load();
  assert.equal(g.opened, shipped, "one load of the latest way in");
  g.load();
  assert.equal(g.opened, undone);
  g.load();
  assert.equal(g.opened, undone, "a load after that changes nothing (the tool's own navigation)");
});
