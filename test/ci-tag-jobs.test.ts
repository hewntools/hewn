// SPDX-License-Identifier: AGPL-3.0-or-later
// A tag's release, publish and docker-publish (.github/workflows/ci.yml), read from the file: each runs on `ci`'s own
// result. A job-level `if` without a status function means success() as well, and success() counts every job behind
// `ci`: on a tree already green the run is light, typecheck, test and e2e are skipped, and the three would be skipped
// too (the tag v0.5.0's first run). The jobs themselves run on GitHub only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const WORKFLOW = readFileSync(join(import.meta.dirname, "..", ".github", "workflows", "ci.yml"), "utf8");
/** The file without its comments and empty lines. */
const LINES = WORKFLOW.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("#"));

/** A job's own lines: from `  <name>:` to the next job. */
function job(name: string): string[] {
  const at = LINES.indexOf(`  ${name}:`);
  assert.ok(at >= 0, `ci.yml has the job ${name}`);
  const end = LINES.findIndex((line, i) => i > at && /^ {2}\S/.test(line));
  return LINES.slice(at + 1, end < 0 ? undefined : end);
}

/** A job's `if`, without `${{ }}`, and its `needs` as a list. */
function gate(name: string): { when: string; needs: string[] } {
  const lines = job(name);
  const when = lines.find((line) => /^ {4}if: /.test(line))?.replace(/^ {4}if: /, "") ?? "";
  const needs = lines.find((line) => /^ {4}needs: /.test(line))?.replace(/^ {4}needs: /, "") ?? "";
  return {
    when: when.replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, ""),
    needs: needs.replace(/^\[|\]$/g, "").split(",").map((n) => n.trim()).filter(Boolean),
  };
}

for (const name of ["release", "publish", "docker-publish"]) {
  test(`${name} runs on a tag when ci and each job it needs succeeded, after a light run as after a full one`, () => {
    const { when, needs } = gate(name);
    assert.ok(needs.includes("ci"), `${name} needs ci`);
    // No `||`: a part joined with one would let the job run whatever ci's result was.
    assert.ok(!when.includes("||"), `${name}'s if has no ||: ${when}`);
    // The whole if, built from its needs: a status function of its own, so no success() over the jobs behind ci (a
    // cancelled run still stops it); each job it needs by its result, so a failed ci, package or docker stops it; and a
    // tag's push only.
    const expected = [
      "!cancelled()",
      ...needs.map((need) => `needs.${need}.result == 'success'`),
      "github.event_name == 'push'",
      "startsWith(github.ref, 'refs/tags/v')",
    ].join(" && ");
    assert.equal(when, expected, `${name}'s if`);
  });
}
