// SPDX-License-Identifier: AGPL-3.0-or-later
// The review job (.github/workflows/review.yml): the lines that keep its token and its verdict safe, read from the
// file, and its two guard steps' own scripts, run as the file has them. The job itself runs on GitHub only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const WORKFLOW = readFileSync(join(import.meta.dirname, "..", ".github", "workflows", "review.yml"), "utf8");
const indent = (line: string) => line.length - line.trimStart().length;
/** The file without its comments and empty lines. */
const LINES = WORKFLOW.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("#"));

/** The lines under the one that matches, as far as they are indented deeper than it. */
function under(start: RegExp, lines = LINES): string[] {
  const at = lines.findIndex((line) => start.test(line));
  assert.ok(at >= 0, `review.yml has a line like ${start}`);
  const end = lines.findIndex((line, i) => i > at && indent(line) <= indent(lines[at]));
  return lines.slice(at + 1, end < 0 ? undefined : end);
}

const STEPS = under(/^    steps:$/);
const stepNames = STEPS.filter((line) => /^      - /.test(line)).map((line) => line.replace(/^      - (name|uses): /, ""));
/** A named step's `run: |` script. */
const script = (name: string) => under(/^\s+run: \|$/, [`      - name: ${name}`, ...under(new RegExp(`^      - name: ${name}$`), STEPS)]).join("\n");

const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function run(name: string, env: Record<string, string>, prepare?: (dir: string) => void): number | null {
  const dir = mkdtempSync(join(tmpdir(), "review-job-"));
  dirs.push(dir);
  prepare?.(dir);
  return spawnSync("bash", ["-e", "-c", script(name)], { cwd: dir, env: { PATH: process.env.PATH ?? "", ...env } }).status;
}

test("the only event is pull_request_target, for pull requests into main and the release branches", () => {
  // No `edited`, no `pull_request`: the file is read from main, and for another base no run starts at all.
  assert.deepEqual(under(/^on:$/), [
    "  pull_request_target:",
    "    types: [opened, synchronize, ready_for_review, reopened]",
    '    branches: [main, "release/*"]',
  ]);
});

test("the job uses the environment, and skips only drafts and forks", () => {
  const job = under(/^  review:$/);
  assert.ok(job.includes("    environment: review"));
  assert.deepEqual(
    job.filter((line) => /^    if: /.test(line)),
    ["    if: ${{ !github.event.pull_request.draft && github.event.pull_request.head.repo.full_name == github.repository }}"],
  );
});

test("the token goes to the Review step and to no other", () => {
  const token = "CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}";
  assert.equal(LINES.filter((line) => line.includes(token)).length, 1);
  assert.ok(under(/^      - name: Review$/, STEPS).some((line) => line.trim() === token));
});

test("the base is checked before it is checked out, and .pr before the pull request is", () => {
  assert.deepEqual(
    stepNames.map((name) => (name.startsWith("actions/checkout@") ? "checkout" : name)),
    ["No token, no review", "The base is main or a release branch", "checkout", "The base branch has the instructions", "The base branch leaves .pr alone", "checkout", "The pull request, as files", "Review", "Report"],
  );
});

test("main and a release version pass as a base; any other name fails the job", () => {
  for (const base of ["main", "release/0.4.17", "release/0.5", "release/1.0.0"]) assert.equal(run("The base is main or a release branch", { BASE_REF: base }), 0, base);
  for (const base of ["claude/12-a-fix", "release/a/b", "release/next", "release/0.4.17/x", "main2", "release/", ""]) assert.equal(run("The base is main or a release branch", { BASE_REF: base }), 1, base);
});

test("a base with something named .pr stops the job", () => {
  const step = "The base branch leaves .pr alone";
  assert.equal(run(step, {}), 0);
  assert.equal(run(step, {}, (dir) => writeFileSync(join(dir, ".pr"), "")), 1);
  assert.equal(run(step, {}, (dir) => mkdirSync(join(dir, ".pr"))), 1);
  assert.equal(run(step, {}, (dir) => symlinkSync("/nowhere", join(dir, ".pr"))), 1);
});

test("Claude Code is installed from outside the checkout, and can only read", () => {
  const review = script("Review");
  assert.match(review, /\(cd "\$RUNNER_TEMP" && npm install --global /);
  assert.match(review, /--tools "Read,Grep,Glob"/);
  assert.match(review, /--setting-sources "" --strict-mcp-config/);
  assert.match(review, /"deny":\["Read\(\/\/proc\/\*\*\)"\]/);
});
