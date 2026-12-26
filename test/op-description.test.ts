// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

test("an operation's description: its first sentence, the rest for the fold; e.g. and the like don't end it (#652)", async () => {
  Object.assign(globalThis, { document: globalThis.document ?? { addEventListener() {}, hidden: false }, window: globalThis.window ?? { addEventListener() {} } });
  const { summaryOf, restOf } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { summaryOf: (d?: string | null) => string; restOf: (d?: string | null) => string };
  assert.equal(summaryOf("Record one run. date defaults to today."), "Record one run.");
  assert.equal(restOf("Record one run. date defaults to today."), "date defaults to today.");
  const plant = "Delete one history entry (e.g. a wrong tap). It can't be undone.";
  assert.equal(summaryOf(plant), "Delete one history entry (e.g. a wrong tap).");
  assert.equal(restOf(plant), "It can't be undone.");
  assert.equal(summaryOf("Lists tasks, i.e. today's, overdue etc. by default. More."), "Lists tasks, i.e. today's, overdue etc. by default.");
  // One sentence, none, or no description: nothing to fold.
  for (const d of ["Add a book.", "No sentence end", "", "   ", null, undefined]) assert.equal(restOf(d), "", String(d));
  assert.equal(summaryOf(null), "");
  // A first sentence over 200 characters is cut, and the fold holds the whole text.
  const long = `${"word ".repeat(60).trim()}. Then more.`;
  assert.ok(summaryOf(long).endsWith("…") && summaryOf(long).length <= 200);
  assert.equal(restOf(long), long);
});
