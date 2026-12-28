// SPDX-License-Identifier: AGPL-3.0-or-later
// Home's columns at each spacing and window width (app.css, #448 and the owner's round 2 ask): the window's columns
// (--cap) and the step between them, read from the stylesheet, so a change to either is a change made on purpose.
// The e2e checks the grid a browser draws; this checks the numbers it is drawn from.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const css = readFileSync(join(import.meta.dirname, "..", "packages/host-workerd/web/app.css"), "utf8");

/** The custom properties `selector` sets in the one-line rules at `media` ("" for those outside any), as a map. */
const rule = (selector: string, media: string) => {
  const lines = css.split("\n").filter((l) => (media ? l.startsWith(`@media (min-width: ${media})`) : !l.startsWith("@")));
  const esc = selector.replace(/[.]/g, "\\.");
  const found = lines.flatMap((l) => [...l.matchAll(new RegExp(`(?:^|[{}]\\s*)${esc} \\{([^}]*)\\}`, "g"))].map((m) => m[1]));
  return Object.fromEntries(found.join(";").split(";").map((d) => d.split(":").map((x) => x.trim())).filter(([k, v]) => k?.startsWith("--") && v));
};

test("Home's columns from 1720 px: 18 at Compact and 14 at Between, and Spacious 12 from 1780 px, one more on each side than before", () => {
  assert.equal(rule(".home-grid", "1720px")["--cap"], "18");
  assert.equal(rule(".home-grid.d-between", "1720px")["--cap"], "14");
  // Spacious' 12 from 1780 px: at 1720 its 1658 px would leave 31 px each side, less than the top bar's inset; 11 until then.
  assert.equal(rule(".home-grid.d-spacious", "1720px")["--cap"], "11");
  assert.equal(rule(".home-grid.d-spacious", "1780px")["--cap"], "12");
  assert.equal(rule(".home-grid.d-between", "1720px")["--step"], "115");
  assert.equal(rule(".home-grid.d-spacious", "1720px")["--step"], "140");
});

test("under 1720 px Home's columns stay as they were: 12, 10 and 8 from 1280 px, 8, 7 and 6 under it", () => {
  assert.equal(rule(".home-grid", "1280px")["--cap"], "12");
  assert.equal(rule(".home-grid.d-between", "1280px")["--cap"], "10");
  assert.equal(rule(".home-grid.d-spacious", "1280px")["--cap"], "8");
  assert.equal(rule(".home-grid.d-between", "")["--cap"], "7");
  assert.equal(rule(".home-grid.d-spacious", "")["--cap"], "6");
});

test("the widest Home keeps a margin of at least 60 px each side where it starts: n columns take n × step − 22 px", () => {
  for (const [width, cap, step] of [[1720, 18, 90], [1720, 14, 115], [1720, 11, 140], [1780, 12, 140]]) assert.ok((width - (cap * step - 22)) / 2 >= 60, `${cap} columns of ${step} px at ${width} px`);
});
