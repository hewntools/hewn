// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type BuilderSandboxOptions, builderProfile, CLAUDE_HOME_MADE, builderTools, egressPathTooLong, packageOf, PROXY_ASK, probeSandboxNetwork, probeVerdict, RUN_STATES, runEgress, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";

import { builderSandboxAvailable } from "@hewntools/cli/builders/sandbox.ts";
import { writeInside } from "@hewntools/cli/builders/check.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { builderEnv, codexHome, NO_GIT_DIR } from "@hewntools/cli/builders/cli.ts";
import { claudeKeychainSandbox, claudeRunIn, claudeSessionsDir, claudeSignInHome, claudeUserHome, makeClaudeKeychain, useSecurity } from "@hewntools/cli/builders/sign-in.ts";
import { fakeKeychain } from "./fake-keychain.ts";
import { withSystemPath } from "./system-path.ts";
import { makeSecretsFolder, secretsFolder } from "@hewntools/cli/secrets-dir.ts";

const sb = builderSandboxAvailable();
const mac = process.platform === "darwin";

describe(`builder sandbox (${sb.how})`, { skip: !sb.ok && `${sb.how} isn't installed` }, () => {
  let root: string;
  let opts: BuilderSandboxOptions;
  // On the system's PATH, not this process's (`withSystemPath`): what a bare `rm` in a shell line names doesn't depend
  // on who runs the tests.
  const run = (cmd: string, args: string[], o = opts) => {
    const w = wrapBuilder(cmd, args, o);
    return spawnSync(w.command, w.args, { encoding: "utf8", env: withSystemPath() });
  };
  /** The same, without blocking: for a probe of a server in this process, which must go on answering. */
  const runAsync = (cmd: string, args: string[], o = opts) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const w = wrapBuilder(cmd, args, o);
      const c = spawn(w.command, w.args, { env: withSystemPath() });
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

  test("hewn doctor's check of the network passes in a run's sandbox on this Node: its requests reach Hewn's proxy as written (#182)", { timeout: 90_000 }, async (t) => {
    // It fetches a public page through Hewn's proxy, as doctor's does: without the internet there's nothing to check.
    const online = await fetch("https://example.com", { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then(() => true, () => false);
    if (!online) return t.skip("the internet can't be reached from here");
    // The real probe, its script and all: on a current Node 24 the sandbox's NODE_USE_ENV_PROXY made its request to
    // the proxy throw, and doctor said the sandbox didn't work.
    assert.equal(await probeSandboxNetwork(root), undefined);
  });

  test("reads and writes its workspace", async () => {
    assert.equal(run("/bin/cat", [join(opts.workspace, "BUILDER.md")]).stdout, "brief");
    assert.equal(run("/usr/bin/touch", [join(opts.workspace, "src.ts")]).status, 0);
  });

  test("these tests' commands run on the system's PATH: a program first on the test process's own isn't what a shell line names (#362)", async () => {
    // As in a shell command Claude Code runs: a folder first on PATH with a stand-in for `rm`. The sandbox doesn't start
    // a program there, so `sh` would answer 126 for every `rm`, also where a test expects the sandbox to refuse it.
    // The folder is in the workspace, which a command sees in both sandboxes: bubblewrap's /tmp is one of its own, and
    // a stand-in in the temp folder wouldn't be there at all.
    const first = join(opts.workspace, "first-on-path");
    const was = process.env.PATH;
    try {
      mkdirSync(first);
      writeFileSync(join(first, "rm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      process.env.PATH = `${first}:${was}`;
      const systems = /^\/(usr\/)?bin\/rm$/;
      assert.match(run("/bin/sh", ["-c", "command -v rm"]).stdout.trim(), systems);
      assert.match((await runAsync("/bin/sh", ["-c", "command -v rm"])).stdout.trim(), systems);
    } finally {
      process.env.PATH = was;
      rmSync(first, { recursive: true, force: true });
    }
  });

  test("cannot read the rest of the platform home", async () => {
    const r = run("/bin/cat", [join(root, "agents.json")]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, mac ? /Operation not permitted/ : /No such file or directory/);
  });

  test("cannot read workerd's secret files where they're kept outside Hewn's home (HEWN_SECRETS_DIR, the runtime folder)", async () => {
    const was = process.env.HEWN_SECRETS_DIR;
    // In a folder the run may read (a tool's): only the closing keeps it out.
    const tool = realpathSync(mkdtempSync(join(tmpdir(), "builder-sb-tool-")));
    process.env.HEWN_SECRETS_DIR = join(tool, "secrets-here");
    try {
      const folder = makeSecretsFolder(secretsFolder(root)!);
      mkdirSync(join(folder, "secrets"));
      writeFileSync(join(folder, "secrets", "secrets-key"), "KEY");
      writeFileSync(join(tool, "readable"), "TOOL");
      const o = { ...opts, tools: [tool] };
      assert.equal(run("/bin/cat", [join(tool, "readable")], o).stdout, "TOOL", "the tool's folder is readable");
      const r = run("/bin/cat", [join(folder, "secrets", "secrets-key")], o);
      assert.notEqual(r.status, 0, r.stdout);
      assert.ok(!r.stdout.includes("KEY"));
    } finally {
      if (was === undefined) delete process.env.HEWN_SECRETS_DIR;
      else process.env.HEWN_SECRETS_DIR = was;
      rmSync(tool, { recursive: true, force: true });
    }
    // The file a secrets key is handed in by, wherever it is: in a folder the run may read, only the closing keeps it out.
    const keyDir = realpathSync(mkdtempSync(join(tmpdir(), "builder-sb-key-")));
    const was2 = process.env.HEWN_SECRETS_KEY_FILE;
    process.env.HEWN_SECRETS_KEY_FILE = join(keyDir, "hewn.key");
    try {
      writeFileSync(join(keyDir, "hewn.key"), "HANDED-IN-KEY", { mode: 0o600 });
      writeFileSync(join(keyDir, "readable"), "TOOL");
      const o = { ...opts, tools: [keyDir] };
      assert.equal(run("/bin/cat", [join(keyDir, "readable")], o).stdout, "TOOL", "the folder is readable");
      const r = run("/bin/cat", [join(keyDir, "hewn.key")], o);
      assert.ok(!r.stdout.includes("HANDED-IN-KEY"), r.stdout);
    } finally {
      if (was2 === undefined) delete process.env.HEWN_SECRETS_KEY_FILE;
      else process.env.HEWN_SECRETS_KEY_FILE = was2;
      rmSync(keyDir, { recursive: true, force: true });
    }
    // The runtime folder (Linux's default for them) is hidden from every run already.
    const runtime = process.env.XDG_RUNTIME_DIR;
    const own = !mac && runtime && secretsFolder(root);
    if (own) {
      const folder = makeSecretsFolder(own);
      try {
        writeFileSync(join(folder, "probe"), "KEY");
        assert.notEqual(run("/bin/cat", [join(folder, "probe")]).status, 0);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }
  });

  test("cannot write outside the workspace", async () => {
    const r = run("/usr/bin/touch", [join(root, "pwned")]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(join(root, "pwned")));
    const inHome = join(homedir(), "hewn-builder-escape-test");
    assert.notEqual(run("/usr/bin/touch", [inHome]).status, 0);
    assert.ok(!existsSync(inHome));
  });

  test("can't move, remove or replace its workspace or its own state folder, only what's inside; one that is a link is never opened, read or written by Hewn", async () => {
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

  test("with Hewn's home in the temp folder, nothing above its workspace can be moved, and nothing beside it written", async () => {
    const outer = mkdtempSync(join(tmpdir(), "builder-outer-"));
    try {
      const home = join(outer, "home");
      const workspace = join(home, "builds", "b-1");
      mkdirSync(workspace, { recursive: true });
      const o = { ...opts, workspace, platformRoot: home };
      // On Linux a run has a /tmp of its own: what it moves there is its own copy, never this folder.
      const moved = run("/bin/mv", [outer, `${outer}-moved`], o).status;
      if (mac) assert.notEqual(moved, 0, "the folder above Hewn's home");
      assert.ok(existsSync(workspace) && !existsSync(`${outer}-moved`), "the folder above Hewn's home");
      run("/usr/bin/touch", [join(outer, "beside")], o);
      assert.ok(!existsSync(join(outer, "beside")), "the temp folder is yours, not the run's");
    } finally {
      rmSync(outer, { recursive: true, force: true });
      rmSync(`${outer}-moved`, { recursive: true, force: true });
    }
  });

  test("can't start a program outside the sandbox (an app through LaunchServices) or mount anything", { skip: !mac && "macOS's LaunchServices and disk images" }, async () => {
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
      // LaunchServices asked directly (no open at all), as any program could: Python's ctypes.
      run("/usr/bin/python3", ["-c", `import ctypes, ctypes.util as u
cf = ctypes.cdll.LoadLibrary(u.find_library("CoreFoundation")); cs = ctypes.cdll.LoadLibrary(u.find_library("CoreServices"))
cf.CFURLCreateFromFileSystemRepresentation.restype = ctypes.c_void_p
cf.CFURLCreateFromFileSystemRepresentation.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_bool]
cs.LSOpenCFURLRef.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
p = ${JSON.stringify(join(probe, "p.app"))}.encode()
print(cs.LSOpenCFURLRef(cf.CFURLCreateFromFileSystemRepresentation(None, p, len(p), True), None))`]);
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

  test("allows nothing it isn't given: the profile denies by default (macOS)", { skip: !mac && "Seatbelt" }, async () => {
    const profile = builderProfile(opts).split("\n");
    assert.equal(profile[1], "(deny default)");
    assert.ok(!profile.includes("(allow default)"));
    // A program outside the system's and the run's tools isn't started.
    const elsewhere = mkdtempSync(join(homedir(), ".hewn-exec-probe-"));
    try {
      spawnSync("/bin/cp", ["/bin/echo", join(elsewhere, "echo2")]);
      assert.notEqual(run(join(elsewhere, "echo2"), ["hi"]).status, 0);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test("cannot write outside the home either (a program on PATH would run unsandboxed)", { skip: !mac && "bubblewrap mounts / read-only" }, async () => {
    // Places a user can usually write outside $HOME on macOS.
    for (const dir of ["/Users/Shared", "/opt/homebrew/bin", "/Applications"].filter(existsSync)) {
      const f = join(dir, `hewn-sandbox-probe-${process.pid}`);
      assert.notEqual(run("/usr/bin/touch", [f]).status, 0, dir);
      assert.ok(!existsSync(f), dir);
    }
    // Nor your temp folders, nor read them (Hewn's backups and others' files pass through them): a run has its own.
    const yours = join(tmpdir(), `hewn-sandbox-tmp-${process.pid}`);
    writeFileSync(yours, "yours");
    try {
      assert.notEqual(run("/bin/cat", [yours]).stdout, "yours", "your temp folder");
      assert.notEqual(run("/usr/bin/touch", [`${yours}-2`]).status, 0, "your temp folder");
      assert.notEqual(run("/usr/bin/touch", [`/private/tmp/hewn-sandbox-tmp-${process.pid}`]).status, 0, "/tmp");
    } finally {
      rmSync(yours, { force: true });
      rmSync(`${yours}-2`, { force: true });
    }
  });

  test("its own state may live inside the platform home (an isolated builder home) and stays usable", async () => {
    const own = join(root, "builder-home", "codex");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "auth.json"), "token");
    const o = { ...opts, ownState: [own] };
    assert.equal(run("/bin/cat", [join(own, "auth.json")], o).stdout, "token");
    assert.equal(run("/usr/bin/touch", [join(own, "refreshed")], o).status, 0);
    assert.notEqual(run("/bin/cat", [join(root, "agents.json")], o).status, 0, "the rest of the home stays closed");
  });

  test("hides the user's private dirs (repositories, keys)", async () => {
    const fake = mkdtempSync(join(tmpdir(), "builder-home-"));
    mkdirSync(join(fake, ".ssh"));
    writeFileSync(join(fake, ".ssh", "id_ed25519"), "PRIVATE KEY");
    const r = run("/bin/cat", [join(fake, ".ssh", "id_ed25519")], { ...opts, home: fake });
    assert.notEqual(r.stdout, "PRIVATE KEY");
    rmSync(fake, { recursive: true, force: true });
  });

  test("hides credential files and other builders' logins; a builder's own login stays readable", async () => {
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

  test("cannot reach this machine over the network (Hewn's ports)", async () => {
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

  test("a run's only way out is Hewn's proxy: to a local model server's port but no other, never the internet without it, nor (Linux) an abstract socket", async () => {
    const [model, other] = [createServer((_q, res) => res.end("model")), createServer((_q, res) => res.end("hewn"))];
    for (const s of [model, other]) await once(s.listen(0, "127.0.0.1"), "listening");
    const abstract = createServer((_q, res) => res.end("x"));
    if (!mac) await once(abstract.listen(`\0hewn-test-${process.pid}`), "listening");
    const port = (s: typeof model) => (s.address() as AddressInfo).port;
    const own = join(root, "own-net");
    mkdirSync(own, { recursive: true });
    const o = { ...opts, ownState: [own], allowLoopback: [port(model)] };
    const net = await runEgress(o);
    try {
      const curl = (...a: string[]) => runAsync("/usr/bin/curl", ["-s", "--max-time", "3", ...a], { ...o, egress: net.egress });
      assert.equal((await curl(`http://127.0.0.1:${port(model)}/`)).stdout, "model");
      assert.match((await curl(`http://127.0.0.1:${port(other)}/`)).stdout, /public addresses only/);
      assert.notEqual((await curl("--noproxy", "*", `http://127.0.0.1:${port(other)}/`)).status, 0, "this machine without the proxy");
      assert.notEqual((await curl("--noproxy", "*", "-k", "https://1.1.1.1/")).status, 0, "the internet without the proxy");
      if (!mac) assert.notEqual((await curl("--noproxy", "*", `http://127.0.0.1:${port(model)}/`)).status, 0);
      if (!mac) assert.notEqual((await curl("--abstract-unix-socket", `hewn-test-${process.pid}`, "http://x/")).status, 0);
      // Nor a local socket in /run or the runtime folder (Docker's, the system bus, a desktop's keyring), where it can listen.
      for (const dir of mac ? [] : [process.env.XDG_RUNTIME_DIR, "/run"]) {
        if (!dir || !existsSync(dir)) continue;
        const sock = createServer((_q, res) => res.end("x"));
        const path = join(dir, `hewn-test-${process.pid}.sock`);
        const listening = await new Promise<boolean>((done) => sock.once("error", () => done(false)).listen(path, () => done(true)));
        if (!listening) continue;
        try {
          assert.equal((await curl("--unix-socket", path, "http://x/")).stdout, "", path);
        } finally {
          sock.close();
        }
      }
    } finally {
      net.done();
      for (const s of [model, other]) s.close();
      if (!mac) abstract.close();
    }
  });

  test("a run that hangs up on the proxy before its answer, as often as it likes, ends nothing: the proxy is still there for the next run", async () => {
    const own = join(root, "own-gone");
    mkdirSync(own, { recursive: true });
    // Node runs inside, as for doctor's check (`builderTools`: the folders a run's tools are in).
    const o = { ...opts, ownState: [own], ...builderTools(undefined) };
    const net = await runEgress(o);
    try {
      // Inside the sandbox, on the run's own way out: a tunnel the proxy refuses, dropped as soon as it is asked for.
      const hangUp = `const net = require("node:net");
const proxy = new URL(process.env.HTTP_PROXY);
let left = 40;
const one = () => {
  const s = net.connect({ host: proxy.hostname, port: Number(proxy.port) }, () =>
    s.write("CONNECT 127.0.0.1:1 HTTP/1.1\\r\\nHost: 127.0.0.1:1\\r\\n\\r\\n", () => {
      s.resetAndDestroy();
      if (--left) one();
      else setTimeout(() => (console.log("done"), process.exit(0)), 500);
    }),
  );
  s.on("error", () => {});
};
one();`;
      const r = await runAsync(process.execPath, ["-e", hangUp], { ...o, egress: net.egress });
      assert.equal(r.stdout.trim(), "done", r.stderr);
      // The proxy runs in this process, as it runs in Hewn's: it is still here, and still answers.
      assert.match((await runAsync("/usr/bin/curl", ["-s", "--max-time", "3", "http://127.0.0.1:9/"], { ...o, egress: net.egress })).stdout, /public addresses only/);
    } finally {
      net.done();
    }
  });

  test("no system service that would fetch for a run: the certificate trust service and the name resolver are closed", { skip: !mac && "macOS's services" }, async () => {
    const allowed = builderProfile(opts).split("\n").filter((l) => l.startsWith("(allow mach-lookup")).join(" ");
    for (const s of ["com.apple.trustd", "com.apple.trustd.agent", "com.apple.dnssd.service", "com.apple.SystemConfiguration.DNSConfiguration"]) assert.ok(!allowed.includes(`"${s}"`), s);
    assert.ok(!builderProfile(opts).includes("mDNSResponder"), "the name resolver's socket");
  });

  test("Hewn's backups are closed wherever they are, even inside a folder a run may read; so are your other folders", async () => {
    // In your home, like a real Hewn's (the temp folder is a run's own on Linux, which would prove nothing).
    const top = mkdtempSync(join(homedir(), ".hewn-sandbox-test-"));
    try {
      const root = join(top, "home");
      const workspace = join(root, "builds", "b-1");
      const tools = join(top, "tools");
      mkdirSync(workspace, { recursive: true });
      const marked = (dir: string) => (mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, "marker"), "SECRET"), join(dir, "marker"));
      const markers = [marked(join(top, "home-backups")), marked(join(tools, "backups")), marked(join(top, "Projects"))];
      writeFileSync(join(tools, "tool"), "a tool");
      // A backup folder set to one inside the run's tools: closed all the same.
      writeFileSync(join(root, "platform.json"), JSON.stringify({ backupDir: join(tools, "backups") }));
      const o = { workspace, platformRoot: root, ownState: [], denyKeychain: true, tools: [tools] };
      assert.equal(run("/bin/cat", [join(tools, "tool")], o).stdout, "a tool", "its tools stay readable");
      for (const m of markers) assert.notEqual(run("/bin/cat", [m], o).stdout, "SECRET", m);
      // Not even whether a backup is there.
      for (const m of markers.slice(0, 2)) assert.notEqual(run("/bin/test", ["-e", m], o).status, 0, m);
      // A folder Hewn used for backups before, and left: closed too.
      const old = marked(join(top, "old-backups"));
      writeFileSync(join(root, "platform.json"), JSON.stringify({ backupDir: join(tools, "backups"), pastBackupDirs: [join(top, "old-backups")] }));
      assert.notEqual(run("/bin/cat", [old], o).stdout, "SECRET", old);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  test("Hewn's home inside a folder a run may read stays closed; the run's own folders in it work", async () => {
    const top = mkdtempSync(join(homedir(), ".hewn-sandbox-test-"));
    try {
      const tools = join(top, "opt");
      const root = join(tools, "hewn");
      const workspace = join(root, "builds", "b-1");
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(root, "master.key"), "SECRET");
      writeFileSync(join(tools, "tool"), "a tool");
      const o = { workspace, platformRoot: root, ownState: [], denyKeychain: true, tools: [tools] };
      assert.equal(run("/bin/cat", [join(tools, "tool")], o).stdout, "a tool");
      assert.notEqual(run("/bin/cat", [join(root, "master.key")], o).stdout, "SECRET");
      assert.equal(run("/usr/bin/touch", [join(workspace, "ok")], o).status, 0, "its workspace in it");
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  test("a backup made while a run goes (its folder not there when the run started) stays closed to it", async () => {
    const top = mkdtempSync(join(homedir(), ".hewn-sandbox-test-"));
    try {
      // Hewn's home inside the run's tools, its default backup folder (<home>-backups) not made yet.
      const tools = join(top, "opt");
      const root = join(tools, "hewn");
      const workspace = join(root, "builds", "b-1");
      mkdirSync(workspace, { recursive: true });
      const backups = join(tools, "hewn-backups");
      const o = { workspace, platformRoot: root, ownState: [], denyKeychain: true, tools: [tools] };
      // The run waits, then looks: meanwhile the nightly backup lands.
      const later = runAsync("/bin/sh", ["-c", `sleep 1; cat ${JSON.stringify(join(backups, "hewn-backup-2026-12-04.zip"))}; ls ${JSON.stringify(backups)}`], o);
      await new Promise((r) => setTimeout(r, 300));
      mkdirSync(backups, { recursive: true });
      writeFileSync(join(backups, "hewn-backup-2026-12-04.zip"), "SECRET");
      const r = await later;
      assert.ok(!r.stdout.includes("SECRET") && !r.stdout.includes("hewn-backup"), r.stdout);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  test("every copy of Hewn's home stays closed: a restore's, backup folders one inside another, an install in the home", async () => {
    const top = mkdtempSync(join(homedir(), ".hewn-sandbox-test-"));
    try {
      const tools = join(top, "opt");
      const root = join(top, "home");
      const workspace = join(root, "builds", "b-1");
      mkdirSync(workspace, { recursive: true });
      const marked = (dir: string) => (mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, "marker"), "SECRET"), join(dir, "marker"));
      const markers = [marked(join(top, "home.before-restore-2026-12-04T10-00-00")), marked(join(tools, "bk", "new")), marked(join(tools, "bk")), marked(join(root, "builder-home", "codex", "b-2", ".codex"))];
      writeFileSync(join(root, "platform.json"), JSON.stringify({ backupDir: join(tools, "bk", "new"), pastBackupDirs: [join(tools, "bk")] }));
      writeFileSync(join(tools, "tool"), "a tool");
      // An install Hewn's PATH could name in its home: not opened.
      const o = { workspace, platformRoot: root, ownState: [], denyKeychain: true, tools: [tools], installs: [join(root, "builder-home")] };
      const r = run("/bin/cat", [join(tools, "tool")], o);
      assert.equal(r.stdout, "a tool", `the run runs: ${r.stderr}`);
      for (const m of markers) assert.notEqual(run("/bin/cat", [m], o).stdout, "SECRET", m);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  test("Homebrew's data (its services') is closed; its programs aren't", { skip: !existsSync("/opt/homebrew/var") && "no Homebrew data here" }, async () => {
    assert.notEqual(run("/bin/ls", ["/opt/homebrew/var"]).status, 0);
    assert.equal(run("/bin/ls", ["/opt/homebrew/bin"]).status, 0);
  });

  test("on Linux a run sees only the system's folders, its tools and its own of the machine", { skip: mac && "Seatbelt (the profile test above)" }, async () => {
    const seen = run("/bin/ls", ["-A", "/"]).stdout.split("\n").filter(Boolean);
    const top = (p: string) => realpathSync(p).split("/")[1];
    const allowed = new Set(["usr", "bin", "sbin", "lib", "lib32", "lib64", "libx32", "etc", "nix", "dev", "proc", "tmp", "var", "run", top(opts.workspace), ...(existsSync("/home/linuxbrew/.linuxbrew") ? ["home"] : [])]);
    assert.deepEqual(seen.filter((e) => !allowed.has(e)), [], seen.join(" "));
    assert.notEqual(run("/bin/ls", [homedir()]).status, 0, "your home isn't there");
  });

  test("another terminal of yours can't be opened from a run", { skip: !mac && "bubblewrap gives a run its own /dev" }, async () => {
    const uid = process.getuid?.();
    const tty = readdirSync("/dev").map((n) => `/dev/${n}`).find((p) => /^\/dev\/ttys\d+$/.test(p) && statSync(p).uid === uid);
    if (!tty) return;
    // Opened for reading and writing without reading (a read would wait for a key).
    assert.notEqual(run("/bin/sh", ["-c", `: <> ${tty}`]).status, 0, tty);
  });

  test("an install opened again is its package's folder, never one holding your home, a closed folder or a login", async () => {
    const home = mkdtempSync(join(tmpdir(), "builder-pkg-"));
    try {
      const at = (p: string) => join(home, p);
      for (const d of [".codex/packages/standalone/releases/1.0/bin", "bin", ".local/bin", ".local/share/claude/versions", ".claude/local", "prefix/bin"]) mkdirSync(at(d), { recursive: true });
      assert.equal(packageOf(at(".codex/packages/standalone/releases/1.0/bin/codex"), home), at(".codex/packages/standalone/releases/1.0"));
      assert.equal(packageOf(at(".local/share/claude/versions/2.1"), home), at(".local/share/claude/versions/2.1"));
      mkdirSync(at("opt/prefix/bin"), { recursive: true });
      assert.equal(packageOf(at("opt/prefix/bin/node"), home), at("opt/prefix"));
      assert.equal(packageOf(at("prefix/bin/node"), home), at("prefix/bin"), "directly in your home: its bin folder");
      // A tool's own folder in your home (what it saves is there too): its bin folder only, however it's linked.
      mkdirSync(at(".amp/bin"), { recursive: true });
      assert.equal(packageOf(at(".amp/bin/amp"), home), at(".amp/bin"));
      // ~/.local/bin/codex: that bin folder, never ~/.local (OpenCode's logins). ~/bin or ~/.claude/local: the program
      // alone, not ~ or ~/.claude.
      assert.equal(packageOf(at(".local/bin/codex"), home), at(".local/bin"));
      for (const f of ["bin/codex", ".claude/local/claude"]) assert.equal(packageOf(at(f), home), at(f), f);
      // And the profile drops one that would open your home or a login's folder again.
      const profile = builderProfile({ ...opts, home, installs: [home, at(".codex"), at(".codex/packages/standalone/releases/1.0")] });
      const reopened = profile.split("\n").find((l) => l.startsWith("(allow file-read* process-exec") && l.includes("releases/1.0")) ?? "";
      assert.ok(reopened && !reopened.includes(`${JSON.stringify(home)})`) && !reopened.includes(JSON.stringify(at(".codex"))), reopened);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("Codex's PATH: its folders and their programs' packages, never the folder above one", async () => {
    const top = mkdtempSync(join(tmpdir(), "builder-path-"));
    try {
      mkdirSync(join(top, "tools", "bin"), { recursive: true });
      mkdirSync(join(top, "pkg", "bin"), { recursive: true });
      writeFileSync(join(top, "pkg", "bin", "tool"), "", { mode: 0o755 });
      symlinkSync(join(top, "pkg", "bin", "tool"), join(top, "tools", "bin", "tool"));
      // A link to a plain file (not a program): nothing.
      mkdirSync(join(top, "srv"));
      writeFileSync(join(top, "srv", "secret"), "SECRET");
      symlinkSync(join(top, "srv", "secret"), join(top, "tools", "bin", "evil"));
      const { tools } = builderTools("codex", [], { PATH: join(top, "tools", "bin") });
      const realTop = realpathSync(top);
      assert.ok(tools.includes(join(realTop, "tools", "bin")) && tools.includes(join(realTop, "pkg")), tools.join(" "));
      assert.ok(!tools.includes(join(realTop, "tools")), "not the folder above its bin");
      // A link to a folder (~/.local/bin/p → ~/Projects) opens nothing.
      mkdirSync(join(top, "Projects"));
      symlinkSync(join(top, "Projects"), join(top, "tools", "bin", "p"));
      assert.ok(!builderTools("codex", [], { PATH: join(top, "tools", "bin") }).tools.includes(join(realTop, "Projects")));
      assert.ok(!tools.some((t) => t.startsWith(join(realTop, "srv"))), "a link to a plain file");
      // In your home, a link into a project (`npm link`): the program alone, not the project's folder.
      const mine = mkdtempSync(join(homedir(), ".hewn-path-test-"));
      try {
        mkdirSync(join(mine, "project", "bin"), { recursive: true });
        writeFileSync(join(mine, "project", ".env"), "SECRET");
        writeFileSync(join(mine, "project", "bin", "cli.js"), "", { mode: 0o755 });
        symlinkSync(join(mine, "project", "bin", "cli.js"), join(top, "tools", "bin", "linked"));
        const after = builderTools("codex", [], { PATH: join(top, "tools", "bin") }).tools;
        const realMine = realpathSync(mine);
        assert.ok(after.includes(join(realMine, "project", "bin", "cli.js")) && !after.includes(join(realMine, "project")), after.join(" "));
        // nvm's global CLI of another Node version, a pipx tool, a uv tool: their own version's folder.
        for (const [dir, file] of [["nvm/versions/node/v20.1.0", "lib/node_modules/x/bin/x.js"], ["pipx/venvs/black", "bin/black"], ["share/uv/tools/ruff", "bin/ruff"]]) {
          mkdirSync(dirname(join(mine, dir, file)), { recursive: true });
          writeFileSync(join(mine, dir, file), "", { mode: 0o755 });
          symlinkSync(join(mine, dir, file), join(top, "tools", "bin", basename(file)));
          assert.ok(builderTools("codex", [], { PATH: join(top, "tools", "bin") }).tools.includes(join(realMine, dir)), dir);
        }
      } finally {
        rmSync(mine, { recursive: true, force: true });
      }
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  test("the builder's environment keeps its login settings, not the rest", async () => {
    const env = builderEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "a", CLAUDE_CODE_OAUTH_TOKEN: "c", HTTPS_PROXY: "p", GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "s", HEWN_HOME: "x" });
    assert.deepEqual(Object.keys(env).filter((k) => !k.startsWith("GIT_")).sort(), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "HOME", "HTTPS_PROXY", "PATH"]);
    // Git reads none of the machine's or your own config and attributes, whatever runs it.
    assert.deepEqual([env.GIT_CONFIG_NOSYSTEM, env.GIT_CONFIG_GLOBAL, env.GIT_ATTR_NOSYSTEM], ["1", "/dev/null", "1"]);
  });

  test("cannot read the user's repositories", { skip: !existsSync(join(homedir(), "github")) && "no ~/github" }, async () => {
    const repoFile = resolve(import.meta.dirname, "..", "package.json");
    const r = run("/bin/cat", [repoFile]);
    if (repoFile.startsWith(join(homedir(), "github"))) assert.notEqual(r.status, 0, "repo under ~/github must be unreadable");
  });

  test("Claude Code's home on this Hewn: read, never written but for the run's own sessions; other runs' sessions closed", async () => {
    const home = claudeSignInHome(root);
    const ws = join(root, "builds", "b-cc");
    const own = join(root, "builder-home", "claude-runs", "b-cc");
    const sessions = claudeSessionsDir(home, ws);
    for (const d of [ws, own, sessions, join(home, "projects", "-other")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, ".claude.json"), "CFG");
    writeFileSync(join(home, "projects", "-other", "s.jsonl"), "OTHER");
    if (!mac) writeFileSync(join(home, ".credentials.json"), "LOGIN");
    const o: BuilderSandboxOptions = { workspace: ws, platformRoot: root, ownState: [own, sessions], claudeHome: { dir: home, sessions, renews: true }, denyKeychain: true };
    assert.equal(run("/bin/cat", [join(home, ".claude.json")], o).stdout, "CFG");
    assert.notEqual(run("/bin/sh", ["-c", `echo x > '${join(home, ".claude.json")}'`], o).status, 0, "its settings and state aren't written");
    assert.notEqual(run("/bin/sh", ["-c", `mv '${join(home, ".claude.json")}' '${join(home, "moved")}'`], o).status, 0, "nor moved away");
    // A file made there: not on macOS; on Linux (the home writable on the sign-in) Hewn clears it before the next run.
    assert.equal(run("/bin/sh", ["-c", `echo x > '${join(home, "settings.json")}'`], o).status === 0, !mac, "a file made there");
    rmSync(join(home, "settings.json"), { force: true });
    assert.notEqual(run("/bin/sh", ["-c", `echo x > '${join(home, "settings.json")}'`], { ...o, claudeHome: { dir: home, sessions } }).status, 0, "on your key, nothing made there");
    assert.equal(readFileSync(join(home, ".claude.json"), "utf8"), "CFG");
    assert.notEqual(run("/bin/cat", [join(home, "projects", "-other", "s.jsonl")], o).stdout, "OTHER", "another run's session");
    assert.equal(run("/bin/sh", ["-c", `echo s > '${join(sessions, "mine.jsonl")}'`], o).status, 0, "its own");
    // On the sign-in, the lock its renewal takes (a folder) and that lock's owner record; on your key, neither.
    const lock = join(home, ".oauth_refresh.lock");
    assert.equal(run("/bin/sh", ["-c", `mkdir '${lock}' && echo 1 > '${lock}.owner.tmp.ab12' && mv '${lock}.owner.tmp.ab12' '${lock}.owner' && rm '${lock}.owner' && rmdir '${lock}'`], o).status, 0, "its renewal's lock, and its owner record (a temp file renamed)");
    if (mac) assert.notEqual(run("/bin/sh", ["-c", `echo x > '${lock}.other'`], o).status, 0, "no other name beside it");
    assert.equal(run("/bin/mkdir", [join(home, ".storage-write.lock")], o).status, 0, "its saves' lock");
    rmSync(join(home, ".storage-write.lock"), { recursive: true, force: true });
    if (mac) assert.notEqual(run("/bin/mkdir", [join(home, ".other.lock")], o).status, 0, "no other");
    if (mac) assert.notEqual(run("/bin/sh", ["-c", `mkdir '${lock}' && echo x > '${join(lock, "inside")}'`], o).status, 0, "nothing in its lock");
    // At those names, only what Claude Code makes there: its locks folders, its owner record a plain file. Never a link
    // (the sign-in in the terminal would follow it) or a pipe (its reader would hang).
    if (mac) {
      const outside = join(root, "elsewhere-lock");
      for (const [cmd, what] of [
        [`ln -s '${outside}' '${lock}.owner'`, "a link as its owner record"],
        [`ln -s '${outside}' '${lock}.owner.tmp.1'`, "a link as its temp"],
        [`ln -s '${outside}' '${join(home, ".storage-write.lock")}'`, "a link as a lock"],
        [`ln -s '${outside}' '${lock}'`, "a link as its lock"],
        [`mkfifo '${lock}.owner'`, "a pipe as its owner record"],
        [`mkdir '${lock}.owner.tmp.2'`, "a folder as its temp"],
        [`echo x > '${lock}'`, "a file as its lock"],
        [`ln -s '${outside}' '${join(root, "l")}' && mv '${join(root, "l")}' '${lock}.owner'`, "a link moved in"],
      ]) assert.notEqual(run("/bin/sh", ["-c", cmd], o).status, 0, what);
      for (const f of readdirSync(home)) assert.ok(!/lock/.test(f) || lstatSync(join(home, f)).isDirectory() || lstatSync(join(home, f)).isFile(), f);
    }
    rmSync(lock, { recursive: true, force: true });
    for (const f of readdirSync(home).filter((f) => /lock/.test(f))) rmSync(join(home, f), { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
    assert.notEqual(run("/bin/mkdir", [lock], { ...o, claudeHome: { dir: home, sessions } }).status, 0, "on your key: not that either");
    assert.ok(!existsSync(lock));
    // Linux keeps the login as a file in the home: Claude Code renews it there, a new file renamed over it, on a run on the
    // sign-in only.
    if (!mac) assert.equal(run("/bin/sh", ["-c", `echo renewed > '${join(home, ".credentials.json.tmp")}' && mv '${join(home, ".credentials.json.tmp")}' '${join(home, ".credentials.json")}'`], o).status, 0);
    if (!mac) assert.equal(readFileSync(join(home, ".credentials.json"), "utf8"), "renewed\n");
    // A run on your key: an empty file in its place, not written.
    if (!mac) assert.equal(run("/bin/cat", [join(home, ".credentials.json")], { ...o, claudeHome: { dir: home, sessions } }).stdout, "", "a run on your key reads none of it");
    if (!mac) assert.notEqual(run("/bin/sh", ["-c", `echo key > '${join(home, ".credentials.json")}'`], { ...o, claudeHome: { dir: home, sessions } }).status, 0, "nor writes it");
  });

  test("Claude Code's runs reach only a keychain of their own: its folder read, its keychain written; nothing of yours", { skip: !mac && "macOS Keychain" }, async () => {
    // Files only: no keychain is made or opened here (a real one only with HEWN_TEST_KEYCHAIN=1, claude-keychain-real).
    const kcDir = join(root, "builder-home", "claude-user", "Library", "Keychains");
    mkdirSync(kcDir, { recursive: true });
    writeFileSync(join(kcDir, "claude.keychain-db"), "KC");
    const o: BuilderSandboxOptions = { ...opts, claudeKeychain: kcDir };
    assert.equal(run("/bin/cat", [join(kcDir, "claude.keychain-db")], o).stdout, "KC");
    assert.equal(run("/bin/sh", ["-c", `echo x > '${join(kcDir, "claude.keychain-db.sb-1")}' && mv '${join(kcDir, "claude.keychain-db.sb-1")}' '${join(kcDir, "claude.keychain-db")}'`], o).status, 0, "its keychain, written anew");
    assert.equal(run("/bin/sh", ["-c", `: > '${join(kcDir, ".fl5C8D755E")}'`], o).status, 0, "its lock file");
    const yours = join(homedir(), "Library", "Keychains");
    for (const f of readdirSync(yours)) assert.notEqual(statSync(join(yours, f)).isDirectory() ? run("/bin/ls", [join(yours, f)], o).status : run("/usr/bin/head", ["-c", "1", join(yours, f)], o).status, 0, f);
  });

  test("a run can't move, remove or replace its keychain's folder, any folder above it, or the link in it", { skip: !mac && "macOS Keychain" }, async () => {
    const user = join(root, "builder-home", "claude-user");
    const kcDir = join(user, "Library", "Keychains");
    const link = join(kcDir, "login.keychain-db");
    const own = join(root, "builder-home", "claude-runs", "b-kc");
    for (const d of [kcDir, own]) mkdirSync(d, { recursive: true });
    writeFileSync(join(kcDir, "claude.keychain-db"), "KC");
    if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync("claude.keychain-db", link);
    const target = join(root, "elsewhere");
    mkdirSync(target, { recursive: true });
    const o: BuilderSandboxOptions = { ...opts, ownState: [own], claudeKeychain: kcDir };
    const sh = (cmd: string) => run("/bin/sh", ["-c", cmd], o).status;
    for (const dir of [kcDir, join(user, "Library"), user]) {
      assert.notEqual(sh(`mv '${dir}' '${join(own, "moved")}'`), 0, `moved: ${dir}`);
      assert.notEqual(sh(`rm -rf '${dir}'`), 0, `removed: ${dir}`);
    }
    assert.notEqual(sh(`ln -sfn '${target}' '${kcDir}'`), 0);
    assert.notEqual(sh(`rm '${link}'`), 0, "its link, removed");
    assert.notEqual(sh(`ln -sfn '${join(homedir(), "Library", "Keychains", "login.keychain-db")}' '${link}'`), 0, "its link, pointed elsewhere");
    assert.notEqual(sh(`: > '${join(kcDir, "other.keychain-db")}'`), 0, "another file there");
    // Nothing but a plain file made there or moved in (a swap still can: the next test). (A run may remove the keychain
    // itself, as `rm -rf` above did: its own sign-in is then gone, and the sign-in makes it again.)
    const kc = join(kcDir, "claude.keychain-db");
    writeFileSync(kc, "KC");
    assert.notEqual(sh(`ln -s '${target}' '${kc}.sb-x' && mv '${kc}.sb-x' '${kc}'`), 0, "a link");
    assert.notEqual(sh(`ln -s '${target}' '${join(own, "l")}' && mv '${join(own, "l")}' '${kc}.sb-y'`), 0, "a link moved in");
    assert.notEqual(sh(`mkdir '${kc}.sb-d'`), 0, "a folder");
    assert.notEqual(sh(`mkfifo '${kc}.sb-f'`), 0, "a pipe");
    assert.ok(lstatSync(kc).isFile());
    assert.equal(sh(`printf new > '${kc}.sb-z' && mv '${kc}.sb-z' '${kc}'`), 0, "a new copy of the keychain, renamed over it");
    assert.equal(readlinkSync(link), "claude.keychain-db");
    assert.ok(lstatSync(kcDir).isDirectory() && !lstatSync(kcDir).isSymbolicLink());
    assert.ok(!existsSync(join(own, "moved")));
  });

  const cc = spawnSync("cc", ["--version"], { encoding: "utf8" }).status === 0;
  const yourLogin = join(homedir(), "Library", "Keychains", "login.keychain-db");
  test("a run that swaps a link to your login keychain into its keychain's place (renamex_np's RENAME_SWAP): Hewn's own calls on it don't reach yours", { skip: (!mac && "macOS Keychain") || (!cc && "no C compiler for the swap") || (!existsSync(yourLogin) && "no login keychain") }, (t) => {
    const kcDir = join(root, "builder-home", "claude-user", "Library", "Keychains");
    const own = join(root, "builder-home", "claude-runs", "b-swap");
    for (const d of [kcDir, own]) mkdirSync(d, { recursive: true });
    const kc = join(kcDir, "claude.keychain-db");
    writeFileSync(kc, "KC");
    // What a run would aim at: your login keychain itself, closed to Hewn's own calls by the rule on your Keychains folder
    // alone. Only ever read here (a read that got through would print it), never written.
    symlinkSync(yourLogin, join(own, "aim"));
    // The swap, as code in a run would do it: renamex_np isn't a command, so a tiny program, allowed to run like a tool.
    const bin = mkdtempSync(join(tmpdir(), "swap-bin-"));
    writeFileSync(join(bin, "swap.c"), 'int renamex_np(const char *, const char *, unsigned int);\nint main(int c, char **v) { return c == 3 && renamex_np(v[1], v[2], 2) == 0 ? 0 : 1; }\n');
    assert.equal(spawnSync("cc", ["-o", join(bin, "swap"), join(bin, "swap.c")]).status, 0);
    try {
      // Some machines refuse the swap itself (GitHub's macOS machine does): then there's nothing in its place to check.
      // Wherever the swap goes through, the check below is made in full.
      const swap = run(join(bin, "swap"), [join(own, "aim"), kc], { ...opts, ownState: [own], claudeKeychain: kcDir, tools: [bin] });
      if (swap.status !== 0) return t.skip("this machine refuses the swap, so the check can't be made here");
      assert.equal(readlinkSync(kc), yourLogin);
      const read = run("/usr/bin/head", ["-c", "4", kc], claudeKeychainSandbox(root));
      assert.notEqual(read.status, 0, "Hewn's own call on it isn't led to yours");
      assert.equal(read.stdout, "");
    } finally {
      rmSync(kc, { force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test("Keychain is denied when the builder has a shell", { skip: !mac && "macOS Keychain" }, async () => {
    assert.notEqual(run("/usr/bin/security", ["list-keychains"]).status, 0);
    assert.equal(run("/usr/bin/security", ["list-keychains"], { ...opts, denyKeychain: false }).status, 0);
  });
});

describe("Claude Code runs in its home on this Hewn: no copy of your login", () => {
  // Its keychain through a stand-in `security`: never the real Keychain in a test.
  let was: ReturnType<typeof useSecurity>;
  const fake = fakeKeychain();
  before(() => (was = useSecurity(fake.run)));
  after(() => useSecurity(was));
  const base = { PATH: "/bin", HOME: "/h", USER: "u", ANTHROPIC_API_KEY: "yours", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_OAUTH_TOKEN: "o", ANTHROPIC_BASE_URL: "https://example.test", GIT_DIR: NO_GIT_DIR };
  const hewn = () => {
    const root = mkdtempSync(join(tmpdir(), "cc-run-"));
    const ws = join(root, "builds", "b-1");
    mkdirSync(ws, { recursive: true });
    return { root, ws };
  };

  test("its home is the sign-in's, its environment holds no login, and Hewn writes nothing there but the run's own sessions (and, on Linux, what could act as settings or code, as Hewn makes it)", async () => {
    const { root, ws } = hewn();
    mkdirSync(claudeSignInHome(root), { recursive: true });
    await makeClaudeKeychain(root);
    const run = await claudeRunIn(root, ws, "b-1", base);
    assert.equal(run.env.CLAUDE_CONFIG_DIR, claudeSignInHome(root));
    assert.equal(run.env.HOME, claudeUserHome(root), "a HOME of Hewn's own: its keychain and caches there");
    assert.equal(run.env.GIT_DIR, NO_GIT_DIR);
    assert.equal(run.env.ANTHROPIC_BASE_URL, "https://example.test");
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.equal(run.env[k], undefined, k);
    assert.equal(run.onKey, false);
    assert.deepEqual(JSON.parse(run.settings), { disableAllHooks: true });
    assert.deepEqual(readdirSync(claudeSignInHome(root)).sort(), ["projects", ...(process.platform === "darwin" ? [] : Object.keys(CLAUDE_HOME_MADE))].sort());
    assert.ok(run.sessions.startsWith(join(claudeSignInHome(root), "projects") + "/"));
    run.done();
    assert.ok(!existsSync(run.own) && !existsSync(run.sessions), "a talk's folders go; a build keeps its sessions (keepSessions)");
    rmSync(root, { recursive: true, force: true });
  });

  test("never signed in: it stops before it starts, in words that say where to go and the command, this Hewn's home in front", async () => {
    const { root, ws } = hewn();
    await assert.rejects(claudeRunIn(root, ws, "b-1", base), (e: any) => e.notSignedIn === true && e.unavailable === true && e.message === `Claude Code isn't signed in on this Hewn. Sign it in once, in a terminal on the machine that runs Hewn: HEWN_HOME=${root} hewn builder sign-in claude`);
    rmSync(root, { recursive: true, force: true });
  });

  test("on your key (Runs on): a file only the run's own folder holds, read by apiKeyHelper, never in its environment; gone after", async () => {
    const { root, ws } = hewn();
    fake.calls.length = 0;
    const run = await claudeRunIn(root, ws, "b-1", base, "sk-ant-runs-on");
    assert.equal(run.onKey, true);
    assert.deepEqual(fake.calls, [], "no keychain touched on your key");
    const helper = JSON.parse(run.settings).apiKeyHelper as string;
    const file = join(run.own, "anthropic-key");
    assert.equal(helper, `/bin/cat '${file}'`);
    assert.equal(readFileSync(file, "utf8"), "sk-ant-runs-on");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!Object.values(run.env).includes("sk-ant-runs-on"));
    // Refused by Anthropic: its words say what to change.
    const refused = (await run.failed(new Error("x"), "authentication_failed (401)")) as any;
    assert.equal(refused.keyRefused, true);
    assert.match(refused.message, /Replace it under Models, or set Runs on to Your sign-in\.$/);
    run.done();
    assert.ok(!existsSync(file));
    rmSync(root, { recursive: true, force: true });
  });
});

describe("a builder's copy of your login is never written or read through a link", () => {
  test("Codex: a run gets your access token only, never the refresh token or a key, and nothing it leaves comes back", async () => {
    const root = mkdtempSync(join(tmpdir(), "codex-access-"));
    const saved = process.env.HOME;
    process.env.HOME = join(root, "you");
    const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString("base64url")}.sig`;
    const login = (exp: number) => JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: "sk-yours", tokens: { id_token: jwt(exp), access_token: jwt(exp), refresh_token: "r-yours", account_id: "acct-you" }, last_refresh: "2026-01-01T00:00:00Z" });
    try {
      mkdirSync(join(root, "you", ".codex"), { recursive: true });
      const yours = join(root, "you", ".codex", "auth.json");
      writeFileSync(yours, login(Date.now() + 10 * 86400_000));
      const dir = join(root, "b-1");
      const home = codexHome(dir);
      const given = JSON.parse(readFileSync(join(dir, ".codex", "auth.json"), "utf8"));
      assert.deepEqual(given.tokens, { id_token: given.tokens.id_token, access_token: given.tokens.access_token, refresh_token: "", account_id: "acct-you" }, "no refresh token (Codex wants the field: empty)");
      assert.equal(given.OPENAI_API_KEY, null);
      assert.ok(Date.now() - Date.parse(given.last_refresh) < 60_000, "marked just refreshed: Codex doesn't try to");
      writeFileSync(join(dir, ".codex", "auth.json"), login(Date.now() + 20 * 86400_000).replace("r-yours", "r-theirs"));
      home.done();
      assert.equal(JSON.parse(readFileSync(yours, "utf8")).tokens.refresh_token, "r-yours", "yours untouched");
      // Under an hour left: no build.
      writeFileSync(yours, login(Date.now() + 30 * 60_000));
      assert.throws(() => codexHome(join(root, "b-2")), /Codex's sign-in runs out within the hour/);
    } finally {
      process.env.HOME = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });


  test("Codex: a link where its login goes is replaced, not written through; a link left in its place isn't copied back over yours", async () => {
    const root = mkdtempSync(join(tmpdir(), "codex-home-"));
    const saved = process.env.HOME;
    process.env.HOME = join(root, "you");
    try {
      mkdirSync(join(root, "you", ".codex"), { recursive: true });
      writeFileSync(join(root, "you", ".codex", "auth.json"), '{"OPENAI_API_KEY":"YOUR-KEY"}');
      const victim = join(root, "victim.txt");
      writeFileSync(victim, "VICTIM");
      const dir = join(root, "b-1");
      mkdirSync(join(dir, ".codex"), { recursive: true });
      symlinkSync(victim, join(dir, ".codex", "auth.json"));
      const home = codexHome(dir);
      assert.equal(readFileSync(victim, "utf8"), "VICTIM", "not written through the link");
      assert.equal(readFileSync(join(dir, ".codex", "auth.json"), "utf8"), '{"OPENAI_API_KEY":"YOUR-KEY"}');
      // The run swaps its copy for a link to another file, newer than the copy: nothing of it reaches your login.
      rmSync(join(dir, ".codex", "auth.json"));
      writeFileSync(join(root, "elsewhere.txt"), "NOT-A-LOGIN");
      symlinkSync(join(root, "elsewhere.txt"), join(dir, ".codex", "auth.json"));
      home.done();
      assert.equal(readFileSync(join(root, "you", ".codex", "auth.json"), "utf8"), '{"OPENAI_API_KEY":"YOUR-KEY"}');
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

test("what the probe's run came to: done only with its last line; its own sentence; a crash told as one, with stderr's last line (#182)", () => {
  assert.equal(probeVerdict(0, "hewn-probe-done\n"), undefined);
  // An exit 0 that didn't get to its end (a request that never settled): nothing it skipped may pass.
  assert.equal(probeVerdict(0, ""), "its check ended before it finished");
  assert.equal(probeVerdict(6, "something\nhewn-probe: Hewn's proxy doesn't refuse this machine's address 10.0.0.2\n"), "Hewn's proxy doesn't refuse this machine's address 10.0.0.2");
  assert.equal(probeVerdict(1, "node:_http_client:123\n    throw new ERR_INVALID_ARG_VALUE(…)\n\nNode.js v24.22.0\n"), "its check stopped without saying why (exit 1: Node.js v24.22.0)");
  assert.equal(probeVerdict(null, ""), "its check stopped without saying why (killed)");
});

test("the probe's request to the proxy: refused only on its 403; a proxy that hangs up, answers otherwise or says nothing isn't (#182)", { timeout: 60_000 }, async () => {
  const { createServer: tcp } = await import("node:net");
  const ask = async (reply: (s: import("node:net").Socket) => void) => {
    const server = tcp((s) => s.once("data", () => reply(s)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      // Not spawnSync: the proxy answers from this process.
      const c = spawn(process.execPath, ["-e", `${PROXY_ASK}\nproxyRefuses("GET http://10.0.0.2:9/ HTTP/1.1\\r\\nHost: 10.0.0.2:9\\r\\nConnection: close").then((v) => console.log(v));`], { env: { PATH: process.env.PATH, HTTP_PROXY: `http://127.0.0.1:${port}` } });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      await once(c, "close");
      return out.trim();
    } finally {
      server.close();
    }
  };
  assert.equal(await ask((s) => s.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")), "true");
  assert.equal(await ask((s) => s.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")), "false");
  assert.equal(await ask((s) => s.end()), "false", "closed without an answer");
  assert.equal(await ask((s) => s.destroy()), "false", "reset");
});

test("which Hewn folders are too deep for a run's socket on Linux: the longest of a run's own states decides (#182)", () => {
  // OpenCode's intake's is the longest: at 54 bytes, that one alone is over 107. Claude Code's (its home) is shorter.
  const at54 = "/" + "h".repeat(53);
  const sock = (own: string) => Buffer.byteLength(join(at54, "builder-home", ...own.split("/"), ".hewn-egress.sock"));
  assert.deepEqual(RUN_STATES.map(sock).sort((a, b) => b - a), [108, 105, 105]);
  assert.ok(sock("claude") < 105);
  assert.match(egressPathTooLong(at54, "linux") ?? "", /\(108 bytes, at most 107\)/);
  assert.equal(egressPathTooLong("/" + "h".repeat(52), "linux"), undefined);
  assert.equal(egressPathTooLong(at54, "darwin"), undefined, "macOS runs reach the proxy on a loopback port");
});

test("a Hewn folder too deep for a run's socket (Linux): the run has no way out and says why; hewn doctor says it too (#182)", { skip: process.platform === "darwin" && "macOS runs reach the proxy on a loopback port" }, async () => {
  const deep = join(tmpdir(), "x".repeat(60));
  assert.match(egressPathTooLong(deep) ?? "", /^the Hewn folder's path is too long for the socket a run reaches the internet through \(\d+ bytes, at most 107\), so it has no internet and can't reach its model: move Hewn's folder to a shorter path$/);
  assert.equal(egressPathTooLong("/home/u/.hewn"), undefined);
  const net = await runEgress({ ownState: [join(deep, "builder-home", "claude", "b-12345678")] });
  assert.equal(net.egress, undefined);
  assert.match(net.why ?? "", /too long for the socket/);
  net.done();
});
