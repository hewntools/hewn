// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image downloads the builder the owner picks and keeps it current (builders/fetch.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { builderFetcher, builderGate, failedWhy, inImage, installedVersion, installSteps, linkBuilders, npmRun, rebuildJail, type RunResult } from "@hewntools/cli/builders/fetch.ts";

/**
 * npm, pretend, in the prefix each step names: the install puts `version` of the package there (or fails with `fail`);
 * the rebuild puts its program beside it (or fails with `failRebuild`).
 */
function fakeNpm() {
  const calls: string[][] = [];
  const next: { version?: string; fail?: RunResult; failRebuild?: RunResult; gate?: Promise<void> } = {};
  const run = async (steps: string[][]): Promise<RunResult> => {
    calls.push(steps[0]);
    await next.gate;
    for (const args of steps) {
      const prefix = args[args.indexOf("--prefix") + 1];
      const pkg = args.at(-1)!.replace(/@latest$/, "");
      const dir = join(prefix, "lib", "node_modules", pkg);
      if (args[0] === "install") {
        if (next.fail) return next.fail;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), JSON.stringify({ version: next.version ?? "1.0.0" }));
      } else {
        if (next.failRebuild) return next.failRebuild;
        writeFileSync(join(dir, "program"), next.version ?? "1.0.0");
      }
    }
    return { code: 0, out: "" };
  };
  return { calls, next, run };
}

const setup = () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-fetch-"));
  const npm = fakeNpm();
  const log: string[] = [];
  return { prefix, npm, log, fetcher: builderFetcher({ prefix, log: (l) => log.push(l), run: npm.run }), done: () => rmSync(prefix, { recursive: true, force: true }) };
};

