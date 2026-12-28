// SPDX-License-Identifier: AGPL-3.0-or-later
// Why an app that isn't ready can't run, one line for each reason (#653): a widget, a preview and the run form say it,
// with the amber dot only when it waits on the owner, and what helps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

test("notReadyLine: each reason its own line, the dot only when it waits on the owner", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  type Line = { words: unknown; waits?: boolean; act: string; id?: string; broken?: string[] };
  const { notReadyLine, notReadyTone } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { notReadyLine: (st: object, cap?: object) => Line; notReadyTone: (l: Line) => string };
  const said = (st: object, cap?: object) => {
    const l = notReadyLine(st, cap);
    return [typeof l.words === "string" ? l.words : null, !!l.waits, l.act];
  };
  const base = { ready: false, pendingGrants: [], missingSecrets: [], missingConfig: [], missingDependencies: [] };
  assert.deepEqual(said({ ...base, pendingGrants: ["capability:habits/list@1"] }), ["Waits for your approval.", true, "setup"]);
  // An ask it only works with holds nothing back, and one the owner said no to isn't waited for.
  assert.deepEqual(said({ ...base, pendingGrants: ["capability:habits/list@1"], optionalGrants: ["capability:habits/list@1"], missingModel: "no model" }), ["Needs a model.", true, "setup"]);
  assert.deepEqual(said({ ...base, pendingGrants: ["host:x.example"], declinedGrants: ["host:x.example"], onlySaidNo: true }), ["This app can't run until you allow what it asks for.", false, "setup"]);
  assert.deepEqual(said({ ...base, missingSecrets: ["TOKEN"] }), ["Needs a secret.", true, "setup"]);
  assert.deepEqual(said({ ...base, missingSecrets: ["TOKEN"] }, { kind: "connection", operations: ["connect@1"] }), ["Not signed in.", true, "setup"]);
  assert.deepEqual(said({ ...base, missingSecrets: ["TOKEN"] }, { kind: "connection", operations: [{ name: "connect" }] }), ["Not signed in.", true, "setup"]);
  assert.deepEqual(said({ ...base, missingConfig: ["city"] }), ["Needs a setting.", true, "setup"]);
  assert.deepEqual(said({ ...base, missingConfig: ["city", "units"] }), ["Needs settings.", true, "setup"]);
  assert.deepEqual(said({ ...base, unsupportedAbi: "needs ABI 3.0" }), ["Needs a newer Hewn.", false, "update"]);
  // Daily Brief without Telegram: no approval to wait for, an app to install from Official Apps, or to restore while deleted.
  const gone = { ...base, missingDependencies: ["telegram/send_message@1"] };
  const telegram = notReadyLine({ ...gone, notInstalled: [{ id: "telegram", name: null, official: true }] });
  assert.deepEqual([telegram.words, telegram.waits, telegram.act, telegram.id], ["Needs an app that isn't installed.", true, "install", "telegram"]);
  const deleted = notReadyLine({ ...gone, notInstalled: [{ id: "telegram", name: null, deleted: true }] });
  assert.deepEqual([deleted.words, deleted.waits, deleted.act], ["Needs an app that isn't installed.", true, "restore"]);
  // Named, a connection reads "the ◎ Telegram connection", an app as itself ("Needs ◎ Habits."), as Official Apps say it.
  const el = (tag: string) => ({ tag, kids: [] as unknown[], append(...c: unknown[]) { this.kids.push(...c); }, appendChild(c: unknown) { this.kids.push(c); return c; }, setAttribute() {}, addEventListener() {}, classList: { add() {}, toggle() {} }, style: { setProperty() {} }, dataset: {}, querySelector: () => null });
  Object.assign(globalThis, { Node: class {} });
  Object.assign(globalThis.document, { createElement: el, createElementNS: (_: string, tag: string) => el(tag), createTextNode: (t: string) => t });
  const lead = (st: object) => (notReadyLine(st).words as unknown[])[0];
  assert.equal(lead({ ...gone, notInstalled: [{ id: "telegram", name: "Telegram", connection: true, official: true }] }), "Needs the ");
  assert.equal(lead({ ...base, missingDependencies: ["habits/list@1"], notInstalled: [{ id: "habits", name: "Habits", official: true }] }), "Needs ");
  const goneLead = (st: object) => ((notReadyLine(st) as Line & { gone?: unknown[] }).gone ?? [])[0];
  assert.equal(goneLead({ ...gone, notInstalled: [{ id: "telegram", name: "Telegram", connection: true, deleted: true }] }), "The ");
  assert.equal(goneLead({ ...base, missingDependencies: ["habits/list@1"], notInstalled: [{ id: "habits", name: "Habits", deleted: true }] }), "");
  // Not in Official Apps and gone for good: nowhere to get it from, so a change fixes it.
  assert.deepEqual(notReadyLine({ ...gone, notInstalled: [{ id: "telegram", name: null, official: false }] }).act, "fix");
  // One an installed app no longer offers: a change fixes it.
  const broken = notReadyLine({ ...base, missingDependencies: ["habits/gone@1"] });
  assert.deepEqual([broken.act, broken.waits, broken.broken], ["fix", undefined, ["habits/gone@1"]]);
  // The run form's notice: amber when it waits, danger when only a change or a newer Hewn helps, quiet when you said no.
  const tone = (st: object) => notReadyTone(notReadyLine(st));
  assert.equal(tone({ ...base, pendingGrants: ["host:x.example"] }), "notice");
  assert.equal(tone({ ...gone, notInstalled: [{ id: "telegram", name: null, deleted: true }] }), "notice");
  assert.equal(tone({ ...base, missingDependencies: ["habits/gone@1"] }), "notice danger");
  assert.equal(tone({ ...base, unsupportedAbi: "needs ABI 3.0" }), "notice danger");
  assert.equal(tone({ ...base, pendingGrants: ["host:x.example"], declinedGrants: ["host:x.example"], onlySaidNo: true }), "notice quiet");
});

