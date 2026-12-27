// SPDX-License-Identifier: AGPL-3.0-or-later
// A time zone shows in words, never as its id (#653).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const { zoneWords, clockWords, cadenceWords } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/zones.js"))) as {
  zoneWords: (id: string, locale?: string) => string;
  clockWords: (hhmm: string, locale?: string) => string;
  cadenceWords: (cadence: string, locale?: string) => string;
};
// A US browser's time has a narrow space before AM/PM (ICU), a European one is 24 hours.
const us = (s: string) => s.replace(/\u202f/g, " ");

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

test("a schedule's time is as the browser writes one: 6:00 PM in the US, 18:00 in Britain", () => {
  assert.equal(us(clockWords("18:00", "en-US")), "6:00 PM");
  assert.equal(clockWords("18:00", "en-GB"), "18:00");
  assert.equal(us(clockWords("07:05", "en-US")), "7:05 AM");
  assert.equal(clockWords("07:05", "en-GB"), "07:05");
  assert.equal(clockWords("soon", "en-US"), "soon", "what isn't a time stays as it is");
});

test("a schedule's cadence in words, in a US and a European browser", () => {
  assert.equal(us(cadenceWords("daily 18:00", "en-US")), "daily at 6:00 PM");
  assert.equal(cadenceWords("daily 18:00", "en-GB"), "daily at 18:00");
  assert.equal(us(cadenceWords("weekly mon 07:00", "en-US")), "weekly on Monday at 7:00 AM");
  assert.equal(cadenceWords("weekly mon 07:00", "en-GB"), "weekly on Monday at 07:00");
  assert.equal(cadenceWords("hourly", "en-GB"), "hourly");
  assert.equal(cadenceWords("0 7 * * 1-5", "en-US"), "0 7 * * 1-5", "a cron one as it is written");
});