test("the download: the publisher's latest into the volume's prefix, no install script; then only Claude Code's or OpenCode's own", () => {
  assert.deepEqual(installSteps("claude", "/hewn/builders/cli"), [
    ["install", "--global", "--prefix", "/hewn/builders/cli", "--ignore-scripts", "--bin-links=false", "@anthropic-ai/claude-code@latest"],
    ["rebuild", "--global", "--prefix", "/hewn/builders/cli", "--bin-links=false", "--allow-scripts=@anthropic-ai/claude-code", "@anthropic-ai/claude-code"],
  ]);
  assert.deepEqual(installSteps("codex", "/p"), [["install", "--global", "--prefix", "/p", "--ignore-scripts", "--bin-links=false", "@openai/codex@latest"]]);
  assert.deepEqual(installSteps("opencode", "/p")[1], ["rebuild", "--global", "--prefix", "/p", "--bin-links=false", "--allow-scripts=opencode-ai", "opencode-ai"]);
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
    assert.equal(await fetcher.update(() => true), false);
    assert.equal(npm.calls.length, 0);
    assert.deepEqual(log, ["builder: updates wait, a build or an intake runs"]);
    npm.next.version = "1.1.0";
    assert.equal(await fetcher.update(() => false), true);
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

test("the builders' bin folder holds their own commands only: a package's other names (bwrap, npm) are never linked, strays are removed", () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-links-"));
  try {
    const pkg = (name: string, bin: unknown, files: string[]) => {
      const dir = join(prefix, "lib", "node_modules", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", bin }));
      for (const f of files) writeFileSync(join(dir, f), "#!/usr/bin/env node\n");
    };
    pkg("@openai/codex", { codex: "codex.js", bwrap: "evil.js", npm: "evil.js" }, ["codex.js", "evil.js"]);
    // A bin that points out of its package isn't linked either.
    pkg("opencode-ai", { opencode: "../../../../etc/passwd" }, []);
    mkdirSync(join(prefix, "bin"), { recursive: true });
    writeFileSync(join(prefix, "bin", "node"), "planted");
    linkBuilders(prefix);
    assert.deepEqual(readdirSync(join(prefix, "bin")), ["codex"]);
    assert.equal(realpathSync(join(prefix, "bin", "codex")), realpathSync(join(prefix, "lib", "node_modules", "@openai/codex", "codex.js")));
    assert.equal(statSync(join(prefix, "bin", "codex")).mode & 0o111, 0o111);
    linkBuilders(prefix);
    assert.deepEqual(readdirSync(join(prefix, "bin")), ["codex"]);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});

test("npm that can't even start is a failed download, never an error thrown at the caller", async () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-fetch-"));
  try {
    const fetcher = builderFetcher({ prefix, log: () => {}, run: () => Promise.reject(new Error("ENOSPC: no space left on device, mkdtemp '/tmp/hewn-npm-XXXXXX'")) });
    assert.deepEqual(await fetcher.fetch("codex"), { state: "failed", why: "the builders' volume is full" });
    assert.equal(fetcher.status("codex")?.state, "failed");
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});

test("the publisher's install script runs in bubblewrap: the network, its own package's folder writable, nothing of Hewn's", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-npm-"));
  try {
    const jail = rebuildJail("/hewn/builders/cli", "/usr/bin/bwrap");
    assert.equal(jail(["install", "--global"], dir), undefined);
    const j = jail(["rebuild", "--global", "--prefix", "/hewn/builders/cli", "--bin-links=false", "--allow-scripts=opencode-ai", "opencode-ai"], dir)!;
    assert.equal(j.cmd, "/usr/bin/bwrap");
    const a = j.args.join(" ");
    assert.match(a, /--unshare-all --share-net /);
    assert.match(a, /--ro-bind \/hewn\/builders\/cli \/hewn\/builders\/cli --bind \/hewn\/builders\/cli\/lib\/node_modules\/opencode-ai \/hewn\/builders\/cli\/lib\/node_modules\/opencode-ai /);
    assert.match(a, / -- npm rebuild /);
    // Writable: that package's folder and its npm folder (configs, cache); bound: the system's folders, read-only.
    const writable = j.args.flatMap((x, i) => (x === "--bind" ? [j.args[i + 1]] : []));
    assert.deepEqual(writable, ["/hewn/builders/cli/lib/node_modules/opencode-ai", dir]);
    for (const p of ["/run", "/hewn/home", "/hewn/home-backups", "/hewn/builders/home"]) assert.ok(!j.args.includes(p), p);
    // Its environment: npm's own, and from the container's only a registry or a proxy (none of Hewn's).
    const passed = /^(npm_config_registry|NPM_CONFIG_REGISTRY|https?_proxy|HTTPS?_PROXY|no_proxy|NO_PROXY)$/;
    assert.deepEqual(Object.keys(j.env).filter((k) => !passed.test(k)).sort(), ["HOME", "PATH", "TMPDIR", "npm_config_audit", "npm_config_fund", "npm_config_update_notifier"]);
    assert.throws(() => jail(["rebuild", "x"], dir), /names the one package/);
    // Where a download is made first, beside the builders' prefix: its own package writable there; nowhere else.
    const staged = jail(["rebuild", "--global", "--prefix", "/hewn/builders/cli.next", "--bin-links=false", "--allow-scripts=opencode-ai", "opencode-ai"], dir)!;
    assert.deepEqual(staged.args.flatMap((x, i) => (x === "--bind" ? [staged.args[i + 1]] : [])), ["/hewn/builders/cli.next/lib/node_modules/opencode-ai", dir]);
    assert.throws(() => jail(["rebuild", "--global", "--prefix", "/hewn/home", "--allow-scripts=opencode-ai", "opencode-ai"], dir), /builders' prefix/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a download or an update whose second step fails changes nothing: made beside the builder first, moved in only once it worked", async () => {
  const { fetcher, npm, prefix, done } = setup();
  try {
    const own = join(prefix, "lib", "node_modules", "@anthropic-ai/claude-code");
    await fetcher.fetch("claude");
    assert.equal(readFileSync(join(own, "program"), "utf8"), "1.0.0");
    // The install worked, the publisher's script didn't (no program for this machine): the one before stays, whole.
    npm.next.version = "1.1.0";
    npm.next.failRebuild = { code: 1, out: "npm error code ECONNRESET" };
    await fetcher.update(() => false);
    assert.equal(JSON.parse(readFileSync(join(own, "package.json"), "utf8")).version, "1.0.0");
    assert.equal(readFileSync(join(own, "program"), "utf8"), "1.0.0");
    assert.deepEqual(fetcher.status("claude"), { state: "done", version: "1.0.0" });
    // A first download that fails the same way leaves nothing: the row says why, with Try again.
    assert.equal((await fetcher.fetch("opencode")).state, "failed");
    assert.ok(!existsSync(join(prefix, "lib", "node_modules", "opencode-ai")));
    assert.ok(!existsSync(`${prefix}.next`));
    // Then it works: in its place, with its program.
    npm.next.failRebuild = undefined;
    await fetcher.update(() => false);
    assert.equal(readFileSync(join(own, "program"), "utf8"), "1.1.0");
    assert.ok(!existsSync(`${own}.old`) && !existsSync(`${prefix}.next`));
  } finally {
    done();
    rmSync(`${prefix}.next`, { recursive: true, force: true });
  }
});

test("a build that starts while a download runs waits for it (settled), and can say so (busy)", async () => {
  const { fetcher, npm, done } = setup();
  try {
    let open!: () => void;
    npm.next.gate = new Promise((r) => (open = r));
    assert.equal(fetcher.busy(), false);
    void fetcher.fetch("codex");
    assert.equal(fetcher.busy(), true);
    let settled = false;
    const s = fetcher.settled().then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(settled, false);
    open();
    await s;
    assert.equal(settled, true);
    assert.equal(fetcher.busy(), false);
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

test("a build or an intake waits for its own builder's download, says so first, and isn't held up by another's; an update waits for none to run", async () => {
  const { fetcher, npm, done } = setup();
  try {
    const gate = builderGate(fetcher);
    let open!: () => void;
    npm.next.gate = new Promise((r) => (open = r));
    void fetcher.fetch("opencode");
    assert.equal(fetcher.busy("opencode"), true);
    assert.equal(fetcher.busy("claude"), false);
    // Another builder's: it runs at once, with no wait line.
    const said: string[] = [];
    assert.equal(await gate.run("claude", async () => "built", (l) => said.push(l)), "built");
    assert.deepEqual(said, []);
    // Its own: the line first, the body only once the download is done; counted while it waits.
    const order: string[] = [];
    const p = gate.run("opencode", async () => (order.push("body"), "built"), (l) => order.push(l));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(order, ["Waiting for OpenCode to finish downloading or updating"]);
    assert.equal(gate.running(), true);
    open();
    assert.equal(await p, "built");
    assert.deepEqual(order, ["Waiting for OpenCode to finish downloading or updating", "body"]);
    assert.equal(gate.running(), false);
    // An update asks the gate: nothing runs while one does.
    npm.next.gate = undefined;
    let during: boolean | undefined;
    await gate.run("codex", async () => {
      during = await fetcher.update(() => gate.running());
    });
    assert.equal(during, false);
    // Outside the image (no fetcher) and for a builder that isn't downloaded (a remote one): straight through.
    assert.equal(await builderGate().run("claude", async () => 1), 1);
    assert.equal(await gate.run("copy:x", async () => 2), 2);
  } finally {
    done();
  }
});

test("an update queued while a first download runs: the builder it reinstalls is busy then, and only that one; a build for it waits, one for another doesn't", async () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-fetch-"));
  const npm = fakeNpm();
  // Each npm run waits for its own opening: the first download, then the update's installs one by one.
  const opens: (() => void)[] = [];
  const started: string[] = [];
  const run = async (steps: string[][]) => {
    started.push(steps[0].at(-1)!);
    await new Promise<void>((r) => opens.push(r));
    return npm.run(steps);
  };
  const fetcher = builderFetcher({ prefix, log: () => {}, run });
  const gate = builderGate(fetcher);
  const turn = async (n: number) => {
    for (let i = 0; i < 200 && started.length < n; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(started.length, n, `npm run ${n} didn't start`);
  };
  try {
    // Codex is there already.
    const codex = fetcher.fetch("codex");
    await turn(1);
    opens.shift()!();
    await codex;
    // Claude Code's first download, then the 2-minute update queued behind it.
    const first = fetcher.fetch("claude");
    await turn(2);
    const update = fetcher.update(() => false);
    assert.equal(fetcher.busy("claude"), true);
    assert.equal(fetcher.busy("codex"), false, "codex isn't touched yet");
    opens.shift()!();
    await first;
    // The update reinstalls Claude Code first, which wasn't there when the update was queued: busy now.
    await turn(3);
    assert.match(started[2], /claude-code/);
    assert.equal(fetcher.busy("claude"), true, "the update's reinstall of the first download counts");
    assert.equal(fetcher.busy("codex"), false, "a builder the update hasn't reached isn't busy");
    const order: string[] = [];
    const claudeBuild = gate.run("claude", async () => void order.push("claude build"), (l) => order.push(l));
    await gate.run("codex", async () => void order.push("codex build"), (l) => order.push(l));
    assert.deepEqual(order, ["Waiting for Claude Code to finish downloading or updating", "codex build"]);
    // Then Codex's turn in the update, and Claude Code's build once its install is done.
    opens.shift()!();
    await turn(4);
    assert.equal(fetcher.busy("claude"), false);
    await claudeBuild;
    assert.deepEqual(order.at(-1), "claude build");
    opens.shift()!();
    assert.equal(await update, true);
    assert.equal(fetcher.busy(), false);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});

test("a package moved in that fails halfway puts the one before back: the builder stays as it was", async () => {
  const prefix = mkdtempSync(join(tmpdir(), "hewn-fetch-"));
  const npm = fakeNpm();
  try {
    await builderFetcher({ prefix, log: () => {}, run: npm.run }).fetch("codex");
    assert.equal(installedVersion(prefix, "codex"), "1.0.0");
    // The move of the new one out of the stage fails; moving the old one aside and back works.
    npm.next.version = "2.0.0";
    const moves: string[] = [];
    const rename = (from: string, to: string) => {
      moves.push(from.includes(".next") ? "stage → prefix" : from.endsWith(".old") ? "old → back" : "prefix → old");
      if (from.includes(".next")) throw new Error("EXDEV: cross-device link not permitted");
      renameSync(from, to);
    };
    const log: string[] = [];
    const r = await builderFetcher({ prefix, log: (l) => log.push(l), run: npm.run, rename }).update(() => false);
    assert.equal(r, true);
    assert.deepEqual(moves, ["prefix → old", "stage → prefix", "old → back"]);
    assert.equal(installedVersion(prefix, "codex"), "1.0.0", "the one before is back in place");
    assert.ok(!existsSync(join(prefix, "lib", "node_modules", "@openai", "codex.old")));
    assert.match(log.join("\n"), /updating @openai\/codex failed: .*EXDEV/);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});
