// SPDX-License-Identifier: AGPL-3.0-or-later
// The macOS-sensitive files: the list in .github/workflows/macos.yml of the files whose change runs the macOS job on
// a pull request. GitHub ignores a path that matches nothing, so a file moved or renamed would drop out of the list
// without a word; this test says so instead.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");

/** The entries under `pull_request: paths:`, one quoted path per line. */
function sensitivePaths(workflow: string): string[] {
  const lines = workflow.split("\n");
  const start = lines.findIndex((l) => /^ {4}paths:\s*$/.test(l));
  assert.ok(start >= 0, "macos.yml has a paths list");
  const paths: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*#/.test(line)) continue;
    const m = /^ {6}- "([^"]+)"\s*$/.exec(line);
    if (!m) break;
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
