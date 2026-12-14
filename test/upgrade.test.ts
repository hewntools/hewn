// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { bundleProblem, newerLineNote, newestInLine, newestNewerLine, upgradeTarget } from "@hewntools/cli/upgrade.ts";

/** The web client's link to a release on the changelog (About's), which the terminal note must match. */
const { changelogAt } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/links.js"))) as { changelogAt: (v?: string) => string };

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

test("what an upgrade moves to, for a checkout's tags and npm's versions alike: --to with or without v, a pre-release on purpose; plain, its line's newest and the newer line named", () => {
  // A checkout's release tags (git tag -l), and npm's versions as publishedTags makes them: the same shape.
  const tags = ["v0.5.1-rc.1", "v0.5.0", "v0.4.17-rc.1", "v0.4.16", "v0.4.15"];
  for (const to of ["0.5.0", "v0.5.0"]) assert.deepEqual(upgradeTarget("0.4.15", tags, to), { tag: "v0.5.0" }, to);
  assert.deepEqual(upgradeTarget("0.4.15", tags, "0.4.17-rc.1"), { tag: "v0.4.17-rc.1" }, "a pre-release, asked for by name");
  assert.deepEqual(upgradeTarget("0.4.16", tags, "0.4.15"), { tag: "v0.4.15" }, "--to may go back");
  assert.throws(() => upgradeTarget("0.4.15", tags, "0.6.0"), /^Error: no release v0\.6\.0 \(known: v0\.5\.1-rc\.1, v0\.5\.0/);
  assert.deepEqual(upgradeTarget("0.4.15", tags), { tag: "v0.4.16", newerLine: "v0.5.0" }, "plain: its line's newest, never 0.4.17-rc.1; 0.5.0 named");
  assert.deepEqual(upgradeTarget("0.4.16", tags), { tag: "v0.4.16", newerLine: "v0.5.0" }, "already on its line's newest");
  assert.deepEqual(upgradeTarget("0.4.17-rc.1", tags), { tag: undefined, newerLine: "v0.5.0" }, "on a pre-release with no release after it: nothing to move to");
  assert.deepEqual(upgradeTarget("0.5.0", tags), { tag: "v0.5.0", newerLine: undefined });
});

test("a plain upgrade names a newer line with what it means and the --to command, and stays in its own", () => {
  const note = newerLineNote("v0.5.0", "0.4.16");
  assert.match(note, /^Hewn 0\.5\.0 is out\. It's a bigger update/);
  assert.match(note, /keeps installing 0\.4 updates\.$/);
  assert.doesNotMatch(note, /;|\bline\b/);
  assert.match(note, /\n {2}2\. Run: hewn upgrade --to 0\.5\.0\n/);
  assert.ok(note.includes(`See what changes: ${changelogAt("0.5.0")}\n`), "the release's heading, as About links it (changelogAt)");
});

test("this install builds the workerd host", async () => {
  assert.equal(await bundleProblem(), undefined);
});
