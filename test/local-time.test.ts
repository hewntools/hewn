// SPDX-License-Identifier: AGPL-3.0-or-later
// The CLI shows a time in the terminal's locale and zone, never as UTC (#653).
import { test } from "node:test";
import assert from "node:assert/strict";
import { localTime } from "../packages/cli/src/local-time.ts";

const at = "2026-12-22T14:13:05Z";

test("a US terminal: month first, 12-hour clock, its own zone", () => {
  assert.match(localTime(at, "en-US", "America/New_York"), /^Dec 22, 2026, 9:13\s?AM$/);
});

test("a European terminal: day first, 24-hour clock, its own zone", () => {
  assert.equal(localTime(at, "en-GB", "Europe/Stockholm"), "22 Dec 2026, 15:13");
  assert.equal(localTime(new Date(at), "de-DE", "Europe/Berlin"), "22.12.2026, 15:13");
});

test("something that isn't a time is shown as it was given", () => {
  assert.equal(localTime("not yet"), "not yet");
});
