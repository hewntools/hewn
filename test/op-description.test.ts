// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

test("an operation's description: its first sentence, the rest for the fold; e.g. and the like don't end it (#652)", async () => {
  // Just enough of a DOM for h(): an element is its tag and what's put in it.
  const createElement = (tag: string) => ({ tag, kids: [] as unknown[], append(...c: unknown[]) { this.kids.push(...c); }, appendChild(c: unknown) { this.kids.push(c); return c; }, setAttribute() {}, addEventListener() {}, classList: { add() {} }, style: {} });
  Object.assign(globalThis, { Node: class {}, document: { addEventListener() {}, hidden: false, createElement, createTextNode: (t: string) => t }, window: { addEventListener() {} } });
  const { summaryOf, restOf, withCode } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
    summaryOf: (d?: string | null) => string;
    restOf: (d?: string | null) => string;
    withCode: (t: string) => unknown[];
  };
  assert.equal(summaryOf("Record one run. date defaults to today."), "Record one run.");
  assert.equal(restOf("Record one run. date defaults to today."), "date defaults to today.");
  const plant = "Delete one history entry (e.g. a wrong tap). It can't be undone.";
  assert.equal(summaryOf(plant), "Delete one history entry (e.g. a wrong tap).");
  assert.equal(restOf(plant), "It can't be undone.");
  assert.equal(summaryOf("Lists tasks, i.e. today's, overdue etc. by default. More."), "Lists tasks, i.e. today's, overdue etc. by default.");
  // Idea Tracker's get_idea was cut at "(incl." on Info.
  assert.equal(summaryOf("Get one idea, the full status (incl. 'active') and url. More."), "Get one idea, the full status (incl. 'active') and url.");
  // One sentence, none, or no description: nothing to fold.
  for (const d of ["Add a book.", "No sentence end", "", "   ", null, undefined]) assert.equal(restOf(d), "", String(d));
  assert.equal(summaryOf(null), "");
  // A first sentence over 200 characters is cut, and the fold holds the whole text.
  const long = `${"word ".repeat(60).trim()}. Then more.`;
  assert.ok(summaryOf(long).endsWith("…") && summaryOf(long).length <= 200);
  assert.equal(restOf(long), long);
  // A name in backticks is code; the text around it as written; a lone backtick stays.
  const parts = withCode("`next_page` is the page to ask for next, or null.");
  assert.equal(parts.length, 3);
  assert.equal(parts[0], "");
  assert.deepEqual(parts[1], { ...(parts[1] as object), tag: "code", kids: ["next_page"] });
  assert.equal(parts[2], " is the page to ask for next, or null.");
  assert.deepEqual(withCode("a lone ` stays"), ["a lone ` stays"]);
});
