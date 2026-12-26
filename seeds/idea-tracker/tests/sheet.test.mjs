// SPDX-License-Identifier: Apache-2.0
// Run with: node --test tests/
// The idea sheet's save-on-leave and tag box, against the preview's fake backend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { leaveSaver, tagList } from "../ui/sheet.js";
import { createFakeBackend } from "../ui/fake.js";

/** What a field showed: its outcome calls, in order. */
function shown({ gone = false } = {}) {
  const log = [];
  return {
    log,
    show: {
      clear: () => log.push("clear"),
      fail: (message, retry) => log.push({ fail: message, retry: !!retry }),
      gone: () => gone,
      lost: () => log.push("lost"),
    },
  };
}

test("a field saves what changed, once, when it's left", async () => {
  const call = createFakeBackend("demo");
  const queue = { tail: Promise.resolve() };
  let title = "Invoice chaser for freelancers";
  const { show } = shown();
  const run = leaveSaver({ read: () => title, save: (v) => call("update_idea", { id: "d-active", title: v }), queue, show });
  assert.equal(await run(), "same");
  title = "Invoice chaser";
  assert.equal(await run(), "saved");
  assert.equal(await run(), "same");
  assert.equal((await call("get_idea", { id: "d-active" })).result.title, "Invoice chaser");
});

test("a field that can't be read shows why, with no Try again", async () => {
  const call = createFakeBackend("demo");
  const { show, log } = shown();
  let title = "Invoice chaser for freelancers";
  const run = leaveSaver({
    read: () => { if (!title.trim()) throw new Error("A title is needed."); return title; },
    save: (v) => call("update_idea", { id: "d-active", title: v }), queue: { tail: Promise.resolve() }, show,
  });
  title = " ";
  assert.equal(await run(), "invalid");
  assert.deepEqual(log, [{ fail: "A title is needed.", retry: false }]);
});

test("a save that fails offers Try again, and Try again saves", async () => {
  const down = createFakeBackend("error");
  const up = createFakeBackend("demo");
  let call = down;
  let pitch = "";
  const { show, log } = shown();
  const run = leaveSaver({ read: () => pitch, save: (v) => call("update_idea", { id: "d-raw", pitch: v }), queue: { tail: Promise.resolve() }, show });
  pitch = "Pick the clothes from the forecast.";
  assert.equal(await run(), "failed");
  assert.deepEqual(log.at(-1), { fail: "Couldn't save.", retry: true });
  call = up;
  assert.equal(await run(), "saved");
  assert.equal((await up("get_idea", { id: "d-raw" })).result.pitch, "Pick the clothes from the forecast.");
});

test("a save that fails after the sheet closed is told in a toast", async () => {
  const { show, log } = shown({ gone: true });
  let title = "Old";
  const run = leaveSaver({ read: () => title, save: () => ({ error: "UNAVAILABLE" }), queue: { tail: Promise.resolve() }, show });
  title = "New";
  assert.equal(await run(), "failed");
  assert.deepEqual(log, ["clear", "lost"]);
});

test("saves go one after another", async () => {
  const call = createFakeBackend("demo");
  const queue = { tail: Promise.resolve() };
  const order = [];
  const field = (name, value) => leaveSaver({
    read: () => value.v,
    save: async (v) => { order.push(`${name} start`); const r = await call("update_idea", { id: "d-active", [name]: v }); order.push(`${name} end`); return r; },
    queue, show: shown().show,
  });
  const title = { v: "Invoice chaser for freelancers" };
  const pitch = { v: "Polite automated reminders that get small studios paid on time." };
  const t = field("title", title);
  const p = field("pitch", pitch);
  title.v = "Invoice chaser";
  pitch.v = "Reminders.";
  await Promise.all([t(), p()]);
  assert.deepEqual(order, ["title start", "title end", "pitch start", "pitch end"]);
});

test("tags: a good tag is added, a bad one isn't, and the list stays as it was", async () => {
  const list = tagList(["saas"]);
  assert.equal(list.add("b2b, saas"), null);
  assert.deepEqual(list.tags, ["saas", "b2b"]);
  const err = list.add("ok, " + "x".repeat(200));
  assert.ok(err);
  assert.deepEqual(list.tags, ["saas", "b2b"], "nothing from a line with a bad tag is added");
  list.remove("saas");
  list.pop();
  assert.deepEqual(list.tags, []);
});

test("tags: the limit per idea is kept", () => {
  const list = tagList([]);
  let err = null;
  for (let i = 0; i < 100 && !err; i++) err = list.add(`t${i}`);
  assert.match(err, /tags per idea/);
});

test("tags save through the fake backend as the list has them", async () => {
  const call = createFakeBackend("demo");
  const list = tagList(["saas", "b2b"]);
  const run = leaveSaver({ read: () => list.tags, save: (v) => call("update_idea", { id: "d-active", tags: v }), queue: { tail: Promise.resolve() }, show: shown().show });
  list.add("invoices");
  assert.equal(await run(), "saved");
  assert.deepEqual((await call("get_idea", { id: "d-active" })).result.tags, ["saas", "b2b", "invoices"]);
});
