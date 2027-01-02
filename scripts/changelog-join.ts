// SPDX-License-Identifier: AGPL-3.0-or-later
// A pull request's changelog entry is a file of its own in changelog.d/, so pull requests don't meet in CHANGELOG.md
// (CONTRIBUTING.md, "The changelog"). At a release they are joined into CHANGELOG.md under the version, and the files
// go: About's notes (notesSince) and the GitHub release (scripts/release-notes.ts) read CHANGELOG.md, complete at the tag.
// Run: node scripts/changelog-join.ts 0.4.18 [--date 2026-12-24] [--dry-run]
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The headings a release's entries go under, in their order. */
export const HEADINGS = ["New", "Changes", "Safety and limits", "Fixes"] as const;
export type Heading = (typeof HEADINGS)[number];

/** A file's name: `<issue>-<short-name>.md` when there is an issue, else `<short-name>.md`. */
export const FILE_NAME = /^(?:(\d+)-)?([a-z0-9][a-z0-9-]*)\.md$/;

export interface Entry {
  name: string;
  sections: { heading: Heading; text: string }[];
  errors: string[];
}

/**
 * Where About (Settings › About, `notesSince` in packages/cli/src/upgrade.ts) puts an entry's indented line of text once
 * the entry has sub-bullets: into a sub-bullet, or, after a blank line and further left than the sub-bullet's text, back
 * into the entry's own text, which About shows ahead of the list. Feed it an entry's lines in order; `line` answers
 * false for a paragraph that would land there.
 */
export class SubBullets {
  private cols: number[] = [];
  private to = -1;
  private gap = false;
  /** A new entry (a "- " line at the first column). */
  entry(): void {
    this.cols = [];
    this.to = -1;
    this.gap = false;
  }
  blank(): void {
    this.gap = true;
  }
  /** An indented line of the entry; false when About would show it in the entry's text, ahead of its sub-bullets. */
  line(raw: string): boolean {
    const text = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    const wasGap = this.gap;
    this.gap = false;
    if (text.startsWith("- ")) {
      this.to = this.cols.push(indent + 2) - 1;
      return true;
    }
    if (!this.cols.length) return true;
    while (wasGap && this.to >= 0 && this.cols[this.to] > indent) {
      const col = this.cols[this.to--];
      while (this.to >= 0 && this.cols[this.to] >= col) this.to--;
    }
    return this.to >= 0;
  }
}

const AFTER_SUBS = "a paragraph after an entry's sub-bullets: Settings › About shows it ahead of the list; put it in the lead line above the sub-bullets, or make it a sub-bullet";

/** A patch release's version: 0.5.1, not 0.5.0. */
export const isPatch = (version: string) => /^\d+\.\d+\.[1-9]\d*$/.test(version);

/**
 * What Settings › About can't show in a version's section of CHANGELOG.md, as "line: problem": a paragraph after an
 * entry's sub-bullets (About shows it ahead of the list), and in a patch release a table or a plain paragraph at the
 * first column (About lists a patch release's top-level bullets only, and drops the rest). A minor release's TL;DR and
 * its breaking changes' table are written for the pages that show the whole section. `first` is the section's first
 * line's number.
 */
export function aboutProblems(section: string[], version: string, first = 1): string[] {
  const out: string[] = [];
  const subs = new SubBullets();
  let entry = false;
  let block = false;
  // Lines since the last heading: an indented one before the heading's first entry would join the entry above it.
  let under = false;
  section.forEach((line, i) => {
    const at = first + i;
    if (block) {
      if (line === "</details>") block = false;
      // About glues an indented line to the entry above, markup and all.
      else if (/^\s+\S/.test(line)) out.push(`${at}: a screenshots block's lines start at the first column, or Settings › About shows them in the entry's text`);
      return;
    }
    if (!line.trim()) return subs.blank();
    if (/^#{2,}\s/.test(line)) {
      under = false;
      return;
    }
    if (line.startsWith("- ")) {
      entry = under = true;
      return subs.entry();
    }
    if (/^\s+\S/.test(line)) {
      if (entry && !under) out.push(`${at}: an indented line before its heading's first entry: Settings › About shows it in the entry above the heading`);
      else if (entry && !subs.line(line)) out.push(`${at}: ${AFTER_SUBS}`);
      return;
    }
    if (line.startsWith("<details")) {
      block = true;
      return;
    }
    entry = false;
    under = false;
    if (isPatch(version)) out.push(`${at}: ${/^\|/.test(line) ? "a table" : "a plain paragraph"} in a patch release: Settings › About lists a patch release's entries only and drops it; make it an entry ("- ")`);
  });
  if (block) out.push(`${first + section.length - 1}: a screenshots block isn't closed with </details>`);
  return out;
}

/**
 * One file of changelog.d/: its entries under their headings, word for word, and what is wrong with it. An entry is a
 * bullet at the first column with its indented lines, which may hold one level of sub-bullets ("  - "); under it may
 * come a screenshots block (CONTRIBUTING.md, "Screenshots"), at the first column too.
 */
