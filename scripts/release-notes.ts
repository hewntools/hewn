// SPDX-License-Identifier: AGPL-3.0-or-later
// A release's notes for GitHub: its section of CHANGELOG.md, word for word. CI makes the GitHub release from them once
// the tag is green (.github/workflows/ci.yml). Links into the repo are relative in CHANGELOG.md; a release's page has
// no folder to resolve them from, so here they go to GitHub at the release's tag: a page for a link, the file itself for
// an image (a screenshot under its entry), since a page in an image's place shows nothing.
// Run: node scripts/release-notes.ts 0.4.14 (or v0.4.14) > notes.md
import { readFileSync } from "node:fs";
import { join } from "node:path";

const GITHUB = "https://github.com/hewntools/hewn";
const RAW = "https://raw.githubusercontent.com/hewntools/hewn";

/** The section under "## <version> (<date>)", without its heading. Throws when the changelog has no such release, or
 *  has it as "(unreleased)". */
export function releaseNotes(changelog: string, version: string): string {
  const v = version.replace(/^v/, "");
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const heading = (line: string) => /^##\s+v?(\d+\.\d+\.\d+\S*)\s*(?:\(([^)]*)\))?\s*$/.exec(line);
  const start = lines.findIndex((line) => heading(line)?.[1] === v);
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${v}`);
  if (/unreleased/i.test(heading(lines[start])![2] ?? "")) throw new Error(`CHANGELOG.md has ${v} as unreleased`);
  const next = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  const body = lines.slice(start + 1, next < 0 ? undefined : next).join("\n").trim();
  if (!body) throw new Error(`CHANGELOG.md's section for ${v} is empty`);
  // Web links, mail and in-page anchors stay; anything else is a path in the repo. An image (`![alt](path)`) is matched
  // with its `![alt` (alt text may hold one level of brackets), so it gets the file and a link gets the page.
  return body.replace(/(!\[(?:[^[\]]|\[[^\]]*\])*)?\]\(([^)\s]+)\)/g, (link, image: string | undefined, href: string) => {
    if (/^(https?:|mailto:|#)/i.test(href)) return link;
    const [path, hash] = href.replace(/^\.?\//, "").split("#");
    if (image) return `${image}](${RAW}/v${v}/${path})`;
    const dir = path.endsWith("/") || !/\.[^/]+$/.test(path);
    return `](${GITHUB}/${dir ? "tree" : "blob"}/v${v}/${path.replace(/\/$/, "")}${hash ? `#${hash}` : ""})`;
  }) + "\n";
}

if (import.meta.main) {
  const version = process.argv[2];
  if (!version) throw new Error("Which version? node scripts/release-notes.ts 0.4.14");
  process.stdout.write(releaseNotes(readFileSync(join(import.meta.dirname, "..", "CHANGELOG.md"), "utf8"), version));
}
