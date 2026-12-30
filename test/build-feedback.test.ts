// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { resolve } from "node:path";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { editText, SEED, setup } from "./helpers.ts";

const seed = (ws: string) => cpSync(SEED, ws, { recursive: true });

describe("build feedback: Got what you asked for?", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  test("yes, no with a note, or skip; once live only; owner only; shown with the build's context; gone with a purge", async () => {
    const b = await t.build(() => t.platform.create(USER, { name: "Running Log", purpose: "runs", requirements: "r" }), seed);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.buildContext(USER, b.buildId).feedback, undefined);
    const no = t.platform.setBuildFeedback(USER, b.buildId, { score: "no", note: "  pace is wrong  " });
    assert.equal(no.score, "no");
    assert.equal(no.note, "pace is wrong");
    assert.ok(no.at);
    assert.deepEqual(t.platform.buildContext(USER, b.buildId).feedback, no);
    // A later answer replaces it (the note goes when there is none).
    assert.deepEqual(t.platform.setBuildFeedback(USER, b.buildId, { score: "yes" }).note, undefined);
    assert.throws(() => t.platform.setBuildFeedback(USER, b.buildId, { score: "meh" }), /score must be/);
    assert.throws(() => t.platform.setBuildFeedback(USER, b.buildId, { score: "no", note: "x".repeat(1001) }), /at most 1000/);
    assert.throws(() => t.platform.setBuildFeedback(t.claude, b.buildId, { score: "yes" }), /owner actions/);
    assert.throws(() => t.platform.setBuildFeedback(USER, "b-nope", { score: "yes" }), /no build/);
    // Not for a build that didn't go live.
    const failed = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "break it" }), (ws) => editText(`${ws}/src/index.ts`, (s) => s.replace("runCount: r.n,", "runCount: r.n + 1,")));
    assert.equal(failed.status, "failed");
    assert.throws(() => t.platform.setBuildFeedback(USER, failed.buildId, { score: "yes" }), /isn't live/);
    t.platform.archive(USER, "running-log");
    await t.platform.purge(USER, "running-log", "running-log");
    assert.equal(t.platform.registry.buildFeedback(b.buildId), undefined);
  });

  test("the report: what each build ran on, attempts, how it ended, the answer, and the signs in the record", async () => {
    // v1 live; a failed change that is then fixed (a retry); a change soon after; a restore to v1.
    const first = await t.build(() => t.platform.create(USER, { name: "Running Log", purpose: "runs", requirements: "r" }), seed);
    t.platform.setBuildFeedback(USER, first.buildId, { score: "yes" });
    const broken = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "break it" }), (ws) => editText(`${ws}/src/index.ts`, (s) => s.replace("runCount: r.n,", "runCount: r.n + 1,")));
    assert.equal(broken.status, "failed");
    // The fix carries on from the broken build's workspace (#87): it undoes the break there.
    t.queue((ws) => editText(`${ws}/src/index.ts`, (s) => s.replace("runCount: r.n + 1,", "runCount: r.n,")));
    const fixed = await t.platform.settle((await t.platform.retryBuild(USER, broken.buildId, { fix: true })).buildId);
    assert.equal(fixed.status, "promoted", fixed.log.join("\n"));
    t.platform.setBuildFeedback(USER, fixed.buildId, { score: "no", note: "still wrong" });
    const third = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "add notes" }), () => {});
    assert.equal(third.status, "promoted");
    await t.platform.rollback(USER, "running-log", 1);

    const report = t.platform.buildReport(USER);
    assert.equal(report.days, 30);
    const rows = report.builds;
    // `appId`, and `capabilityId` beside it until 0.6.0 (#996).
    assert.ok(rows.length && rows.every((r) => r.appId === "running-log" && r.capabilityId === r.appId));
    assert.deepEqual(
      rows.map((r) => r.buildId),
      [third.buildId, fixed.buildId, broken.buildId, first.buildId],
      "newest first",
    );
    const by = Object.fromEntries(rows.map((r) => [r.buildId, r]));
    assert.equal(by[first.buildId].kind, "create");
    assert.equal(by[first.buildId].builder, "script");
    assert.match(by[first.buildId].brief!, /^(\d+\.\d+\.\d+\+)?[0-9a-f]{12}$/);
    assert.equal(by[first.buildId].attempts, 1);
    assert.equal(by[first.buildId].feedback?.score, "yes");
    assert.deepEqual(by[first.buildId].signals, { fixed: false, changedSoon: true, restored: false, deletedSoon: false }, "the next change came within a day");
    assert.equal(by[broken.buildId].status, "failed");
    assert.match(by[broken.buildId].failure!, /test/);
    assert.equal(by[broken.buildId].signals.fixed, true, "it was retried");
    assert.deepEqual(by[fixed.buildId].feedback, { score: "no", note: "still wrong", at: by[fixed.buildId].feedback!.at });
    assert.equal(by[fixed.buildId].signals.changedSoon, true);
    assert.equal(by[third.buildId].signals.restored, true, "v3 was rolled back to v1 within a week");
    assert.equal(by[third.buildId].signals.changedSoon, false);
    // Owner only; the window is the owner's, within a day and a year, and the report says which it used.
    assert.throws(() => t.platform.buildReport(t.claude), /owner actions/);
    const narrow = t.platform.buildReport(USER, { days: 0.0001 });
    assert.equal(narrow.days, 1, "the window is at least a day");
    assert.equal(narrow.builds.length, 4);
    assert.equal(t.platform.buildReport(USER, { days: 1000 }).days, 365);
    // Deleting the tool within a day of a build going live is a sign on that build.
    t.platform.archive(USER, "running-log");
    const gone = Object.fromEntries(t.platform.buildReport(USER).builds.map((r) => [r.buildId, r.signals.deletedSoon]));
    assert.equal(gone[third.buildId], true);
    assert.equal(gone[broken.buildId], false, "a failed build didn't go live, so it wasn't deleted soon after");
  });

  test("a restore of an installed app's fork is seen, though the words name the versions by the numbers shown (#791)", async () => {
    const shelf = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
    const preview = await t.platform.hubStage(USER, shelf, "plant-log");
    const installed = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: "Plant Log", sample: true })).buildId);
    assert.equal(installed.status, "promoted", installed.log.join("\n"));
    const id = installed.capabilityId;
    const calls = JSON.parse(new TextDecoder().decode(shelf.find((x) => x.id === "plant-log")!.files["sample/calls.json"]));
    const change = async () => {
      const b = await t.platform.settle((await t.platform.setSample(USER, id, JSON.stringify(calls.slice(0, 1)))).buildId);
      assert.equal(b.status, "promoted", b.log.join("\n"));
      return b;
    };
    // The fork's v1 (Hewn's v2), restored to the install: the line reads "v1 → v<n> from Official Apps".
    const fork = await change();
    const { words } = await t.platform.rollback(USER, id, 1);
    assert.match(words, /^v1 → v\d+ from Official Apps$/);
    const signals = () => Object.fromEntries(t.platform.buildReport(USER).builds.map((r) => [r.buildId, r.signals.restored]));
    assert.equal(signals()[fork.buildId], true, "the fork's version was restored away from");
    assert.equal(signals()[installed.buildId], false);
    // A line from before the record, which held Hewn's own numbers in its words, still counts.
    const later = await change();
    t.platform.registry.addLifecycleEvent(id, "rollback", `v${later.resultVersion} → v1`, USER.id);
    assert.equal(signals()[later.buildId], true, "an old line, read by its words");
  });
});
