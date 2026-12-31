// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { explainFailure, testCounts } from "@hewntools/core/failure.ts";

describe("plain-language build failures", () => {
  test("failing tests: counts and the first cause", () => {
    const log = [
      "attempt 3: validating candidate",
      "attempt 3: FAILED: 2 of 6 test cases failed:\n  - test 'log_progress caps pages': expected {\"pages\":300}, got {\"pages\":350}\n  - test 'stats': expected an error, got {}",
      "FAILED: no valid candidate after 3 attempts",
    ];
    assert.deepEqual(explainFailure(log), {
      title: "2 of 6 tests didn't pass",
      detail: "“log_progress caps pages” didn't return what its test expected.",
      attempt: 3,
      maxAttempts: 3,
    });
    assert.deepEqual(testCounts(log), { passed: 4, total: 6 });
  });

  test("builder unavailable, restarts, contract breaks", () => {
    assert.equal(explainFailure(["attempt 1: builder codex failed: not logged in", "FAILED: builder codex is unavailable. Fix it, then retry this build."]).title, "The builder isn't available");
    const renewed = explainFailure(["attempt 1: builder claude failed: …", "FAILED: Claude Code's sign-in was renewed or ended while this build ran, and Hewn couldn't get a fresh copy: use Claude Code once to sign in, then retry the build"]);
    assert.deepEqual([renewed.title, renewed.detail], ["The builder's sign-in needs renewing", "Claude Code's sign-in was renewed or ended while this build ran, and Hewn couldn't get a fresh copy: use Claude Code once to sign in, then retry the build"]);
    // At the start, OpenCode's provider's too.
    assert.equal(explainFailure(["FAILED: OpenCode's anthropic sign-in runs out within 20 minutes: use OpenCode yourself once to renew it, then try again."]).title, "The builder's sign-in needs renewing");
    assert.equal(explainFailure(["FAILED: interrupted by platform restart"]).title, "Interrupted by a restart");
    // The app changed under a build: by the words since 0.5.0, and by the old ones a stored log keeps.
    for (const line of ["FAILED: the app changed since this build started; request a new modification", "FAILED: capability changed since this build started; request a new modification"])
      assert.deepEqual(Object.values((({ title, detail }) => ({ title, detail }))(explainFailure([line]))), ["The app changed meanwhile", "Another version was promoted while this one was building."], line);
    const breaking = explainFailure(["FAILED: breaking change to a published operation contract (add a new operation version instead):\n  - record_run@1 input $.date: type changed"]);
    assert.equal(breaking.title, "It would break existing callers");
    assert.equal(breaking.detail, "record_run@1 input $.date: type changed");
  });

  test("the stall rule: the operation and what it ran on, or loading the code", () => {
    const say = (line: string) => explainFailure([line]);
    const t = say("FAILED: import_feed@1 worked for more than 10 seconds without a pause, on sample call 2, so Hewn's apps were restarted; not retried");
    assert.equal(t.title, "It worked too long without a pause");
    assert.match(t.detail, /^import_feed@1 worked for more than 10 seconds without a pause, on sample call 2, so Hewn's apps were restarted\. Split the work across calls\. It wasn't tried again/);
    assert.match(say("FAILED: Its code worked for more than 10 seconds without a pause while loading, so Hewn's apps were restarted; not retried").detail, /^Its code worked for more than 10 seconds without a pause while loading, so/);
    // A log from before tools were called apps (#649): read alike, told in today's words.
    assert.match(say("FAILED: Its code worked for more than 10 seconds without a pause while loading, so Hewn's tools were restarted; not retried").detail, /^Its code worked for more than 10 seconds without a pause while loading, so Hewn's apps were restarted\./);
  });

  test("code that never let go: log lines from before the stall rule (0.4.12, and before the tools ran in a process of their own)", () => {
    for (const line of ["FAILED: its code kept Hewn's tools from responding (running tick@1), so Hewn's apps were restarted; not retried", "FAILED: its code kept Hewn from responding (running tick@1), so Hewn was restarted; not retried"]) {
      assert.equal(explainFailure([line]).title, "Its code kept Hewn's apps from responding", line);
    }
  });

  test("a builder that kept crashing, with no validation run", () => {
    const f = explainFailure(["attempt 1: builder claude failed: exit 1", "attempt 2: builder claude failed: exit 1", "FAILED: no valid candidate after 2 attempts"]);
    assert.deepEqual(f, { title: "The builder stopped", detail: "exit 1", attempt: 2, maxAttempts: 2 });
  });

  test("a builder that stopped in words on two lines keeps both (#900)", () => {
    const words = "A run that renewed the Claude Code sign-in stopped partway.\nTry again in a minute or two.";
    assert.deepEqual(explainFailure([`attempt 1: builder claude failed: ${words}`, "FAILED: no valid candidate after 1 attempts"]), { title: "The builder stopped", detail: words, attempt: 1, maxAttempts: 1 });
    assert.deepEqual(explainFailure([`attempt 1: builder claude failed: ${words}`, `FAILED: ${words}`]), { title: "The builder's sign-in needs renewing", detail: words, attempt: 1 });
  });

  test("passing validation counts", () => assert.deepEqual(testCounts(["6 test cases passed"]), { passed: 6, total: 6 }));
});

describe("streamed intake replies", () => {
  test("message and questions are read from incomplete JSON as it arrives", async () => {
    const { partialReply } = await import("@hewntools/cli/intake.ts");
    assert.deepEqual(partialReply('{"kind":"questions","message":"Some'), { message: "Some" });
    assert.deepEqual(partialReply('{"kind":"questions","message":"Hi \\"you\\"\\n","questions":["One?","Tw'), { message: 'Hi "you"\n', questions: ["One?", "Tw"] });
    assert.deepEqual(partialReply('{"kind":"draft"'), {});
  });
});

test("an update that waited while its app changed: only the fact, as the title (Update, where it's offered again, does the rest)", () => {
  assert.deepEqual(explainFailure(["FAILED: Kid Quotes changed while this update waited."]), { title: "Kid Quotes changed while this update waited", detail: "" });
});

test("an update that waited for one the owner stopped: only the fact, as the title", () => {
  assert.deepEqual(explainFailure(["FAILED: The update of the GitHub connection was stopped."]), { title: "The update of the GitHub connection was stopped", detail: "" });
});
