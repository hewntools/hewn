// SPDX-License-Identifier: AGPL-3.0-or-later
// The macOS-sensitive files: the list in .github/workflows/macos.yml of the files whose change runs the macOS jobs on
// a pull request. GitHub ignores a path that matches nothing, so a file moved or renamed would drop out of the list
// without a word; this test says so instead.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const indent = (line: string) => line.length - line.trimStart().length;

/**
 * The entries of `paths:` under `on: pull_request:`, one quoted path per line. The list ends at the next key at the
 * same depth as `paths:` or above; blank lines and comments inside it are passed over, and any other line throws, so
 * a list that reads short is never taken for the whole of it.
 */
function sensitivePaths(workflow: string): string[] {
  const lines = workflow.split("\n");
  const on = lines.findIndex((l) => /^on:\s*$/.test(l));
  assert.ok(on >= 0, "macos.yml has an `on:` block");
  const pr = lines.findIndex((l, i) => i > on && /^ {2}pull_request:\s*$/.test(l));
  assert.ok(pr >= 0, "macos.yml runs on pull_request");
  const start = lines.findIndex((l, i) => i > pr && /^ {4}paths:\s*$/.test(l));
  assert.ok(start >= 0 && !lines.slice(pr + 1, start).some((l) => l.trim() && !l.trim().startsWith("#") && indent(l) <= 2), "pull_request has a paths list");
  const paths: string[] = [];
  for (const [i, line] of lines.slice(start + 1).entries()) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (indent(line) <= 4) break;
    const m = /^ {6}- "([^"]+)"\s*$/.exec(line);
    assert.ok(m, `macos.yml line ${start + 2 + i} isn't a quoted path in the list: ${JSON.stringify(line)}`);
    paths.push(m[1]);
  }
  return paths;
}

test("every macOS-sensitive file on the list is in the repo, once, and none is a pattern", () => {
  const paths = sensitivePaths(readFileSync(join(ROOT, ".github", "workflows", "macos.yml"), "utf8"));
  assert.ok(paths.length > 10, `the list was read (${paths.length} entries)`);
  assert.equal(new Set(paths).size, paths.length, "no path twice");
  for (const p of paths) {
    assert.doesNotMatch(p, /[*?[\]!]/, `${p}: a file, not a pattern, so that this test can check it`);
    assert.ok(existsSync(join(ROOT, p)), `${p} is on the macOS list but isn't in the repo: moved or renamed? Update the list.`);
  }
});

test("the list is read to its end: a line that isn't a quoted path fails, a blank line or a comment doesn't end it", () => {
  const workflow = (entries: string) => `on:\n  push:\n    branches: ["release/**"]\n  pull_request:\n    paths:\n${entries}  workflow_dispatch:\n`;
  assert.deepEqual(sensitivePaths(workflow(`      # why\n      - "a.ts"\n\n      # why\n      - "b.ts"\n`)), ["a.ts", "b.ts"]);
  assert.throws(() => sensitivePaths(workflow(`      - "a.ts"\n      - b.ts\n`)), /isn't a quoted path/);
  assert.throws(() => sensitivePaths(workflow(`      - "a.ts"\n        - "b.ts"\n`)), /isn't a quoted path/);
  assert.throws(() => sensitivePaths(`on:\n  push:\n    paths:\n      - "a.ts"\n`), /runs on pull_request/);
});
