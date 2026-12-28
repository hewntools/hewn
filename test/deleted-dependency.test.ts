// SPDX-License-Identifier: AGPL-3.0-or-later
// An app another app needs, deleted (#653, 0.5.0 smoke round 2): the deleted one is named, restored and allowed as
// itself, also when it's an Official tool installed again under another id ("telegram-2").
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { setup } from "./helpers.ts";

const SEEDS = readShelf(resolve(import.meta.dirname, "../seeds")).tools;
const SEND = "capability:telegram/send_message@2";

describe("an app it needs, deleted", () => {
  let t: ReturnType<typeof setup>;
  before(() => (t = setup()));
  after(() => t.cleanup());

  const install = async (id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, SEEDS, id);
    const b = await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    return b.capabilityId;
  };
  const row = (id: string) => t.platform.authorization(id).items.find((i) => i.grant === SEND)!;

  test("Telegram installed again while the first is deleted, then deleted: what was allowed counts, its row says Write to Telegram, Restore brings back the one deleted last, and nothing is asked again", async () => {
    const first = await install("telegram", "Telegram");
    const brief = await install("daily-brief", "Daily Brief");
    t.platform.approveGrants(USER, brief);
    t.platform.archive(USER, first);
    const again = await install("telegram", "Telegram");
    assert.equal(again, "telegram-2");
    // Another Telegram, maybe signed in to another account: asked again (answerFor).
    assert.deepEqual(t.platform.readiness(brief).pendingGrants, [SEND]);
    t.platform.approveGrants(USER, brief);

    t.platform.archive(USER, again);
    const st = t.platform.readiness(brief);
    assert.equal(st.ready, false);
    assert.deepEqual(st.pendingGrants, [], "allowed for telegram-2, and still so while it's deleted");
    // The one deleted last is named and restored, not the first under the id Daily Brief names.
    assert.deepEqual(st.notInstalled, [{ id: "telegram", name: "Telegram", deleted: true, connection: true, answeredBy: "telegram-2" }]);
    const r = row(brief);
    assert.equal(r.target, "telegram-2");
    assert.equal(r.sideEffect, "write", "what the operation does, as it asks once Telegram is back");
    assert.equal(r.missing, true);
    assert.equal(r.approved, true);

    t.platform.restore(USER, "telegram-2");
    assert.equal(t.platform.readiness(brief).ready, true);
    assert.equal(row(brief).missing, undefined);
    assert.equal(row(brief).sideEffect, "write");
  });

  test("allowed while the one it needs is deleted: the grant is the deleted one's, so its restore asks nothing more", async () => {
    // Daily Brief asks again for a Telegram it never had a grant to: telegram-2 is deleted, then Allow.
    t.platform.revokeGrant(USER, "daily-brief", SEND);
    t.platform.archive(USER, "telegram-2");
    assert.deepEqual(t.platform.readiness("daily-brief").pendingGrants, [SEND]);
    assert.equal(row("daily-brief").sideEffect, "write");
    t.platform.approveGrants(USER, "daily-brief");
    assert.deepEqual(t.platform.registry.capabilityGrants("daily-brief").filter((g) => g.grant === SEND), [{ grant: SEND, answeredBy: "telegram-2" }]);
    t.platform.restore(USER, "telegram-2");
    assert.equal(t.platform.readiness("daily-brief").ready, true);
    assert.deepEqual(t.platform.readiness("daily-brief").pendingGrants, []);
  });


  test("the first Telegram removed for good, the second deleted: Restore brings back the second, by its own name and id", async () => {
    await t.platform.purge(USER, "telegram", "telegram");
    t.platform.archive(USER, "telegram-2");
    const st = t.platform.readiness("daily-brief");
    assert.deepEqual(st.notInstalled, [{ id: "telegram", name: "Telegram", deleted: true, connection: true, answeredBy: "telegram-2" }]);
    assert.deepEqual(st.pendingGrants, []);
    assert.equal(row("daily-brief").sideEffect, "write");
    t.platform.restore(USER, "telegram-2");
    assert.equal(t.platform.readiness("daily-brief").ready, true);
  });

  test("an agent that can't see the deleted copy that answers is told nothing of it: not its name, nor that it's deleted", async () => {
    t.platform.rename(USER, "telegram-2", "Family Telegram");
    t.platform.archive(USER, "telegram-2");
    const store = t.platform.agentStore;
    const narrow = store.authenticate(store.issue(store.approveDirect("narrow", ["discover", "invoke"], ["daily-brief", "telegram"])).access_token)!;
    const told = t.platform.readiness("daily-brief", narrow);
    assert.deepEqual(told.notInstalled, [{ id: "telegram", name: null }]);
    assert.doesNotMatch(JSON.stringify(told), /Family Telegram|telegram-2/);
    // The owner still sees the copy that answers, by its own name.
    assert.deepEqual(t.platform.readiness("daily-brief").notInstalled, [{ id: "telegram", name: "Family Telegram", deleted: true, connection: true, answeredBy: "telegram-2" }]);
    t.platform.restore(USER, "telegram-2");
    t.platform.rename(USER, "telegram-2", "Telegram");
  });

  test("removed for good, an agent is told what can happen: installed from Official Apps if it's there, else a change", async () => {
    t.platform.archive(USER, "telegram-2");
    await t.platform.purge(USER, "telegram-2", "telegram-2");
    const st = t.platform.readiness("daily-brief");
    assert.deepEqual(st.notInstalled, [{ id: "telegram", name: null }]);
    assert.match(st.userAction!, /the owner installs what it needs from Official Apps in the Hewn web client, and one that isn't there needs a change to this app\.$/);
  });
});
