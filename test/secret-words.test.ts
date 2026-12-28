// SPDX-License-Identifier: AGPL-3.0-or-later
// A secret in the owner's words: one app's two secrets are told apart wherever one is named (a review's "waits until",
// Share, the Inbox, Look…), and Look… says what to do in one sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { secretOwnPart, secretWords } from "../packages/core/src/platform/sharing.ts";
import { labelledSecret as coreLabelled, secretsWords } from "../packages/core/src/platform/secret-words.ts";

type Words = {
  keyName: (name: string, tool?: string) => string;
  ownPart: (name: string, tool?: string) => string;
  secretLabel: (name: string, tool?: string, names?: string[]) => string;
  labelledSecret: (app: string, label: string) => string;
  lookBody: (n: { secrets?: string; secretCount?: number; disconnected?: boolean }, who: string) => string;
};
const { keyName, ownPart, secretLabel, labelledSecret, lookBody } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/secret-words.js"))) as Words;

test("one secret is the app's secret; one of two or more says which, by its name in words", () => {
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally"), "Tally secret");
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally", ["WEBHOOK_TOKEN"]), "Tally secret");
  const both = ["WEBHOOK_TOKEN", "API_TOKEN"];
  assert.equal(secretLabel("WEBHOOK_TOKEN", "Tally", both), "Tally secret (Webhook token)");
  assert.equal(secretLabel("API_TOKEN", "Tally", both), "Tally secret (API token)");
  // A review waiting for both reads two different names, not "the Tally secret and the Tally secret".
  const said = both.map((n) => `the ${secretLabel(n, "Tally", both)}`);
  assert.equal(new Set(said).size, 2, said.join(", "));
  // The app's name in front goes: TALLY_WEBHOOK_TOKEN is "Webhook token"; one that is only the app's name stays.
  assert.equal(secretLabel("TALLY_WEBHOOK_TOKEN", "Tally", ["TALLY_WEBHOOK_TOKEN", "TALLY_API_KEY"]), "Tally secret (Webhook token)");
  assert.equal(secretLabel("TALLY_API_KEY", "Tally", ["TALLY_WEBHOOK_TOKEN", "TALLY_API_KEY"]), "Tally secret (API key)");
  assert.equal(ownPart("SECRET_LOOKUP_API_TOKEN", "Secret Lookup"), "API token");
  assert.equal(ownPart("GITHUB_TOKEN", "GitHub"), "Token");
  assert.equal(ownPart("TALLY", "Tally"), "Tally");
  // Without the app, the name in words.
  assert.equal(secretLabel("GITHUB_TOKEN"), "Github token");
  assert.equal(keyName("GITHUB_TOKEN", "GitHub"), "GitHub token");
});

test("the label Share and the Inbox carry uses the same words as the web", () => {
  for (const [name, app] of [["WEBHOOK_TOKEN", "Tally"], ["TALLY_WEBHOOK_TOKEN", "Tally"], ["API_TOKEN", "Secret Lookup"], ["SECRET_LOOKUP_PASSWORD", "Secret Lookup"], ["GITHUB_TOKEN", "GitHub"], ["NOTION_OAUTH_ID", "Notion"]] as const) {
    assert.equal(secretWords(name, app), keyName(name, app), name);
    assert.equal(secretOwnPart(name, app), ownPart(name, app), name);
  }
});

test("Look…: change it (or them) where you got it, then let the agent build again or disconnect it, in one sentence", () => {
  assert.equal(lookBody({ secrets: "Tally secret" }, "Claude Code"), "Change the Tally secret where you got it, then let Claude Code build again or disconnect Claude Code on Agents.");
  assert.equal(
    lookBody({ secrets: "Tally secret (Webhook token) and Tally secret (API token)", secretCount: 2 }, "Claude Code"),
    "Change the Tally secret (Webhook token) and Tally secret (API token) where you got them, then let Claude Code build again or disconnect Claude Code on Agents.",
  );
  assert.equal(lookBody({ secrets: "Tally and GitHub secrets", secretCount: 2 }, "Codex"), "Change the Tally and GitHub secrets where you got them, then let Codex build again or disconnect Codex on Agents.");
  // Hewn can't name it: "that secret".
  assert.equal(lookBody({}, "Codex"), "Change that secret where you got it, then let Codex build again or disconnect Codex on Agents.");
  // Disconnected already: nothing to disconnect.
  assert.equal(lookBody({ secrets: "Tally secret", disconnected: true }, "an agent"), "Change the Tally secret where you got it, then let an agent build again.");
  for (const n of [{ secrets: "Tally secret" }, {}, { secrets: "a and b", secretCount: 2 }]) assert.equal(lookBody(n, "X").split(/[.!?] /).length, 1, "one sentence");
});

test("a secret with a name of its own has one name everywhere: the app's secret, then the label (the owner's ruling)", () => {
  for (const named of [labelledSecret, coreLabelled]) {
    assert.equal(named("GitHub", "Secret for posting"), "GitHub secret for posting");
    assert.equal(named("Tally", "Webhook token"), "Tally secret (Webhook token)");
    assert.equal(named("", "Secret for posting"), "Secret for posting");
  }
  // The Inbox reads back what Share and the Inbox write: any label, not only "Secret for …".
  assert.equal(secretsWords([`your ${coreLabelled("GitHub", "Secret to post with")}`]), "GitHub secret to post with");
  assert.equal(secretsWords([`your ${coreLabelled("Tally", "Webhook token")}`, "your GitHub secret"]), "Tally secret (Webhook token) and GitHub secret");
  // An app with "secret" in its name stays plain.
  assert.equal(secretsWords(["your Vault secret store secret", "your Tally secret"]), "Vault secret store and Tally secrets");
});