export function readEntry(name: string, text: string): Entry {
  const errors: string[] = [];
  const sections: Entry["sections"] = [];
  if (!FILE_NAME.test(name)) errors.push(`${name}: a name is <issue>-<short-name>.md or <short-name>.md, in lower case`);
  let cur: { heading: Heading; lines: string[] } | undefined;
  // Where a screenshots block is: outside, just opened, after a picture, after its caption.
  let block: "out" | "open" | "picture" | "caption" = "out";
  let entries = 0;
  const subs = new SubBullets();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  lines.forEach((line, i) => {
    const at = `${name}:${i + 1}`;
    const head = /^###\s+(.*?)\s*$/.exec(line);
    if (head) {
      if (block !== "out") errors.push(`${at}: the screenshots block above isn't closed with </details>`);
      if (!(HEADINGS as readonly string[]).includes(head[1])) errors.push(`${at}: "${head[1]}" isn't one of the headings: ${HEADINGS.join(", ")}`);
      else if (sections.some((s) => s.heading === head[1])) errors.push(`${at}: "${head[1]}" comes twice`);
      cur = { heading: head[1] as Heading, lines: [] };
      sections.push({ heading: cur.heading, text: "" });
      block = "out";
      // Each heading starts with an entry of its own: what follows can't join the one above another heading.
      entries = 0;
      return;
    }
    if (!line.trim()) {
      subs.blank();
      return void cur?.lines.push(line);
    }
    if (!cur) return void errors.push(`${at}: text before the first heading (### ${HEADINGS.join(", ### ")})`);
    cur.lines.push(line);
    if (block === "out") {
      if (line.startsWith("- ")) {
        entries++;
        subs.entry();
      } else if (/^\s+\S/.test(line)) {
        if (entries && !subs.line(line)) errors.push(`${at}: ${AFTER_SUBS}`);
        // A list in an entry is one level of sub-bullets under it, each "  - " (CONTRIBUTING.md, "The changelog").
        if (/^\s+([-*+]|\d+[.)])\s/.test(line)) {
          if (!entries) errors.push(`${at}: a sub-bullet with no entry above it; a sub-bullet is "  - " under a "- " entry`);
          else if (!/^ {2}- \S/.test(line)) errors.push(`${at}: a sub-bullet is "  - " (two spaces, then "- "), one level under its entry; nothing deeper, and no other mark`);
        } else if (!entries) errors.push(`${at}: an indented line with no entry above it`);
        // About would glue it into the entry's text, markup and all.
        if (/^\s+(<\/?details|!\[|_.*_\s*$)/.test(line)) errors.push(`${at}: a screenshots block starts at the first column, never indented`);
      } else if (line === "<details><summary>Screenshots</summary>") {
        if (!entries) errors.push(`${at}: a screenshots block comes under an entry`);
        else if (lines[i - 1].trim()) errors.push(`${at}: a blank line goes between an entry and its screenshots block`);
        block = "open";
      } else errors.push(`${at}: an entry starts with "- " at the first column; anything else at the first column is a screenshots block`);
      return;
    }
    // Markdown reads the block's parts only between blank lines: without one a picture stays raw HTML, a caption joins it.
    if (lines[i - 1].trim()) errors.push(`${at}: in a screenshots block, a blank line goes before each picture, caption and </details>`);
    if (line === "</details>") {
      if (block === "open") errors.push(`${at}: a screenshots block with no picture`);
      // Else what follows stays in the HTML block, never read as markdown.
      if (lines[i + 1]?.trim()) errors.push(`${name}:${i + 2}: a blank line goes between </details> and what follows`);
      block = "out";
    } else if (/^!\[[^\]]+\]\(docs\/images\/changelog\/[^)\s]+\.(png|jpe?g|gif|webp)\)$/.test(line)) block = "picture";
    else if (/^_[^_*`[\]]+_$/.test(line) && block === "picture") block = "caption";
    else errors.push(`${at}: in a screenshots block, a line is a picture ![what it shows](docs/images/changelog/<version>/<file>), its caption _…_ under it, or </details>`);
  });
  if (block !== "out") errors.push(`${name}: the screenshots block isn't closed with </details>`);
  if (!sections.length && !errors.length) errors.push(`${name}: no entry (### ${HEADINGS.join(", ### ")}, then "- " entries)`);
  // Each section's text, without the blank lines around it.
  let s = 0;
  for (const line of lines) {
    if (/^###\s/.test(line)) s++;
    else if (s) sections[s - 1].text += `${line}\n`;
  }
  for (const sec of sections) {
    sec.text = sec.text.replace(/^\s*\n/, "").trimEnd();
    if (!sec.text) errors.push(`${name}: "### ${sec.heading}" has no entry`);
  }
  return { name, sections, errors };
}

/** The order the files are joined in: by issue number, then those with none by name. */
export function joinOrder(names: string[]): string[] {
  const key = (n: string) => FILE_NAME.exec(n);
  return [...names].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    const [nx, ny] = [x?.[1] ? Number(x[1]) : Infinity, y?.[1] ? Number(y[1]) : Infinity];
    return nx !== ny ? nx - ny : a.localeCompare(b);
  });
}

/**
 * CHANGELOG.md with the entries joined into the version's section: under their headings, after what is there already,
 * a heading added in its place when the section has none, the section added above the newest release when there is
 * none. `date` replaces what the version's heading has in brackets. It refuses a section Settings › About can't show
 * whole (aboutProblems).
 */
export function joinChangelog(changelog: string, version: string, entries: Entry[], date?: string): string {
  const bad = entries.flatMap((e) => e.errors);
  if (bad.length) throw new Error(bad.join("\n"));
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const isVersion = (l: string) => /^##\s/.test(l);
  let start = lines.findIndex((l) => new RegExp(`^##\\s+v?${version.replace(/\./g, "\\.")}(\\s|$)`).test(l));
  if (start < 0) {
    const first = lines.findIndex(isVersion);
    start = first < 0 ? lines.length : first;
    lines.splice(start, 0, `## ${version} (unreleased)`, "");
  }
  if (date) lines[start] = `## ${version} (${date})`;
  // What the section has already, with CHANGELOG.md's own line numbers: the files' entries are checked by readEntry.
  const until = lines.findIndex((l, i) => i > start && isVersion(l));
  const problems = aboutProblems(lines.slice(start + 1, until < 0 ? lines.length : until), version, start + 2);
  if (problems.length) throw new Error(`CHANGELOG.md's ${version}:\n${problems.join("\n")}`);
  for (const heading of HEADINGS) {
    const text = entries.flatMap((e) => e.sections.filter((s) => s.heading === heading).map((s) => s.text));
    if (!text.length) continue;
    let end = lines.findIndex((l, i) => i > start && isVersion(l));
    if (end < 0) end = lines.length;
    let at = lines.findIndex((l, i) => i > start && i < end && l === `### ${heading}`);
    if (at < 0) {
      // In its place: before the first heading that comes after it in the order, else at the section's end.
      const later = lines.findIndex((l, i) => i > start && i < end && HEADINGS.slice(HEADINGS.indexOf(heading) + 1).some((h) => l === `### ${h}`));
      let put = later < 0 ? end : later;
      while (put - 1 > start && !lines[put - 1].trim()) put--;
      lines.splice(put, 0, "", `### ${heading}`, "");
      at = put + 1;
      end = lines.findIndex((l, i) => i > start && isVersion(l));
      if (end < 0) end = lines.length;
    }
    // The heading's last line of text; a bullet joins the list there, anything else (a block) is closed by a blank line.
    let next = lines.findIndex((l, i) => i > at && i < end && /^###?\s/.test(l));
    if (next < 0) next = end;
    let last = next - 1;
    while (last > at && !lines[last].trim()) last--;
    const tight = last > at && (lines[last].startsWith("- ") || /^\s+\S/.test(lines[last]));
    const add = text.flatMap((t, i) => [...(i && !/^(- |\s)/.test(text[i - 1].split("\n").at(-1)!) ? [""] : []), ...t.split("\n")]);
    lines.splice(last + 1, 0, ...(last === at ? [""] : tight && add[0].startsWith("- ") ? [] : [""]), ...add, "");
  }
  // One blank line between the section's parts, never more.
  let end = lines.findIndex((l, i) => i > start && isVersion(l));
  if (end < 0) end = lines.length;
  const section = lines.slice(start, end).filter((l, i, all) => l.trim() || (i > 0 && all[i - 1].trim()));
  while (section.length && !section.at(-1)!.trim()) section.pop();
  lines.splice(start, end - start, ...section, ...(end < lines.length ? [""] : []));
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const version = args.find((a) => /^v?\d+\.\d+\.\d+/.test(a))?.replace(/^v/, "");
  const date = args[args.indexOf("--date") + 1];
  if (!version) throw new Error("Which version? node scripts/changelog-join.ts 0.4.18 [--date 2026-12-24] [--dry-run]");
  if (args.includes("--date") && !/^\d{4}-\d\d-\d\d$/.test(date ?? "")) throw new Error("--date is YYYY-MM-DD");
  const root = join(import.meta.dirname, "..");
  const dir = join(root, "changelog.d");
  const names = joinOrder(readdirSync(dir).filter((n) => n.endsWith(".md") && n !== "README.md"));
  const entries = names.map((n) => readEntry(n, readFileSync(join(dir, n), "utf8")));
  const out = joinChangelog(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version, entries, args.includes("--date") ? date : undefined);
  if (args.includes("--dry-run")) process.stdout.write(out);
  else {
    writeFileSync(join(root, "CHANGELOG.md"), out);
    for (const n of names) rmSync(join(dir, n));
    console.log(`Joined ${names.length} file(s) into CHANGELOG.md's ${version}: ${names.join(", ") || "none"}. Put the headline entries first, then commit.`);
  }
}
