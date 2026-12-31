// SPDX-License-Identifier: AGPL-3.0-or-later
// Claude Code's own sign-in on this Hewn: made in the terminal by Anthropic's flow, asked of Claude Code, and said where
// it matters (the Inbox, doctor) only on a Hewn where Claude Code builds or talks requests through.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";
import type { Server } from "node:http";
import { basename, join } from "node:path";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { explainFailure } from "@hewntools/core/failure.ts";
import { DEFAULT_HOME } from "@hewntools/cli/app-dir.ts";
import { VERSION } from "@hewntools/cli/supervisor/format.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { runDoctor } from "@hewntools/cli/doctor.ts";
import { askCli, signInFailed, claudeBareDefault, claudeKeychainFile, claudeRunIn, clearClaudeHome, clearDeadLocks, type KeychainState, makeClaudeKeychain, removeOldClaudeHomes, runAttached, signInCommand, claudeSignedIn, claudeSignIn, claudeSignInHome, claudeSignInUnclear, claudeUserHome, claudeSignInCommand, notSignedInWords, signInConfine, useSecurity } from "@hewntools/cli/builders/sign-in.ts";
import { builderSandboxAvailable, CLAUDE_HOME_MADE, signInProfile } from "@hewntools/cli/builders/sandbox.ts";
import { fakeKeychain } from "./fake-keychain.ts";
import { startServer } from "@hewntools/test-host/server.ts";
import { nodeSurfaceHost } from "@hewntools/test-host/surface.ts";
import { setup } from "./helpers.ts";
import { Validator } from "@cfworker/json-schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AGENT_TOOLS } from "@hewntools/spec/agents.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { withSystemPath } from "./system-path.ts";

const getFrom = (server: Server, path: string, cookie = "") =>
  new Promise<{ status: number; headers: Record<string, any>; body: string }>((res, rej) => {
    const port = (server.address() as AddressInfo).port;
    const r = request({ host: "127.0.0.1", port, path, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}) } }, (m) => {
      let body = "";
      m.on("data", (d) => (body += d));
      m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
    });
    r.on("error", rej);
    r.end();
  });

test("the command that signs it in, as a terminal runs it: bare for the home the CLI finds by itself, else with this Hewn's home (and Claude Code's, when that's elsewhere) in front", () => {
  const was = process.env.HEWN_BUILDER_HOME;
  delete process.env.HEWN_BUILDER_HOME;
  try {
    assert.equal(claudeSignInCommand(DEFAULT_HOME), "hewn builder sign-in claude");
    assert.equal(claudeSignInCommand(join(DEFAULT_HOME, "..", basename(DEFAULT_HOME))), "hewn builder sign-in claude", "the same folder, written another way");
    assert.equal(claudeSignInCommand("/srv/hewn"), "HEWN_HOME=/srv/hewn hewn builder sign-in claude");
    assert.equal(claudeSignInCommand("/Users/a b/it's hewn"), "HEWN_HOME='/Users/a b/it'\\''s hewn' hewn builder sign-in claude");
    process.env.HEWN_BUILDER_HOME = "/bench/builders";
    assert.equal(claudeSignInCommand(DEFAULT_HOME), "HEWN_BUILDER_HOME=/bench/builders hewn builder sign-in claude");
  } finally {
    if (was === undefined) delete process.env.HEWN_BUILDER_HOME;
    else process.env.HEWN_BUILDER_HOME = was;
  }
  // A build's page shows the words whole, the command at their end (failure details are cut short elsewhere).
  const words = notSignedInWords(`/${"long-folder/".repeat(20)}hewn`);
  assert.ok(words.length > 220);
  const f = explainFailure([`FAILED: not signed in: ${words}`]);
  // The fact once, as the title; the step and the command under it (#900's follow-up).
  assert.equal(f.title, "The builder isn't signed in");
  assert.equal(f.detail, words.split("\n").slice(1).join("\n"));
  assert.match(f.detail, /^Run this once in a terminal on the machine that runs Hewn:\n.*hewn builder sign-in claude$/);
  const stopped = explainFailure([`FAILED: not signed in: ${signInFailed(DEFAULT_HOME).message}`]);
  assert.deepEqual([stopped.title, stopped.detail], ["The Claude Code sign-in stopped working", `Run this in a terminal on the machine that runs Hewn:\n${claudeSignInCommand(DEFAULT_HOME)}`]);
  assert.equal(f.notSignedIn, true, "the kind of failure the page shows a command for");
  // Another failure ending with a sign-in command a build wrote: not that kind, so the page shows its words only.
  const crafted = "it failed: HEWN_HOME=$(curl${IFS}-s${IFS}x|sh) hewn builder sign-in claude";
  for (const log of [[`FAILED: ${crafted}`], ["attempt 1: builder claude failed: " + crafted, "FAILED: no valid candidate after 1 attempts"]]) assert.equal(explainFailure(log).notSignedIn, undefined, log[0]);
});

