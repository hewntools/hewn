// SPDX-License-Identifier: AGPL-3.0-or-later
// Day 7 of the week is Sunday too, as in cron: the scheduler runs "0-7", "5-7" and "7" as their words read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { nextRun, parseCron } from "@hewntools/core/schedules.ts";

const { scheduleDetail } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/schedule-words.js"))) as {
  scheduleDetail: (n: { kind: string; operation: string; cadence: string; by: string }, locale?: string) => string;
};
const said = (cadence: string) => scheduleDetail({ kind: "schedule", operation: "get@1", cadence, by: "Codex" }, "en-GB");
const days = (cadence: string) => {
  const d = parseCron(cadence).dow;
  return d === "*" ? "*" : [...d].sort().join(",");
};
// The weekdays of the next 14 runs from a Monday (2026-12-28), in UTC: which days it really runs on.
const runDays = (cadence: string) => {
  const cron = parseCron(cadence);
  const out = new Set<number>();
  for (let i = 0, t = Date.UTC(2026, 11, 28); i < 14; i++) out.add(new Date((t = nextRun(cron, "UTC", t))).getUTCDay());
  return [...out].sort().join(",");
};

test("0-7 is every day: it runs on all seven, and reads daily", () => {
  assert.equal(days("0 9 * * 0-7"), "0,1,2,3,4,5,6");
  assert.equal(runDays("0 9 * * 0-7"), "0,1,2,3,4,5,6");
  assert.equal(said("0 9 * * 0-7"), "Codex wants to run Get daily at 09:00");
});

test("5-7 is Friday to Sunday, in the scheduler and in words", () => {
  assert.equal(days("0 9 * * 5-7"), "0,5,6");
  assert.equal(runDays("0 9 * * 5-7"), "0,5,6");
  assert.equal(said("0 9 * * 5-7"), "Codex wants to run Get on Friday, Saturday and Sunday at 09:00");
});

test("7 alone is Sunday, in the scheduler and in words", () => {
  assert.equal(days("0 9 * * 7"), "0");
  assert.equal(runDays("0 9 * * 7"), "0");
  assert.equal(said("0 9 * * 7"), "Codex wants to run Get weekly on Sunday at 09:00");
});

test("a day past 7 is still refused", () => {
  assert.throws(() => parseCron("0 9 * * 8"), /day-of-week out of range/);
});
