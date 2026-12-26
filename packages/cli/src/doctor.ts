// SPDX-License-Identifier: AGPL-3.0-or-later
import { DOCKER_SIGN_IN, inImage } from "./builders/fetch.ts";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, join } from "node:path";
import { backupLocation, listBackups } from "./backup.ts";
import { CLI_AGENTS, type CliAgentName, isCliAgent } from "./builders/cli-agents.ts";
import { claudeCaches } from "./builders/cli.ts";
import { builderSandboxAvailable, egressPathTooLong, probeBuilderSandbox } from "./builders/sandbox.ts";
import { readConfig } from "./config.ts";
import { onPath } from "./on-path.ts";
import type { Home } from "./home.ts";
import { busFix } from "./service.ts";
import type { Harness } from "./setup/harnesses.ts";
import { defaultKeySource, type KeySource } from "./supervisor/master-key.ts";
import { checkSecretsFolder, secretsFolder } from "./secrets-dir.ts";
import { findBrowser } from "./visual.ts";
import { claudeBareDefault, claudeKeychain, claudeSignInUnclear, keychainForeignHelp, type KeychainState, claudeSignInCommand } from "./builders/sign-in.ts";
import { APP_DIR, BUNDLED, workerdBinary } from "./app-dir.ts";
import { localTime } from "./local-time.ts";

const hasWorkerd = () => {
  try {
    return existsSync(workerdBinary());
  } catch {
    return false;
  }
};

/**
 * `hewn doctor`: is everything Hewn depends on in place? Each check says what's wrong and the one
 * thing to do about it. Checks never change anything. Every probe is injectable (tests).
 */

export interface Check {
  name: string;
  state: "ok" | "warn" | "fail";
  detail: string;
  /** What something answered (stderr, an error's own text), said on a line of its own after the detail. */
  raw?: string;
  fix?: string;
}

export interface DoctorDeps {
  home: Home;
  port: number;
  userHome: string;
  harnesses: Harness[];
  /** Connection requests waiting for the owner, and the tunnel (from the running Hewn). */
  pendingAgents?: () => Promise<number>;
  /** Secrets this home's key can't read (a backup restored from another machine). */
  unreadableSecrets?: () => Promise<{ capabilityId: string; name: string }[]>;
  tunnel?: () => Promise<{ kind: string | null; state: string; url: string | null; error?: string } | undefined>;
  /** The public URL the owner set (hewn url), or null: from the running Hewn. */
  publicUrl?: () => Promise<string | null | undefined>;
  /** Whether Hewn answers at that public address (through the tunnel or the proxy), as an agent's first request finds it. */
  publicHealth?: (address: string) => Promise<boolean>;
  /** Whether a command is on PATH. */
  which?: (bin: string) => boolean;
  /** Hewn answering on its port. */
  health?: () => Promise<boolean>;
  /** The running supervisor's status (hewn serve), if any. */
  control?: () => Promise<{ restarts: number; toolsRestarts?: number; keySource: KeySource; sandbox: boolean; secrets?: { folder: string; startError: { message: string } | null }; portTaken?: string | null } | undefined>;
  /** The pid in supervisor.json when it isn't the supervisor that wrote it (gone, or another start mark: used again since): the file is left from a Hewn that died. */
  deadSupervisor?: () => number | undefined;
  /** This home's workerd from an earlier run, still there (its pid file names a live process): what may answer then. */
  leftoverWorkerd?: () => number | undefined;
  /** The owner's builder and intake settings, from the running Hewn. Absent when it isn't running: then they can't be read. */
  settings?: () => Promise<{ builder: string; intake?: string; jobModels?: { builder?: Record<string, { model?: string; effort?: string }> } }>;
  service?: () => { installed: boolean; running: boolean; busLost?: boolean };
  hasWorkerd?: () => boolean;
  /** The builder tried in its sandbox: what it was refused, or undefined (`probeBuilderSandbox`). */
  builderSandbox?: (cli: CliAgentName) => string | undefined | Promise<string | undefined>;
  /** Can this install build the workerd host? The first error, or undefined. */
  bundle?: () => Promise<string | undefined>;
  /** Can processes be confined here (and does it actually work)? */
  sandbox?: () => { ok: boolean; how: string; detail?: string; raw?: string };
  /** Hewn's environment (HEWN_CONTAINER). */
  env?: NodeJS.ProcessEnv;
  /** Who the running Hewn runs as in its container, and its effective capabilities; undefined when it doesn't run. */
  container?: () => { uid: number; capabilities: bigint } | undefined;
  /** The OS, for what depends on it (a run's socket path, Linux's). */
  platform?: NodeJS.Platform;
  keySource?: () => KeySource;
  browser?: () => string | undefined;
  /** Whether a builder CLI is logged in (undefined: can't tell). */
  /** Whether a builder CLI is signed in for this Hewn's runs (Claude Code: its own sign-in here; undefined: can't tell). */
  loggedIn?: (builder: string) => Promise<boolean | undefined> | boolean | undefined;
  /** Claude Code's keychain on this Hewn (macOS; elsewhere "open"). Tests stub it: the real one may ask your Keychain. */
  claudeKeychain?: () => KeychainState | Promise<KeychainState>;
  /** `claude --help`, for the `-p` tripwire (undefined: Claude Code isn't here or didn't answer). */
  claudeHelp?: () => Promise<string | undefined>;
  /** Whether Claude Code runs on the owner's key here (Runs on, a key set; from the running Hewn): its sign-in isn't needed. */
  claudeOnKey?: () => Promise<boolean>;
  now?: Date;
  /** How a time is shown, for tests: the terminal's locale and zone otherwise. */
  locale?: string;
  timeZone?: string;
}