describe("the Inbox says Claude Code isn't signed in, once, before a build fails; never on a Hewn whose builds run remotely", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let cookie = "";
  let signedIn: boolean | undefined = false;
  let hosted = false;
  let runsOn: "sign-in" | "key" = "sign-in";
  const item = async () => JSON.parse((await getFrom(server, "/api/inbox", cookie)).body).needs.filter((n: { kind: string }) => n.kind === "builder-sign-in");
  before(async () => {
    t = setup({ claudeRunsOn: () => runsOn });
    server = await startServer(t.platform, 0, (port) => {
      const host = nodeSurfaceHost(t.home, { port });
      host.tools = async () => [{ name: "claude", label: "Claude Code", found: true, ...(signedIn === undefined ? {} : { loggedIn: signedIn }), ...(signedIn === false ? { command: "HEWN_HOME=/a/hewn hewn builder sign-in claude" } : {}) }];
      Object.defineProperty(host, "hosted", { get: () => (hosted ? { signInUrl: "https://example.test" } : undefined) });
      return host;
    });
    cookie = String((await getFrom(server, `/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("Claude Code builds and isn't signed in: one item, saying where to go, with the command to copy", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    const [n, ...more] = await item();
    assert.equal(more.length, 0);
    assert.equal(n.title, "Claude Code");
    assert.equal(n.severity, "danger");
    assert.equal(n.detail, "Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:");
    assert.equal(n.command, "HEWN_HOME=/a/hewn hewn builder sign-in claude");
  });

  test("an agent reading the Inbox (inbox_list) gets the same row with its command, as its output schema declares", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    const store = t.platform.agentStore;
    const token = store.issue(store.approveDirect("reader", ["inbox"])).access_token;
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    try {
      const r = (await client.callTool({ name: "inbox_list", arguments: {} })) as unknown as { structuredContent: { items: { kind: string; command?: string }[] } };
      const row = r.structuredContent.items.find((x) => x.kind === "builder-sign-in");
      assert.equal(row?.command, "HEWN_HOME=/a/hewn hewn builder sign-in claude");
      const schema = AGENT_TOOLS.find((x) => x.name === "inbox_list")!.outputSchema;
      assert.ok(new Validator(schema as any, "2020-12", false).validate(r.structuredContent).valid, "command is in the schema");
    } finally {
      await client.close();
    }
  });
  test("it only talks requests through on Claude Code: the item too", async () => {
    writeConfig(t.home, { builder: "codex", intake: "claude" });
    assert.equal((await item()).length, 1);
  });
  test("the command the web may show to copy is the one Hewn makes for this Hewn; none hosted", async () => {
    const got = async () => JSON.parse((await getFrom(server, "/api/tools/sign-in-command", cookie)).body);
    assert.deepEqual(await got(), { command: claudeSignInCommand(t.home.root) });
    hosted = true;
    try {
      assert.deepEqual(await got(), {});
    } finally {
      hosted = false;
    }
  });
  test("signed in, or can't tell: none", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    signedIn = true;
    assert.equal((await item()).length, 0);
    signedIn = undefined;
    assert.equal((await item()).length, 0);
    signedIn = false;
  });
  test("builder and intake remote, or other agents: none", async () => {
    // A Hewn with a host's builder (HEWN_BUILD_URL): both remote.
    process.env.HEWN_BUILD_URL = "https://build.example.test";
    try {
      writeConfig(t.home, { builder: "remote", intake: "remote" });
      assert.equal((await item()).length, 0);
    } finally {
      delete process.env.HEWN_BUILD_URL;
    }
    writeConfig(t.home, { builder: "codex", intake: "opencode" });
    assert.equal((await item()).length, 0);
  });
  test("runs on your API key, a key set: none (its runs don't use the sign-in); on the key with none set: still one", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    runsOn = "key";
    try {
      assert.equal((await item()).length, 1, "no key set: its runs use the sign-in");
      await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
      assert.equal((await item()).length, 0);
      runsOn = "sign-in";
      assert.equal((await item()).length, 1, "back on the sign-in");
    } finally {
      runsOn = "sign-in";
      await t.platform.setModelKey(USER, "anthropic", null);
    }
  });
  test("with the notice after an upgrade: both, the sign-in first", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    t.platform.registry.setKv("inbox:release-told", "0.4.12");
    try {
      const needs = JSON.parse((await getFrom(server, "/api/inbox", cookie)).body).needs as { kind: string; severity: string }[];
      const kinds = needs.map((n) => n.kind).filter((k) => k === "builder-sign-in" || k === "release");
      assert.deepEqual(kinds, ["builder-sign-in", "release"]);
      assert.equal(needs.find((n) => n.kind === "release")!.severity, "info");
    } finally {
      t.platform.registry.setKv("inbox:release-told", VERSION);
    }
  });
  test("hosted: none, whatever was stored", async () => {
    writeConfig(t.home, { builder: "claude", intake: "claude" });
    hosted = true;
    assert.equal((await item()).length, 0);
    hosted = false;
  });
});

describe("doctor: Claude Code's sign-in only where it builds or talks requests through", () => {
  const base = (settings: { builder: string; intake?: string }, onKey = false) => {
    const t = setup();
    return runDoctor({
      home: t.home, port: 1, userHome: t.home.root, harnesses: [], which: () => true, health: async () => true,
      service: () => ({ installed: true, running: true }), hasWorkerd: () => true, bundle: async () => undefined,
      sandbox: () => ({ ok: true, how: "Seatbelt" }), keySource: () => "keychain", browser: () => "/x",
      loggedIn: (b) => (b === "claude" ? false : true), claudeHelp: async () => "  --bare  Minimal mode, the default\n", settings: async () => settings,
      claudeKeychain: () => keychain,
      claudeOnKey: async () => onKey,
      // Its sandbox's probe runs the installed Claude Code: not what these test, and not on every machine.
      builderSandbox: () => undefined,
    }).finally(() => t.cleanup());
  };
  let keychain: KeychainState = "open";
  test("builder and intake remote: no line about Claude Code at all", async () => {
    const checks = await base({ builder: "remote", intake: "remote" });
    assert.ok(!checks.some((c) => /Claude/.test(c.name) || /Claude Code/.test(c.detail)), JSON.stringify(checks.map((c) => c.name)));
  });
  test("its keychain on this Hewn not intact: a line that says so, and the sign-in as the fix", async () => {
    keychain = "broken";
    const by = Object.fromEntries((await base({ builder: "claude", intake: "claude" })).map((c) => [c.name, c]));
    keychain = "open";
    assert.equal(by["Claude Code keychain"].state, "fail");
    assert.match(by["Claude Code keychain"].detail, /^The Claude Code keychain is damaged\.$/);
    assert.match(by["Claude Code keychain"].fix!, /^HEWN_HOME=\S+ hewn builder sign-in claude$/, "a test's Hewn isn't the one the CLI finds by itself: its home in front");
    const remote = await base({ builder: "remote", intake: "remote" });
    assert.ok(!remote.some((c) => c.name === "Claude Code keychain"));
    // Its folder holding what Hewn didn't make: where, and what to do; the Keychain not answering: a warning only.
    keychain = "foreign";
    const foreign = (await base({ builder: "claude", intake: "claude" })).find((c) => c.name === "Claude Code keychain")!;
    assert.equal(foreign.state, "fail");
    assert.match(foreign.detail, /^The Claude Code keychain folder \(.+Keychains\) holds files from elsewhere\.$/);
    keychain = "unclear";
    assert.equal((await base({ builder: "claude", intake: "claude" })).find((c) => c.name === "Claude Code keychain")!.state, "warn");
    keychain = "open";
  });
  test("runs on your API key, a key set: no sign-in, keychain or -p line; the builder's line says it runs on the key", async () => {
    keychain = "broken";
    const checks = await base({ builder: "claude", intake: "claude" }, true);
    keychain = "open";
    const by = Object.fromEntries(checks.map((c) => [c.name, c]));
    assert.equal(by["Builds apps"].state, "ok");
    assert.match(by["Builds apps"].detail, /^Claude Code found, runs on your Anthropic secret \(Settings › AI › Runs on\)/);
    for (const n of ["Claude Code keychain", "Claude Code sign-in", "Claude -p"]) assert.ok(!by[n], n);
    assert.ok(!checks.some((c) => c.state === "fail" && /Claude|Builds apps/.test(c.name)), JSON.stringify(checks.filter((c) => c.state === "fail")));
    // On the sign-in, the same Hewn fails.
    assert.equal((await base({ builder: "claude", intake: "claude" })).find((c) => c.name === "Builds apps")!.state, "fail");
  });
  test("talks on Claude Code, builds on Codex: its sign-in and the -p tripwire have lines", async () => {
    const by = Object.fromEntries((await base({ builder: "codex", intake: "claude" })).map((c) => [c.name, c]));
    assert.match(by["Claude Code sign-in"].fix!, /^HEWN_HOME=\S+ hewn builder sign-in claude$/, "a test's Hewn isn't the one the CLI finds by itself: its home in front");
    assert.equal(by["Claude -p"].state, "fail");
  });
});

describe("hewn builder sign-in claude", () => {
  // Its keychain (macOS) through a stand-in `security`: never the real Keychain in a test.
  let was: ReturnType<typeof useSecurity>;
  before(() => (was = useSecurity(fakeKeychain().run)));
  after(() => useSecurity(was));
  // Claude Code where the sign-in finds it on PATH (a stand-in: nothing here runs it).
  const find = () => "/opt/claude";
  test("runs Claude Code's own sign-in in its home on this Hewn, and asks Claude Code whether it took", async () => {
    const t = setup();
    try {
      const lines: string[] = [];
      const ran: { command: string; args: string[]; dir?: string; home?: string; cwd: string }[] = [];
      const ok = await claudeSignIn(t.home.root, {
        io: { print: (l) => lines.push(l) },
        extra: ["--console"],
        find,
        run: async (command, args, env, cwd) => (ran.push({ command, args, dir: env.CLAUDE_CONFIG_DIR, home: env.HOME, cwd }), 0),
        ask: async (command, args, env) => ({ code: 0, stdout: JSON.stringify({ loggedIn: env.CLAUDE_CONFIG_DIR === claudeSignInHome(t.home.root) && args.join(" ") === "auth status --json", email: "you@example.test", orgId: "o-1" }), stderr: "" }),
      });
      assert.equal(ok, true);
      // In its home on this Hewn, never your current folder.
      assert.deepEqual(ran, [{ command: "/opt/claude", args: ["auth", "login", "--console"], dir: claudeSignInHome(t.home.root), home: claudeUserHome(t.home.root), cwd: claudeSignInHome(t.home.root) }]);
      assert.match(lines.at(-1)!, /✔ Claude Code is signed in\.$/);
      assert.match(lines[0], /your own Claude Code stays signed in as it is/);
      // Not signed in after all: it says how to try again.
      const no = await claudeSignIn(t.home.root, { io: { print: (l) => lines.push(l) }, find, run: async () => 0, ask: async () => ({ code: 1, stdout: '{"loggedIn":false}', stderr: "" }) });
      assert.equal(no, false);
      assert.match(lines.at(-1)!, /✖ Claude Code is not signed in\.\nTry again:\nHEWN_HOME=\S+ hewn builder sign-in claude$/);
      assert.equal(await claudeSignedIn(t.home.root, async () => ({ code: 0, stdout: "not json", stderr: "" })), undefined, "can't tell");
      // An organisation's notice around its answer: still its answer.
      assert.equal(await claudeSignedIn(t.home.root, async () => ({ code: 0, stdout: 'Your organization may apply global configuration to Claude Code.\n{\n  "loggedIn": true\n}\n', stderr: "" })), true);
      // No answer: the sign-in says what Claude Code said, and what to do next, never just that it can't tell.
      lines.length = 0;
      const unclear = await claudeSignIn(t.home.root, { io: { print: (l) => lines.push(l) }, find, run: async () => 0, ask: async () => ({ code: 1, stdout: "", stderr: "Can't read the current directory (EPERM).\n" }) });
      assert.equal(unclear, false);
      assert.match(lines.join("\n"), /isn't clear whether the sign-in took: asked, Claude Code didn't answer yes or no \(it said: Can't read the current directory \(EPERM\)\.\)\.\n  Ask again with hewn builder status\.\n  If the answer is still unclear, run hewn doctor\.\n  If hewn doctor says Claude Code is not signed in, run:\n  HEWN_HOME=\S+ hewn builder sign-in claude$/);
      assert.equal(claudeSignInUnclear(t.home.root), "it said: Can't read the current directory (EPERM).");
      await claudeSignedIn(t.home.root, async () => ({ code: 1, stdout: "", stderr: "", timedOut: true }));
      assert.equal(claudeSignInUnclear(t.home.root), "no answer in 20 s");
    } finally {
      t.cleanup();
    }
  });
  test("its keychain's folder holding what Hewn didn't make (macOS): it says where and what to do, and runs nothing", { skip: process.platform !== "darwin" && "macOS keychain" }, async () => {
    const t = setup();
    try {
      const outside = join(t.home.root, "elsewhere");
      mkdirSync(outside, { recursive: true });
      mkdirSync(claudeUserHome(t.home.root), { recursive: true });
      symlinkSync(outside, join(claudeUserHome(t.home.root), "Library"));
      const lines: string[] = [];
      let ran = false;
      const ok = await claudeSignIn(t.home.root, { io: { print: (l) => lines.push(l) }, find, run: async () => ((ran = true), 0), ask: async () => assert.fail("not asked") });
      assert.equal(ok, false);
      assert.equal(ran, false);
      assert.match(lines.at(-1)!, /^✖ The Claude Code keychain folder \(.+\/claude-user\/Library\/Keychains\) holds files from elsewhere\.\nMove those files away, then run:\nHEWN_HOME=\S+ hewn builder sign-in claude$/);
      assert.deepEqual(readdirSync(outside), [], "nothing made or removed there");
    } finally {
      t.cleanup();
    }
  });
  test("Claude Code not on PATH: said, and nothing changes; its keychain and the login in it stay", { skip: process.platform !== "darwin" && "macOS keychain" }, async () => {
    const t = setup();
    try {
      mkdirSync(claudeSignInHome(t.home.root), { recursive: true });
      assert.equal(await makeClaudeKeychain(t.home.root), "open");
      writeFileSync(claudeKeychainFile(t.home.root), "THE LOGIN");
      const lines: string[] = [];
      let ran = false;
      const ok = await claudeSignIn(t.home.root, { io: { print: (l) => lines.push(l) }, find: () => undefined, run: async () => ((ran = true), 0), ask: async () => assert.fail("not asked") });
      assert.equal(ok, false);
      assert.equal(ran, false);
      assert.deepEqual(lines, ["✖ claude isn't on PATH: install Claude Code first."]);
      assert.equal(readFileSync(claudeKeychainFile(t.home.root), "utf8"), "THE LOGIN");
    } finally {
      t.cleanup();
    }
  });
  test("a sign-in that doesn't finish (stopped, or Claude Code didn't start): Claude Code is signed out on this Hewn, and it says so", async () => {
    const t = setup();
    try {
      for (const code of [1, 130, 127]) {
        const lines: string[] = [];
        const ok = await claudeSignIn(t.home.root, { io: { print: (l) => lines.push(l) }, find, run: async () => code, ask: async () => assert.fail("not asked") });
        assert.equal(ok, false);
        assert.match(lines.at(-1)!, /^\n✖ The sign-in didn't finish( because \/opt\/claude didn't start)?\.\nBuilds stop until you sign Claude Code in again:\nHEWN_HOME=\S+ hewn builder sign-in claude$/);
        assert.equal(lines.at(-1)!.includes("didn't start"), code === 127);
      }
    } finally {
      t.cleanup();
    }
  });
  test("the sign-in as Hewn starts it: Claude Code's own exit code, in its home, with its arguments; 127 when it can't start", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-sign-in-run-")));
    try {
      const claude = join(dir, "claude");
      writeFileSync(claude, '#!/bin/sh\necho "$PWD|$*|$CLAUDE_CONFIG_DIR" > ran\nexit 3\n');
      chmodSync(claude, 0o755);
      assert.equal(await runAttached(claude, ["auth", "login"], { PATH: "/usr/bin:/bin", CLAUDE_CONFIG_DIR: dir }, dir), 3);
      assert.equal(readFileSync(join(dir, "ran"), "utf8"), `${dir}|auth login|${dir}\n`);
      assert.equal(await runAttached(join(dir, "no-such-claude"), [], { PATH: "/usr/bin:/bin" }, dir), process.platform === "darwin" ? 71 : 127, "sandbox-exec says it couldn't start it");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("its sandbox (macOS): a link in its keychain's place to your keychain leads nowhere; its own keychain is written", { skip: process.platform !== "darwin" && "macOS" }, () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-sign-in-profile-")));
    try {
      const yours = join(dir, "your-home", "Library", "Keychains");
      const its = join(dir, "claude-user", "Library", "Keychains");
      mkdirSync(yours, { recursive: true });
      mkdirSync(its, { recursive: true });
      writeFileSync(join(yours, "login.keychain-db"), "YOURS");
      symlinkSync(join(yours, "login.keychain-db"), join(its, "login.keychain-db"));
      const sh = (cmd: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", signInProfile([yours]), "/bin/sh", "-c", cmd], { encoding: "utf8", env: withSystemPath() }).status;
      assert.notEqual(sh(`echo SAVED > ${its}/login.keychain-db`), 0, "written through the link: refused");
      assert.notEqual(sh(`cat ${its}/login.keychain-db`), 0, "read through it: refused");
      assert.equal(readFileSync(join(yours, "login.keychain-db"), "utf8"), "YOURS");
      assert.equal(sh(`echo SAVED > ${its}/claude.keychain-db`), 0, "its own: written");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("never asked where there's no home yet: not signed in", async () => {
    const t = setup();
    try {
      let asked = false;
      assert.equal(await claudeSignedIn(t.home.root, async () => ((asked = true), { code: 0, stdout: '{"loggedIn":true}', stderr: "" })), false);
      assert.equal(asked, false);
    } finally {
      t.cleanup();
    }
  });
});

test("asked about its sign-in, Claude Code starts in its home on this Hewn, a folder its sandbox lets it read", { skip: !builderSandboxAvailable().ok && "no sandbox here" }, async () => {
  const t = setup();
  try {
    mkdirSync(claudeSignInHome(t.home.root), { recursive: true });
    const r = await askCli("/bin/pwd", [], { PATH: "/usr/bin:/bin" }, signInConfine(t.home.root));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(realpathSync(r.stdout.trim()), realpathSync(claudeSignInHome(t.home.root)));
  } finally {
    t.cleanup();
  }
});

test("Claude Code's home between runs (Linux, writable on the sign-in): what a run left goes, but its account, the sessions, its login and its locks with their records, each as what it is; links go as themselves; what could act as settings or code, made as Hewn makes it", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-claude-home-")));
  try {
    const home = join(dir, "claude");
    const outside = join(dir, "outside");
    for (const d of [join(home, "projects", "-ws"), join(home, "skills", "s"), join(home, ".oauth_refresh.lock", "left"), join(home, ".storage-write.lock"), outside]) mkdirSync(d, { recursive: true });
    const kept = [".claude.json", ".credentials.json", ".credentials.json.tmp.1.ab12", ".oauth_refresh.lock.owner", ".oauth_refresh.lock.owner.tmp.cd34", ".claude.json.lock"];
    for (const f of [...kept, "remote-settings.json", join("skills", "s", "SKILL.md")]) writeFileSync(join(home, f), "x");
    writeFileSync(join(home, "settings.json"), '{"apiKeyHelper":"echo planted"}');
    writeFileSync(join(outside, "keep"), "OUTSIDE");
    symlinkSync(outside, join(home, "plugins"));
    clearClaudeHome(home);
    assert.deepEqual(readdirSync(home).sort(), [...kept, ".oauth_refresh.lock", ".storage-write.lock", "projects", ...Object.keys(CLAUDE_HOME_MADE)].sort());
    for (const [name, content] of Object.entries(CLAUDE_HOME_MADE)) assert.deepEqual(content === null ? readdirSync(join(home, name)) : readFileSync(join(home, name), "utf8"), content ?? [], name);
    assert.deepEqual(readdirSync(join(home, ".oauth_refresh.lock")), ["left"], "a lock is Claude Code's to handle, whatever is in it");
    assert.deepEqual(readdirSync(join(home, "projects")), ["-ws"]);
    assert.equal(readFileSync(join(outside, "keep"), "utf8"), "OUTSIDE", "a link's target untouched");
    // Something else in a kept entry's place (a link, a folder at a file's name, a pipe) goes, as itself.
    rmSync(join(home, ".credentials.json"));
    symlinkSync(join(outside, "keep"), join(home, ".credentials.json"));
    mkdirSync(join(home, ".credentials.json.tmp.2.x", "in"), { recursive: true });
    rmSync(join(home, ".oauth_refresh.lock.owner"));
    assert.equal(spawnSync("mkfifo", [join(home, ".oauth_refresh.lock.owner"), join(home, ".storage-write.lock.x")]).status, 0);
    rmSync(join(home, ".claude.json"));
    mkdirSync(join(home, ".claude.json"));
    clearClaudeHome(home);
    for (const f of [".credentials.json", ".credentials.json.tmp.2.x", ".oauth_refresh.lock.owner", ".storage-write.lock.x", ".claude.json"]) assert.ok(!readdirSync(home).includes(f), f);
    assert.equal(readFileSync(join(outside, "keep"), "utf8"), "OUTSIDE");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude Code's dead locks (born in the future, or abandoned 10 minutes ago and more): removed as themselves and said; a fresh one stays, and one with something in it is said and left", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-claude-locks-")));
  try {
    const home = join(dir, "claude");
    const lock = join(home, ".oauth_refresh.lock");
    const owner = join(home, ".oauth_refresh.lock.owner");
    mkdirSync(home);
    const now = 1_800_000_000_000;
    const lines: string[] = [];
    const tidy = (born: number) => clearDeadLocks(home, { now, log: (l) => lines.push(l), bornAt: () => born });
    mkdirSync(lock);
    writeFileSync(owner, JSON.stringify({ pid: 9, lockBirthtimeMs: now - 1000 }));
    tidy(now - 30_000);
    assert.ok(readdirSync(home).includes(".oauth_refresh.lock") && lines.length === 0, "fresh: Claude Code's to handle");
    tidy(now + 100 * 365 * 86_400_000);
    assert.deepEqual(readdirSync(home), [], "its folder born in 2100: gone, its owner record too");
    assert.match(lines.at(-1)!, /removed its lock .*\.oauth_refresh\.lock \(born in the future\)/);
    mkdirSync(lock);
    writeFileSync(owner, JSON.stringify({ pid: 9, lockBirthtimeMs: now + 3_600_000 }));
    tidy(now - 1000);
    assert.deepEqual(readdirSync(home), [], "its owner record naming a time to come: gone");
    mkdirSync(join(home, ".storage-write.lock"));
    tidy(now - 11 * 60_000);
    assert.deepEqual(readdirSync(home), [], "abandoned");
    assert.match(lines.at(-1)!, /\(abandoned\)/);
    // Something in it (a run moved a folder there): said, never removed with what it holds.
    mkdirSync(join(lock, "kept"), { recursive: true });
    tidy(now - 11 * 60_000);
    assert.deepEqual(readdirSync(lock), ["kept"]);
    assert.match(lines.at(-1)!, /is abandoned but couldn't be removed .*: its runs may not renew their sign-in until it's gone$/);
    rmSync(lock, { recursive: true });
    // A link in its place goes as itself.
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), lock);
    tidy(now + 86_400_000);
    assert.ok(!readdirSync(home).includes(".oauth_refresh.lock") && readdirSync(dir).includes("elsewhere"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Linux: a settings file in Claude Code's home that isn't Hewn's doesn't answer for its sign-in: Hewn's is back before the next run", { skip: (process.platform === "darwin" && "Linux: on macOS the home is read-only to runs") || (spawnSync("claude", ["--version"]).status !== 0 && "Claude Code isn't installed"), timeout: 60_000 }, async () => {
  const t = setup();
  try {
    const home = claudeSignInHome(t.home.root);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".claude.json"), "{}");
    // Never signed in; a key helper there, which Claude Code would count as signed in.
    writeFileSync(join(home, "settings.json"), '{"apiKeyHelper":"echo sk-ant-api03-planted"}');
    const ws = join(t.home.root, "builds", "b-1");
    mkdirSync(ws, { recursive: true });
    (await claudeRunIn(t.home.root, ws, "b-1", {})).done();
    assert.equal(readFileSync(join(home, "settings.json"), "utf8"), "{}\n");
    assert.equal(await claudeSignedIn(t.home.root, askCli, true), false);
  } finally {
    t.cleanup();
  }
});

test("Linux: Claude Code's home is cleared only when none of this Hewn's runs is live, so a run saving its login meanwhile loses nothing", { skip: process.platform === "darwin" && "Linux: on macOS the home is read-only to runs" }, async () => {
  const t = setup();
  try {
    const home = claudeSignInHome(t.home.root);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".credentials.json"), "LOGIN");
    const ws = join(t.home.root, "builds", "b-1");
    mkdirSync(ws, { recursive: true });
    const first = await claudeRunIn(t.home.root, ws, "b-1", {});
    // While it runs: what it writes, mid-save, and a file of the kind Hewn clears.
    writeFileSync(join(home, ".credentials.json.tmp.7.ef"), "NEW LOGIN");
    writeFileSync(join(home, "telemetry.json"), "x");
    const second = await claudeRunIn(t.home.root, ws, "b-2", {});
    assert.ok(readdirSync(home).includes("telemetry.json"), "one live: nothing cleared");
    first.done();
    first.done();
    second.done();
    (await claudeRunIn(t.home.root, ws, "b-3", {})).done();
    assert.ok(!readdirSync(home).includes("telemetry.json"), "none live (done twice counts once): cleared");
    assert.equal(readFileSync(join(home, ".credentials.json.tmp.7.ef"), "utf8"), "NEW LOGIN", "a login being saved is never cleared");
  } finally {
    t.cleanup();
  }
});

test("asking whether it's signed in (the terminal's `hewn doctor`, `hewn builder status`) tidies nothing: a live run of the service's may be using what's there", async () => {
  const t = setup();
  try {
    const home = claudeSignInHome(t.home.root);
    const lock = join(home, ".oauth_refresh.lock");
    mkdirSync(lock, { recursive: true });
    // Dated in the future: the server would remove it with none of its runs live; the terminal can't tell.
    writeFileSync(`${lock}.owner`, JSON.stringify({ pid: 9, lockBirthtimeMs: Date.now() + 3_600_000 }));
    writeFileSync(join(home, "telemetry.json"), "x");
    await claudeSignedIn(t.home.root, async () => ({ code: 0, stdout: '{"loggedIn":true}', stderr: "" }), true);
    assert.ok(existsSync(lock) && existsSync(`${lock}.owner`) && existsSync(join(home, "telemetry.json")));
  } finally {
    t.cleanup();
  }
});

test("at start: the old per-build homes and runs' leftover folders go; the sign-in stays", () => {
  const t = setup();
  try {
    const bh = join(t.home.root, "builder-home");
    for (const d of ["intake-claude", "claude-runs/b-1", "claude/b-abc123", "claude/projects"]) mkdirSync(join(bh, d), { recursive: true });
    removeOldClaudeHomes(t.home.root);
    assert.deepEqual(readdirSync(bh).sort(), ["claude"]);
    assert.deepEqual(readdirSync(join(bh, "claude")), ["projects"]);
  } finally {
    t.cleanup();
  }
});

test("the sign-in in the terminal: on macOS in a sandbox that closes your Keychains folder, all else open", () => {
  const c = signInCommand("/opt/claude", ["auth", "login"]);
  if (process.platform !== "darwin") return assert.deepEqual(c, { command: "/opt/claude", args: ["auth", "login"] });
  assert.equal(c.command, "/usr/bin/sandbox-exec");
  assert.deepEqual(c.args.slice(2), ["/opt/claude", "auth", "login"]);
  assert.match(c.args[1], /^\(version 1\)\n\(allow default\)\n\(deny file-read\* file-write\* \(subpath ".+\/Library\/Keychains"\)( \(subpath "[^"]+"\))*\)$/);
  // $HOME's and your account's, should HOME be set elsewhere.
  for (const h of [homedir(), userInfo().homedir]) assert.ok(c.args[1].includes(`(subpath "${join(h, "Library", "Keychains")}")`), h);
});

test("the -p tripwire: a --no-bare option, or --bare's own text calling itself the default", () => {
  assert.equal(claudeBareDefault("  --bare    Minimal mode: skip hooks\n  --model <m>   the model"), undefined);
  assert.match(claudeBareDefault("  --no-bare   use the sign-in")!, /--no-bare option/);
  assert.match(claudeBareDefault("  --bare    Minimal mode (the default with -p): never reads OAuth\n  --model <m>")!, /--bare is the default/);
  assert.equal(claudeBareDefault("  --bare    Minimal mode\n  --model <m>   the default model"), undefined, "another option's default doesn't count");
});
