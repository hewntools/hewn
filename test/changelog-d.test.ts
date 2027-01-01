// SPDX-License-Identifier: AGPL-3.0-or-later
// A pull request's changelog entry in a file of its own, changelog.d/ (scripts/changelog-join.ts): every file there
// reads, and a release joins them into CHANGELOG.md the way the changelog's rules write a section (CONTRIBUTING.md).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { notesSince } from "@hewntools/cli/upgrade.ts";
import { aboutProblems, FILE_NAME, joinChangelog, joinOrder, readEntry } from "../scripts/changelog-join.ts";
import { releaseNotes } from "../scripts/release-notes.ts";

const DIR = join(import.meta.dirname, "..", "changelog.d");

test("every file in changelog.d/ reads, its pictures are in the repo, and no two share a short name", () => {
  const names = readdirSync(DIR).filter((n) => n !== "README.md");
  for (const n of names) {
    const text = readFileSync(join(DIR, n), "utf8");
    assert.deepEqual(readEntry(n, text).errors, [], n);
    for (const m of text.matchAll(/^!\[[^\]]+\]\(([^)\s]+)\)$/gm)) assert.ok(existsSync(join(DIR, "..", m[1])), `${n} shows ${m[1]}, which isn't in the repo`);
  }
  const stems = names.map((n) => FILE_NAME.exec(n)?.[2] ?? n);
  assert.deepEqual(stems.filter((s, i) => stems.indexOf(s) !== i), [], "two files with the same short name");
});

const CHANGELOG = `# Changelog

Intro.

## 0.4.18 (unreleased)

### New

- **Already here.** Written into CHANGELOG.md by a pull request from before changelog.d/.

### Fixes

- An old fix.

## 0.4.17 (2026-12-20)

- **Released.**
`;

const FOLDERS = `### New

- **Folders on Home.** Drag a tool onto another
  to make a folder.

<details><summary>Screenshots</summary>

![A folder open over Home](docs/images/changelog/0.4.18/folder.png)

_An open folder._

</details>

### Fixes

- A folder's name keeps its spaces.
`;

test("a release joins the files under their headings, after what the section has, in issue order then by name", () => {
  const files = { "folders.md": FOLDERS, "12-tips.md": "### Changes\n\n- **Tips.** Shorter.\n", "9-first.md": "### New\n\n- **First by number.**\n", "b-fix.md": "### Fixes\n\n- B.\n" };
  const order = joinOrder(Object.keys(files));
  assert.deepEqual(order, ["9-first.md", "12-tips.md", "b-fix.md", "folders.md"]);
  const out = joinChangelog(CHANGELOG, "0.4.18", order.map((n) => readEntry(n, files[n as keyof typeof files])), "2026-12-24");
  const section = out.slice(out.indexOf("## 0.4.18"), out.indexOf("## 0.4.17"));
  assert.equal(
    section,
    `## 0.4.18 (2026-12-24)

### New

- **Already here.** Written into CHANGELOG.md by a pull request from before changelog.d/.
- **First by number.**
- **Folders on Home.** Drag a tool onto another
  to make a folder.

<details><summary>Screenshots</summary>

![A folder open over Home](docs/images/changelog/0.4.18/folder.png)

_An open folder._

</details>

### Changes

- **Tips.** Shorter.

### Fixes

- An old fix.
- B.
- A folder's name keeps its spaces.

`,
  );
  assert.ok(out.startsWith("# Changelog\n\nIntro.\n\n## 0.4.18"), "what comes before the section stays");
  assert.ok(out.endsWith("## 0.4.17 (2026-12-20)\n\n- **Released.**\n"), "and what comes after it");
  // About's notes read the joined section as they read one written by hand.
  assert.deepEqual(notesSince(out, "0.4.17")[0].items, [
    "**Already here.** Written into CHANGELOG.md by a pull request from before changelog.d/.",
    "**First by number.**",
    "**Folders on Home.** Drag a tool onto another to make a folder.",
    "**Tips.** Shorter.",
    "An old fix.",
    "B.",
    "A folder's name keeps its spaces.",
  ]);
});