/**
 * Hewn at its public address: MCP's resource metadata, the first thing an agent in the cloud asks for, and one of the
 * few paths the public listener answers on any host. No token goes with it. Hewn names itself there, and its MCP.
 */
const publicHealth = (address: string) =>
  fetch(`${address}/.well-known/oauth-protected-resource/mcp`, { signal: AbortSignal.timeout(10_000) })
    .then(async (r) => {
      if (!r.ok) return false;
      const m = (await r.json()) as { resource_name?: unknown; resource?: unknown };
      return m?.resource_name === "Hewn" && typeof m.resource === "string" && m.resource.endsWith("/mcp");
    })
    .catch(() => false);

/** `claude --help`, without a synchronous wait. */
const claudeHelp = () => new Promise<string | undefined>((done) => execFile("claude", ["--help"], { encoding: "utf8", timeout: 20_000 }, (e, out) => done(e ? undefined : out)));

/** Exercise the OS sandbox for real (bubblewrap can be installed but blocked by user-namespace policy). */
function sandboxWorks(): { ok: boolean; how: string; detail?: string; raw?: string } {
  const s = builderSandboxAvailable();
  if (!s.ok) return { ...s, detail: `${s.how} isn't installed` };
  const r =
    platform() === "darwin"
      ? spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { encoding: "utf8" })
      : spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-user-try", "--unshare-pid", "true"], { encoding: "utf8" });
  const raw = String(r.stderr ?? "").trim().split("\n")[0];
  return r.status === 0 ? s : { ok: false, how: s.how, detail: `${s.how} can't run here`, ...(raw ? { raw } : {}) };
}


/**
 * Who the running Hewn (its supervisor, `pid`) runs as, and its effective capabilities, from /proc: not this command's,
 * which the image's script always runs as its own user. Unknown (not Linux, or gone): undefined.
 */
export function processUser(pid: number): { uid: number; capabilities: bigint } | undefined {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const uid = /^Uid:\s*(\d+)\s+(\d+)/m.exec(status);
    const cap = /^CapEff:\s*([0-9a-f]+)$/m.exec(status);
    return uid && cap ? { uid: Number(uid[2]), capabilities: BigInt(`0x${cap[1]}`) } : undefined;
  } catch {
    return undefined;
  }
}

