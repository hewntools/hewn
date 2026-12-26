// SPDX-License-Identifier: AGPL-3.0-or-later
// A time zone shows in words, never as its id (#653).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const { zoneWords } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/zones.js"))) as { zoneWords: (id: string, locale?: string) => string };

test("a zone is its city and its name in the browser's language", () => {
  assert.equal(zoneWords("Europe/Stockholm", "en-GB"), "Stockholm (Central European Time)");
  assert.equal(zoneWords("America/New_York", "en-US"), "New York (Eastern Time)");
  assert.equal(zoneWords("America/Argentina/Buenos_Aires", "en-US"), "Buenos Aires (Argentina Standard Time)");
});

test("a zone without a city is its name alone", () => {
  assert.doesNotMatch(zoneWords("UTC", "en-US"), /^UTC$|\//);
  assert.doesNotMatch(zoneWords("Etc/GMT+5", "en-US"), /Etc\//);
});

test("nothing, or an id the browser doesn't know, says what it can", () => {
  assert.equal(zoneWords(""), "");
  assert.equal(zoneWords("Nowhere/Atlantis"), "Atlantis");
});
