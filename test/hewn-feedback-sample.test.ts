// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn Feedback's sample data (#667): three made-up drafts, marked, that never reach hewntools/hewn as they are. A
// sample draft the owner changes is theirs, and posts as any other; Remove sample data takes only the unchanged ones.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const TOKEN = "github_pat_11AAAAAAA0test0token0only";
const REFUSED = / failed: Change this sample draft before posting it, or remove the sample data\.$/;

describe("Hewn Feedback sample data", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());
  const call = async (operation: string, input: Record<string, unknown> = {}) =>
    (await t.platform.invoke(USER, { capabilityId: "hewn-feedback", operation, input })).result as any;
  const drafts = async () => (await call("list_feedback")).drafts as { id: number; title: string; body: string; sample: boolean }[];
  const withSample = async () => {
    await installFrom(t.platform, join(SEEDS, "hewn-feedback"));
    t.platform.approveGrants(USER, "hewn-feedback");
    assert.deepEqual(await call("sample_rows"), { rows: 0 }, "an install without sample data has none");
    await t.platform.startOver(USER, "hewn-feedback", { confirm: "hewn-feedback", sample: true });
  };

  test("the three sample drafts are counted, can't be posted or opened on GitHub, and once changed are yours, to post and to keep", async () => {
    await withSample();
    assert.deepEqual(await call("sample_rows"), { rows: 3 });
    const all = await drafts();
    assert.equal(all.length, 3);
    assert.ok(all.every((d) => d.sample));
    const [d, other] = all;
    await assert.rejects(call("post_link", { id: d.id }), REFUSED);
    await assert.rejects(call("mark_opened", { id: d.id }), REFUSED);
    await assert.rejects(call("post_issue", { id: d.id, title: d.title, body: d.body }), REFUSED);
    // The page keeps the box before Post: the same text kept again leaves the draft as the sample data wrote it.
    assert.equal((await call("update_draft", { id: d.id, title: d.title, body: d.body })).sample, true);
    await assert.rejects(call("post_link", { id: d.id }), REFUSED);

    // Changed: the owner's from then on. Posting it goes on to GitHub, which isn't installed here.
    const mine = await call("update_draft", { id: d.id, body: "In my own words." });
    assert.equal(mine.sample, false);
    assert.match((await call("post_link", { id: d.id })).url, /^https:\/\/github\.com\/hewntools\/hewn\/issues\/new\?title=/);
    assert.equal((await call("mark_opened", { id: d.id })).sample, false);
    await assert.rejects(call("post_issue", { id: d.id, title: mine.title, body: mine.body }), / failed: Posting from here needs the GitHub connection, and your yes for it to post\.$/);

    // A draft of your own, and Remove: the two unchanged sample drafts go, yours stay.
    const own = await call("add_draft", { title: "Pin a tool", body: "First on Home." });
    assert.equal(own.sample, false);
    assert.deepEqual(await call("sample_rows"), { rows: 2 });
    assert.deepEqual(await call("remove_sample_data"), { removed: 2 });
    assert.deepEqual((await drafts()).map((x) => x.id).sort(), [d.id, own.id].sort());
    assert.ok(!(await drafts()).some((x) => x.id === other.id));
    assert.deepEqual(await call("sample_rows"), { rows: 0 });
  });

  test("a refresh doesn't match a sample draft to a real issue with the same title", async () => {
    await installFrom(t.platform, join(SEEDS, "github"));
    t.platform.setSecret(USER, "github", "GITHUB_TOKEN", TOKEN);
    t.platform.approveGrants(USER, "github");
    await withSample();
    const sample = (await drafts()).find((d) => d.title === "Keep a widget at the top of Home")!;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      if (url.pathname === "/user") return Response.json({ login: "octo", name: "Octo Cat", html_url: "https://github.com/octo" });
      if (url.pathname === "/repos/hewntools/hewn/issues") {
        const at = new Date(Date.now() + 1000).toISOString();
        return Response.json([{ number: 41, title: sample.title, state: "open", state_reason: null, user: { login: "octo" }, body: "", labels: [], milestone: null, comments: 0, created_at: at, updated_at: at, closed_at: null, html_url: "https://github.com/hewntools/hewn/issues/41" }]);
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    try {
      const r = await call("refresh");
      assert.deepEqual([r.github.status, r.issues, r.matched], ["ok", 1, 0]);
    } finally {
      globalThis.fetch = real;
    }
    const after = (await drafts()).find((d) => d.id === sample.id)!;
    assert.equal(after.sample, true, "still a sample draft, and not the issue");
    assert.deepEqual((await call("list_feedback")).issues.map((i: { number: number; draft: number | null }) => [i.number, i.draft]), [[41, null]]);
    assert.deepEqual(await call("remove_sample_data"), { removed: 3 });
  });
});