export async function runDoctor(deps: DoctorDeps): Promise<Check[]> {
  // A supervisor.json left by a Hewn that died: nothing in it is this Hewn now, and its tokens go to no one else (#334).
  const dead = deps.deadSupervisor?.();
  const leftover = dead === undefined ? undefined : deps.leftoverWorkerd?.();
  // Nor is its pid: another process may have it now (in a new container, maybe this one), so no Docker line from it.
  const d: DoctorDeps = dead === undefined ? deps : { ...deps, control: undefined, tunnel: undefined, publicUrl: undefined, settings: undefined, pendingAgents: undefined, unreadableSecrets: undefined, claudeOnKey: undefined, container: undefined };
  const which = d.which ?? onPath;
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  // Hewn itself
  const up = await (d.health ?? (() => fetch(`http://127.0.0.1:${d.port}/health`).then((r) => r.ok, () => false)))();
  const status = up ? await (d.control ?? (async () => undefined))().catch(() => undefined) : undefined;
  // The supervisor may be up with workerd not (a start refused, tried again): asked anyway for why.
  const supervisor = status ?? (await (d.control ?? (async () => undefined))().catch(() => undefined));
  // Settings come only from this home's supervisor (supervisor.json): something answering on the port without one is
  // another Hewn (another home) or another program, not this one.
  const elsewhere = up && !d.settings;
  add(
    elsewhere
      ? // This home's own Hewn is briefly like this too, starting or stopping (supervisor.json comes after workerd and goes before it).
        dead !== undefined && leftover !== undefined
        ? // kill -9 on the supervisor: its workerd answers on; the next start stops it (stopLeftover).
          { name: "Hewn", state: "warn", detail: `this home's Hewn stopped (pid ${dead}), but its workerd from that run (pid ${leftover}) still answers on port ${d.port}`, fix: "hewn service start (or hewn serve in a terminal): it stops that workerd and starts again; if the service is restarting Hewn, run hewn doctor again in a moment instead" }
        : dead !== undefined
        ? // Another Hewn or program on the port, or this one being restarted by the service (workerd answers before supervisor.json).
          { name: "Hewn", state: "warn", detail: `something answers on port ${d.port}, but not as this home's Hewn: ${d.home.root}'s supervisor.json is left from a Hewn that stopped (pid ${dead})`, fix: "run hewn doctor again in a moment; if it says this again, stop what holds the port, or start this one on another port (HEWN_PORT=<port> hewn service install, or hewn serve in a terminal)" }
        : { name: "Hewn", state: "warn", detail: `something answers on port ${d.port}, but not as this home's Hewn (${d.home.root} has no running supervisor): another Hewn or program holds the port, or this one is starting or stopping`, fix: "run hewn doctor again in a moment; if it says this again, stop what holds the port, or start this one on another port (HEWN_PORT=<port> hewn service install, or hewn serve in a terminal)" }
      : up
      ? { name: "Hewn", state: "ok", detail: `running on port ${d.port}${status?.restarts ? ` · workerd restarted ${status.restarts}× (watchdog/crash)` : ""}${status?.toolsRestarts ? ` · the apps restarted ${status.toolsRestarts}× (an app stuck in a loop, or a crash)` : ""}` }
      : status?.portTaken
      ? // The supervisor runs, but its workerd can't listen: another program holds one of its ports.
        { name: "Hewn", state: "fail", detail: `not running: ${status.portTaken}`, fix: "stop what holds the port, or start Hewn on another port (HEWN_PORT=<port> hewn service install, or hewn serve in a terminal)" }
      : { name: "Hewn", state: "fail", detail: "not running", fix: "hewn service install (or hewn serve in a terminal)" },
  );
  // In Hewn's Docker image, Docker keeps it running (the compose file's restart policy): no service of its own.
  if ((d.env ?? process.env).HEWN_CONTAINER === "docker") add({ name: "Service", state: "ok", detail: "run by Docker: the docs' compose file restarts it unless you stop it" });
  else if (d.service) {
    const s = d.service();
    add(
      s.busLost
        ? { name: "Service", state: "fail", detail: "systemctl --user can't reach your user's systemd (Failed to connect to bus)", fix: busFix() }
        : s.installed
        ? { name: "Service", state: s.running ? "ok" : "warn", detail: s.running ? "starts at login, restarts on crash" : "installed but not running", ...(s.running ? {} : { fix: "hewn service start" }) }
        : { name: "Service", state: "warn", detail: "Hewn only runs while a terminal keeps it open", fix: "hewn service install" },
    );
  }
  const bundle = await (d.bundle ?? (async () => (await import("./upgrade.ts")).bundleProblem()))();
  const version = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")).version;
  const reinstall = BUNDLED ? `npm install -g @hewntools/cli@${version}` : `cd ${APP_DIR} && npm ci`;
  add(
    bundle
      ? { name: "Install", state: "fail", detail: `Hewn ${version}: its own code doesn't build`, raw: bundle, fix: `reinstall: ${reinstall}` }
      : { name: "Install", state: "ok", detail: `Hewn ${version}${BUNDLED ? "" : " (from a checkout)"}` },
  );
  add((d.hasWorkerd ?? hasWorkerd)() ? { name: "workerd", state: "ok", detail: "installed" } : { name: "workerd", state: "fail", detail: "the workerd runtime is missing", fix: reinstall });

  // Isolation
  const sb = (d.sandbox ?? sandboxWorks)();
  if (status && !status.sandbox) add({ name: "Sandbox", state: "warn", detail: "Hewn runs workerd without the OS sandbox (--no-sandbox)", fix: "restart without --no-sandbox" });
  else
    add(
      sb.ok
        ? { name: "Sandbox", state: "ok", detail: `${sb.how}: workerd and builders are confined` }
        : { name: "Sandbox", state: "fail", detail: sb.detail ?? `${sb.how} isn't available`, ...(sb.raw ? { raw: sb.raw } : {}), fix: sb.how === "Seatbelt" ? "sandbox-exec is part of macOS; check this Mac's security settings" : "install bubblewrap (sudo apt install bubblewrap); on Ubuntu 24.04, also allow it in AppArmor (docs/troubleshooting.md → Sandbox)" },
    );

  // Hewn's Docker image: the running Hewn as a normal user, with no capabilities (said once it runs).
  const c = (d.env ?? process.env).HEWN_CONTAINER === "docker" ? d.container?.() : undefined;
  if (c) {
    add(
      c.uid !== 0 && c.capabilities === 0n
        ? { name: "Docker", state: "ok", detail: `Hewn runs as uid ${c.uid}, with no capabilities` }
        : { name: "Docker", state: "warn", detail: c.uid === 0 ? "Hewn runs as root in its container" : "Hewn runs with capabilities in its container", fix: "start it with the image's own command (docs/docker.md), with no user or cap_add in the compose file" },
    );
  }

  // Secrets key. A record Hewn can't read (secrets-key.json damaged) is said on this line, and the rest goes on.
  let key: string | undefined;
  try {
    key = status?.keySource ?? (d.keySource ?? (() => defaultKeySource(d.home.root)))();
  } catch (e) {
    add({ name: "Secrets key", state: "fail", detail: (e as Error).message });
  }
  if (key) add(
    key === "file"
      ? { name: "Secrets key", state: "warn", detail: "kept in a file (master.key) in the Hewn home: anyone who can read the home as you can decrypt secrets", fix: "keep the Hewn home private to you (chmod 700). On a Linux desktop with a keyring (GNOME Keyring, KWallet), a new Hewn home keeps its key there if libsecret-tools is installed before its first start; not on WSL or a server" }
      : { name: "Secrets key", state: "ok", detail: key === "keychain" ? "in the macOS Keychain" : key === "given" ? "handed in at start; Hewn keeps no copy of it, so keep yours safe" : "in the desktop keyring (libsecret)" },
  );
  add(secretFiles(d.home.root, supervisor?.secrets));
  const lost = up ? await d.unreadableSecrets?.().catch(() => []) : [];
  if (lost?.length) {
    add({ name: "Secrets", state: "warn", detail: `${lost.length} can't be read with this home's key (restored from another machine or home?): ${lost.map((s) => `${s.capabilityId} ${s.name}`).join(", ")}`, fix: "set them again (open each app), or start Hewn with the old key: see docs/data.md" });
  }

  // Who builds tools: the builder's agent talks each request through and builds it.
  // Hewn keeps them in its own settings (Settings › AI): with Hewn not running they can't be read, and platform.json's
  // (or the default) would name an agent Hewn never uses (#325). The checks that need to know which one wait for it.
  // A supervisor.json whose pid is still its supervisor (or, in an older Hewn's file with no start mark, any live pid)
  // still gives `settings`, as does a supervisor whose workerd is down: what it throws or answers without a builder
  // counts as not running. A gone pid gives none (deadSupervisor, above).
  // Only names Hewn knows (a CLI agent's, or "remote") are read: any other answer can't be, and nothing in it is run.
  const known = (a: unknown) => a === "remote" || (typeof a === "string" && isCliAgent(a));
  const cfg = d.settings ? await d.settings().then((s) => (known(s?.builder) && (s.intake === undefined || known(s.intake)) ? s : undefined), () => undefined) : undefined;
  if (!cfg && up && !elsewhere) add({ name: "Builds apps", state: "warn", detail: "Hewn is running but didn't answer with its settings, so who builds apps and talks requests through can't be read", fix: "run hewn doctor again in a moment" });
  else if (!cfg) add({ name: "Builds apps", state: "warn", detail: "who builds apps and talks requests through can't be read until Hewn is running: it keeps them in its own settings (Settings › AI)", fix: "start Hewn (hewn serve), then run hewn doctor again" });
  else {
    const unclearWhy = () => {
      const why = claudeSignInUnclear(d.home.root);
      return why ? ` (${why})` : "";
    };
    const loggedIn = d.loggedIn ?? ((builder: string) => (isCliAgent(builder) ? CLI_AGENTS[builder].loggedIn(d.home.root) : undefined));
    const agent = cfg.builder;
    const m = cfg.jobModels?.builder?.[agent];
    const model = m?.model || m?.effort ? ` · ${[m.model, m.effort && `${m.effort} effort`].filter(Boolean).join(", ")}` : "";
    const name = "Builds apps";
    // Runs on the owner's key: Claude Code's runs don't use its sign-in, so nothing about the sign-in counts.
    const onKey = (await d.claudeOnKey?.().catch(() => false)) ?? false;
    const builds = async (): Promise<Check> => {
      if (agent === "remote") return { name, state: "ok", detail: `the host's builder (HEWN_BUILD_URL)${model}` };
      // One of the CLIs: its binary and its own install and sign-in words (the descriptor's); another name is checked as is.
      const cli = isCliAgent(agent) ? CLI_AGENTS[agent] : undefined;
      const label = cli?.label ?? agent;
      // Hewn's Docker image: Hewn downloads it, and it's signed in with the `docker compose exec` line.
      if (!which(cli?.bin ?? agent)) return { name, state: "fail", detail: `${label} isn't on PATH`, fix: cli && inImage((d.env ?? process.env)) ? `download it: docker compose exec hewn hewn builder fetch ${agent} (or pick it again in Settings › AI)` : `${cli ? cli.install : `install ${agent}`}, or pick another in Settings › AI` };
      if (agent === "claude" && onKey) return { name, state: "ok", detail: `${label} found, runs on your Anthropic secret (Settings › AI › Runs on)${model}` };
      const li = await loggedIn(agent);
      // Claude Code: its own sign-in on this Hewn, made once in the terminal.
      if (agent === "claude" && li === false) return { name, state: "fail", detail: `${label} isn't signed in on this Hewn: its builds stop until it is`, fix: claudeSignInCommand(d.home.root) };
      if (agent === "claude" && li === undefined) return { name, state: "warn", detail: `${label} found, but asked, it didn't answer whether it's signed in on this Hewn${unclearWhy()}`, fix: unclearFix(d.home.root) };
      if (agent === "claude") return { name, state: "ok", detail: `${label} found${li ? ", signed in on this Hewn" : ""}${model}` };
      if (li === false) return { name, state: "fail", detail: `${label} isn't logged in`, fix: cli && inImage((d.env ?? process.env)) ? DOCKER_SIGN_IN[cli.name] : cli ? cli.login : `run ${agent} once and log in` };
      return { name, state: "ok", detail: `${label} found${li ? ", logged in" : ""}${model}` };
    };
    add(await builds());

    // Claude Code runs on its own sign-in on this Hewn, when it builds or talks requests through (never a remote builder's).
    if ((agent === "claude" || cfg.intake === "claude") && !onKey && which("claude")) {
      // Its keychain on this Hewn (macOS): there but not intact (its link, its password), or its folder holding what Hewn
      // didn't make, stops every run on the sign-in; the Keychain not answering, maybe this once.
      const keychain = await (d.claudeKeychain ?? (() => claudeKeychain(d.home.root)))();
      if (keychain === "broken") add({ name: "Claude Code keychain", state: "fail", detail: "Claude Code's keychain on this Hewn isn't intact (its link or its password): its builds and talks stop until it's signed in again", fix: claudeSignInCommand(d.home.root) });
      if (keychain === "foreign") add({ name: "Claude Code keychain", state: "fail", detail: keychainForeignHelp(d.home.root), fix: `move away the files from elsewhere, then ${claudeSignInCommand(d.home.root)}` });
      if (keychain === "unclear") add({ name: "Claude Code keychain", state: "warn", detail: "the Keychain didn't answer when Hewn opened Claude Code's keychain on this Hewn", fix: "run hewn doctor again in a moment" });
      // Talks it through on Claude Code, building on another: its sign-in has a line of its own.
      const talks = agent !== "claude" ? await loggedIn("claude") : true;
      if (talks === false) add({ name: "Claude Code sign-in", state: "fail", detail: "Claude Code isn't signed in on this Hewn: talks with your builder stop until it is", fix: claudeSignInCommand(d.home.root) });
      if (talks === undefined) add({ name: "Claude Code sign-in", state: "warn", detail: `asked, Claude Code didn't answer whether it's signed in on this Hewn${unclearWhy()}`, fix: unclearFix(d.home.root) });
      // The tripwire: Claude Code's announced change that would stop `claude -p` using the sign-in.
      const help = await (d.claudeHelp ?? claudeHelp)();
      const why = help && claudeBareDefault(help);
      if (help) add(why ? { name: "Claude -p", state: "fail", detail: `${why}: builds and talks on the sign-in would fail`, fix: "keep the Claude Code version before this one until a Hewn update handles it, or set Runs on to Your Anthropic secret in Settings › AI (docs/troubleshooting.md)" } : { name: "Claude -p", state: "ok", detail: "uses Claude Code's sign-in" });
    }
    // Its sandbox, and the intake's: each CLI still runs in it (a CLI update may need something it doesn't allow).
    const sandboxed = [...new Set([agent, cfg.intake])].filter((a): a is CliAgentName => !!a && isCliAgent(a) && which(CLI_AGENTS[a].bin));
    // On Linux a run reaches the internet through a socket in its folder: a Hewn folder too deep for one leaves it none.
    const tooLong = sandboxed.length && sb.ok ? egressPathTooLong(d.home.root, d.platform) : undefined;
    if (tooLong) add({ name: "Builder sandbox", state: "fail", detail: tooLong, fix: "move the Hewn folder to a shorter path (HEWN_HOME)" });
    else if (sandboxed.length && sb.ok) {
      const probe = d.builderSandbox ?? ((cli: CliAgentName) => probeBuilderSandbox(cli, d.home.root, cli === "claude" ? { shared: claudeCaches(d.home.root) } : {}));
      let failed: Check | undefined;
      for (const cli of sandboxed) {
        const refused = await probe(cli);
        if (refused) failed ??= { name: "Builder sandbox", state: "fail", detail: `${CLI_AGENTS[cli].label} doesn't run in its sandbox`, raw: refused, fix: "update Hewn (a newer one may allow what this version needs), or pick another builder in Settings › AI" };
      }
      const labels = sandboxed.map((a) => CLI_AGENTS[a].label);
      add(failed ?? { name: "Builder sandbox", state: "ok", detail: `${labels.join(" and ")} ${labels.length > 1 ? "run in their" : "runs in its"} sandbox: the internet through Hewn only, nothing on this machine` });
    }
  }

  // Visual check
  const browser = (d.browser ?? findBrowser)();
  add(browser ? { name: "Visual check", state: "ok", detail: browser.split("/").pop()! } : { name: "Visual check", state: "warn", detail: "no Chromium-based browser: built UIs aren't rendered before promotion", fix: "npx playwright install chromium-headless-shell" });

  // Agents (local harnesses)
  for (const h of d.harnesses) {
    if (!h.detect()) add({ name: h.label, state: "ok", detail: "not installed on this machine (skipped)" });
    else if (!h.registered(d.userHome)) add({ name: h.label, state: "warn", detail: "installed, but Hewn isn't connected", fix: "Agents → Connect an agent (web client), or hewn setup" });
    else {
      // Registered with *a* Hewn; check it's this one (another home, another port).
      const at = h.registeredUrl?.(d.userHome);
      const url = at && URL.canParse(at) ? new URL(at) : undefined;
      if (at && url && Number(url.port || 80) !== d.port && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname))
        add({ name: h.label, state: "warn", detail: `Hewn is registered at ${at}, another Hewn (this one is on port ${d.port})`, fix: `hewn setup --agents ${h.agentId}, to point it at this one` });
      else add({ name: h.label, state: "ok", detail: `Hewn registered (if it asks to sign in: hewn setup --agents ${h.agentId})` });
    }
  }
  const waiting = up ? await d.pendingAgents?.().catch(() => 0) : 0;
  if (waiting) add({ name: "Approvals", state: "warn", detail: `${waiting} agent${waiting > 1 ? "s" : ""} waiting to connect`, fix: "Agents in the web client, or hewn agents pending" });
  const tunnel = up ? await d.tunnel?.().catch(() => undefined) : undefined;
  if (tunnel?.kind) {
    add(
      tunnel.state === "up"
        ? { name: "Tunnel", state: "ok", detail: `${tunnel.kind}: ${tunnel.url}/mcp (only MCP and sign-in are reachable)` }
        : { name: "Tunnel", state: "fail", detail: `${tunnel.kind}: ${tunnel.state}`, ...(tunnel.error ? { raw: tunnel.error } : {}), fix: "hewn tunnel status; hewn tunnel start again" },
    );
  }

  // Agents in the cloud: they reach this Hewn only at a public address, the owner's URL or the tunnel's (as agents are given it).
  // Read from the running Hewn; with none, a line that says so, never a problem. The probe runs from this machine, so the
  // line says that: split DNS or a router without NAT loopback can make this machine's answer differ from the cloud's.
  const publicUrl = up && d.publicUrl ? await d.publicUrl().then((u) => u ?? null, () => undefined) : undefined;
  if (publicUrl !== undefined) {
    const address = publicUrl ?? (tunnel?.state === "up" && tunnel.url ? tunnel.url : null);
    const name = "Cloud agents";
    if (!address) add({ name, state: "ok", detail: "no public address: this Hewn is reachable from this machine only (docs/remote-access.md)" });
    else {
      const at = localTime(d.now ?? new Date(), d.locale, d.timeZone);
      const answers = await (d.publicHealth ?? publicHealth)(address).catch(() => false);
      add(
        answers
          ? { name, state: "ok", detail: `${address} answers from this machine (checked ${at}): agents in the cloud connect at ${address}/mcp` }
          : { name, state: "warn", detail: `${address} doesn't answer from this machine (checked ${at}): agents in the cloud likely can't reach this Hewn`, fix: "docs/troubleshooting.md, Agents: \"The public address doesn't answer\"" },
      );
    }
  }

  // Backups
  const { dir } = backupLocation(d.home, readConfig(d.home).backupDir);
  const last = listBackups(dir)[0];
  const ageDays = last ? ((d.now ?? new Date()).getTime() - new Date(last.at).getTime()) / 86400000 : Infinity;
  if (!last) add({ name: "Backups", state: "warn", detail: `none yet (${dir})`, fix: "hewn backup now" });
  else add(ageDays < 2 ? { name: "Backups", state: "ok", detail: `last ${last.date} · ${dir}` } : { name: "Backups", state: "warn", detail: `last one is from ${last.date} (${dir})`, fix: "keep Hewn running (hewn service install), or hewn backup now" });
  return checks;
}