test("optionalGone: an app it works with but doesn't need, deleted, reads as a needed one does (#822); one live or never had isn't", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  const realFetch = globalThis.fetch;
  const live = [{ id: "daily-brief", name: "Daily Brief" }, { id: "todoist-today", name: "Todoist Today" }];
  // Garmin Trend deleted; Habits deleted after it was installed again under another id (it stands for "habits").
  const deleted = [{ id: "garmin-trend", name: "Garmin Trend", connection: true }, { id: "habits-2", name: "Habits", standsFor: "habits" }];
  globalThis.fetch = ((url: string) => Promise.resolve(new Response(JSON.stringify(url.includes("archived=1") ? deleted : live), { status: 200, headers: { "content-type": "application/json" } }))) as typeof fetch;
  try {
    const kit = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
      caps: (refresh?: boolean) => Promise<Map<string, unknown>>;
      invalidateDeleted: () => void;
      optionalGone: (cap: object, all: Map<string, unknown>) => unknown[];
    };
    kit.invalidateDeleted();
    const all = await kit.caps(true);
    const brief = { requires: { capabilities: [{ id: "telegram", operations: ["send_message@2"] }, ...["habits", "todoist-today", "garmin-trend", "notion-backlog"].map((id) => ({ id, operations: ["brief_lines@1"], optional: true }))] } };
    assert.deepEqual(kit.optionalGone(brief, all), [
      { id: "habits", name: "Habits", deleted: true, answeredBy: "habits-2" },
      { id: "garmin-trend", name: "Garmin Trend", deleted: true, connection: true },
    ]);
    // Installed again: under its own id, or as an Official tool under another one (it stands for the id named).
    live.push({ id: "garmin-trend", name: "Garmin Trend" }, { id: "habits-3", name: "Habits", standsFor: "habits" } as never);
    assert.deepEqual(kit.optionalGone(brief, await kit.caps(true)), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});
