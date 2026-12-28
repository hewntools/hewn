// SPDX-License-Identifier: AGPL-3.0-or-later
// A schedule in the Inbox, in words: the operation as its name reads, the cadence as a time is written, one sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

type Need = { kind: string; detail?: string; operation?: string; cadence?: string; by?: string; failures?: number; stopped?: boolean };
const { opWords, scheduleDetail } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/schedule-words.js"))) as {
  opWords: (op: string) => string;
  scheduleDetail: (n: Need, locale?: string) => string;
};

test("an agent's proposed schedule: who, the operation in words and the cadence in words", () => {
  assert.equal(opWords("fetch_tonight@1"), "Fetch tonight");
  const ask = { kind: "schedule", detail: "Codex wants to run fetch_tonight daily 18:00", by: "Codex", operation: "fetch_tonight@1", cadence: "daily 18:00" };
  assert.equal(scheduleDetail(ask, "en-US"), "Codex wants to run Fetch tonight daily at 6:00 PM");
  assert.equal(scheduleDetail(ask, "sv-SE"), "Codex wants to run Fetch tonight daily at 18:00");
  assert.equal(scheduleDetail({ ...ask, cadence: "weekly mon 07:00" }, "sv-SE"), "Codex wants to run Fetch tonight weekly on Monday at 07:00");
  assert.equal(scheduleDetail({ ...ask, cadence: "hourly" }), "Codex wants to run Fetch tonight every hour");
  // A cron one an agent asks for, in words too (smoke round 2, B10); one that reads as none of the usual kinds, quoted.
  assert.equal(scheduleDetail({ ...ask, cadence: "*/15 * * * *" }), "Codex wants to run Fetch tonight every 15 minutes");
  assert.equal(scheduleDetail({ ...ask, cadence: "0 7 * * 1-5" }, "en-GB"), "Codex wants to run Fetch tonight on weekdays at 07:00");
  assert.equal(scheduleDetail({ ...ask, cadence: "0 * * * *" }), "Codex wants to run Fetch tonight every hour");
  assert.equal(scheduleDetail({ ...ask, cadence: "0 9 1 1 *" }), "Codex wants to run Fetch tonight on “0 9 1 1 *”");
});

test("a schedule that stopped after failing: one sentence, no code name, no raw cadence", () => {
  const stopped = { kind: "schedule", detail: "fetch_tonight stopped running daily 18:00: it failed 3 times in a row", operation: "fetch_tonight@1", cadence: "daily 18:00", stopped: true, failures: 3 };
  const said = scheduleDetail(stopped, "en-US");
  assert.equal(said, "Fetch tonight stopped running daily at 6:00 PM after 3 failures in a row");
  assert.doesNotMatch(said, /[:;]\s|_/, "one sentence, no code");
  assert.equal(scheduleDetail({ ...stopped, failures: 1 }, "en-US"), "Fetch tonight stopped running daily at 6:00 PM after a failure");
  // Stopped with no count: still not an agent's proposal.
  assert.equal(scheduleDetail({ ...stopped, failures: 0 }, "en-US"), "Fetch tonight stopped running daily at 6:00 PM");
  // A proposal with no one named.
  assert.equal(scheduleDetail({ kind: "schedule", operation: "get@1", cadence: "hourly" }), "An agent wants to run Get every hour");
});

test("any other row, or one from before these fields, stays as it came", () => {
  assert.equal(scheduleDetail({ kind: "review", detail: "Codex changed it: it waits for you" }), "Codex changed it: it waits for you");
  assert.equal(scheduleDetail({ kind: "schedule", detail: "as it was" }), "as it was");
});
