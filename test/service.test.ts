// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { writeConfig } from "@hewntools/cli/config.ts";
import { formatChecks, runDoctor } from "@hewntools/cli/doctor.ts";
import { busFix, installed, logToFile, plist, replaceConflict, runningBeside, status, stop, systemdUnit, uninstall, usualService, useRunner } from "@hewntools/cli/service.ts";
import { DEFAULT_HOME } from "@hewntools/cli/app-dir.ts";
import { setup } from "./helpers.ts";

describe("service and doctor", () => {
  test("launchd plist: keeps hewn serve alive, passes home/port/PATH, escapes XML", () => {
    const p = plist({ node: "/opt/node", script: "/repo/src/cli.ts", homeRoot: "/data & co", port: 7717, path: "/usr/bin:/opt/bin" });
    assert.match(p, /<key>KeepAlive<\/key><true\/>/);
    assert.match(p, /<string>\/repo\/src\/cli.ts<\/string>\s*<string>serve<\/string>/);
    assert.match(p, /<key>HEWN_HOME<\/key><string>\/data &amp; co<\/string>/);
    assert.match(p, /<key>HEWN_LOG_FILE<\/key><string>\/data &amp; co\/logs\/hewn.log<\/string>/);
    assert.match(p, /<key>PATH<\/key><string>\/usr\/bin:\/opt\/bin<\/string>/);
    assert.doesNotMatch(p, /HEWN_CHANNEL/);
    // Installed with HEWN_CHANNEL=ports: the service keeps it.
    assert.match(plist({ node: "/opt/node", script: "/s", homeRoot: "/h", port: 7717, path: "/usr/bin", ports: true }), /<key>HEWN_CHANNEL<\/key><string>ports<\/string>/);
    assert.match(systemdUnit({ node: "/opt/node", script: "/s", homeRoot: "/h", port: 7717, path: "/usr/bin", ports: true }), /^Environment="HEWN_CHANNEL=ports"$/m);
  });

  test("systemd user unit: restarts always, runs hewn serve with home/port/PATH", () => {
    const u = systemdUnit({ node: "/usr/bin/node", script: "/repo/src/cli.ts", homeRoot: "/home/me/hewn data", port: 7727, path: "/usr/bin" });
    assert.match(u, /^Restart=always$/m);
    assert.match(u, /^ExecStart="\/usr\/bin\/node" --disable-warning=ExperimentalWarning "\/repo\/src\/cli.ts" serve$/m);
    assert.match(u, /^Environment="HEWN_HOME=\/home\/me\/hewn data"$/m);
    assert.match(u, /^Environment="HEWN_PORT=7727"$/m);
    assert.match(u, /^WantedBy=default.target$/m);
    // The installed systemd unit is read back too (for the repoint guard).
    const dir = mkdtempSync(join(tmpdir(), "hewn-unit-"));
    try {
      writeFileSync(join(dir, "hewn.service"), u);
      assert.deepEqual(installed(join(dir, "hewn.service")), { homeRoot: "/home/me/hewn data", port: 7727 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hewn service install sets up this Hewn only for the usual home on the usual port (Get started shows it then)", () => {
    assert.equal(usualService(DEFAULT_HOME, 7717), true);
    assert.equal(usualService(DEFAULT_HOME, 7800), false);
    assert.equal(usualService(join(tmpdir(), "another-hewn"), 7717), false);
  });

  test("hewn service install and hewn setup's background step stop while a Hewn runs in a terminal or something holds the port", () => {
    const at = { serviceRunning: false, homeRoot: "/home/me/.hewn", port: 7717, answers: false, again: "hewn setup" };
    assert.equal(runningBeside(at), undefined, "nothing runs: the service installs");
    assert.equal(runningBeside({ ...at, serviceRunning: true, pid: 42, answers: true }), undefined, "the service itself runs: it's replaced as before");
    assert.equal(runningBeside({ ...at, pid: 42, answers: true }), "Hewn is running for /home/me/.hewn (pid 42), but not as a service. Stop it first (Ctrl-C in its terminal), then run hewn setup again.");
    assert.equal(runningBeside({ ...at, pid: 42, busLost: true }), undefined, "the service's state can't be read: nothing said");
    assert.equal(runningBeside({ ...at, answers: true, leftover: 77 }), undefined, "this home's workerd left from a stopped run: the service's start stops it");
    assert.equal(runningBeside({ ...at, answers: true, again: "hewn service install" }), "Something answers on port 7717, but not as the Hewn service: another Hewn or another program. Stop it first, or choose another port (HEWN_PORT), then run hewn service install again.");
  });

  test("install won't silently repoint the service at another home or port", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-svc-"));
    const spec = { node: "/opt/node", script: "/repo/src/cli.ts", homeRoot: "/data & co", port: 7717, path: "/usr/bin" };
    try {
      const path = join(dir, "svc.plist");
      assert.equal(installed(path), undefined, "nothing installed");
      writeFileSync(path, plist(spec));
      const current = installed(path);
      assert.deepEqual(current, { homeRoot: "/data & co", port: 7717 }, "reads home and port back, unescaped");
      assert.equal(replaceConflict(current, spec), undefined, "reinstalling the same instance is fine");
      assert.equal(replaceConflict(undefined, spec), undefined, "first install is fine");
      assert.match(replaceConflict(current, { ...spec, homeRoot: "/other" }) ?? "", /installed for \/data & co \(port 7717\); this would move it to \/other.*--force/s);
      assert.match(replaceConflict(current, { ...spec, port: 7737 }) ?? "", /port 7737/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unwritable log file falls back to stderr instead of going silent", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-log-"));
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "");
    const saved = { error: console.error, log: console.log, warn: console.warn };
    const seen: string[] = [];
    console.error = (...a: unknown[]) => seen.push(a.join(" "));
    try {
      logToFile(join(blocker, "logs", "hewn.log"));
      console.error("No agents configured.");
      console.error("second line");
    } finally {
      Object.assign(console, saved);
      rmSync(dir, { recursive: true, force: true });
    }
    assert.match(seen[0], /not writable/, "says why, once");
    assert.deepEqual(seen.slice(1), ["No agents configured.", "second line"]);
  });

  test("log file rotates by size", () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-log-"));
    const saved = { error: console.error, log: console.log, warn: console.warn };
    try {
      logToFile(join(dir, "hewn.log"), 100, 2);
      for (let i = 0; i < 40; i++) console.error(`line ${i} ${"x".repeat(20)}`);
    } finally {
      Object.assign(console, saved);
    }
    assert.ok(existsSync(join(dir, "hewn.log.1")) && existsSync(join(dir, "hewn.log.2")) && !existsSync(join(dir, "hewn.log.3")));
    assert.match(readFileSync(join(dir, "hewn.log"), "utf8"), /line 39/);
    rmSync(dir, { recursive: true, force: true });
  });

  test("doctor: says what's wrong and what to do", async () => {
    const t = setup();
    try {
      // Its own (empty) backup folder: the default sits next to the home, shared by every test under $TMPDIR.
      writeConfig(t.home, { backupDir: mkdtempSync(join(tmpdir(), "hewn-doctor-backups-")) });
      const broken = await runDoctor({
        home: t.home,
        port: 1,
        userHome: t.home.root,
        harnesses: [{ agentId: "codex", label: "Codex", pointerRequired: true, skills: "agents", pointerNote: "", detect: () => true, registered: () => false, steps: () => [], login: () => ["codex"], loginFix: () => "" }],
        which: (bin) => bin === "claude",
        health: async () => false,
        service: () => ({ installed: false, running: false }),
        hasWorkerd: () => true,
        bundle: async () => 'ERROR: Could not resolve "zod/v3"',
        sandbox: () => ({ ok: false, how: "bubblewrap", detail: "bubblewrap isn't installed" }),
        keySource: () => "file",
        browser: () => undefined,
        loggedIn: () => false,
        claudeKeychain: () => "open",
        claudeHelp: async () => "  --bare  Minimal mode, the default for -p\n  --other",
        settings: async () => ({ builder: "claude", intake: "codex" }),
      });
      const by = Object.fromEntries(broken.map((c) => [c.name, c]));
      assert.equal(by.Hewn.state, "fail");
      assert.equal(by.Service.fix, "hewn service install");
      assert.equal(by.Sandbox.state, "fail");
      assert.match(by.Sandbox.fix!, /bubblewrap|sandbox-exec/);
      assert.equal(by["Secrets key"].state, "warn");
      // An older split setting: one line, from the builder (it talks it through too).
      assert.match(by["Builds apps"].detail, /Claude Code isn't signed in on this Hewn: its builds stop until it is/);
      assert.match(by["Builds apps"].fix!, /^HEWN_HOME=\S+ hewn builder sign-in claude$/, "its own sign-in, in the terminal, this Hewn's home in front");
      assert.ok(!by.Builds && !by["Talks it through"], "no line for the old intake setting");
      assert.equal(by["Visual check"].state, "warn");
      assert.equal(by.Codex.state, "warn");
      assert.equal(by.Backups.fix, "hewn backup now");
      assert.match(by.Install.detail, /its own code doesn't build$/);
      assert.equal(by.Install.raw, 'ERROR: Could not resolve "zod/v3"', "the bundler's own words, on a line of their own");
      assert.match(by.Install.fix!, /&& npm ci$/);
      // The tripwire: a Claude Code whose -p would run without the sign-in.
      assert.equal(by["Claude -p"].state, "fail");
      assert.match(by["Claude -p"].detail, /--bare is the default/);
      assert.match(formatChecks(broken), /5 problems, 5 warnings\.$/);

      const healthy = await runDoctor({
        home: t.home,
        port: 1,
        userHome: t.home.root,
        harnesses: [],
        which: () => true,
        health: async () => true,
        control: async () => ({ restarts: 0, keySource: "keychain", sandbox: true }),
        claudeKeychain: () => "open",
        claudeHelp: async () => "  --bare  Minimal mode\n  --other",
        service: () => ({ installed: true, running: true }),
        hasWorkerd: () => true,
        bundle: async () => undefined,
        sandbox: () => ({ ok: true, how: "Seatbelt" }),
        browser: () => "/x/chrome-headless-shell",
        loggedIn: () => true,
        settings: async () => ({ builder: "claude", intake: "claude", jobModels: { builder: { claude: { model: "fable", effort: "high" } } } }),
        builderSandbox: () => undefined,
      });
      assert.deepEqual(healthy.filter((c) => c.state !== "ok").map((c) => c.name), ["Backups"], "only 'no backup yet' remains");
      assert.equal(healthy.find((c) => c.name === "Builder sandbox")?.detail, "Claude Code runs in its sandbox: the internet through Hewn only, nothing on this machine");
      // A CLI update needing something its sandbox doesn't allow: said in words, with what to do.
      const refused = await runDoctor({ home: t.home, port: 1, userHome: t.home.root, harnesses: [], which: () => true, health: async () => false, bundle: async () => undefined, hasWorkerd: () => true, sandbox: () => ({ ok: true, how: "Seatbelt" }), keySource: () => "file", browser: () => "x", loggedIn: () => true, settings: async () => ({ builder: "codex" }), builderSandbox: (cli) => `${cli} --version (Operation not permitted)` });
      const line = refused.find((c) => c.name === "Builder sandbox")!;
      assert.equal(line.state, "fail");
      assert.equal(line.detail, "Codex doesn't run in its sandbox");
      assert.equal(line.raw, "codex --version (Operation not permitted)", "what it answered, on a line of its own");
      assert.match(formatChecks([line]), /Codex doesn't run in its sandbox\n {18}codex --version \(Operation not permitted\)\n {16}→ update Hewn/);
      assert.match(line.fix!, /update Hewn.*or pick another builder in Settings › AI/);
      // On Linux, a Hewn folder too deep for a run's socket: said, with the fix, and the sandbox isn't tried.
      const deepHome = { ...t.home, root: join(t.home.root, "x".repeat(60)) };
      const deep = await runDoctor({ home: deepHome, port: 1, userHome: t.home.root, harnesses: [], which: () => true, health: async () => false, bundle: async () => undefined, hasWorkerd: () => true, sandbox: () => ({ ok: true, how: "bubblewrap" }), platform: "linux", keySource: () => "file", browser: () => "x", loggedIn: () => true, settings: async () => ({ builder: "claude" }), builderSandbox: () => assert.fail("tried") });
      const deepLine = deep.find((c) => c.name === "Builder sandbox")!;
      assert.equal(deepLine.state, "fail");
      assert.match(deepLine.detail, /^the Hewn folder's path is too long for the socket a run reaches the internet through \(\d+ bytes, at most 107\)/);
      assert.match(deepLine.fix!, /HEWN_HOME/);
      // The intake's CLI is tried too, when it's another.
      const tried: string[] = [];
      const both = await runDoctor({ home: t.home, port: 1, userHome: t.home.root, harnesses: [], which: () => true, health: async () => false, bundle: async () => undefined, hasWorkerd: () => true, sandbox: () => ({ ok: true, how: "Seatbelt" }), keySource: () => "file", browser: () => "x", loggedIn: () => true, settings: async () => ({ builder: "claude", intake: "opencode" }), builderSandbox: (cli) => void tried.push(cli) });
      assert.deepEqual(tried, ["claude", "opencode"]);
      assert.match(both.find((c) => c.name === "Builder sandbox")!.detail, /^Claude Code and OpenCode run in their sandbox/);
      // One agent does both: one line, with the model it builds on.
      const builds = healthy.find((c) => c.name === "Builds apps");
      assert.match(builds!.detail, /Claude Code found, signed in on this Hewn · fable, high effort/);
      assert.ok(!healthy.some((c) => c.name === "Builds" || c.name === "Talks it through"));
    } finally {
      t.cleanup();
    }
  });

  test("doctor: who builds tools comes from the running Hewn; not running, it can't be read, and platform.json's isn't named (#325)", async () => {
    const t = setup();
    try {
      writeConfig(t.home, { backupDir: mkdtempSync(join(tmpdir(), "hewn-doctor-backups-")) });
      // What homes up to 0.4.2 stored, or a hand edit: hewn serve never reads it.
      const file = join(t.home.root, "platform.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), builder: "codex", intake: "codex" }));
      const common = { home: t.home, port: 1, userHome: t.home.root, harnesses: [], which: () => true, hasWorkerd: () => true, bundle: async () => undefined, sandbox: () => ({ ok: true, how: "Seatbelt" }) as const, keySource: () => "keychain" as const, browser: () => "/x/chrome-headless-shell", loggedIn: () => true, claudeKeychain: () => "open" as const, claudeHelp: async () => "  --bare  Minimal mode\n", builderSandbox: () => undefined };

      const stopped = await runDoctor({ ...common, health: async () => false });
      const line = stopped.find((c) => c.name === "Builds apps")!;
      assert.equal(line.state, "warn");
      assert.equal(line.detail, "who builds apps and talks requests through can't be read until Hewn is running: it keeps them in its own settings (Settings › AI)");
      assert.equal(line.fix, "start Hewn (hewn serve), then run hewn doctor again");
      assert.ok(!/codex/i.test(JSON.stringify(stopped)), "nothing from platform.json's builder or intake");
      assert.ok(!stopped.some((c) => c.name === "Builder sandbox" || c.name.startsWith("Claude")), "no check that needs to know which agent");

      // Not serving, but supervisor.json left behind (a Hewn that died) or the supervisor up without workerd: settings throws,
      // or answers without a builder. The same line, not a stack trace or "undefined isn't on PATH".
      for (const settings of [async () => Promise.reject(new Error("fetch failed")), async () => ({ error: "workerd isn't running" }) as never]) {
        const left = await runDoctor({ ...common, health: async () => false, settings });
        assert.equal(left.find((c) => c.name === "Builds apps")!.detail, line.detail);
      }

      // Something answers on the port, but this home has no supervisor.json (another Hewn, another home): said as that,
      // with what helps, not "run again" (#325's follow-up).
      const other = await runDoctor({ ...common, health: async () => true });
      const hewnLine = other.find((c) => c.name === "Hewn")!;
      // A warning: this home's own Hewn looks the same for a moment while it starts or stops.
      assert.equal(hewnLine.state, "warn");
      assert.equal(hewnLine.detail, `something answers on port 1, but not as this home's Hewn (${t.home.root} has no running supervisor): another Hewn or program holds the port, or this one is starting or stopping`);
      assert.equal(hewnLine.fix, "run hewn doctor again in a moment; if it says this again, stop what holds the port, or start this one on another port (HEWN_PORT=<port> hewn service install, or hewn serve in a terminal)");
      assert.equal(other.find((c) => c.name === "Builds apps")!.detail, line.detail, "this home's Hewn isn't running: the not-running line");

      // supervisor.json left by a Hewn that died (its pid is gone), and another Hewn now on the port: not this one, said
      // with the leftover file; nothing is asked of whatever answers, so this home's tokens go nowhere (#334).
      const asked: string[] = [];
      const takenOver = await runDoctor({
        ...common,
        health: async () => true,
        deadSupervisor: () => 4242,
        // Every hook that talks to the supervisor, with this home's admin or control token: none asked.
        settings: async () => (asked.push("settings"), { builder: "claude", intake: "claude" }),
        control: async () => (asked.push("control"), { restarts: 0, keySource: "keychain", sandbox: true }),
        tunnel: async () => (asked.push("tunnel"), undefined),
        pendingAgents: async () => (asked.push("pendingAgents"), 0),
        unreadableSecrets: async () => (asked.push("unreadableSecrets"), []),
        claudeOnKey: async () => (asked.push("claudeOnKey"), false),
        publicUrl: async () => (asked.push("publicUrl"), null),
      });
      const takenLine = takenOver.find((c) => c.name === "Hewn")!;
      // A warning that asks to run again first: the service restarting this Hewn looks the same for a moment.
      assert.equal(takenLine.state, "warn");
      assert.equal(takenLine.detail, `something answers on port 1, but not as this home's Hewn: ${t.home.root}'s supervisor.json is left from a Hewn that stopped (pid 4242)`);
      assert.equal(takenLine.fix, "run hewn doctor again in a moment; if it says this again, stop what holds the port, or start this one on another port (HEWN_PORT=<port> hewn service install, or hewn serve in a terminal)");
      assert.equal(takenOver.find((c) => c.name === "Builds apps")!.detail, line.detail, "this home's Hewn isn't running");
      assert.deepEqual(asked, [], "nothing asked of what answers");
      // The supervisor killed (kill -9) and its own workerd still answering: that's this home's, and a start clears it.
      const leftoverRun = await runDoctor({ ...common, health: async () => true, deadSupervisor: () => 4242, leftoverWorkerd: () => 4343 });
      const leftoverLine = leftoverRun.find((c) => c.name === "Hewn")!;
      assert.equal(leftoverLine.detail, "this home's Hewn stopped (pid 4242), but its workerd from that run (pid 4343) still answers on port 1");
      assert.equal(leftoverLine.fix, "hewn service start (or hewn serve in a terminal): it stops that workerd and starts again; if the service is restarting Hewn, run hewn doctor again in a moment instead");

      // Running, but its settings don't come (a stale admin token, a timeout): said as that, not "start Hewn".
      const mute = await runDoctor({ ...common, health: async () => true, control: async () => ({ restarts: 0, keySource: "keychain", sandbox: true }), settings: async () => Promise.reject(new Error("401")) });
      assert.equal(mute.find((c) => c.name === "Hewn")!.state, "ok");
      const muteLine = mute.find((c) => c.name === "Builds apps")!;
      assert.equal(muteLine.detail, "Hewn is running but didn't answer with its settings, so who builds apps and talks requests through can't be read");
      assert.equal(muteLine.fix, "run hewn doctor again in a moment");

      const running = await runDoctor({ ...common, health: async () => true, control: async () => ({ restarts: 0, keySource: "keychain", sandbox: true }), settings: async () => ({ builder: "claude", intake: "claude" }) });
      assert.match(running.find((c) => c.name === "Builds apps")!.detail, /^Claude Code found, signed in on this Hewn/, "the one Hewn uses, not platform.json's");
      assert.ok(!/codex/i.test(JSON.stringify(running)));
      // A running Hewn says where its key came from: handed in at start, never in a file of the home.
      const given = await runDoctor({ ...common, health: async () => true, control: async () => ({ restarts: 0, keySource: "given", sandbox: true }), settings: async () => ({ builder: "claude", intake: "claude" }) });
      assert.deepEqual(given.find((c) => c.name === "Secrets key"), { name: "Secrets key", state: "ok", detail: "handed in at start; Hewn keeps no copy of it, so keep yours safe" });
      // In Hewn's Docker image: Docker keeps it running, and Hewn runs as a normal user with no capabilities.
      const docker = (container: { uid: number; capabilities: bigint } | undefined) =>
        runDoctor({ ...common, env: { HEWN_CONTAINER: "docker" }, container: () => container, health: async () => true, control: async () => ({ restarts: 0, keySource: "given", sandbox: true }), settings: async () => ({ builder: "claude", intake: "claude" }) });
      const inDocker = await docker({ uid: 10001, capabilities: 0n });
      assert.deepEqual(inDocker.find((c) => c.name === "Docker"), { name: "Docker", state: "ok", detail: "Hewn runs as uid 10001, with no capabilities" });
      assert.deepEqual(inDocker.find((c) => c.name === "Service"), { name: "Service", state: "ok", detail: "run by Docker: the docs' compose file restarts it unless you stop it" });
      assert.ok(!(await docker(undefined)).some((c) => c.name === "Docker"), "the running Hewn's process unknown: no line, not the doctor's own");
      assert.equal((await docker({ uid: 0, capabilities: 0xa80425fbn })).find((c) => c.name === "Docker")!.detail, "Hewn runs as root in its container");
      assert.equal((await docker({ uid: 10001, capabilities: 0x400n })).find((c) => c.name === "Docker")!.state, "warn");
      assert.ok(!given.some((c) => c.name === "Docker"), "said only in the image");
      // A supervisor.json left by a Hewn that stopped: its pid may be another process's now, so no Docker line from it.
      const stale = await runDoctor({ ...common, env: { HEWN_CONTAINER: "docker" }, deadSupervisor: () => 7, container: () => ({ uid: 10001, capabilities: 0n }) });
      assert.ok(!stale.some((c) => c.name === "Docker"), "a dead supervisor's pid: no Docker line");
      // A key record Hewn can't read: said on the key's line, and the rest of doctor goes on.
      const damaged = await runDoctor({ ...common, keySource: () => { throw new Error("/x/secrets-key.json isn't what Hewn wrote there: move it away"); } });
      assert.deepEqual(damaged.find((c) => c.name === "Secrets key"), { name: "Secrets key", state: "fail", detail: "/x/secrets-key.json isn't what Hewn wrote there: move it away" });
      assert.ok(damaged.some((c) => c.name === "Sandbox") && damaged.some((c) => c.name === "Builds apps"), "the other lines still come");

      // A builder or intake Hewn doesn't know is read as no answer, and nothing named in it runs (PATH as it is).
      const ran = join(t.home.root, "ran");
      for (const settings of [{ builder: `x;touch ${ran};:` }, { builder: "claude", intake: `$(touch ${ran})` }]) {
        const odd = await runDoctor({ ...common, which: undefined, health: async () => true, control: async () => ({ restarts: 0, keySource: "keychain", sandbox: true }), settings: async () => settings });
        assert.equal(odd.find((c) => c.name === "Builds apps")!.detail, muteLine.detail, JSON.stringify(settings));
      }
      assert.equal(existsSync(ran), false);
      // Agents in the cloud: the public address asked for Hewn's own health (#481).
      const now = new Date("2026-12-22T14:13:05Z");
      // Shown in the terminal's locale and zone: Stockholm here, and New York below.
      const up = { ...common, now, locale: "en-GB", timeZone: "Europe/Stockholm", health: async () => true, control: async () => ({ restarts: 0, keySource: "keychain" as const, sandbox: true }), settings: async () => ({ builder: "claude", intake: "claude" }) };
      const cloud = async (o: Partial<Parameters<typeof runDoctor>[0]>) => (await runDoctor({ ...up, ...o })).find((c) => c.name === "Cloud agents");
      const probed: string[] = [];
      const reach = await cloud({ publicUrl: async () => "https://hewn.example.com", publicHealth: async (a) => (probed.push(a), true) });
      assert.deepEqual(reach, { name: "Cloud agents", state: "ok", detail: "https://hewn.example.com answers from this machine (checked 22 Dec 2026, 15:13): agents in the cloud connect at https://hewn.example.com/mcp" });
      // No URL of the owner's: the tunnel's, when it's up.
      const viaTunnel = await cloud({ publicUrl: async () => null, tunnel: async () => ({ kind: "quick", state: "up", url: "https://abc.trycloudflare.com" }), publicHealth: async (a) => (probed.push(a), true) });
      assert.equal(viaTunnel?.detail, "https://abc.trycloudflare.com answers from this machine (checked 22 Dec 2026, 15:13): agents in the cloud connect at https://abc.trycloudflare.com/mcp");
      assert.deepEqual(probed, ["https://hewn.example.com", "https://abc.trycloudflare.com"]);
      const us = await cloud({ locale: "en-US", timeZone: "America/New_York", publicUrl: async () => "https://hewn.example.com", publicHealth: async () => true });
      assert.match(us!.detail, /\(checked Dec 22, 2026, 9:13\s?AM\)/, "a US terminal reads it as there");
      for (const publicHealth of [async () => false, async () => Promise.reject(new Error("fetch failed"))]) {
        const silent = await cloud({ publicUrl: async () => "https://hewn.example.com", publicHealth });
        assert.equal(silent?.state, "warn", "a warning: doctor doesn't fail for it");
        assert.equal(silent?.detail, "https://hewn.example.com doesn't answer from this machine (checked 22 Dec 2026, 15:13): agents in the cloud likely can't reach this Hewn");
        assert.equal(silent?.fix, 'docs/troubleshooting.md, Agents: "The public address doesn\'t answer"');
      }
      // None set (a tunnel that isn't up is none): this machine only, never a problem, and nothing is asked.
      for (const tunnel of [async () => undefined, async () => ({ kind: "quick", state: "starting", url: null })]) {
        const none = await runDoctor({ ...up, tunnel, publicUrl: async () => null, publicHealth: async () => assert.fail("asked") });
        assert.deepEqual(none.find((c) => c.name === "Cloud agents"), { name: "Cloud agents", state: "ok", detail: "no public address: this Hewn is reachable from this machine only (docs/remote-access.md)" });
      }
      // The real probe: Hewn's MCP metadata at the address, not just any 200 (an access page, another server).
      const answers: Record<string, [number, string]> = {
        "/hewn/.well-known/oauth-protected-resource/mcp": [200, JSON.stringify({ resource: "https://hewn.example.com/mcp", resource_name: "Hewn" })],
        "/page/.well-known/oauth-protected-resource/mcp": [200, "<html>sign in to your proxy</html>"],
        "/other/.well-known/oauth-protected-resource/mcp": [200, JSON.stringify({ resource: "https://x.example/api", resource_name: "Other" })],
      };
      const srv = createServer((req, res) => {
        const [code, body] = answers[req.url!] ?? [404, "{}"];
        res.writeHead(code).end(body);
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      try {
        const at = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
        for (const [path, state] of [["/hewn", "ok"], ["/page", "warn"], ["/other", "warn"], ["/gone", "warn"]] as const) {
          assert.equal((await cloud({ publicUrl: async () => `${at}${path}` }))?.state, state, path);
        }
      } finally {
        srv.close();
      }

      // Hewn not running, or not answering with its address: no line.
      assert.equal(await cloud({ health: async () => false, publicUrl: async () => null }), undefined);
      assert.equal(await cloud({ publicUrl: async () => Promise.reject(new Error("401")) }), undefined);

      // What it prints holds no control characters, whatever answered.
      assert.equal(formatChecks([{ name: "Hewn", state: "ok", detail: "a\u001b]0;b\u0007c\u009bd\u202ee\u2066f" }]).split("\n")[0], `✔ ${"Hewn".padEnd(13)} a]0;bcdef`);
    } finally {
      t.cleanup();
    }
  });
});

describe("service stop and uninstall report failures", () => {
  const unit = () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-unit-"));
    const path = join(dir, "hewn.service");
    writeFileSync(path, "[Unit]\n");
    return { dir, path };
  };
  const fake = (results: Record<string, { status: number; stdout?: string; stderr?: string }>) => {
    const calls: string[] = [];
    const restore = useRunner((cmd, ...args) => {
      const line = [cmd, ...args].join(" ");
      calls.push(line);
      const hit = Object.entries(results).find(([k]) => line.includes(k))?.[1] ?? { status: 0 };
      return { stdout: "", stderr: "", ...hit };
    });
    return { calls, restore };
  };

  test("systemd: a failed disable throws and keeps the unit file (no invisible stray Hewn)", () => {
    const u = unit();
    const bus = { status: 1, stderr: "Failed to connect to bus: No such file or directory" };
    const f = fake({ disable: bus, " stop ": bus });
    try {
      assert.throws(() => uninstall({ kind: "systemd", path: u.path }), /Failed to connect to bus/);
      assert.ok(existsSync(u.path), "the unit file stays");
      assert.throws(() => stop("systemd"), /systemctl --user stop failed/);
    } finally {
      f.restore();
      rmSync(u.dir, { recursive: true, force: true });
    }
  });

  test("systemd: a clean uninstall removes the unit file", () => {
    const u = unit();
    const f = fake({});
    try {
      uninstall({ kind: "systemd", path: u.path });
      assert.ok(!existsSync(u.path));
      assert.ok(f.calls.some((c) => c.includes("disable --now hewn.service")));
    } finally {
      f.restore();
      rmSync(u.dir, { recursive: true, force: true });
    }
  });

  test("launchd: a bootout that leaves it loaded throws; not loaded is 'not running', not an error", () => {
    const u = unit();
    const loaded = fake({ "launchctl print": { status: 0, stdout: "state = running\n" }, bootout: { status: 5, stderr: "Boot-out failed: 5: Input/output error" } });
    try {
      assert.throws(() => uninstall({ kind: "launchd", path: u.path }), /Input\/output error/);
      assert.ok(existsSync(u.path));
      assert.throws(() => stop("launchd"), /bootout failed/);
    } finally {
      loaded.restore();
    }
    const gone = fake({ "launchctl print": { status: 113, stderr: "Could not find service" } });
    try {
      assert.equal(stop("launchd"), false);
      uninstall({ kind: "launchd", path: u.path });
      assert.ok(!existsSync(u.path));
      assert.ok(!gone.calls.some((c) => c.includes("bootout")));
    } finally {
      gone.restore();
      rmSync(u.dir, { recursive: true, force: true });
    }
  });
});

test("a sudo -iu / su shell: the bus error says to enable lingering and set XDG_RUNTIME_DIR", () => {
  const none = busFix(false, { managerDir: false }, "mag");
  assert.match(none, /sudo loginctl enable-linger mag/);
  assert.match(none, /export XDG_RUNTIME_DIR=\/run\/user\/\$\(id -u\)/);
  assert.match(none, /sudo machinectl shell mag@/);
  const lingering = busFix(false, { managerDir: true }, "mag");
  assert.doesNotMatch(lingering, /enable-linger/);
  assert.match(lingering, /export XDG_RUNTIME_DIR=/);
  assert.match(busFix(false, { runtimeDir: "/run/user/1000", managerDir: true }), /log out and in again/);
});

test("WSL: a hidden user bus is explained, with the fix, in errors, status and doctor", async (t0) => {
  // A shell with a login session, whatever this machine's is.
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = "/run/user/1000";
  t0.after(() => (runtimeDir === undefined ? delete process.env.XDG_RUNTIME_DIR : (process.env.XDG_RUNTIME_DIR = runtimeDir)));
  const restore = useRunner(() => ({ status: 1, stdout: "", stderr: "Failed to connect to bus: No such file or directory" }));
  try {
    assert.throws(() => stop("systemd"), /Failed to connect to bus[\s\S]*sudo systemctl restart user@/);
    assert.equal(status("systemd").busLost, true);
  } finally {
    restore();
  }
  assert.match(busFix(true, { runtimeDir: "/run/user/1000", managerDir: true }), /WSLg hid systemd's user bus.*sudo systemctl restart user@\$\(id -u\)\.service/);
  const t = setup();
  try {
    const checks = await runDoctor({ home: t.home, port: 1, userHome: t.home.root, harnesses: [], health: async () => false, service: () => ({ installed: false, running: false, busLost: true }), bundle: async () => undefined, hasWorkerd: () => true, sandbox: () => ({ ok: true, how: "x" }), keySource: () => "file", browser: () => "x", which: () => true, loggedIn: () => true, builderSandbox: () => undefined });
    const svc = checks.find((c) => c.name === "Service")!;
    assert.equal(svc.state, "fail");
    assert.match(svc.fix!, /restart user@/);
  } finally {
    t.cleanup();
  }
});

test("doctor: an agent registered with another Hewn (another port) is a warning, with the fix", async () => {
  const t = setup();
  try {
    const agent = (url: string) => ({ agentId: "claude-code", label: "Claude Code", detect: () => true, registered: () => true, registeredUrl: () => url }) as any;
    const run = (url: string) =>
      runDoctor({ home: t.home, port: 7850, userHome: t.home.root, harnesses: [agent(url)], health: async () => false, service: () => ({ installed: false, running: false }), bundle: async () => undefined, hasWorkerd: () => true, sandbox: () => ({ ok: true, how: "x" }), keySource: () => "file", browser: () => "x", which: () => true, loggedIn: () => true, builderSandbox: () => undefined });
    const other = (await run("http://127.0.0.1:7717/mcp")).find((c) => c.name === "Claude Code")!;
    assert.equal(other.state, "warn");
    assert.match(other.detail, /another Hewn \(this one is on port 7850\)/);
    assert.match(other.fix!, /hewn setup --agents claude-code/);
    assert.equal((await run("http://127.0.0.1:7850/mcp")).find((c) => c.name === "Claude Code")!.state, "ok");
    assert.equal((await run("not a url")).find((c) => c.name === "Claude Code")!.state, "ok", "an address it can't read isn't an error");
  } finally {
    t.cleanup();
  }
});

test("Codex's config: the address Hewn is registered at", async () => {
  const { harnesses } = await import("@hewntools/cli/setup/harnesses.ts");
  const home = mkdtempSync(join(tmpdir(), "hewn-codex-"));
  try {
    const codex = harnesses().find((h) => h.agentId === "codex")!;
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.other]\nurl = "http://x/mcp"\n\n[mcp_servers.hewn]\nurl = "http://127.0.0.1:7717/mcp"\n\n[profile]\nmodel = "y"\n');
    assert.equal(codex.registeredUrl!(home), "http://127.0.0.1:7717/mcp");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
