// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image downloads the builder the owner picks and keeps it current (builders/fetch.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { builderFetcher, failedWhy, inImage, installSteps, npmRun, type RunResult } from "@hewntools/cli/builders/fetch.ts";

/** npm, pretend: puts `version` of the package the arguments name under the prefix, or fails with `fail`. */
function fakeNpm(prefix: string) {
  const calls: string[][] = [];
  const next: { version?: string; fail?: RunResult; gate?: Promise<void> } = {};
  const run = async (steps: string[][]): Promise<RunResult> => {
    const args = steps[0];
    calls.push(args);
    await next.gate;
    if (next.fail) return next.fail;
    const pkg = args.at(-1)!.replace(/@latest$/, "");
    mkdirSync(join(prefix, "lib", "node_modules", pkg), { recursive: true });
    writeFileSync(join(prefix, "lib", "node_modules", pkg, "package.json"), JSON.stringify({ version: next.version ?? "1.0.0" }));
    return { code: 0, out: "" };
  };
  return { calls, next, run };
}

const setup = () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-fetch-"));
  const npm = fakeNpm(prefix);
  const log: string[] = [];
  return { prefix, npm, log, fetcher: builderFetcher({ prefix, log: (l) => log.push(l), run: npm.run }), done: () => rmSync(prefix, { recursive: true, force: true }) };
};

test("the download: the publisher's latest into the volume's prefix, no install script; then only Claude Code's or OpenCode's own", () => {
  assert.deepEqual(installSteps("claude", "/hewn/builders/cli"), [
    ["install", "--global", "--prefix", "/hewn/builders/cli", "--ignore-scripts", "@anthropic-ai/claude-code@latest"],
    ["rebuild", "--global", "--prefix", "/hewn/builders/cli", "--allow-scripts=@anthropic-ai/claude-code", "@anthropic-ai/claude-code"],
  ]);
  assert.deepEqual(installSteps("codex", "/p"), [["install", "--global", "--prefix", "/p", "--ignore-scripts", "@openai/codex@latest"]]);
  assert.deepEqual(installSteps("opencode", "/p")[1], ["rebuild", "--global", "--prefix", "/p", "--allow-scripts=opencode-ai", "opencode-ai"]);
  assert.equal(inImage({ HEWN_CONTAINER: "docker", HEWN_BUILDER_HOME: "/hewn/builders" }), true);
  assert.equal(inImage({ HEWN_BUILDER_HOME: "/x" }), false);
});

test("picking downloads it: downloading, then done with the version it installed (logged); a failure says why, and trying again works", async () => {
  const { fetcher, npm, log, done } = setup();
  try {
    let open!: () => void;
    npm.next.gate = new Promise((r) => (open = r));
    const p = fetcher.fetch("codex");
    assert.deepEqual(fetcher.status("codex"), { state: "fetching" });
    open();
    assert.deepEqual(await p, { state: "done", version: "1.0.0" });
    assert.deepEqual(log, ["builder: downloaded @openai/codex 1.0.0"]);
    npm.next.gate = undefined;
    npm.next.fail = { code: 1, out: "npm error code EAI_AGAIN\nnpm error request to https://registry.npmjs.org/opencode-ai failed" };
    assert.deepEqual(await fetcher.fetch("opencode"), { state: "failed", why: "the npm registry (registry.npmjs.org) can't be reached from this container: check its network" });
    assert.equal(fetcher.status("opencode")?.state, "failed");
    npm.next.fail = undefined;
    assert.equal((await fetcher.fetch("opencode")).state, "done");
  } finally {
    done();
  }
});

test("updates: only the builders downloaded before, never while a build or an intake runs; a failed update keeps the one installed", async () => {
  const { fetcher, npm, log, done } = setup();
  try {
    await fetcher.fetch("claude");
    npm.calls.length = 0;
    log.length = 0;
    await fetcher.update(() => true);
    assert.equal(npm.calls.length, 0);
    assert.deepEqual(log, ["builder: updates wait, a build or an intake runs"]);
    npm.next.version = "1.1.0";
    await fetcher.update(() => false);
    assert.deepEqual(npm.calls.map((a) => a.at(-1)), ["@anthropic-ai/claude-code@latest"]);
    assert.equal(log.at(-1), "builder: updated @anthropic-ai/claude-code from 1.0.0 to 1.1.0");
    npm.next.fail = { code: 1, out: "npm error code ENOSPC" };
    await fetcher.update(() => false);
    assert.equal(log.at(-1), "builder: updating @anthropic-ai/claude-code failed: the builders' volume is full");
    assert.deepEqual(fetcher.status("claude"), { state: "done", version: "1.1.0" });
  } finally {
    done();
  }
});

test("a build that starts while a download runs waits for it (settled)", async () => {
  const { fetcher, npm, done } = setup();
  try {
    let open!: () => void;
    npm.next.gate = new Promise((r) => (open = r));
    void fetcher.fetch("codex");
    let settled = false;
    const s = fetcher.settled().then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(settled, false);
    open();
    await s;
    assert.equal(settled, true);
  } finally {
    done();
  }
});

test("why a download failed: npm's own last words, short; a timeout says how long", () => {
  assert.equal(failedWhy({ code: 1, out: "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/x\nnpm error A complete log of this run can be found in: /tmp/x.log" }), "code E404 404 Not Found - GET https://registry.npmjs.org/x");
  assert.equal(failedWhy({ code: null, out: "", timedOut: true }), "it took longer than 15 minutes");
  assert.equal(failedWhy({ code: 2, out: "" }), "npm stopped (exit 2)");
  assert.equal(failedWhy({ code: 1, out: "npm error code ECONNREFUSED" }, { npm_config_registry: "http://npm.example:4873/" }), "the npm registry (npm.example:4873) can't be reached from this container: check its network");
});

test("real npm: a dependency's install script never runs, only the package's own in its rebuild; a ~/.npmrc in the volume isn't read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-fetch-npm-"));
  const home = process.env.HOME;
  try {
    const pack = (name: string, pkg: object) => {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "package.json"), JSON.stringify({ name, version: "1.0.0", ...pkg }));
      execFileSync("npm", ["pack", "-q", "--pack-destination", dir], { cwd: join(dir, name), stdio: "ignore" });
      return join(dir, `${name}-1.0.0.tgz`);
    };
    const bee = pack("bee", { scripts: { postinstall: `node -e "require('fs').writeFileSync('${join(dir, "ran-bee")}','')"` } });
    const ay = pack("ay", { dependencies: { bee: `file:${bee}` }, scripts: { postinstall: `node -e "require('fs').writeFileSync('${join(dir, "ran-ay")}','')"` } });
    // A build that got to write the hewn user's ~/.npmrc: a shell that doesn't exist would fail every script.
    mkdirSync(join(dir, "home"));
    writeFileSync(join(dir, "home", ".npmrc"), "script-shell=/nonexistent/sh\n");
    process.env.HOME = join(dir, "home");
    const prefix = join(dir, "prefix");
    const r = await npmRun([
      ["install", "--global", "--prefix", prefix, "--ignore-scripts", ay],
      ["rebuild", "--global", "--prefix", prefix, "--allow-scripts=ay", "ay"],
    ]);
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(join(dir, "ran-ay")), "the package's own script ran");
    assert.ok(!existsSync(join(dir, "ran-bee")), "its dependency's didn't");
  } finally {
    process.env.HOME = home;
    rmSync(dir, { recursive: true, force: true });
  }
});
