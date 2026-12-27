// SPDX-License-Identifier: AGPL-3.0-or-later
// A failure's reason, folded under its line, is in the tool's own words: no error code, no operation and version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

test("runFailure: the call's prefixes go, whichever call it was", async () => {
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: { addEventListener() {} } });
  const { runFailure } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as { runFailure: (o: string, op?: string) => string };
  assert.equal(runFailure("operation_failed: fetch_tonight@1 failed: NOAA is unreachable", "fetch_tonight@1"), "NOAA is unreachable");
  // A widget's error names its operation, not the widget.
  assert.equal(runFailure("widget_notes@1 failed: the notes can't be read", "notes"), "the notes can't be read");
  assert.equal(runFailure("The counter is locked"), "The counter is locked");
});
