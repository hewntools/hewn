// SPDX-License-Identifier: AGPL-3.0-or-later
// An install the owner waits for in its sheet (web/app/install-wait.js): when it has ended, and how long it's waited for.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Build = { status: string; capabilityId?: string };
type Clock = { now: () => number; sleep: (ms: number) => Promise<void>; every?: number; going?: () => boolean };
type Listed = { buildId: string; kind: string; status: string; request?: { source?: { from: string; id: string } } };
type Where = { path: string | null; screen: string | null } | undefined;
const { afterWait, installOnItsWay, pastDoorSave, settled, OPEN_WAIT_MS } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/install-wait.js"))) as {
  pastDoorSave: (at: Where, now: Where, id: string) => { path?: string; screen: string | null; done: string[] } | null;
  afterWait: (done: Build | null, at: { sheetOpen: boolean; stillHere: boolean }) => "tool" | "build" | null;
  installOnItsWay: (builds: Listed[], id: string) => Listed | null;
  settled: (look: () => Promise<Build | null>, ms: number, clock?: Clock) => Promise<Build | null>;
  OPEN_WAIT_MS: number;
};

/** A clock that only moves when the wait sleeps, and a build read from a list of statuses, one per look. */
const run = (statuses: (string | Error)[]) => {
  let t = 0;
  let looks = 0;
  const clock: Clock = { now: () => t, sleep: async (ms) => void (t += ms) };
  const look = async () => {
    const s = statuses[Math.min(looks++, statuses.length - 1)];
    if (s instanceof Error) throw s;
    return { status: s, capabilityId: "idea-tracker" };
  };
  return { clock, look, looks: () => looks, at: () => t };
};

test("an install waited for in its sheet ends once its build is promoted, and is looked at every 400 ms till then", async () => {
  const r = run(["waiting", "building", "validating", "promoted"]);
  assert.deepEqual(await settled(r.look, OPEN_WAIT_MS, r.clock), { status: "promoted", capabilityId: "idea-tracker" });
  assert.equal(r.looks(), 4);
  assert.equal(r.at(), 1200);
});

test("an end other than promoted ends the wait too, so the sheet hands over to the build's page", async () => {
  const r = run(["building", "failed"]);
  assert.equal((await settled(r.look, OPEN_WAIT_MS, r.clock))?.status, "failed");
});

test("a build still on its way after 60 s gives null: its build's page takes over", async () => {
  assert.equal(OPEN_WAIT_MS, 60_000);
  const r = run(["building"]);
  assert.equal(await settled(r.look, OPEN_WAIT_MS, r.clock), null);
  assert.equal(r.at(), 60_000);
  assert.equal(r.looks(), 150);
});

test("a look that fails counts as not read, and the next one tries again", async () => {
  const r = run([new Error("offline"), "open", "promoted"]);
  assert.equal((await settled(r.look, OPEN_WAIT_MS, r.clock))?.status, "promoted");
  assert.equal(r.looks(), 3);
});

test("the sheet closed while Install waits (Cancel, Esc, the backdrop): once the build ends, nothing opens and nothing moves (hewn #346)", async () => {
  // The owner presses Install, then closes the sheet at 2 s; the build goes live at 5 s.
  const r = run([...Array(12).fill("building"), "promoted"]);
  let sheetOpen = true;
  const closing = r.clock.sleep;
  r.clock.sleep = async (ms) => {
    await closing(ms);
    if (r.at() >= 2000) sheetOpen = false;
  };
  const done = await settled(r.look, OPEN_WAIT_MS, r.clock);
  assert.equal(done?.status, "promoted");
  assert.equal(afterWait(done, { sheetOpen, stillHere: true }), null);
  // Gone on to another page, with the sheet open there or not: nothing either.
  assert.equal(afterWait(done, { sheetOpen: true, stillHere: false }), null);
  // Still there with the sheet open: the tool opens; a build that didn't go live, or still on its way, opens its page.
  assert.equal(afterWait(done, { sheetOpen: true, stillHere: true }), "tool");
  assert.equal(afterWait({ status: "failed" }, { sheetOpen: true, stillHere: true }), "build");
  assert.equal(afterWait(null, { sheetOpen: true, stillHere: true }), "build");
  assert.equal(afterWait(null, { sheetOpen: false, stillHere: true }), null);
});

test("Get started's Install while that app's install is still on its way waits for that one, and starts no second install", () => {
  const hub = (id: string) => ({ source: { from: "hub", id } });
  const builds: Listed[] = [
    { buildId: "b-old", kind: "create", status: "failed", request: hub("habits") },
    { buildId: "b-file", kind: "create", status: "building", request: { source: { from: "file", id: "habits" } } },
    { buildId: "b-update", kind: "modify", status: "building", request: hub("habits") },
    { buildId: "b-other", kind: "create", status: "validating", request: hub("plant-log") },
  ];
  assert.equal(installOnItsWay(builds, "habits"), null, "a failed install, one from a file and an update aren't it");
  for (const status of ["waiting", "open", "building", "validating"]) assert.equal(installOnItsWay([...builds, { buildId: "b-now", kind: "create", status, request: hub("habits") }], "habits")?.buildId, "b-now", status);
  assert.equal(installOnItsWay(builds, "plant-log")?.buildId, "b-other");
  assert.equal(installOnItsWay([], "habits"), null);
});

test("Get started's wait stops once the owner leaves it: no more looks, and null", async () => {
  const r = run(["building"]);
  const going = () => r.at() < 2000;
  assert.equal(await settled(r.look, OPEN_WAIT_MS, { ...r.clock, going }), null);
  assert.equal(r.looks(), 5);
});

test("an install from Get started takes it past its door only while the owner is still where they pressed Install (#922)", () => {
  const door = { path: null, screen: "install" };
  const past = { path: "ready", screen: "open", done: ["ready-habits"] };
  // Still there: Open it, with the app marked (an app from More in Official Apps too, follow-up to #839).
  assert.deepEqual(pastDoorSave(door, { ...door }, "habits"), past);
  // On along the same path to a later step: that step stays, and the app is still marked.
  assert.deepEqual(pastDoorSave(door, { path: null, screen: "change" }, "habits"), { screen: "change", done: ["ready-habits"] });
  // Another path picked since: nothing is saved.
  assert.equal(pastDoorSave(door, { path: "build", screen: "install" }, "habits"), null);
  // Either unread: the step past the door, as before #922.
  assert.deepEqual(pastDoorSave(undefined, door, "habits"), past);
  assert.deepEqual(pastDoorSave(door, undefined, "habits"), past);
  assert.deepEqual(pastDoorSave(door, { ...door }, "idea-tracker"), { path: "ready", screen: "open", done: ["ready-idea-tracker"] });
});
