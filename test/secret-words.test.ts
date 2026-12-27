// SPDX-License-Identifier: AGPL-3.0-or-later
// A secret in the owner's words: one app's two secrets are told apart by number wherever one is named (a review's
// "waits until", the build page, the Inbox, Look…), and Look… says what to do in one sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

type Words = {
  keyName: (name: string, tool?: string) => string;
  secretLabel: (name: string, tool?: string, names?: string[]) => string;
  secretInSentence: (name: string, tool?: string, names?: string[]) => string;
  lookBody: (n: { secrets?: string; secretCount?: number; numbered?: boolean; disconnected?: boolean }, who: string) => string;
};
const { keyName, secretLabel, secretInSentence, lookBody } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/secret-words.js"))) as Words;

test("one secret is the app's secret; two or more are numbered in their order, as Allowed to lists them", () => {
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally"), "Tally secret");
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally", ["WEBHOOK_TOKEN"]), "Tally secret");
  const both = ["WEBHOOK_TOKEN", "API_TOKEN"];
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally", both), "Tally secret 1");
  assert.equal(secretLabel("API_TOKEN", "Tally", both), "Tally secret 2");
  // In a sentence: "the Tally secret", a numbered one without "the". A review waiting for both reads two names.
  assert.equal(secretInSentence("WEBHOOK_TOKEN", "Tally"), "the Tally secret");
  assert.equal(secretInSentence("API_TOKEN", "Tally", both), "Tally secret 2");
  const said = both.map((n) => secretInSentence(n, "Tally", both));
  assert.deepEqual(said, ["Tally secret 1", "Tally secret 2"]);
  // Without the app, the name in words.
  assert.equal(secretLabel("GITHUB_TOKEN"), "Github token");
  assert.equal(keyName("GITHUB_TOKEN", "GitHub"), "GitHub token");
});

test("Look…: change it (or them) where you got it, then let the agent build again or disconnect it, in one sentence", () => {
  assert.equal(lookBody({ secrets: "Tally secret" }, "Claude Code"), "Change the Tally secret where you got it, then let Claude Code build again or disconnect Claude Code on Agents.");
  assert.equal(lookBody({ secrets: "Tally secret 2", numbered: true }, "Claude Code"), "Change Tally secret 2 where you got it, then let Claude Code build again or disconnect Claude Code on Agents.");
  assert.equal(
    lookBody({ secrets: "Tally secrets 1 and 2", secretCount: 2, numbered: true }, "Claude Code"),
    "Change Tally secrets 1 and 2 where you got them, then let Claude Code build again or disconnect Claude Code on Agents.",
  );
  assert.equal(lookBody({ secrets: "Tally and GitHub secrets", secretCount: 2 }, "Codex"), "Change the Tally and GitHub secrets where you got them, then let Codex build again or disconnect Codex on Agents.");
  // Hewn can't name it: "that secret".
  assert.equal(lookBody({}, "Codex"), "Change that secret where you got it, then let Codex build again or disconnect Codex on Agents.");
  // Disconnected already: nothing to disconnect.
  assert.equal(lookBody({ secrets: "Tally secret", disconnected: true }, "an agent"), "Change the Tally secret where you got it, then let an agent build again.");
  for (const n of [{ secrets: "Tally secret" }, {}, { secrets: "a and b", secretCount: 2 }]) assert.equal(lookBody(n, "X").split(/[.!?] /).length, 1, "one sentence");
});
