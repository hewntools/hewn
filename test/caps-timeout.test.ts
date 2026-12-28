// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

test("the web client's tools list: an answer that never comes is given up on, and the next draw asks again (follow-up to #609)", async (t) => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  let answer = false;
  // What the server holds: the live tools, and the deleted ones.
  let live: Record<string, unknown>[] = [{ id: "running-log", name: "Running Log" }];
  let gone: Record<string, unknown>[] = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    asked.push(url);
    // The first request is lost on the way: it never answers, until it's given up on.
    if (!answer)
      return new Promise((_, fail) => init?.signal?.addEventListener("abort", () => fail(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const body = url.includes("archived=1") ? gone : live;
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  }) as typeof fetch;
  try {
    const kit = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
      caps: (refresh?: boolean) => Promise<Map<string, { name: string }>>;
      CAPS_TIMEOUT_MS: number;
    };
    // The tools list, and the deleted apps read beside it (`?archived=1`), counted apart.
    const lists = () => asked.filter((u) => u === "/api/capabilities").length;
    const deleted = () => asked.filter((u) => u === "/api/capabilities?archived=1").length;
    const first = kit.caps(true);
    // Every draw meanwhile waits on the same request (the cache), and asks nothing more.
    const draw = kit.caps();
    await Promise.resolve();
    assert.deepEqual([lists(), deleted()], [1, 1]);
    t.mock.timers.tick(kit.CAPS_TIMEOUT_MS);
    await assert.rejects(first, (e: Error & { timedOut?: boolean }) => (assert.equal(e.message, "No answer came in time: try again."), assert.equal(e.timedOut, true), true));
    await assert.rejects(draw, /No answer came in time/);
    // The next draw asks again, and gets the list.
    answer = true;
    const list = await kit.caps();
    assert.deepEqual([lists(), deleted()], [2, 2]);
    assert.equal(list.get("running-log")?.name, "Running Log");
    // Answered, the list is kept: a draw after asks nothing.
    await kit.caps();
    assert.deepEqual([lists(), deleted()], [2, 2]);
    // A refresh reads the tools list again, not the deleted apps: those only after a delete, restore or purge.
    await kit.caps(true);
    assert.deepEqual([lists(), deleted()], [3, 2]);
    (kit as unknown as { invalidateDeleted: () => void }).invalidateDeleted();
    await kit.caps();
    assert.deepEqual([lists(), deleted()], [4, 3]);
    // Deleted somewhere else (the CLI, an agent): an app needs one said to be deleted that the list doesn't hold, so the
    // deleted apps are read again with that list; once they hold it, a refresh doesn't read them.
    gone = [{ id: "telegram", name: "Telegram" }];
    live = [{ id: "daily-brief", name: "Daily Brief", notReady: { notInstalled: [{ id: "telegram", name: "Telegram", deleted: true }] } }];
    await kit.caps(true);
    assert.deepEqual([lists(), deleted()], [5, 4]);
    await kit.caps(true);
    assert.deepEqual([lists(), deleted()], [6, 4]);
    // Restored somewhere else: one live that the deleted list still holds is read again too.
    live = [{ id: "telegram", name: "Telegram" }];
    gone = [];
    await kit.caps(true);
    assert.deepEqual([lists(), deleted()], [7, 5]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
