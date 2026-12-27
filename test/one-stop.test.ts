// A sentence built from someone else's text (an error, a reason) ends with one full stop, not two.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

test("oneStop: an error that brings its own stop isn't given a second", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  const { oneStop } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { oneStop: (t: string) => string };
  assert.equal(oneStop("The read didn't finish: No intake in this step."), "The read didn't finish: No intake in this step.");
  assert.equal(oneStop("The read didn't finish: the model timed out"), "The read didn't finish: the model timed out.");
  assert.equal(oneStop("Suspended: is it running? "), "Suspended: is it running?");
});
