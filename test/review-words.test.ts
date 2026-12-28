// SPDX-License-Identifier: AGPL-3.0-or-later
// The review card's line on why an agent's change waits because the app acts in the owner's name (#823): every one, as
// the design steward ruled them, with the app as it's named on the card ("◎ X", or "the ◎ GitHub connection").
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

type Part = string | { app: "the" | "The" };
const { hitlReasonParts } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/review-words.js"))) as {
  hitlReasonParts: (r: { hitl?: "has" | "uses"; whole?: "has" | "uses" }, kind: string) => Part[] | null;
};
const line = (r: { hitl?: "has" | "uses"; whole?: "has" | "uses" }, kind: string, connection = false) =>
  hitlReasonParts(r, kind)
    ?.map((p) => (typeof p === "string" ? p : connection ? `${p.app} ◎ GitHub connection` : "◎ X"))
    .join("") ?? null;

test("a change to an app with HITL, or allowed to use it, says why it waits", () => {
  assert.equal(line({ hitl: "has" }, "modify"), "Changes to ◎ X wait for you because it has HITL operations.");
  assert.equal(line({ hitl: "uses" }, "modify"), "Changes to ◎ X wait for you because it can use HITL operations.");
  assert.equal(line({ hitl: "has" }, "modify", true), "Changes to the ◎ GitHub connection wait for you because it has HITL operations.");
});

test("a new app with HITL waits as itself, not its changes", () => {
  assert.equal(line({ hitl: "has" }, "create"), "◎ X waits for you because it has HITL operations.");
  assert.equal(line({ hitl: "has" }, "create", true), "The ◎ GitHub connection waits for you because it has HITL operations.");
});

test("a review of all of an app an agent changed without review says that alone (the owner's pick B)", () => {
  assert.equal(line({ hitl: "has", whole: "has" }, "modify"), "All of ◎ X waits for you because it gets HITL after an agent changed it without your review.");
  assert.equal(line({ whole: "uses" }, "modify"), "All of ◎ X waits for you because it can use HITL after an agent changed it without your review.");
  assert.equal(line({ whole: "has" }, "modify", true), "All of the ◎ GitHub connection waits for you because it gets HITL after an agent changed it without your review.");
  assert.equal(line({ whole: "uses" }, "modify", true), "All of the ◎ GitHub connection waits for you because it can use HITL after an agent changed it without your review.");
});

test("nothing when HITL holds nothing", () => {
  assert.equal(line({}, "modify"), null);
});
