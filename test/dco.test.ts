// SPDX-License-Identifier: AGPL-3.0-or-later
// The sign-off check (.github/workflows/dco.yml): its step's own script, run on throwaway repos. Every commit is
// signed off by its author, except the machine account's, which carry the maintainer's sign-off and co-author line.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const indent = (line: string) => line.length - line.trimStart().length;

/** The "Check sign-offs" step: its literal env values and its script, as the workflow file has them. */
function checkStep(workflow: string): { env: Record<string, string>; script: string } {
  const lines = workflow.split("\n");
  const step = lines.findIndex((l) => /^\s*- name: Check sign-offs\s*$/.test(l));
  assert.ok(step >= 0, "dco.yml has the Check sign-offs step");
  const env: Record<string, string> = {};
  let i = step + 1;
  for (; i < lines.length && !/^\s*run: \|\s*$/.test(lines[i]); i++) {
    const m = /^\s+([A-Z_]+): (.+)$/.exec(lines[i]);
    if (m && !m[2].startsWith("${{")) env[m[1]] = m[2].trim();
  }
  assert.ok(i < lines.length, "the step has a `run: |` block");
  const body: string[] = [];
  for (const line of lines.slice(i + 1)) {
    if (line.trim() && indent(line) <= indent(lines[i])) break;
    body.push(line);
  }
  return { env, script: body.join("\n") };
}

const { env: STEP_ENV, script: SCRIPT } = checkStep(readFileSync(join(ROOT, ".github", "workflows", "dco.yml"), "utf8"));
const MACHINE = `hewn-bot <${STEP_ENV.MACHINE_EMAIL}>`;
const { MAINTAINER } = STEP_ENV;
const AGENT_COAUTHOR = "Claude <noreply@anthropic.com>";
const OUTSIDER = "Ada Lovelace <ada@example.com>";

/** A repo with one base commit; `commit` adds one as the given author, `check` runs the step on base..HEAD as GitHub
 * runs a `run:` step (`bash -e`). */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "hewn-dco-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  // A clean env: none of the caller's git settings, and no GIT_DIR or GIT_WORK_TREE that would send the commits elsewhere.
  const gitEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync("git", args, { cwd: dir, env: { ...gitEnv, ...extra }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (author: string, message: string) => {
    const [, name, email] = /^(.*) <(.*)>$/.exec(author)!;
    const who = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
    git(["commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", message], who);
  };
  git(["init", "-q", "-b", "main"]);
  commit(OUTSIDER, "Base");
  const base = git(["rev-parse", "HEAD"]);
  return {
    commit,
    check(settings: Record<string, string> = {}) {
      const r = spawnSync("bash", ["-e", "-c", SCRIPT], {
        cwd: dir,
        env: { ...gitEnv, ...STEP_ENV, ...settings, BASE: base, HEAD: git(["rev-parse", "HEAD"]) },
        encoding: "utf8",
      });
      return { ok: r.status === 0, out: r.stdout + r.stderr };
    },
  };
}

test("the step's settings are read from the workflow", () => {
  assert.match(STEP_ENV.MACHINE_EMAIL, /^\d+\+hewn-bot@users\.noreply\.github\.com$/);
  assert.match(MAINTAINER, /^[^<>]+ <[^<>@]+@[^<>]+>$/);
  assert.match(SCRIPT, /Signed-off-by/);
});

test("the machine account's commit with the maintainer's sign-off and co-author line passes", () => {
  const r = repo();
  r.commit(MACHINE, `Fix the thing\n\nCo-authored-by: ${MAINTAINER}\nCo-authored-by: ${AGENT_COAUTHOR}\nSigned-off-by: ${MAINTAINER}`);
  const { ok, out } = r.check();
  assert.ok(ok, out);
  assert.match(out, /All commits are signed off/);
});

test("the machine account's commit fails without the maintainer's sign-off, or signed off by itself", () => {
  for (const trailers of [`Co-authored-by: ${MAINTAINER}`, `Co-authored-by: ${MAINTAINER}\nSigned-off-by: ${MACHINE}`]) {
    const r = repo();
    r.commit(MACHINE, `Fix the thing\n\n${trailers}`);
    const { ok, out } = r.check();
    assert.ok(!ok, out);
    assert.ok(out.includes(`no 'Signed-off-by: ${MAINTAINER}'`), out);
  }
});

test("the machine account's commit fails without the maintainer as co-author", () => {
  const r = repo();
  r.commit(MACHINE, `Fix the thing\n\nCo-authored-by: ${AGENT_COAUTHOR}\nSigned-off-by: ${MAINTAINER}`);
  const { ok, out } = r.check();
  assert.ok(!ok, out);
  assert.ok(out.includes(`has no 'Co-authored-by: ${MAINTAINER}'`), out);
});

test("anyone else's commit passes with their own sign-off and fails without it, or with the maintainer's", () => {
  {
    const r = repo();
    r.commit(OUTSIDER, `Fix the thing\n\nSigned-off-by: ${OUTSIDER}`);
    const { ok, out } = r.check();
    assert.ok(ok, out);
  }
  for (const message of ["Fix the thing", `Fix the thing\n\nCo-authored-by: ${MAINTAINER}\nSigned-off-by: ${MAINTAINER}`]) {
    const r = repo();
    r.commit(OUTSIDER, message);
    const { ok, out } = r.check();
    assert.ok(!ok, out);
    assert.ok(out.includes(`no 'Signed-off-by: ${OUTSIDER}'`), out);
  }
});

test("one unsigned commit among signed ones fails the pull request", () => {
  const r = repo();
  r.commit(OUTSIDER, `First\n\nSigned-off-by: ${OUTSIDER}`);
  r.commit(MACHINE, "Second");
  r.commit(OUTSIDER, `Third\n\nSigned-off-by: ${OUTSIDER}`);
  const { ok, out } = r.check();
  assert.ok(!ok, out);
  assert.match(out, /Second: the machine account's commit has no/);
  assert.doesNotMatch(out, /(First|Third): /);
  assert.match(out, /carry the maintainer's lines instead/, "the machine account's hint");
  assert.doesNotMatch(out, /rebase --signoff/, "not the hint for a commit of one's own");
});

test("an outside contributor's unsigned commit gets the rebase hint, not the machine account's", () => {
  const r = repo();
  r.commit(OUTSIDER, "Fix the thing");
  const { ok, out } = r.check();
  assert.ok(!ok, out);
  assert.match(out, /git rebase --signoff/);
  assert.doesNotMatch(out, /maintainer's lines/);
});

test("the step fails closed when a setting is empty", () => {
  for (const blank of ["MACHINE_EMAIL", "MAINTAINER"]) {
    const r = repo();
    r.commit(MACHINE, "Fix the thing");
    const { ok, out } = r.check({ [blank]: "" });
    assert.ok(!ok, `${blank} empty: ${out}`);
    assert.match(out, new RegExp(blank));
  }
});
