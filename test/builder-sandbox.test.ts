// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type BuilderSandboxOptions, builderProfile, builderTools, egressPathTooLong, packageOf, PROXY_ASK, probeSandboxNetwork, probeVerdict, RUN_STATES, runEgress, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";

import { builderSandboxAvailable } from "@hewntools/cli/builders/sandbox.ts";
import { writeInside } from "@hewntools/cli/builders/check.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { builderEnv, type ClaudeLogin, claudeHome, codexHome, NO_GIT_DIR } from "@hewntools/cli/builders/cli.ts";
import { makeSecretsFolder, secretsFolder } from "@hewntools/cli/secrets-dir.ts";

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

  test("hewn doctor's check of the network passes in a run's sandbox on this Node: its requests reach Hewn's proxy as written (#182)", { timeout: 90_000 }, async (t) => {
    // It fetches a public page through Hewn's proxy, as doctor's does: without the internet there's nothing to check.
    const online = await fetch("https://example.com", { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then(() => true, () => false);
    if (!online) return t.skip("the internet can't be reached from here");
    // The real probe, its script and all: on a current Node 24 the sandbox's NODE_USE_ENV_PROXY made its request to
    // the proxy throw, and doctor said the sandbox didn't work.
    assert.equal(await probeSandboxNetwork(root), undefined);
  });

  test("reads and writes its workspace", () => {
    assert.equal(run("/bin/cat", [join(opts.workspace, "BUILDER.md")]).stdout, "brief");
    assert.equal(run("/usr/bin/touch", [join(opts.workspace, "src.ts")]).status, 0);
  });

  test("cannot read the rest of the platform home", () => {
    const r = run("/bin/cat", [join(root, "agents.json")]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, mac ? /Operation not permitted/ : /No such file or directory/);
  });

  test("cannot read workerd's secret files where they're kept outside Hewn's home (HEWN_SECRETS_DIR, the runtime folder)", () => {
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

  test("with Hewn's home in the temp folder, nothing above its workspace can be moved, and nothing beside it written", () => {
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

  test("allows nothing it isn't given: the profile denies by default (macOS)", { skip: !mac && "Seatbelt" }, () => {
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

  test("cannot write outside the home either (a program on PATH would run unsandboxed)", { skip: !mac && "bubblewrap mounts / read-only" }, () => {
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

  test("no system service that would fetch for a run: the certificate trust service and the name resolver are closed", { skip: !mac && "macOS's services" }, () => {
    const allowed = builderProfile(opts).split("\n").filter((l) => l.startsWith("(allow mach-lookup")).join(" ");
    for (const s of ["com.apple.trustd", "com.apple.trustd.agent", "com.apple.dnssd.service", "com.apple.SystemConfiguration.DNSConfiguration"]) assert.ok(!allowed.includes(`"${s}"`), s);
    assert.ok(!builderProfile(opts).includes("mDNSResponder"), "the name resolver's socket");
  });

  test("Hewn's backups are closed wherever they are, even inside a folder a run may read; so are your other folders", () => {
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

  test("Hewn's home inside a folder a run may read stays closed; the run's own folders in it work", () => {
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

  test("every copy of Hewn's home stays closed: a restore's, backup folders one inside another, an install in the home", () => {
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

  test("Homebrew's data (its services') is closed; its programs aren't", { skip: !existsSync("/opt/homebrew/var") && "no Homebrew data here" }, () => {
    assert.notEqual(run("/bin/ls", ["/opt/homebrew/var"]).status, 0);
    assert.equal(run("/bin/ls", ["/opt/homebrew/bin"]).status, 0);
  });

  test("on Linux a run sees only the system's folders, its tools and its own of the machine", { skip: mac && "Seatbelt (the profile test above)" }, () => {
    const seen = run("/bin/ls", ["-A", "/"]).stdout.split("\n").filter(Boolean);
    const top = (p: string) => realpathSync(p).split("/")[1];
    const allowed = new Set(["usr", "bin", "sbin", "lib", "lib32", "lib64", "libx32", "etc", "nix", "dev", "proc", "tmp", "var", "run", top(opts.workspace), ...(existsSync("/home/linuxbrew/.linuxbrew") ? ["home"] : [])]);
    assert.deepEqual(seen.filter((e) => !allowed.has(e)), [], seen.join(" "));
    assert.notEqual(run("/bin/ls", [homedir()]).status, 0, "your home isn't there");
  });

  test("another terminal of yours can't be opened from a run", { skip: !mac && "bubblewrap gives a run its own /dev" }, () => {
    const uid = process.getuid?.();
    const tty = readdirSync("/dev").map((n) => `/dev/${n}`).find((p) => /^\/dev\/ttys\d+$/.test(p) && statSync(p).uid === uid);
    if (!tty) return;
    // Opened for reading and writing without reading (a read would wait for a key).
    assert.notEqual(run("/bin/sh", ["-c", `: <> ${tty}`]).status, 0, tty);
  });

  test("an install opened again is its package's folder, never one holding your home, a closed folder or a login", () => {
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

  test("Codex's PATH: its folders and their programs' packages, never the folder above one", () => {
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
  const fake = (blob: ClaudeLogin["blob"]) => ({ store: { read: (): ClaudeLogin => ({ blob, file: "/nowhere" }) } });
  const later = Date.now() + 8 * 3600_000;
  const yours = { claudeAiOauth: { accessToken: "a1", refreshToken: "r1", expiresAt: later, scopes: ["user:inference"], subscriptionType: "max", rateLimitTier: "x" }, mcpOAuth: { hewn: { accessToken: "HEWN-TOKEN" } } };

  test("gets your access token only: never the refresh token or your MCP tokens; the dir goes after the run, and nothing comes back", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-1");
    const home = claudeHome(dir, fake(structuredClone(yours)).store);
    assert.equal(home.env.CLAUDE_CONFIG_DIR, dir);
    assert.equal(home.env.GIT_DIR, NO_GIT_DIR, "no git repository (its git runs in the workspace the build writes)");
    const given = JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8"));
    assert.deepEqual(given, { claudeAiOauth: { accessToken: "a1", expiresAt: later, scopes: ["user:inference"], subscriptionType: "max" } });
    assert.ok(!JSON.stringify(given).includes("r1") && !JSON.stringify(given).includes("HEWN-TOKEN"));
    home.done();
    assert.ok(!existsSync(dir), "login copy deleted");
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
    claudeHome(dir, f.store, { keepSessions: true });
    assert.ok(existsSync(join(dir, ".credentials.json")));
  });

  test("a sign-in with under 20 minutes left stops the build, saying to renew it", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-5");
    assert.throws(() => claudeHome(dir, fake({ claudeAiOauth: { ...yours.claudeAiOauth, expiresAt: Date.now() + 10 * 60_000 } }).store), /Claude Code's sign-in runs out within 20 minutes: use Claude Code yourself once to renew it/);
    claudeHome(join(mkdtempSync(join(tmpdir(), "cc-home-")), "b-6"), fake({ claudeAiOauth: { ...yours.claudeAiOauth, expiresAt: Date.now() + 30 * 60_000 } }).store).done();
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


  test("Codex: a link where its login goes is replaced, not written through; a link left in its place isn't copied back over yours", () => {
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
  // Claude Code's intake's is the longest: at 53 bytes, that one alone is over 107.
  const at53 = "/" + "h".repeat(52);
  const sock = (own: string) => Buffer.byteLength(join(at53, "builder-home", ...own.split("/"), ".hewn-egress.sock"));
  assert.deepEqual(RUN_STATES.map(sock).sort((a, b) => b - a), [108, 107, 104, 104]);
  assert.match(egressPathTooLong(at53, "linux") ?? "", /\(108 bytes, at most 107\)/);
  assert.equal(egressPathTooLong("/" + "h".repeat(51), "linux"), undefined);
  assert.equal(egressPathTooLong(at53, "darwin"), undefined, "macOS runs reach the proxy on a loopback port");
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