/**
 * Where workerd's secret files go at each start (`secrets-dir.ts`): the running Hewn's word for it, and why a start
 * failed if one did; else this shell's choice, checked without making anything.
 */
function secretFiles(root: string, running?: { folder: string; startError: { message: string } | null }): Check {
  const name = "Secret files";
  const fix = "make that folder yours alone (chmod 700, and no folder above it writable by others), or set HEWN_SECRETS_DIR to a folder of your own; then restart Hewn";
  if (running?.startError) return { name, state: "fail", detail: "workerd can't start: the folder for its secret files can't be used", raw: running.startError.message, fix };
  const where = (folder: string) => (/^hewn-[0-9a-f]{12}$/.test(basename(folder)) ? `kept in ${dirname(folder)}, not on the data disk` : "in the data folder at each workerd start; HEWN_SECRETS_DIR keeps them off the disk");
  if (running) return { name, state: "ok", detail: where(running.folder) };
  try {
    const folder = secretsFolder(root);
    if (!folder) return { name, state: "ok", detail: where(root) };
    checkSecretsFolder(folder);
    return { name, state: "ok", detail: where(folder) };
  } catch (e) {
    return { name, state: process.env.HEWN_SECRETS_DIR ? "fail" : "warn", detail: "the folder for workerd's secret files can't be used", raw: (e as Error).message, fix };
  }
}

export function formatChecks(checks: Check[]): string {
  const icon = { ok: "✔", warn: "!", fail: "✖" };
  // What a check says may hold what something answered: no control or format characters (bidi among them) reach the terminal.
  const plain = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, "");
  const lines = checks.map((c) => `${icon[c.state]} ${plain(c.name).padEnd(13)} ${plain(c.detail)}${c.raw ? `\n  ${" ".repeat(13)}   ${plain(c.raw)}` : ""}${c.fix ? `\n  ${" ".repeat(13)} → ${plain(c.fix)}` : ""}`);
  const bad = checks.filter((c) => c.state === "fail").length;
  const warn = checks.filter((c) => c.state === "warn").length;
  return `${lines.join("\n")}\n\n${bad ? `${bad} problem${bad > 1 ? "s" : ""}` : "No problems"}${warn ? `, ${warn} warning${warn > 1 ? "s" : ""}` : ""}.`;
}

/** Claude Code didn't say whether it's signed in on this Hewn: ask it again, and sign in where it then says no. */
const unclearFix = (platformHome: string) => `hewn builder status asks again; if it says not signed in: ${claudeSignInCommand(platformHome)}`;