test("an entry's sub-bullets join under it as they are, About reads them as its list, and the release notes keep them", () => {
  const files = { "a-list.md": "### New\n\n- **A list.** Two things:\n  - One.\n  - Two, which runs\n    over two lines.\n", "b-after.md": "### New\n\n- **After it.**\n" };
  const out = joinChangelog(CHANGELOG, "0.4.18", joinOrder(Object.keys(files)).map((n) => readEntry(n, files[n as keyof typeof files])), "2026-12-24");
  const section = out.slice(out.indexOf("## 0.4.18"), out.indexOf("### Fixes"));
  assert.equal(section, "## 0.4.18 (2026-12-24)\n\n### New\n\n- **Already here.** Written into CHANGELOG.md by a pull request from before changelog.d/.\n- **A list.** Two things:\n  - One.\n  - Two, which runs\n    over two lines.\n- **After it.**\n\n");
  assert.deepEqual(notesSince(out, "0.4.17")[0].items.slice(1, 3), [{ text: "**A list.** Two things:", sub: ["One.", "Two, which runs over two lines."] }, "**After it.**"]);
  assert.match(releaseNotes(out, "0.4.18"), /^- \*\*A list\.\*\* Two things:\n {2}- One\.\n {2}- Two, which runs\n {4}over two lines\.\n- \*\*After it\.\*\*$/m);
});

