// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleProblem, newerLineNote, newestInLine, newestNewerLine } from "@hewntools/cli/upgrade.ts";

test("upgrade target: the newest release in the same 0.x line; stable beats its pre-releases", () => {
  const tags = ["v0.2.0", "v0.1.10", "v0.1.2", "v0.1.2-rc.1", "v0.1.1", "v0.1.0-rc.2", "v0.1.0-rc.10"];
  assert.equal(newestInLine("0.1.0", tags), "v0.1.10");
  assert.equal(newestInLine("0.1.0", ["v0.1.0-rc.3", "v0.1.0"]), "v0.1.0");
  assert.equal(newestInLine("0.3.0", tags), undefined);
});

test("upgrade target: a pre-release is never offered; a Hewn on one is offered the release after it, and nothing older", () => {
  // A release tag stages its packages on npm, so a candidate's tag and version are there too: only --to installs one.
  assert.equal(newestInLine("0.4.15", ["v0.4.16-rc.1", "v0.4.15", "v0.4.14"]), "v0.4.15", "0.4.16-rc.1 isn't offered to 0.4.15");
  assert.equal(newestInLine("0.4.16-rc.1", ["v0.4.16-rc.2", "v0.4.16-rc.1", "v0.4.15"]), undefined, "a newer candidate isn't offered either, nor 0.4.15 below it");
  assert.equal(newestInLine("0.4.16-rc.1", ["v0.4.17-rc.1", "v0.4.16", "v0.4.16-rc.1", "v0.4.15"]), "v0.4.16", "the release after it");
  assert.equal(newestInLine("0.1.0-rc.1", ["v0.1.0-rc.2", "v0.1.0-rc.10"]), undefined);
});

test("a newer line: its newest release is named, never a candidate of it, and never the Hewn's own line", () => {
  assert.equal(newestNewerLine("0.4.16", ["v0.5.0", "v0.4.16"]), "v0.5.0");
  assert.equal(newestNewerLine("0.4.16", ["v0.5.0", "v0.4.17", "v0.4.16"]), "v0.5.0");
  assert.equal(newestInLine("0.4.16", ["v0.5.0", "v0.4.17", "v0.4.16"]), "v0.4.17", "with 0.4.17 and 0.5.0 both out, both are named");
  assert.equal(newestNewerLine("0.4.16", ["v0.6.0", "v0.5.2", "v0.5.0", "v0.4.16"]), "v0.6.0", "the newest line's");
  assert.equal(newestNewerLine("0.4.16", ["v0.5.0-rc.1", "v0.4.16"]), undefined, "0.5.0-rc.1 is never offered");
  assert.equal(newestNewerLine("0.4.16", ["v0.5.1-rc.1", "v0.5.0", "v0.4.16"]), "v0.5.0");
  assert.equal(newestNewerLine("0.4.16", ["v0.4.17", "v0.4.16"]), undefined, "a release in its own line isn't a new line");
  assert.equal(newestNewerLine("0.5.0", ["v0.5.0", "v0.4.17"]), undefined, "nor an older line");
  assert.equal(newestNewerLine("0.9.3", ["v0.10.0", "v0.9.3"]), "v0.10.0", "lines compare as numbers");
  assert.equal(newestNewerLine("0.4.16-rc.1", ["v0.5.0", "v0.4.16"]), "v0.5.0");
});

test("a plain upgrade names a newer line with what it means and the --to command, and stays in its own", () => {
  const note = newerLineNote("v0.5.0", "0.4.16");
  assert.match(note, /^Hewn 0\.5\.0 is out\. It starts a new line/);
  assert.match(note, /`hewn upgrade` keeps you on 0\.4 until you choose to move\./);
  assert.doesNotMatch(note, /;/);
  assert.match(note, /\n {2}hewn upgrade --to 0\.5\.0$/);
});

test("this install builds the workerd host", async () => {
  assert.equal(await bundleProblem(), undefined);
});
