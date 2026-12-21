// SPDX-License-Identifier: AGPL-3.0-or-later
// A release's notes on GitHub (scripts/release-notes.ts, run by CI on a green tag): the release's section of
// CHANGELOG.md as it is, with its links into the repo going to GitHub at the release's tag.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { releaseNotes } from "../scripts/release-notes.ts";

const ROOT = join(import.meta.dirname, "..");
const MD = `# Changelog

Intro, with a [link](spec/README.md#versions).

## 0.5.0 (unreleased)

- Not out yet.

## 0.4.2 (2026-10-20)

A paragraph first. See [Models](docs/models.md#runs-on).

### New

- **A thing.** See [the spec](spec/tools.md), [the seeds](seeds/), [an advisory](https://github.com/hewntools/hewn/security/advisories/GHSA-x) and [here](#fixes).

<details><summary>Screenshots</summary>

![A thing on Home](docs/images/changelog/0.4.2/thing.png)

_The thing, on Home._

![A badge from the web](https://example.com/badge.svg)

![The [Done] button](docs/images/changelog/0.4.2/done.png)

</details>

### Fixes

- A fix, with \`code\`.

## 0.4.1 (2026-10-19)

- The first.
`;

test("a release's notes are its section of the changelog, without the heading", () => {
  const notes = releaseNotes(MD, "0.4.2");
  assert.ok(notes.startsWith("A paragraph first."), notes);
  assert.ok(notes.endsWith("- A fix, with `code`.\n"), notes);
  assert.doesNotMatch(notes, /0\.4\.1|The first|Not out yet/);
  assert.equal(releaseNotes(MD, "v0.4.2"), notes, "the tag's name works too");
  assert.equal(releaseNotes(MD, "0.4.1"), "- The first.\n", "the last section runs to the end");
});

test("links into the repo go to GitHub at the release's tag; web links and anchors stay", () => {
  const notes = releaseNotes(MD, "0.4.2");
  assert.match(notes, /\[Models\]\(https:\/\/github\.com\/hewntools\/hewn\/blob\/v0\.4\.2\/docs\/models\.md#runs-on\)/);
  assert.match(notes, /\[the spec\]\(https:\/\/github\.com\/hewntools\/hewn\/blob\/v0\.4\.2\/spec\/tools\.md\)/);
  assert.match(notes, /\[the seeds\]\(https:\/\/github\.com\/hewntools\/hewn\/tree\/v0\.4\.2\/seeds\)/);
  assert.match(notes, /\[an advisory\]\(https:\/\/github\.com\/hewntools\/hewn\/security\/advisories\/GHSA-x\)/);
  assert.match(notes, /\[here\]\(#fixes\)/);
});

test("an image in the repo is the file itself at the release's tag, not its page; the block around it stays", () => {
  const notes = releaseNotes(MD, "0.4.2");
  assert.match(
    notes,
    /!\[A thing on Home\]\(https:\/\/raw\.githubusercontent\.com\/hewntools\/hewn\/v0\.4\.2\/docs\/images\/changelog\/0\.4\.2\/thing\.png\)/,
  );
  assert.doesNotMatch(notes, /blob\/v0\.4\.2\/docs\/images/);
  assert.match(notes, /!\[A badge from the web\]\(https:\/\/example\.com\/badge\.svg\)/, "a web image stays");
  assert.match(notes, /!\[The \[Done\] button\]\(https:\/\/raw\.githubusercontent\.com\/hewntools\/hewn\/v0\.4\.2\/docs\/images\/changelog\/0\.4\.2\/done\.png\)/, "brackets in the alt text too");
  assert.match(notes, /<details><summary>Screenshots<\/summary>\n\n!\[/, "the block is word for word");
  assert.match(notes, /\.png\)\n\n_The thing, on Home\._\n\n!\[/, "and so is the caption under its picture");
});

test("no notes for a version the changelog doesn't have, or has as unreleased", () => {
  assert.throws(() => releaseNotes(MD, "0.4.3"), /no section for 0\.4\.3/);
  assert.throws(() => releaseNotes(MD, "0.4"), /no section for 0\.4/);
  assert.throws(() => releaseNotes(MD, "0.5.0"), /unreleased/);
});

test("every picture CHANGELOG.md shows from the repo is there", () => {
  const md = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const pictures = [...md.matchAll(/!\[(?:[^[\]]|\[[^\]]*\])*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((p) => !/^(https?:|#)/.test(p));
  for (const p of pictures) assert.ok(existsSync(join(ROOT, p)), `CHANGELOG.md shows ${p}, which isn't in the repo`);
});

test("every released version in CHANGELOG.md has notes, with no relative link left", () => {
  const md = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const versions = [...md.matchAll(/^## (\d+\.\d+\.\d+) \((?!unreleased)/gm)].map((m) => m[1]);
  assert.ok(versions.length >= 15, String(versions.length));
  for (const v of versions) {
    const notes = releaseNotes(md, v);
    for (const m of notes.matchAll(/\]\(([^)\s]+)\)/g)) assert.match(m[1], /^(https?:|mailto:|#)/, `${v}: ${m[1]}`);
  }
});