test("a version the changelog doesn't have yet gets its section above the newest release; no date keeps it unreleased", () => {
  const out = joinChangelog(CHANGELOG, "0.4.19", [readEntry("x.md", "### Fixes\n\n- X.\n")]);
  assert.match(out, /Intro\.\n\n## 0\.4\.19 \(unreleased\)\n\n### Fixes\n\n- X\.\n\n## 0\.4\.18 \(unreleased\)/);
});

test("a file that doesn't follow the rules is refused, and says where", () => {
  const errors = (name: string, text: string) => readEntry(name, text).errors.join("\n");
  assert.match(errors("Folders.md", "### New\n\n- A.\n"), /lower case/);
  assert.match(errors("a.md", "- A.\n"), /a\.md:1: text before the first heading/);
  assert.match(errors("a.md", "### Added\n\n- A.\n"), /"Added" isn't one of the headings/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n### New\n\n- B.\n"), /"New" comes twice/);
  assert.match(errors("a.md", "### New\n\nA paragraph.\n"), /a\.md:3: an entry starts with "- "/);
  assert.equal(errors("a.md", "### New\n\n- A.\n  More of A.\n"), "", "an indented line is the entry's own text");
  assert.match(errors("a.md", "### New\n\n- A.\n\n  <details><summary>Screenshots</summary>\n"), /a\.md:5: a screenshots block starts at the first column/);
  assert.match(errors("a.md", "### New\n\n- A.\n  ![x](docs/images/changelog/0.4.18/x.png)\n"), /a\.md:4: a screenshots block starts at the first column/);
  assert.match(errors("a.md", "### New\n\n- A.\n  _A caption._\n"), /a\.md:4: a screenshots block starts at the first column/);
  // A heading starts afresh: what opens it can't join the entry under the heading before.
  assert.match(errors("a.md", "### New\n\n- A.\n\n### Fixes\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n\n</details>\n"), /a\.md:7: a screenshots block comes under an entry/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n### Fixes\n\n  more text\n"), /a\.md:7: an indented line with no entry above it/);
  assert.match(errors("a.md", "### New\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n\n</details>\n"), /a screenshots block comes under an entry/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n![x](docs/x.png)\n\n</details>\n"), /a\.md:7: in a screenshots block/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n_A caption with no picture._\n\n</details>\n"), /a\.md:7: in a screenshots block/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n\n_Two_ marks_\n\n</details>\n"), /a\.md:9/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n"), /isn't closed/);
  assert.match(errors("a.md", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n</details>\n"), /no picture/);
  // A list in an entry: one level of sub-bullets, each "  - ", the lead line above them the entry's own.
  assert.equal(errors("a.md", "### New\n\n- **A.** Three things:\n  - One.\n  - Two, which runs\n    over two lines.\n  - Three.\n- B.\n"), "");
  assert.match(errors("a.md", "### New\n\n- A.\n  - B.\n    - C.\n"), /a\.md:5: a sub-bullet is "  - " \(two spaces, then "- "\), one level under its entry/, "two levels");
  for (const mark of ["*", "+", "1.", "2)"]) assert.match(errors("a.md", `### New\n\n- A.\n  ${mark} B.\n`), /a\.md:4: a sub-bullet is "  - "/, mark);
  assert.match(errors("a.md", "### New\n\n- A.\n\t- B.\n"), /a\.md:4: a sub-bullet is "  - "/, "a tab");
  assert.match(errors("a.md", "### New\n\n  - B.\n"), /a\.md:3: a sub-bullet with no entry above it/, "no entry above it");
  assert.match(errors("a.md", "### New\n\n- A.\n\n### Fixes\n\n  - B.\n"), /a\.md:7: a sub-bullet with no entry above it/, "nor one under the heading before");
  assert.equal(errors("a.md", "### New\n\n- A.\n  1.5 seconds, the entry's own text.\n"), "");
  assert.equal(errors("a.md", "### New\n\n- A.\n  -1 is the entry's own text, and so is a dash in it - like this.\n"), "");
  // Markdown reads a block's parts only between blank lines: without one, a picture stays raw HTML or a caption joins it.
  const pic = "![x](docs/images/changelog/0.4.18/x.png)";
  assert.match(errors("a.md", `### New\n\n- A.\n<details><summary>Screenshots</summary>\n\n${pic}\n\n</details>\n`), /a\.md:4: .*a blank line/);
  assert.match(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n${pic}\n\n</details>\n`), /a\.md:6: .*a blank line/);
  assert.match(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n${pic}\n_A caption._\n\n</details>\n`), /a\.md:8: .*a blank line/);
  assert.match(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n${pic}\n</details>\n`), /a\.md:8: .*a blank line/);
  assert.match(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n${pic}\n\n_A caption._\n\n</details>\n- B.\n`), /a\.md:12: .*a blank line/);
  assert.match(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n${pic}\n\n</details>\n### Fixes\n\n- B.\n`), /a\.md:10: .*a blank line/);
  assert.equal(errors("a.md", `### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n${pic}\n\n</details>`), "", "the end of the file closes it too");
  assert.match(errors("a.md", "### New\n"), /has no entry/);
  assert.equal(errors("410-folders.md", FOLDERS), "");
  assert.throws(() => joinChangelog(CHANGELOG, "0.4.18", [readEntry("a.md", "- A.\n")]), /text before the first heading/);
});

test("what Settings › About can't show is refused: a paragraph after an entry's sub-bullets, and in a patch release a table or a plain paragraph", () => {
  const list = "- **A list.** Two things:\n  - One.\n  - Two.\n";
  const after = `${list}\n  A paragraph after them.\n`;
  // About reads that paragraph into the entry's own text, so it shows ahead of the list.
  const about = (section: string) => notesSince(`## 0.4.18 (2026-12-24)\n\n### New\n\n${section}\n## 0.4.17 (2026-12-20)\n`, "0.4.17")[0].items[0];
  assert.deepEqual(about(after), { text: "**A list.** Two things: A paragraph after them.", sub: ["One.", "Two."] });
  // In a file of changelog.d/.
  const errors = (text: string) => readEntry("a.md", `### New\n\n${text}`).errors.join("\n");
  assert.match(errors(after), /a\.md:7: a paragraph after an entry's sub-bullets/);
  assert.match(errors(`- **A.** Lead:\n  - One.\n    - Deeper.\n\n  Back at the entry.\n`), /a\.md:7: a paragraph after an entry's sub-bullets/);
  // A sub-bullet's own lines stay its own: right under it, or after a blank line as far right as its text.
  assert.equal(errors(`${list}  Still Two, with no blank line.\n`), "");
  assert.equal(errors(`${list}\n    Still Two, after a blank line.\n- **Next.**\n\n  The next entry's text.\n`), "");
  assert.deepEqual(about(`${list}\n    Still Two, after a blank line.\n`), { text: "**A list.** Two things:", sub: ["One.", "Two. Still Two, after a blank line."] });
  // In what CHANGELOG.md's section already has, when the files are joined into it.
  const changelog = (version: string, body: string) => `# Changelog\n\n## ${version} (unreleased)\n\n${body}\n## 0.4.17 (2026-12-20)\n\n- **Released.**\n`;
  const fix = [readEntry("x.md", "### Fixes\n\n- X.\n")];
  assert.throws(() => joinChangelog(changelog("0.4.18", `### New\n\n${after}`), "0.4.18", fix), /CHANGELOG\.md's 0\.4\.18:\n11: a paragraph after an entry's sub-bullets/);
  const table = "### Breaking changes and deprecations\n\nThese names change.\n\n| Old name | New name | Removed in |\n| --- | --- | --- |\n| a | b | 0.6.0 |\n";
  const tldr = "**TL;DR**\n\n- One.\n\n";
  assert.throws(() => joinChangelog(changelog("0.4.18", table), "0.4.18", fix), /\n7: a plain paragraph in a patch release[^\n]*\n9: a table in a patch release/);
  assert.throws(() => joinChangelog(changelog("0.4.18", tldr), "0.4.18", fix), /\n5: a plain paragraph in a patch release/);
  // About drops them: it lists the entries alone.
  assert.deepEqual(about(`${table.replace("### Breaking changes and deprecations\n\n", "")}\n- **An entry.**\n`), "**An entry.**");
  // The numbers are CHANGELOG.md's own, before the files' entries go in above them.
  const many = ["a", "b", "c"].map((n) => readEntry(`${n}.md`, `### New\n\n- ${n}.\n`));
  assert.throws(() => joinChangelog(changelog("0.4.18", `### New\n\n${after}`), "0.4.18", many), /:\n11: a paragraph/);
  // An indented line under a heading before its first entry joins the entry above the heading in About.
  assert.throws(() => joinChangelog(changelog("0.4.18", "### New\n\n- A.\n\n### Fixes\n\n  Lost.\n\n- B.\n"), "0.4.18", fix), /\n11: an indented line before its heading's first entry/);
  // A screenshots block's lines start at the first column, and the block is closed.
  assert.throws(() => joinChangelog(changelog("0.4.18", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n  ![x](docs/images/changelog/0.4.18/x.png)\n\n</details>\n"), "0.4.18", fix), /\n11: a screenshots block's lines start at the first column/);
  assert.throws(() => joinChangelog(changelog("0.4.18", "### New\n\n- A.\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n"), "0.4.18", fix), /isn't closed/);
  // A minor release's TL;DR and table are read on the pages that show the whole section; About lists patch releases.
  assert.doesNotThrow(() => joinChangelog(changelog("0.5.0", tldr + table), "0.5.0", fix));
  // A screenshots block is not a paragraph, and a patch release's headings and entries are what About lists.
  const shots = "### New\n\n- **A.**\n\n<details><summary>Screenshots</summary>\n\n![x](docs/images/changelog/0.4.18/x.png)\n\n_A caption._\n\n</details>\n";
  assert.doesNotThrow(() => joinChangelog(changelog("0.4.18", shots), "0.4.18", fix));
  assert.deepEqual(aboutProblems(["- A.", "  - B.", "", "  C."], "0.5.0", 10), ["13: a paragraph after an entry's sub-bullets: Settings › About shows it ahead of the list; put it in the lead line above the sub-bullets, or make it a sub-bullet"]);
});

test("CHANGELOG.md's sections from 0.5.1 on are ones Settings › About can show whole, edits after the join included", () => {
  const lines = readFileSync(join(DIR, "..", "CHANGELOG.md"), "utf8").split("\n");
  const heads = lines.flatMap((l, i) => (/^## \d/.test(l) ? [i] : []));
  const newer = (v: string) => v.split(".").map(Number).reduce((d, n, i) => d || n - [0, 5, 1][i], 0) >= 0;
  for (const [k, i] of heads.entries()) {
    const version = /^## v?(\d+\.\d+\.\d+)/.exec(lines[i])?.[1];
    if (!version || !newer(version)) continue;
    assert.deepEqual(aboutProblems(lines.slice(i + 1, heads[k + 1] ?? lines.length), version, i + 2), [], `CHANGELOG.md's ${version}`);
  }
});
