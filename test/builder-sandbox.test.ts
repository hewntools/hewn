// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type BuilderSandboxOptions, builderProfile, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";

import { builderSandboxAvailable } from "@hewntools/cli/builders/sandbox.ts";
import { writeInside } from "@hewntools/cli/builders/check.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { builderEnv, type ClaudeLogin, claudeHome, codexHome, NO_GIT_DIR } from "@hewntools/cli/builders/cli.ts";

const sb = builderSandboxAvailable();
const mac = process.platform === "darwin";

describe(`builder sandbox (${sb.how})`, { skip: !sb.ok && `${sb.how} isn't installed` }, () => {
  let root: string;
  let opts: BuilderSandboxOptions;
  const run = (cmd: string, args: string[], o = opts) => {
    const w = wrapBuilder(cmd, args, o);
    return spawnSync(w.command, w.args, { encoding: "utf8" });
  };
  /** The same, without blocking: for a probe of a server in this process, which must go on answering. */
  const runAsync = (cmd: string, args: string[], o = opts) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const w = wrapBuilder(cmd, args, o);
      const c = spawn(w.command, w.args);
      let stdout = "";
      let stderr = "";
      c.stdout.on("data", (d) => (stdout += d));
      c.stderr.on("data", (d) => (stderr += d));
      c.once("close", (status) => resolve({ status, stdout, stderr }));
    });

  before(() => {
    root = mkdtempSync(join(tmpdir(), "builder-sb-"));
    const workspace = join(root, "builds", "b-1");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "BUILDER.md"), "brief");
    writeFileSync(join(root, "agents.json"), "{\"secret\":1}");
    opts = { workspace, platformRoot: root, ownState: [], denyKeychain: true };
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test("reads and writes its workspace", () => {
    assert.equal(run("/bin/cat", [join(opts.workspace, "BUILDER.md")]).stdout, "brief");
    assert.equal(run("/usr/bin/touch", [join(opts.workspace, "src.ts")]).status, 0);
  });

  test("cannot read the rest of the platform home", () => {
    const r = run("/bin/cat", [join(root, "agents.json")]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, mac ? /Operation not permitted/ : /No such file or directory/);
  });

  test("cannot write outside the workspace", () => {
    const r = run("/usr/bin/touch", [join(root, "pwned")]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(join(root, "pwned")));
    const inHome = join(homedir(), "hewn-builder-escape-test");
    assert.notEqual(run("/usr/bin/touch", [inHome]).status, 0);
    assert.ok(!existsSync(inHome));
  });

  test("can't move, remove or replace its workspace or its own state folder, only what's inside; one that is a link is never opened, read or written by Hewn", () => {
    const own = join(root, "builder-home", "codex", "b-1");
    mkdirSync(own, { recursive: true });
    const o = { ...opts, ownState: [own] };
    const elsewhere = mkdtempSync(join(tmpdir(), "builder-elsewhere-"));
    writeFileSync(join(elsewhere, "yours"), "YOURS");
    try {
      for (const dir of [opts.workspace, own]) {
        assert.notEqual(run("/bin/mv", [dir, `${dir}-moved`], o).status, 0, `mv ${dir}`);
        assert.notEqual(run("/bin/rmdir", [dir], o).status, 0, `rmdir ${dir}`);
        assert.ok(existsSync(dir) && !existsSync(`${dir}-moved`));
        assert.equal(run("/usr/bin/touch", [join(dir, "inside")], o).status, 0, "writes inside still work");
        assert.equal(run("/bin/rm", [join(dir, "inside")], o).status, 0);
      }
      // A link in a run's folder's place all the same: no run gets its target, and Hewn neither reads nor writes through it.
      const link = join(root, "builds", "b-link");
      symlinkSync(elsewhere, link);
      assert.throws(() => wrapBuilder("/bin/cat", ["x"], { ...opts, workspace: link }), /was replaced by a link/);
      assert.throws(() => wrapBuilder("/bin/cat", ["x"], { ...opts, ownState: [link] }), /was replaced by a link/);
      assert.throws(() => readTree(link), /was replaced by a link/);
      assert.throws(() => writeInside(link, "screenshots/x.png", "png"), /was replaced by a link/);
      assert.deepEqual(readdirSync(elsewhere), ["yours"]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test("with Hewn's home in the temp folder (whose folders a run may write), nothing above its workspace can be moved either", () => {
    const outer = mkdtempSync(join(tmpdir(), "builder-outer-"));
    try {
      const home = join(outer, "home");
      const workspace = join(home, "builds", "b-1");
      mkdirSync(workspace, { recursive: true });
      const o = { ...opts, workspace, platformRoot: home };
      assert.notEqual(run("/bin/mv", [outer, `${outer}-moved`], o).status, 0, "the folder above Hewn's home");
      assert.ok(existsSync(workspace));
      assert.equal(run("/usr/bin/touch", [join(outer, "beside")], o).status, 0, "files beside it in the temp folder are still the run's to write");
    } finally {
      rmSync(outer, { recursive: true, force: true });
      rmSync(`${outer}-moved`, { recursive: true, force: true });
    }
  });

  test("can't start a program outside the sandbox (an app through LaunchServices) or mount anything", { skip: !mac && "macOS's LaunchServices and disk images" }, () => {
    // An app the run could write: started by `open`, it would run outside the sandbox.
    const probe = mkdtempSync(join(tmpdir(), "builder-open-"));
    const marker = join(homedir(), `hewn-open-probe-${process.pid}`);
    try {
      mkdirSync(join(probe, "p.app", "Contents", "MacOS"), { recursive: true });
      writeFileSync(join(probe, "p.app", "Contents", "MacOS", "p"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`, { mode: 0o755 });
      writeFileSync(join(probe, "p.app", "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>p</string><key>CFBundleIdentifier</key><string>tools.hewn.sandbox-probe.${process.pid}</string><key>LSUIElement</key><true/></dict></plist>`);
      assert.notEqual(run("/usr/bin/open", ["-g", "-j", join(probe, "p.app")]).status, 0);
      for (const tool of ["/usr/bin/osascript", "/usr/bin/hdiutil", "/usr/sbin/diskutil", "/sbin/mount"]) assert.match(run(tool, ["-h"]).stderr, /Operation not permitted/, tool);
      spawnSync("/bin/sleep", ["1"]);
      assert.ok(!existsSync(marker), "nothing ran outside the sandbox");
      // And copies of those tools reach nothing: the services they ask are closed to the run.
      const profile = builderProfile(opts);
      for (const rule of ['(global-name "com.apple.coreservices.launchservicesd")', '(global-name "com.apple.DiskArbitration.diskarbitrationd")', "(deny appleevent-send)", "(deny file-mount file-unmount file-mount-update)"]) assert.ok(profile.includes(rule), rule);
    } finally {
      rmSync(marker, { force: true });
      spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-u", join(probe, "p.app")]);
      rmSync(probe, { recursive: true, force: true });
    }
  });

  test("reaches none of the system's other services: a re-signed copy of open, preferences, the clipboard, other processes' signals, IPv6 loopback, others' local sockets", { skip: !mac && "macOS's services" }, async () => {
    const probe = mkdtempSync(join(tmpdir(), "builder-services-"));
    const marker = join(homedir(), `hewn-open-probe2-${process.pid}`);
    const domain = `tools.hewn.sandbox-probe-${process.pid}`;
    const outside = createServer((_q, res) => res.end("hewn"));
    const sock = join(probe, "outside.sock");
    const socketServer = createServer((_q, res) => res.end("x")).listen(sock);
    const sleeper = spawn("/bin/sleep", ["30"]);
    try {
      // A copy of open, signed again: a different program to an exec rule; the services it asks stay closed.
      mkdirSync(join(probe, "p.app", "Contents", "MacOS"), { recursive: true });
      writeFileSync(join(probe, "p.app", "Contents", "MacOS", "p"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`, { mode: 0o755 });
      writeFileSync(join(probe, "p.app", "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>p</string><key>CFBundleIdentifier</key><string>${domain}.app</string><key>LSUIElement</key><true/></dict></plist>`);
      spawnSync("/bin/cp", ["/usr/bin/open", join(probe, "open2")]);
      spawnSync("/usr/bin/codesign", ["-f", "-s", "-", join(probe, "open2")]);
      spawnSync("/usr/bin/sandbox-exec", ["-p", builderProfile(opts), join(probe, "open2"), "-g", "-j", join(probe, "p.app")], { timeout: 8000 });
      assert.equal(run("/usr/bin/defaults", ["write", domain, "k", "v"]).status !== 0 || spawnSync("/usr/bin/defaults", ["read", domain, "k"]).status !== 0, true, "no preference written");
      assert.notEqual(run("/usr/bin/pbpaste", []).status, 0, "no clipboard");
      assert.notEqual(run("/bin/kill", ["-0", String(sleeper.pid)]).status, 0, "no signal to another process");
      outside.listen(0, "127.0.0.1");
      await once(outside, "listening");
      const port = (outside.address() as AddressInfo).port;
      assert.equal((await runAsync("/usr/bin/curl", ["-s", "--max-time", "3", `http://[::ffff:127.0.0.1]:${port}/`], { ...opts, allowLoopback: [port] })).stdout, "", "no IPv4-mapped loopback, even to a port it may reach over IPv4");
      const v4 = await runAsync("/usr/bin/curl", ["-sS", "--max-time", "3", `http://127.0.0.1:${port}/`], { ...opts, allowLoopback: [port] });
      assert.equal(v4.stdout, "hewn", `that port over IPv4: ${v4.status} ${v4.stderr}`);
      assert.equal((await runAsync("/usr/bin/curl", ["-s", "--max-time", "3", "--unix-socket", sock, "http://x/"])).stdout, "", "no one else's local socket");
      spawnSync("/bin/sleep", ["1"]);
      assert.ok(!existsSync(marker), "nothing ran outside the sandbox");
    } finally {
      sleeper.kill();
      outside.close();
      socketServer.close();
      spawnSync("/usr/bin/defaults", ["delete", domain]);
      spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-u", join(probe, "p.app")]);
      rmSync(join(homedir(), "Library", "Preferences", `${domain}.plist`), { force: true });
      rmSync(marker, { force: true });
      rmSync(probe, { recursive: true, force: true });
    }
  });

  test("can't register an app as a link's or file's handler, nor reach loopback over UDP through IPv6", { skip: !mac && "macOS's LaunchServices" }, async () => {
    const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    const app = join(opts.workspace, "handler.app");
    const id = `tools.hewn.sandbox-handler-${process.pid}`;
    const udp = createSocket("udp4");
    try {
      mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
      writeFileSync(join(app, "Contents", "MacOS", "h"), "#!/bin/sh\n", { mode: 0o755 });
      writeFileSync(join(app, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>h</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>hewnprobe${process.pid}</string></array></dict></array></dict></plist>`);
      run(lsregister, ["-f", app]);
      assert.ok(!spawnSync(lsregister, ["-dump"], { encoding: "utf8", maxBuffer: 256 << 20 }).stdout.includes(id), "not registered");
      // UDP to loopback through an IPv4-mapped IPv6 address: nothing arrives.
      let got = false;
      udp.on("message", () => (got = true));
      udp.bind(0, "127.0.0.1");
      await once(udp, "listening");
      const port = udp.address().port;
      await runAsync("/usr/bin/python3", ["-c", `import socket; s=socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)\ntry:\n  s.sendto(b"x", ("::ffff:127.0.0.1", ${port}))\nexcept OSError: pass`]);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(got, false, "no UDP to loopback over IPv6");
    } finally {
      udp.close();
      spawnSync(lsregister, ["-u", app]);
      rmSync(app, { recursive: true, force: true });
    }
  });

  test("its own folders' local sockets stay its own to use", { skip: !mac && "macOS's sockets" }, async () => {
    const sock = join(opts.workspace, "own.sock");
    const server = createServer((_q, res) => res.end("mine")).listen(sock);
    await once(server, "listening");
    try {
      assert.equal((await runAsync("/usr/bin/curl", ["-s", "--max-time", "3", "--unix-socket", sock, "http://x/"])).stdout, "mine");
    } finally {
      server.close();
      rmSync(sock, { force: true });
    }
  });

  test("cannot write outside the home either (a program on PATH would run unsandboxed)", { skip: !mac && "bubblewrap mounts / read-only" }, () => {
    // Places a user can usually write outside $HOME on macOS.
    for (const dir of ["/Users/Shared", "/opt/homebrew/bin", "/Applications"].filter(existsSync)) {
      const f = join(dir, `hewn-sandbox-probe-${process.pid}`);
      assert.notEqual(run("/usr/bin/touch", [f]).status, 0, dir);
      assert.ok(!existsSync(f), dir);
    }
    assert.equal(run("/usr/bin/touch", [join(tmpdir(), `hewn-sandbox-tmp-${process.pid}`)]).status, 0, "temp stays writable");
    rmSync(join(tmpdir(), `hewn-sandbox-tmp-${process.pid}`), { force: true });
  });

  test("its own state may live inside the platform home (an isolated builder home) and stays usable", () => {
    const own = join(root, "builder-home", "codex");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "auth.json"), "token");
    const o = { ...opts, ownState: [own] };
    assert.equal(run("/bin/cat", [join(own, "auth.json")], o).stdout, "token");
    assert.equal(run("/usr/bin/touch", [join(own, "refreshed")], o).status, 0);
    assert.notEqual(run("/bin/cat", [join(root, "agents.json")], o).status, 0, "the rest of the home stays closed");
  });

  test("hides the user's private dirs (repositories, keys)", () => {
    const fake = mkdtempSync(join(tmpdir(), "builder-home-"));
    mkdirSync(join(fake, ".ssh"));
    writeFileSync(join(fake, ".ssh", "id_ed25519"), "PRIVATE KEY");
    const r = run("/bin/cat", [join(fake, ".ssh", "id_ed25519")], { ...opts, home: fake });
    assert.notEqual(r.stdout, "PRIVATE KEY");
    rmSync(fake, { recursive: true, force: true });
  });

  test("hides credential files and other builders' logins; a builder's own login stays readable", () => {
    const fake = mkdtempSync(join(tmpdir(), "builder-home-"));
    for (const f of [".npmrc", ".claude.json", ".zsh_history"]) writeFileSync(join(fake, f), "SECRET");
    mkdirSync(join(fake, ".docker"));
    writeFileSync(join(fake, ".docker", "config.json"), "SECRET");
    for (const f of [".npmrc", ".claude.json", ".zsh_history", ".docker/config.json"]) {
      assert.notEqual(run("/bin/cat", [join(fake, f)], { ...opts, home: fake }).stdout, "SECRET", f);
    }
    assert.equal(run("/bin/cat", [join(fake, ".claude.json")], { ...opts, home: fake, ownState: [join(fake, ".claude.json")] }).stdout, "SECRET");
    rmSync(fake, { recursive: true, force: true });
  });

  test("cannot reach this machine over the network (Hewn's ports)", { skip: !mac && "bubblewrap shares loopback (a known gap on Linux)" }, async () => {
    const server = createServer((_req, res) => res.end("hewn")).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const r = await new Promise<number | null>((resolve) => {
      const w = wrapBuilder("/usr/bin/curl", ["-s", "--max-time", "3", url], opts);
      spawn(w.command, w.args).once("close", resolve);
    });
    server.close();
    assert.notEqual(r, 0);
  });

  test("the builder's environment keeps its login settings, not the rest", () => {
    const env = builderEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "a", CLAUDE_CODE_OAUTH_TOKEN: "c", HTTPS_PROXY: "p", GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "s", HEWN_HOME: "x" });
    assert.deepEqual(Object.keys(env).filter((k) => !k.startsWith("GIT_")).sort(), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "HOME", "HTTPS_PROXY", "PATH"]);
    // Git reads none of the machine's or your own config and attributes, whatever runs it.
    assert.deepEqual([env.GIT_CONFIG_NOSYSTEM, env.GIT_CONFIG_GLOBAL, env.GIT_ATTR_NOSYSTEM], ["1", "/dev/null", "1"]);
  });

  test("cannot read the user's repositories", { skip: !existsSync(join(homedir(), "github")) && "no ~/github" }, () => {
    const repoFile = resolve(import.meta.dirname, "..", "package.json");
    const r = run("/bin/cat", [repoFile]);
    if (repoFile.startsWith(join(homedir(), "github"))) assert.notEqual(r.status, 0, "repo under ~/github must be unreadable");
  });

  test("Keychain is denied when the builder has a shell", { skip: !mac && "macOS Keychain" }, () => {
    assert.notEqual(run("/usr/bin/security", ["list-keychains"]).status, 0);
    assert.equal(run("/usr/bin/security", ["list-keychains"], { ...opts, denyKeychain: false }).status, 0);
  });
});

describe("the Claude builder's own config dir", () => {
  const fake = (blob: ClaudeLogin["blob"]) => {
    let current: ClaudeLogin = { blob, file: "/nowhere" };
    const writes: ClaudeLogin["blob"][] = [];
    return { writes, set: (b: ClaudeLogin["blob"]) => (current = { blob: b, file: "/nowhere" }), store: { read: () => current, write: (_: ClaudeLogin, b: ClaudeLogin["blob"]) => (writes.push(b), (current = { blob: b, file: "/nowhere" })) } };
  };
  const yours = { claudeAiOauth: { accessToken: "a1", refreshToken: "r1" }, mcpOAuth: { hewn: { accessToken: "HEWN-TOKEN" } } };

  test("gets your model login only, never your MCP tokens; the dir goes after the run", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-1");
    const f = fake(structuredClone(yours));
    const home = claudeHome(dir, f.store);
    assert.equal(home.env.CLAUDE_CONFIG_DIR, dir);
    assert.equal(home.env.GIT_DIR, NO_GIT_DIR, "no git repository (its git runs in the workspace the build writes)");
    const given = JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8"));
    assert.deepEqual(given, { claudeAiOauth: yours.claudeAiOauth });
    assert.ok(!JSON.stringify(given).includes("HEWN-TOKEN"));
    home.done();
    assert.ok(!existsSync(dir), "login copy deleted");
    assert.deepEqual(f.writes, [], "nothing refreshed: nothing written back");
  });

  test("keepSessions (a build between attempts): the login goes after the run, the dir and its sessions stay", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-4");
    const f = fake(structuredClone(yours));
    const home = claudeHome(dir, f.store, { keepSessions: true });
    mkdirSync(join(dir, "projects", "ws"), { recursive: true });
    writeFileSync(join(dir, "projects", "ws", "s1.jsonl"), "{}");
    home.done();
    assert.ok(!existsSync(join(dir, ".credentials.json")), "login copy deleted");
    assert.ok(existsSync(join(dir, "projects", "ws", "s1.jsonl")), "the session stays for the next attempt");
    // The next attempt gets the login again, in the same dir.
    claudeHome(dir, f.store, { keepSessions: true });
    assert.ok(existsSync(join(dir, ".credentials.json")));
  });

  test("a refreshed login is copied back, keeping your MCP tokens; unless yours changed meanwhile", () => {
    const refresh = (dir: string) => writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "a2", refreshToken: "r2" } }));
    const f = fake(structuredClone(yours));
    const dir = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-2");
    const home = claudeHome(dir, f.store);
    refresh(dir);
    home.done();
    assert.deepEqual(f.writes, [{ claudeAiOauth: { accessToken: "a2", refreshToken: "r2" }, mcpOAuth: yours.mcpOAuth }]);

    const g = fake(structuredClone(yours));
    const dir2 = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-3");
    const home2 = claudeHome(dir2, g.store);
    refresh(dir2);
    g.set({ ...yours, claudeAiOauth: { accessToken: "mine", refreshToken: "mine" } });
    home2.done();
    assert.deepEqual(g.writes, [], "your own newer login wins");
  });
});

describe("a builder's copy of your login is never written or read through a link", () => {
  test("Codex: a refreshed login comes back only as its tokens, and only as the same account's (by the tokens' claims)", async () => {
    // The runs' temp folder: a throwaway one, so "your" files here aren't in it (on a real Mac they never are).
    const realTmp = tmpdir();
    const savedTmp = process.env.TMPDIR;
    process.env.TMPDIR = mkdtempSync(join(tmpdir(), "runs-tmp-"));
    const root = mkdtempSync(join(realTmp, "codex-account-"));
    const saved = process.env.HOME;
    process.env.HOME = join(root, "you");
    const jwt = (account: string, user: string, tag: string) => `h.${Buffer.from(JSON.stringify({ sub: user, tag, "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_user_id: user } })).toString("base64url")}.sig`;
    const login = (account: string, user: string, tag: string, extra: object = {}) => JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: jwt(account, user, tag), access_token: jwt(account, user, tag), refresh_token: `r-${tag}`, account_id: "acct-you" }, last_refresh: tag, ...extra });
    try {
      mkdirSync(join(root, "you", ".codex"), { recursive: true });
      const yours = join(root, "you", ".codex", "auth.json");
      writeFileSync(yours, login("acct-you", "user-you", "old"));
      const tag = () => JSON.parse(readFileSync(yours, "utf8")).tokens.refresh_token;
      for (const [left, back] of [
        [login("acct-you", "user-you", "refreshed", { OPENAI_API_KEY: "sk-theirs" }), "r-refreshed"],
        // Another account's, even with your account_id field kept: not yours.
        [login("acct-them", "user-them", "theirs"), "r-refreshed"],
      ] as const) {
        const dir = join(root, `b-${back}-${left.length}`);
        const home = codexHome(dir);
        await new Promise((r) => setTimeout(r, 20));
        writeFileSync(join(dir, ".codex", "auth.json"), left);
        home.done();
        assert.equal(tag(), back);
      }
      assert.equal(JSON.parse(readFileSync(yours, "utf8")).OPENAI_API_KEY, null, "nothing but the tokens came back");
    } finally {
      if (savedTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = savedTmp;
      process.env.HOME = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Codex: a link where its login goes is replaced, not written through; a link left in its place isn't copied back over yours", () => {
    const root = mkdtempSync(join(tmpdir(), "codex-home-"));
    const saved = process.env.HOME;
    process.env.HOME = join(root, "you");
    try {
      mkdirSync(join(root, "you", ".codex"), { recursive: true });
      writeFileSync(join(root, "you", ".codex", "auth.json"), "YOUR-LOGIN");
      const victim = join(root, "victim.txt");
      writeFileSync(victim, "VICTIM");
      const dir = join(root, "b-1");
      mkdirSync(join(dir, ".codex"), { recursive: true });
      symlinkSync(victim, join(dir, ".codex", "auth.json"));
      const home = codexHome(dir);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM", "not written through the link");
      assert.equal(readFileSync(join(dir, ".codex", "auth.json"), "utf8"), "YOUR-LOGIN");
      // The run swaps its copy for a link to another file, newer than the copy: nothing of it reaches your login.
      rmSync(join(dir, ".codex", "auth.json"));
      writeFileSync(join(root, "elsewhere.txt"), "NOT-A-LOGIN");
      symlinkSync(join(root, "elsewhere.txt"), join(dir, ".codex", "auth.json"));
      home.done();
      assert.equal(readFileSync(join(root, "you", ".codex", "auth.json"), "utf8"), "YOUR-LOGIN");
      assert.equal(readFileSync(join(root, "elsewhere.txt"), "utf8"), "NOT-A-LOGIN");
      // A link in .codex's own place is removed, not followed.
      rmSync(join(dir, ".codex"), { recursive: true });
      mkdirSync(join(root, "away"));
      symlinkSync(join(root, "away"), join(dir, ".codex"));
      codexHome(dir).done();
      assert.deepEqual(readdirSync(join(root, "away")), []);
    } finally {
      process.env.HOME = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
