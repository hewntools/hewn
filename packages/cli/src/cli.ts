#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// SPDX-License-Identifier: AGPL-3.0-or-later
// The `hewn` CLI: runs Hewn (serve, service), and acts as the owner on it. Platform commands go to
// the running host (`hewn serve`) over its admin channel.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { backupLocation, backupNow, findBackup, listBackups, restoreBackup } from "./backup.ts";
import { BUILDERS, CLI_AGENTS, cliIntake, isCliAgent } from "./builders/cli-agents.ts";
import { startMetrics } from "./supervisor/metrics.ts";
import { idleLine } from "./supervisor/idle.ts";
import { connect, type PlatformClient, supervisorInfo } from "./cli-client.ts";
import { proxySteps } from "./url-steps.ts";
import { initConfig, publicListenFromEnv, readConfig, unreadJobsLine, writeConfig } from "./config.ts";
import { oldStatusKeys } from "./old-names.ts";
import { leftoverWorkerd, staleSupervisor, startMark } from "./pids.ts";
import { CLAUDE_TERMS_ASK, CLAUDE_TERMS_URL, claudeSignedIn, claudeSignIn, claudeSignInCommand, claudeSignInUnclear } from "./builders/sign-in.ts";
import { formatChecks, processUser, runDoctor } from "./doctor.ts";
import { openHome, writeFileAtomic } from "./home.ts";
import { openUrl as openInBrowser } from "./open-url.ts";
import { realSetupHooks } from "./setup/hooks.ts";
import { remoteBuilder, remoteIntake, remoteJobsFromEnv } from "./builders/remote.ts";
import * as service from "./service.ts";
import { defaultHome, harnesses, realExec, agentFilesAreOurs, refreshAgentFilesOnce, refreshPointers, refreshSkill } from "./setup/harnesses.ts";
import { runSetup, type WizardIO } from "./setup/wizard.ts";
import { runFirstSetup } from "./setup/first.ts";
import { onPath } from "./on-path.ts";
import { connectionLines } from "./connection-lines.ts";
import { channelFromEnv, copySwitchesFromEnv, hostedFromEnv, startSupervisor, supervisorFile } from "./supervisor/index.ts";
import { checkFormat, writeFormat } from "./supervisor/format.ts";
import { renderUnicodeCompact } from "uqr";
import { dnsRecords, localSite, publicSite } from "@hewntools/host-workerd/surface/site.ts";
import { webOrigin } from "@hewntools/host-workerd/surface/web.ts";
import { SKILL_NAME } from "@hewntools/core/skill.ts";
import { MANIFEST_FILE, manifestPath } from "@hewntools/core/manifest-names.ts";
import { APP_DIR, BUNDLED, NPM_PREFIX } from "./app-dir.ts";
import { tokenFetch } from "./token-fetch.ts";
import { localTime } from "./local-time.ts";
import { printable, printableStream } from "./printable.ts";

const [cmd, ...args] = process.argv.slice(2);
// Before anything opens the home folder: `hewn mcp --inspect` lists the tools for a directory and touches nothing.
if (cmd === "mcp") process.exit(await (await import("./mcp-inspect.ts")).mcpCommand(args));
const home = openHome();
const port = Number(process.env.HEWN_PORT ?? 7717);
const url = `http://127.0.0.1:${port}/mcp`;

const USAGE = `usage: hewn <command>

Run Hewn
  serve [--no-sandbox] run Hewn (workerd host, isolated apps) in this terminal
  service install [--force]|uninstall|start|stop|restart|status
                      run Hewn in the background (launchd on macOS, systemd user unit on Linux)
  doctor              check Hewn, the sandboxes, builders, agents, the secrets key and backups
  secrets-key new <file>
                      make a secrets key in a new file, yours alone, to hand Hewn at start (HEWN_SECRETS_KEY_FILE)
  secrets-key new --yes
                      make the key handed in this home's own: when its old key is lost, or for a backup tried
                      somewhere new. Secrets this key can't open count as not set; their apps ask for them again
  builder fetch claude|codex|opencode
                      in Hewn's Docker image: download that builder into the builders' volume (picking it in
                      the web client does it too); it's kept current
  builder sign-in claude [--yes] [claude auth login's own options]
                      sign Claude Code in for this Hewn, once, by Anthropic's own sign-in, in a home of its own
                      (your own Claude Code stays as it is; asks once for Anthropic's Commercial Terms, --yes
                      accepts them); builder status: whether it's signed in
  uninstall [--yes]   remove the service, agent registrations and the hewn command (asks first;
                      --yes doesn't). Your data and backups stay; it says how to remove them
  upgrade [--to <tag>]
                      move to the newest release in your 0.x line (or <tag>), install it, back up, restart
                      (data is migrated at start); --restart-only skips the move

Use it (as the owner; talks to the running Hewn)
  open [id]           open Hewn in the browser (at an app's page, with its id)
                      --print: print a sign-in link instead (on the public URL, with a QR code; --local for this machine's)
  url [<https://…> | --clear] [--listen <address> | --listen off]
                      the public URL: use Hewn from your phone or anywhere (prints the DNS records and proxy setup)
  status [--json]     apps, the supervisor, and whether Hewn is idle (and its next alarm)
  feedback [--days N] [--json]
                      how recent builds worked out: your answers to "Got what you asked for?", attempts,
                      what they ran on, and the signs in the record (a fix, a change soon after, a restore, a delete)
  install <dir | file.hewn.zip | https://…> [--name <name>] [--no-sample]
                      install an app from a source dir, or from a file or link someone shared (with its sample data)
  share <id> [--version N] [--out file.hewn.zip]
                      an app as a file to give someone: what's in it (personal data, secrets, your settings) first;
                      refused if it holds one of your own secrets or has no sample data
  connect <id>        give an app what it needs: config, secrets (hidden prompt or --from <path>) + approval;
                      a connection with a sign-in step asks you to sign in (--again to sign in anew)
  connections         connections to external services: health and what uses them
  models              the model provider, tiers, budget and this month's spend
                      models secret <provider> [--from <path>|--remove] [--expires <date>] | use <provider> | list
                      | tier <tier> <model-id>|--suggested | cap [<app>] <usd>|none
                      | price <provider/model> <in> <out> (USD per M tokens) | check
                      | set <app> <tier>|<provider/model> (what it uses; no builder)
  config <id> [NAME value]
                      show an app's config (non-secret settings like a site URL), or set one
  secrets list|set|import|rm <id> [NAME] [--from <path>]
  grants [id]         show requested / approved authority; grants approve <id> [grant]; grants deny <id> <grant>
  schedules [id]      list schedules; schedules add <id> <op> "<cadence>" [json input] | pause|resume|rm <schedule>
  logs <id> [-f] [-n N]
                      an app's call log
  watch [buildId]     follow a build live (default: the current one, or wait for the next)
  review [approve <buildId> [--yes] | reject <buildId>]
                      changes from agents that wait for you (approve asks first when it asks for access;
                      --yes doesn't)
  restore <id>        bring back a deleted app, with its data
  resume <id>         run a suspended app again (it worked over 10 s without a pause, 3 times in an hour)
  rollback <id> [version]
  export <id> [--out file.json]
  data reset <id> [--sample]
                      Start over: empty an app's data and keep the app (asks you to type the id);
                      --sample replays its sample data after
  data limit [<MB>] | data limit <id> <MB>|default
                      how big each app's data may grow (100 MB unless you change it), or one app's own
  purge <id>          permanently delete a deleted app (asks you to type the id)
  backup now|list|restore <date|file>|dir <path>
                      zipped snapshots (never secrets in plain text, never agent tokens)

Agents (MCP clients sign in with OAuth; you approve them)
  setup               first setup: Hewn in the background, the agents here, the builder's sign-in, then Home
  setup --agents claude-code,codex,opencode [--yes] [--dry-run]
                      connect local agents: registers Hewn with them, then they sign in
  agents              connected agents; agents pending | approve <code> [--scopes a,b] [--name n] [--only id,id]
                      | deny <code> | scopes <agent> a,b | app <agent> <app> on|off (or tool, its old name)
                      | revoke <agent>
  tunnel [status]     reach Hewn from cloud agents (claude.ai, ChatGPT): only MCP and sign-in are exposed
  tunnel start [--quick | --cloudflared <tunnel> --hostname <host> | --tailscale] | stop
  mcp --inspect       list Hewn's agent tools over stdio, for directories that read an MCP server's tools; it
                      runs no Hewn (no home folder, no port, no sign-in) and refuses tool calls`;

const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 ? args[i + 1] : undefined;
};
const positional = () => args.filter((x, i) => !x.startsWith("-") && !["--from", "--out", "-n", "--scopes", "--name", "--only", "--cloudflared", "--hostname", "--agents", "--listen", "--days"].includes(args[i - 1] ?? ""));

/** The client for owner commands; prints a clear error and exits on failure. */
async function owner<T>(fn: (c: PlatformClient) => Promise<T>): Promise<T | undefined> {
  let client: PlatformClient | undefined;
  try {
    client = await connect(home);
    return await fn(client);
  } catch (e) {
    console.error(printable((e as Error).message, { lines: true }));
    process.exitCode = 1;
  } finally {
    client?.close();
  }
}

/** Open Hewn in this machine's browser, signed in (`hewn open`): on a tool's page when `id` names one. */
async function openHere(c: PlatformClient, id?: string) {
  const p = c.url ? Number(new URL(c.url).port) : port;
  const site = localSite(p);
  const target = `${site.web}/auth?ticket=${await c.call("createWebTicket")}${id ? `&app=${encodeURIComponent(id)}` : ""}`;
  if (flag("print")) console.log("This link signs a browser on this machine in to Hewn as you. It works once and expires in 2 minutes.");
  else console.log(`Opening ${id ? `${id} in ` : ""}${site.web} (link valid 2 minutes, single use)`);
  openUrl(target);
}

/** One question in the terminal, on a reader of its own: what runs between questions (a sign-in) has the terminal. */
const terminalIO: WizardIO = {
  ask: async (q, signal) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await (signal ? rl.question(q, { signal }) : rl.question(q));
    } finally {
      rl.close();
    }
  },
  print: (l) => console.log(l),
};

/**
 * Sign Claude Code in for this Hewn's builds (`hewn builder sign-in claude`). Running Claude Code in a product falls
 * under Anthropic's Commercial Terms: accepted once per Hewn, and kept.
 */
async function builderSignIn(extra: string[] = []): Promise<boolean> {
  if (!readConfig(home).claudeTermsAccepted) {
    if (flag("yes")) console.log(`Accepting Anthropic's Commercial Terms for this Hewn (--yes):\n  ${CLAUDE_TERMS_URL}`);
    else if (!/^y(es)?$/i.test((await terminalIO.ask(CLAUDE_TERMS_ASK)).trim())) {
      console.log("Not signed in: Hewn runs Claude Code only under those terms.");
      return false;
    }
    const on = new Date().toISOString().slice(0, 10);
    writeConfig(home, { claudeTermsAccepted: on });
    console.log("Accepted for this Hewn.\n");
  }
  return claudeSignIn(home.root, { io: { print: (l) => console.log(l) }, extra });
}

/** Whether Hewn answers, waiting up to `ms` for one that's starting (just installed as a service). */
async function hewnAnswers(ms = 0): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    const c = await connect(home).catch(() => undefined);
    if (c) return (c.close(), true);
    if (Date.now() >= until) return false;
    await sleep(500);
  }
}

/**
 * Why the service can't be installed now, or undefined: a Hewn running, not as the service, for this home (its
 * supervisor's pid, the one that wrote supervisor.json) or any other on this port. `again`: the command to run after.
 */
async function runningBeside(again: string): Promise<string | undefined> {
  const st = service.status();
  const info = supervisorInfo(home);
  // `kill 0` sends nothing: it only asks whether the pid is there. A pid used again since isn't that Hewn.
  const alive = !!info?.pid && (() => {
    try {
      return process.kill(info.pid, 0), staleSupervisor(info.pid, info.start) === undefined;
    } catch {
      return false;
    }
  })();
  // This home's workerd left from a stopped run answers too: the service's start stops it (doctor says the same).
  const leftover = alive ? undefined : leftoverWorkerd(home.root);
  const answers = !alive && leftover === undefined && (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false));
  return service.runningBeside({ serviceRunning: st.running, busLost: st.busLost === true, homeRoot: home.root, port, pid: alive ? info!.pid : undefined, leftover, answers, again });
}

/** `hewn setup` with nothing named: Hewn in the background, the agents here, the builder's sign-in, then Home, where Get started is. */
async function firstSetup() {
  const docker = process.env.HEWN_CONTAINER === "docker";
  let installed = false;
  await runFirstSetup({
    io: terminalIO,
    terminal: !!process.stdin.isTTY && !!process.stdout.isTTY,
    background: {
      // This Hewn's service: one installed for another home (HEWN_HOME) doesn't count.
      done: () => docker || (service.installed()?.homeRoot === home.root && service.status().running),
      // A Hewn running in a terminal holds the port: the service's Hewn couldn't start beside it.
      blocked: () => runningBeside("hewn setup"),
      run: async () => {
        try {
          service.install(service.defaultSpec(home.root, port));
          console.log(`✔ Hewn runs in the background: starts at login, restarts if it stops\n  log: ${service.logFile(home.root)}`);
          return (installed = true);
        } catch (e) {
          console.log(`✖ The background service couldn't be installed.\n  ${(e as Error).message}`);
          return false;
        }
      },
    },
    // A service just installed takes a moment to answer.
    running: () => hewnAnswers(installed ? 30_000 : 0),
    agents: {
      run: async () =>
        (await owner(async (c) => {
          const r = await runSetup({ home, url, userHome: defaultHome(), harnesses: harnesses(), io: terminalIO, approvals: { pending: () => c.call("pendingAgents"), decide: (id, d) => c.call("decideAgent", id, d) } });
          return r.failed.length === 0;
        })) === true,
    },
    builder: {
      // Nothing to do where Claude Code isn't installed, or when it's signed in (or Hewn can't tell: hewn doctor says).
      done: async () => !onPath("claude") || (await claudeSignedIn(home.root)) !== false,
      run: () => builderSignIn(),
    },
    open: async () => void (await owner((c) => openHere(c))),
  });
}

const openUrl = (target: string) => {
  if (flag("print")) return console.log(target);
  if (!openInBrowser(target)) console.log(`Couldn't open a browser here. Open this link yourself:\n  ${target}`);
};

/** A grant an Allow gives, in words (`hewn review`): "reach api.example.com", "reach the host in FEED (10.0.0.5)". */
function allowWords(g: string, a: { keys: { name: string }[]; hosts?: Record<string, string>; ops?: Record<string, string>; ownNetwork?: string[] }): string {
  // The grant, its site and an operation's words come from an app's manifest: shown without control characters.
  return printable(grantInWords(g, a));
}

function grantInWords(g: string, a: { keys: { name: string }[]; hosts?: Record<string, string>; ops?: Record<string, string>; ownNetwork?: string[] }): string {
  // app: is capability: through 0.5.x (REMOVED IN 0.6.0, manifest-names.ts: the swap; the line stays, splitting g).
  const [kind, ...rest] = (g.startsWith("app:") ? `capability:${g.slice(4)}` : g).split(":");
  const x = rest.join(":");
  const where = (host: string) => (a.ownNetwork?.includes(host) ? `${host}, an address on your own network` : host);
  if (kind === "host" && x.startsWith("config:")) return `reach the host in ${x.slice(7)}${a.hosts?.[x.slice(7)] ? ` (${where(a.hosts[x.slice(7)])})` : ""}`;
  if (kind === "host") return `reach ${where(x)}`;
  if (kind === "capability") return `use ${x}${a.ops?.[g] ? ` (${a.ops[g]})` : ""}`;
  if (kind === "model") return `use a model (${x}), which costs per call`;
  return a.keys.some((k) => k.name === x) ? `use the secret ${x}` : `use your stored ${x}`;
}

/** "a", "a and b", "a, b and c". */
const andWords = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** Why Allow waits for a held build's values, in one sentence as its card says it; a new tool won't run without them. */
const waitsFor = (kind: string | undefined, id: string, fill: string[]) => {
  const is = fill.length === 1 ? "is" : "are";
  const it = fill.length === 1 ? "it is" : "they are";
  return printable(kind === "create" ? `${id} won't run until ${andWords(fill)} ${is} filled in, so Allow waits until ${it}.` : `Allow waits until ${andWords(fill)} ${is} filled in.`);
};

/**
 * Why a live tool won't run yet, in the web client's words (grants.js wontRun): what it waits for (switched off, said
 * no to), the settings and keys it has no value for, a model not set up. None when it's ready.
 */
/** Whether the running Hewn starts Claude Code on the owner's key (Runs on, a key set): yes or no, never the key. */
const claudeOnKey = (at: { url: string; adminToken: string }) =>
  tokenFetch(`${at.url}/_admin/call`, "x-hewn-admin", at.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "claudeOnKey" }) })
    .then((r) => r.json())
    .then((r: { result?: unknown }) => r.result === true)
    .catch(() => false);

async function wontRun(c: { call: (method: string, ...args: unknown[]) => Promise<any> }, id: string): Promise<string[]> {
  const r = await c.call("readiness", id);
  if (r.ready) return [];
  const items: { grant: string; kind: string; host?: string | null; sideEffect?: string; target?: string }[] = (await c.call("authorization", id)).items;
  const does = (g: string) => {
    const i = items.find((x) => x.grant === g) ?? { grant: g, kind: g.split(":")[0] };
    if (i.kind === "host") return `reach ${i.host ?? (g.startsWith("host:config:") ? `the host in ${g.slice(12)}` : g.slice(5))}`;
    if (i.kind === "capability") return `${i.sideEffect === "read" ? "read" : "write to"} ${i.target}`;
    return i.kind === "model" ? "use a model" : null;
  };
  // An optional tool's operations aren't among what it can't run without.
  const optional = new Set((r.optionalGrants ?? []) as string[]);
  const words = (r.pendingGrants as string[]).filter((g) => !optional.has(g)).map(does).filter((x): x is string => !!x);
  // A connection that signs in gets its keys by signing in, not by filling them in.
  const detail = await c.call("get", id).catch(() => null);
  const fills = signInFills(detail);
  const signIn = (r.missingSecrets as string[]).some((n) => fills.has(n));
  const unset = [...r.missingConfig, ...(r.missingSecrets as string[]).filter((n) => !fills.has(n))] as string[];
  return [
    r.suspended ? `${id} is suspended: ${r.suspended.reason}. It runs again once you resume it (hewn resume ${id}).` : "",
    r.unsupportedAbi ? `${id}: this version ${r.unsupportedAbi}. Upgrade Hewn, or roll it back.` : "",
    r.missingDependencies?.length ? `${id} won't run until the operations it uses are there again: ${andWords(r.missingDependencies)}.` : "",
    words.length ? `${id} won't run until you allow it to ${andWords(words)}, on its Info page.` : "",
    unset.length ? `${id} won't run until ${andWords(unset)} ${unset.length === 1 ? "is" : "are"} filled in.` : "",
    signIn && r.missingSecrets.length ? `${id} won't run until you sign in to it (Connections in the web client).` : "",
    r.missingModel ? `${id} won't run until a model is set up (Settings › AI › Models).` : "",
  ]
    .filter(Boolean)
    .map((l) => printable(l));
}

async function main() {
  switch (cmd) {
    case "serve": {
      // The workerd host: isolated capabilities, run by the supervisor. Foreground; Ctrl-C stops it.
      // A secrets key handed in through the environment is taken out of it before anything is started that would inherit it.
      (await import("./supervisor/master-key.ts")).takeHandedInKey();
      // workerd's own lines come through here, with what an app threw in them: lines and tabs stay, nothing else the terminal acts on.
      const log = (m: string) => console.error(`[${new Date().toISOString()}] ${printable(m, { lines: true, tabs: true })}`);
      if (process.env.HEWN_LOG_FILE) service.logToFile(process.env.HEWN_LOG_FILE);
      const format = checkFormat(home);
      if (format.refuse) throw new Error(format.refuse);
      if (format.upgradeFrom !== undefined && format.hasData) {
        const b = backupNow(home, backupLocation(home, readConfig(home).backupDir).dir);
        log(`data format ${format.upgradeFrom} → ${format.current}: backed up first (${b.file})`);
      }
      const upgrade = await import("./upgrade.ts");
      // A host that runs Hewn's builder and intake on its own keys (HEWN_BUILD_URL) adds "remote".
      const remote = remoteJobsFromEnv();
      if (remote) log(`builder and intake: also ${remote.label} (${new URL(remote.url).host})`);
      // A host that runs this Hewn for its owner, who has no terminal (HEWN_HOSTED).
      const hosted = hostedFromEnv();
      if (hosted) log("hosted: the web client sends the owner to the host, not to a terminal");
      // A builder or intake in platform.json looks set but isn't: said at start, where the owner looks.
      const unread = unreadJobsLine(home, { hosted: !!hosted });
      if (unread) log(unread);
      // A copy of someone's Hewn (a restore drill): no schedules (HEWN_SCHEDULES=off), little or no network (HEWN_NETWORK).
      const copy = copySwitchesFromEnv();
      // A machine that makes no Unix sockets: the two processes on loopback ports (HEWN_CHANNEL=ports).
      const channel = channelFromEnv();
      const sv = await startSupervisor({
        home,
        port,
        publicPort: process.env.HEWN_PUBLIC_PORT ? Number(process.env.HEWN_PUBLIC_PORT) : undefined,
        publicListen: publicListenFromEnv() ?? readConfig(home).publicListen,
        builders: remote ? { ...BUILDERS, remote: remoteBuilder(remote) } : BUILDERS,
        intake: (which, run, apiKey) => {
          if (which === "remote") {
            if (!remote) throw new Error("the host's intake isn't configured here (HEWN_BUILD_URL); pick another in Settings › AI");
            return remoteIntake(remote, run);
          }
          if (!isCliAgent(which)) throw new Error(`no intake named ${which}; pick one in Settings › AI`);
          return cliIntake(which, home.root, run, apiKey);
        },
        ...(remote ? { remote } : {}),
        ...(hosted ? { hosted } : {}),
        ...copy,
        ...channel,
        setup: await realSetupHooks(),
        sandbox: !flag("no-sandbox"),
        sandboxBuilders: () => readConfig(home).sandbox,
        latest: upgrade.latestRelease,
        newerLine: upgrade.newerLineRelease,
        // Only once a newer release is out: then its notes are fetched (at most twice a day).
        latestNotes: () => (upgrade.latestRelease() && upgrade.latestRelease() !== upgrade.appVersion() ? upgrade.latestNotes() : []),
        log,
      });
      writeFormat(home);
      writeFileAtomic(supervisorFile(home), JSON.stringify({ url: sv.url, adminToken: sv.adminToken, control: sv.control, publicListener: sv.publicNetwork ?? sv.publicUrl, pid: process.pid, start: startMark(process.pid) }) + "\n", 0o600);
      // Off unless set: a host that scrapes Hewn turns it on.
      const metricsPort = Number(process.env.HEWN_METRICS_PORT ?? 0);
      if (metricsPort) startMetrics({ port: metricsPort, url: sv.url, adminToken: sv.adminToken, version: (await import("./upgrade.ts")).appVersion(), log, status: sv.status });
      // The agents' Skill and pointer blocks as this version writes them, once per version, now that it has started: the
      // upgrade's own refresh ran in the old code. Only for the owner's own Hewn (agentFilesAreOurs), never a copy or a
      // test's Hewn beside it.
      if (agentFilesAreOurs({ homeRoot: home.root, env: process.env, hosted: !!hosted, copy: Object.keys(copy).length > 0, serviceHomeRoot: service.installed()?.homeRoot })) {
        try {
          const done = refreshAgentFilesOnce(defaultHome(), harnesses(), join(home.root, "agent-files-version"), upgrade.appVersion());
          for (const dir of done?.skill ?? []) log(`the Skill ${SKILL_NAME} written to ${dir}`);
          for (const file of done?.pointers ?? []) log(`the Hewn pointer in ${file} brought up to date`);
        } catch (e) {
          log(`the agents' Skill wasn't brought up to date: ${(e as Error).message}`);
        }
      }
      log(`Hewn on ${webOrigin(port)} · MCP ${sv.url}/mcp · tunnels point at ${sv.publicUrl}${sv.publicNetwork ? ` · public listener also on ${sv.publicNetwork}` : ""} · home ${home.root}${flag("no-sandbox") ? " · workerd sandbox OFF" : ""}`);
      // Claude Code builds or talks requests through here and isn't signed in on this Hewn: said at once, not at its first build.
      if (!hosted)
        void (async () => {
          const set = (await tokenFetch(`${sv.url}/_admin/settings`, "x-hewn-admin", sv.adminToken).then((r) => r.json()).catch(() => undefined)) as { builder?: string; intake?: string } | undefined;
          if ((set?.builder === "claude" || set?.intake === "claude") && !(await claudeOnKey(sv)) && (await claudeSignedIn(home.root)) === false) log(`Claude Code is not signed in.\nBuilds stop until you run this once:\n  ${claudeSignInCommand(home.root)}`);
        })().catch(() => {
          // A line at start only: Settings › AI, the Inbox and doctor say it too.
        });
      log(`Sign in: hewn open`);
      const stop = async () => {
        rmSync(supervisorFile(home), { force: true });
        await sv.stop();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      // The terminal or the SSH session closing: the workerds are in process groups of their own, so it doesn't reach
      // them, and Node would exit without its exit handlers. Stop them as on Ctrl-C.
      process.on("SIGHUP", stop);
      await new Promise(() => {});
      return;
    }

    case "service": {
      const sub = args[0] ?? "status";
      if (sub === "install") {
        // A Hewn already running, not as the service (in a terminal): the service would start a second one on its port,
        // which can't start. That one stops first.
        const beside = flag("force") ? undefined : await runningBeside("hewn service install");
        if (beside) throw new Error(beside);
        service.install(service.defaultSpec(home.root, port), { force: flag("force") });
        console.log(`✔ Hewn installed as a ${service.KIND} service: starts at login, restarts if it stops\n  log: ${service.logFile(home.root)}`);
      } else if (sub === "uninstall") {
        service.uninstall();
        console.log("✔ service removed");
      } else if (sub === "start") service.start(), console.log("✔ started");
      else if (sub === "restart") service.restart(), console.log("✔ restarted");
      else if (sub === "stop") console.log(service.stop() ? "✔ stopped (it starts again at next login; hewn service start to start it now)" : "not running (hewn service start to start it)");
      else if (sub === "status") {
        const st = service.status();
        // Report on the installed service, not on this shell's HEWN_HOME / HEWN_PORT.
        const svc = service.installed() ?? { homeRoot: home.root, port };
        const healthy = await fetch(`http://127.0.0.1:${svc.port}/health`).then((r) => r.ok, () => false);
        console.log(st.installed ? `installed (${service.unitPath()})\nhome: ${svc.homeRoot}` : "not installed: hewn service install");
        console.log(st.running ? `running${st.pid ? `, pid ${st.pid}` : ""}` : st.loaded ? `loaded, not running${st.lastExit ? ` (last exit: ${st.lastExit})` : ""}` : "not loaded");
        console.log(healthy ? `answering on port ${svc.port}` : `nothing answering on port ${svc.port}`);
        console.log(`log: ${service.logFile(svc.homeRoot)}`);
      } else throw new Error(`unknown: service ${sub}`);
      return;
    }

    case "upgrade": {
      // Move the checkout to the newest release (or --to <tag>), install it, check it builds.
      // Then: data is migrated by the new code at start (with a backup first).
      const { isCheckout, upgradeCheckout, upgradeNpm, newerLineNote, appVersion } = await import("./upgrade.ts");
      // The Skill as the code now on disk ships it (readSkill reads the file), for every agent set up with Hewn, and
      // the pointer blocks setup wrote, so they name the Skill as it is now.
      const skill = () => {
        for (const dir of refreshSkill(defaultHome(), harnesses())) console.log(`✔ the Skill ${SKILL_NAME} written to ${dir}`);
        for (const file of refreshPointers(defaultHome())) console.log(`✔ the Hewn pointer in ${file} brought up to date`);
      };
      // A newer line (0.4 → 0.5) is a move the owner makes: a plain upgrade names it and the command, last.
      const newer = (r: { newerLine?: string }) => r.newerLine && console.log(`\n${newerLineNote(r.newerLine, appVersion())}`);
      let moved: { newerLine?: string } = {};
      if (BUNDLED && !flag("restart-only")) {
        const r = upgradeNpm({ to: option("to"), log: (l) => console.log(`  ${l}`) });
        if (r.command) return (console.log(`Hewn ${r.to} is out. npm needs more rights here; run:\n  ${r.command}\nthen: hewn upgrade --restart-only`), newer(r));
        if (!r.changed) return (console.log(`✔ already on ${r.to}`), skill(), newer(r));
        console.log(`✔ ${r.from} → ${r.to}`);
        moved = r;
      } else if (isCheckout() && !flag("restart-only")) {
        const r = await upgradeCheckout({ to: option("to"), log: (l) => console.log(`  ${l}`) });
        if (!r.changed) return (console.log(`✔ already on ${r.to}`), skill(), newer(r));
        console.log(`✔ ${r.from} → ${r.to}`);
        moved = r;
      }
      skill();
      const b = backupNow(home, backupLocation(home, readConfig(home).backupDir).dir);
      console.log(`✔ backed up: ${b.file}`);
      if (service.status().installed) {
        service.restart();
        console.log("✔ restarted on the installed code");
      } else console.log("Now restart hewn serve (it upgrades the data format at start).");
      newer(moved);
      return;
    }

    case "uninstall": {
      const { uninstallPlan } = await import("./uninstall.ts");
      const { defaultKeySource } = await import("./supervisor/master-key.ts");
      const npmBin = (() => {
        const r = spawnSync("npm", ["prefix", "-g"], { encoding: "utf8" });
        return r.status === 0 ? [join(r.stdout.trim(), "bin")] : [];
      })();
      const st = service.status();
      const plan = uninstallPlan({
        homeRoot: home.root,
        backupDir: backupLocation(home, readConfig(home).backupDir).dir,
        claudeSignedInOnce: !!readConfig(home).claudeTermsAccepted,
        appDir: APP_DIR,
        bundled: BUNDLED,
        npmPrefix: NPM_PREFIX,
        userHome: defaultHome(),
        harnesses: harnesses(),
        exec: realExec,
        service: { installed: st.installed || st.loaded, uninstall: () => service.uninstall() },
        binDirs: [...npmBin, join(defaultHome(), ".local", "bin")],
        keySource: defaultKeySource(home.root),
        linux: process.platform === "linux",
      });
      let yes = flag("yes");
      if (!plan.steps.length) console.log("Nothing to remove: no service, agent registrations or hewn command.");
      else if (!yes) {
        console.log("This removes:");
        for (const s of plan.steps) console.log(`  - ${s.describe}`);
        if (process.stdin.isTTY) {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          yes = /^y(es)?$/i.test((await rl.question("Remove them? [y/N] ")).trim());
          rl.close();
        }
        if (!yes) console.log(process.stdin.isTTY ? "Nothing removed." : "Nothing removed (not a terminal: run hewn uninstall --yes).");
      }
      for (const s of yes ? plan.steps : []) {
        try {
          await s.run();
          console.log(`  ✔ ${s.describe}`);
        } catch (e) {
          process.exitCode = 1;
          console.log(`  ✖ ${s.describe}\n    ${(e as Error).message}`);
        }
      }
      console.log("\nKept (remove them yourself when you're sure):");
      for (const l of plan.leftovers) console.log(`  ${l}`);
      return;
    }

    case "version":
    case "--version":
      return console.log((await import("./upgrade.ts")).appVersion());

    case "secrets-key": {
      const { newKeyFile, replaceLostKey } = await import("./supervisor/master-key.ts");
      const [sub, file] = positional();
      if (sub !== "new" || (!file && !flag("yes"))) throw new Error("usage: hewn secrets-key new <file> | hewn secrets-key new --yes");
      if (file) {
        newKeyFile(resolve(file));
        return console.log(`✔ a new secrets key in ${resolve(file)} (yours alone). Hand it to Hewn with HEWN_SECRETS_KEY_FILE. It's the only copy: without it your stored secrets can't be read.`);
      }
      const r = replaceLostKey(home.root);
      return console.log(`✔ a new secrets key for this home (${r.source}).${r.held ? ` ${r.held} of the secrets it holds can't be read with it: their apps ask for them again.` : ""} Start Hewn now.`);
    }

    case "doctor": {
      const info = supervisorInfo(home);
      const ctl = info ? (path: string) => tokenFetch(`${info.control.url}${path}`, "x-hewn-control", info.control.token, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => (r.ok ? r.json() : undefined)) : undefined;
      const checks = await runDoctor({
        home,
        port: info ? Number(new URL(info.url).port) : port,
        // Its pid gone or used again since, the file is left from a Hewn that died; a workerd of that run may still answer.
        deadSupervisor: info ? () => staleSupervisor(info.pid, info.start) : undefined,
        container: info && info.pid !== process.pid ? () => processUser(info.pid) : undefined,
        leftoverWorkerd: () => leftoverWorkerd(home.root),
        userHome: defaultHome(),
        harnesses: harnesses(),
        service: () => service.status(),
        control: ctl ? () => ctl("/control/status") as any : undefined,
        tunnel: ctl ? () => ctl("/control/tunnel") as any : undefined,
        publicUrl: info
          ? async () => ((await tokenFetch(`${info.url}/_admin/call`, "x-hewn-admin", info.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "publicUrl" }) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))) as { result: string | null }).result
          : undefined,
        pendingAgents: info
          ? async () => ((await tokenFetch(`${info.url}/_admin/call`, "x-hewn-admin", info.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "pendingAgents" }) }).then((r) => r.json())) as { result: unknown[] }).result.length
          : undefined,
        unreadableSecrets: info
          ? async () => ((await tokenFetch(`${info.url}/_admin/call`, "x-hewn-admin", info.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "unreadableSecrets" }) }).then((r) => r.json())) as { result: { capabilityId: string; name: string }[] }).result
          : undefined,
        settings: info
          ? async () => (await tokenFetch(`${info.url}/_admin/settings`, "x-hewn-admin", info.adminToken).then((r) => r.json())) as { builder: string; intake: string }
          : undefined,
        claudeOnKey: info ? () => claudeOnKey(info) : undefined,
      });
      console.log(formatChecks(checks));
      if (checks.some((c) => c.state === "fail")) process.exitCode = 1;
      return;
    }

    case "builder": {
      const [sub, which] = positional();
      if (sub === "sign-in") {
        if (which !== "claude") {
          console.error(`usage: hewn builder sign-in claude${which === "codex" || which === "opencode" ? `\n${which === "codex" ? "Codex" : "OpenCode"} runs on your own sign-in: sign in to it as you always do.` : ""}`);
          process.exitCode = 1;
          return;
        }
        // Claude Code's own options go to its sign-in (--console, --sso, --email).
        const extra = args.slice(args.indexOf(which) + 1).filter((a) => a !== "--yes");
        if (!(await builderSignIn(extra))) process.exitCode = 1;
        return;
      }
      // Hewn's Docker image: download a builder now (Hewn does it too when it's picked in the web client).
      if (sub === "fetch") {
        const { inImage, PACKAGES } = await import("./builders/fetch.ts");
        if (!inImage()) throw new Error(`A builder is downloaded only in the Docker image: install it yourself (${which && isCliAgent(which) ? CLI_AGENTS[which].install : "see hewn doctor"})`);
        if (!which || !isCliAgent(which)) throw new Error("usage: hewn builder fetch claude|codex|opencode");
        const info = supervisorInfo(home);
        if (!info) throw new Error("Hewn isn't running: start it (docker compose up -d), then fetch again");
        console.log(`Downloading ${CLI_AGENTS[which].label} (${PACKAGES[which].pkg} from npm)…`);
        // Started, then asked how it goes every 2 s: a download can outlast how long a request waits for an answer.
        const ask = async (poll: boolean) => {
          const r = await tokenFetch(`${info.control.url}/control/fetch-builder`, "x-hewn-control", info.control.token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: which, poll }) });
          return { status: r.status, ...((await r.json().catch(() => ({}))) as { state?: string; version?: string; why?: string; error?: string }) };
        };
        let s = await ask(false);
        while (s.state === "fetching") {
          await new Promise((ok) => setTimeout(ok, 2000));
          s = await ask(true);
        }
        if (s.state === "done") return console.log(`✔ ${CLI_AGENTS[which].label} ${s.version}. Sign it in: ${(await import("./builders/fetch.ts")).DOCKER_SIGN_IN[which]}`);
        throw new Error(`couldn't download ${CLI_AGENTS[which].label}${s.why ? `: ${s.why}` : ". Try again in a minute."}${!s.why && (s.error || s.status) ? `\n    ${s.error ?? `HTTP ${s.status}`}` : ""}`);
      }
      if (sub === undefined || sub === "status") {
        const s = await claudeSignedIn(home.root);
        console.log(`${s ? "✔" : s === false ? "✖" : "?"} Claude Code  ${s ? "signed in" : s === false ? `not signed in: ${claudeSignInCommand(home.root)}` : `can't tell: asked, it didn't answer yes or no (${claudeSignInUnclear(home.root)}). Run hewn doctor`}`);
        console.log("  Codex and OpenCode run on your own sign-in.");
        return;
      }
      console.log(USAGE);
      process.exitCode = 1;
      return;
    }

    case "open": {
      const id = positional()[0];
      await owner(async (c) => {
        // A tool opens on its page in the web client, as clicking it does: signed in by the same link.
        if (id) await c.call("get", id);
        const ticket = () => c.call("createWebTicket");
        const app = id ? `&app=${encodeURIComponent(id)}` : "";
        // --print is for another device (over SSH): the public URL's link when there is one.
        const publicUrl: string | null = flag("print") && !flag("local") ? await c.call("publicUrl") : null;
        if (publicUrl) {
          const site = publicSite(publicUrl);
          const target = `${site.web}/auth?ticket=${await ticket()}${app}`;
          console.log(renderUnicodeCompact(target, { border: 2 }));
          console.log("Scan it with your phone, or open the link below on any device. It signs that device in to Hewn as you. It works once and expires in 2 minutes; then add a passkey there to sign in without a link.\n");
          return console.log(target);
        }
        await openHere(c, id);
      });
      return;
    }

    case "url":
      return void (await owner((c) => urlCommand(c)));

    case "status":
      await owner(async (c) => {
        const caps = await c.call("list");
        const st = c.control ? await c.control("/control/status") : undefined;
        // --json: the same, for a script or a host's loop (`idle` is the idle report GET /status gives on the metrics port).
        const apps = caps.map((x: any) => ({ id: x.id, name: x.name, ready: x.ready }));
        if (flag("json")) return void console.log(JSON.stringify({ url: c.url, apps, ...oldStatusKeys(apps), ...(st ? (({ idle, ...supervisor }) => ({ supervisor, idle }))(st) : {}) }, null, 2));
        console.log(`Hewn at ${c.url}`);
        console.table(apps.map((x: { id: string; name: string; ready: boolean }) => ({ id: printable(x.id), name: printable(x.name), ready: x.ready })));
        if (st) {
          console.log(`up ${st.upSeconds}s · restarts: Hewn ${st.restarts}, apps ${st.appsRestarts ?? 0} · secrets key ${KEY_WORDS[st.keySource] ?? st.keySource} · sandbox ${st.sandbox ? "on" : "OFF"} · last backup ${st.backups.last?.date ?? "none"}${st.schedules === "off" ? " · schedules off" : ""}${st.network && st.network !== "on" ? ` · network ${st.network === "get" ? "GET only" : "off"}` : ""}${st.channel === "ports" ? " · local ports" : ""}`);
          if (st.idle) console.log(idleLine(st.idle));
        }
      });
      return;

    case "connections":
    // Called accounts until 0.5.0: still works, unlisted. REMOVED IN 0.6.0: the `case "accounts":` line; `case "connections":` stays.
    case "accounts":
      await owner(async (c) => {
        const { connections } = await c.call("accounts");
        if (!connections.length) console.log("No connections yet. They're built when an app needs an external service.");
        for (const x of connections) console.log(connectionLines(x));
      });
      return;

    case "install": {
      const given = positional()[0] ?? "";
      const dir = resolve(given);
      const info = supervisorInfo(home);
      if (!info) throw new Error("Hewn isn't running: start it with hewn serve (or hewn service install)");
      // A shared tool's file (a zip) or link (Hewn fetches it: https only, 5 MB): installed under its name (or --name), with its sample data unless --no-sample.
      const link = /^[a-z][a-z0-9+.-]*:\/\//i.test(given);
      const zip = !link && statSync(dir, { throwIfNoEntry: false })?.isFile();
      // A folder's app.json, or its capability.json (the name before 0.5.0): Hewn refuses one with both, saying so.
      // REMOVED IN 0.6.0: capability.json here (manifest-names.ts); the line stays, finding app.json alone.
      const file = zip || link ? undefined : (manifestPath((p) => existsSync(resolve(dir, p)), dir) ?? MANIFEST_FILE);
      const manifest = file ? JSON.parse(readFileSync(resolve(dir, file), "utf8")) : null;
      const shared = { ...(option("name") ? { name: option("name") } : {}), sample: !args.includes("--no-sample"), wait: true };
      const body = link ? { url: given, ...shared } : zip ? { bundle: readFileSync(dir).toString("base64"), ...shared } : { name: manifest.name, purpose: manifest.purpose, dir, wait: true };
      const res = await tokenFetch(`${info.url}/_admin/install`, "x-hewn-admin", info.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = (await res.json()) as any;
      // A directory's manifest names a deleted tool's id: how to bring it back, or to install this one beside it.
      // (A file or a link takes its name; a deleted tool's name is free.)
      const archived = result.details?.archived;
      if (!res.ok && archived) throw new Error(`${archived.name} (${archived.id}) was deleted and is kept with its data: hewn restore ${archived.id} brings it back, hewn purge ${archived.id} deletes it for good, or install this one under another name (another id in its ${file ?? MANIFEST_FILE})`);
      if (!res.ok) throw new Error(result.message ?? result.error);
      // Not live: the plain line, then the build's own log under it, which says why (#653).
      if (result.status === "promoted") {
        console.log(`✔ ${printable(result.capabilityId)} v${printable(result.resultVersion)}`);
        // A folder that still uses the names from before 0.5.0 is told so once (REMOVED IN 0.6.0, manifest-names.ts).
        const old = (result.log ?? []).find((l: string) => / old names: /.test(` ${l}`));
        if (old) console.log(`  ${printable(old.replace(/^.*?old names: it uses /, "This folder uses "))}`);
      }
      else console.log(`✖ ${printable(result.failure?.title ?? "The app didn't go live.")}${(result.log ?? []).length ? `\n${result.log.map((l: string) => `    ${printable(l)}`).join("\n")}` : ""}`);
      process.exitCode = result.status === "promoted" ? 0 : 1;
      return;
    }

    case "connect":
    case "config":
    case "secrets":
    case "grants": {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      await owner((c) => authority(c, cmd, rl));
      rl.close();
      return;
    }

    case "schedules":
      await owner((c) => schedules(c));
      return;

    case "models": {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      await owner((c) => models(c, rl));
      rl.close();
      return;
    }

    case "review":
      await owner(async (c) => {
        const [action, id] = positional();
        // What an Allow gives with it, and apart, what waits for an app that isn't installed: said as the card says it.
        const allowLines = (allow: any): string[] => {
          const notYet: string[] = allow?.waiting ?? [];
          const allows = (allow?.grants ?? []).filter((g: string) => !notYet.includes(g));
          return [
            allows.length ? `    allowing it also lets it: ${allows.map((g: string) => allowWords(g, allow)).join("; ")}` : "",
            notYet.length ? `    not allowed with it, since the app isn't installed: ${notYet.map((g: string) => allowWords(g, allow)).join("; ")}` : "",
          ].filter(Boolean);
        };
        if (action === "approve" || action === "reject") {
          if (!id) throw new Error(action === "approve" ? "usage: hewn review approve <buildId> [--yes]" : "usage: hewn review reject <buildId>");
          // Values it goes live with (a setting, a key) are filled in on the web client's card, with its Allow.
          const held = action === "approve" ? (await c.call("buildsInReview")).find((x: { buildId: string }) => x.buildId === id) : undefined;
          const a = held?.review?.allow;
          const fill = a ? [...a.settings, ...(a.signIn ? [] : a.keys)].map((x: { name: string }) => x.name) : [];
          if (fill.length) {
            const tool = held?.capabilityId ?? id;
            console.log(`✖ ${waitsFor(held?.kind, tool, fill)} Allow it in the web client's Inbox, where you fill ${fill.length === 1 ? "it" : "them"} in.`);
            process.exitCode = 1;
            return;
          }
          // The owner allows what they saw: what it gives is printed here and goes back with the Allow, as the card's does.
          // Changed since (an app it asks for went live, or went): refused, and it's printed again on the next run.
          if (action === "approve" && a) {
            const lines = allowLines(a);
            if (lines.length) {
              console.log(lines.map((l) => l.trim()).map((l) => `${l[0].toUpperCase()}${l.slice(1)}`).join("\n"));
              const rl = createInterface({ input: process.stdin, output: process.stdout });
              const ok = flag("yes") || (await rl.question("Allow? [y/N] ")).trim().toLowerCase().startsWith("y");
              rl.close();
              if (!ok) return console.log("Not allowed.");
            }
          }
          const b = await c
            .call(action === "approve" ? "approveBuild" : "rejectBuild", id, ...(action === "approve" && a ? [{ waiting: a.waiting ?? [] }] : []))
            .catch((e: Error) => {
              if (action === "approve" && /^What it asks for changed\.$/.test(e.message)) return null;
              throw e;
            });
          if (!b) {
            console.log(`✖ What it asks for changed. Run hewn review approve ${id} again to look at it.`);
            process.exitCode = 1;
            return;
          }
          const app = printable(b.capabilityId);
          console.log(b.status === "promoted" ? `✔ ${app}: v${printable(b.resultVersion)} is live` : b.status === "cancelled" ? `✔ turned down: ${b.kind === "create" ? `${app} never went live` : `${app} is unchanged`}` : `✖ ${printable(b.failure?.title ?? "The change didn't go live.")}${b.log?.length ? `\n    ${printable(b.log.at(-1))}` : ""}`);
          // Live but not ready: what won't work, as the web client says it, and where to fix it.
          if (b.status === "promoted") for (const line of await wontRun(c, b.capabilityId)) console.log(`⚠ ${line}`);
          return;
        }
        if (action) throw new Error("usage: hewn review [approve <buildId> [--yes] | reject <buildId>]");
        const list = await c.call("buildsInReview");
        if (!list.length) return void console.log("Nothing waits for your review.");
        const verb: Record<string, string> = { read: "READ", write: "CHANGE", destructive: "DELETE" };
        for (const b of list) {
          const r = b.review;
          // As the card says it: the owner's own is "You" ("You asked for a change to"), a review of all of an app (`whole`)
          // a change's, naming nothing added.
          const yours = b.requestedBy === "web" || b.requestedBy === "user" || String(b.requestedBy).startsWith("ui:");
          const who = yours ? "You" : b.submittedBy ?? b.requestedBy;
          const adds = !r.whole && r.newOperations.length > 0;
          const what =
            b.kind === "create"
              ? b.submittedBy ? `${who} wrote and submitted a new app,` : `${who} asked for a new app,`
              : b.submittedBy ? `${who} wrote and submitted a change to`
              : yours ? (adds ? "You asked to add to" : "You asked for a change to")
              : `${who} wants to ${adds ? "add to" : "change"}`;
          console.log(`${printable(b.buildId)}  ${printable(what)} ${printable(b.capabilityId)}`);
          // What your builder read in an agent's own code, or why it wasn't read.
          const read = b.reading;
          if (read?.summary) {
            console.log(`    what it does: ${printable(read.summary.message)}`);
            for (const f of (read.summary.findings ?? []).filter((x: any) => x.kind === "warn")) console.log(`    ! ${printable(f.title)}${f.file ? `  (${printable(f.file)}${f.line ? `:${printable(f.line)}` : ""})` : ""}`);
          } else if (read?.unread) console.log(`    the code wasn't read: ${printable(read.unread)}`);
          // What waits for an app that isn't installed isn't allowed with it: said apart.
          for (const line of allowLines(r.allow)) console.log(line);
          const fill = r.allow ? [...r.allow.settings, ...(r.allow.signIn ? [] : r.allow.keys)].map((x: { name: string }) => x.name) : [];
          if (fill.length) console.log(`    ⚠ ${waitsFor(b.kind, b.capabilityId, fill)} Fill ${fill.length === 1 ? "it" : "them"} in on its card in the web client's Inbox.`);
          if (r.asks) console.log(`    it asks for ${[r.asks.grants.length && `new access (${r.asks.grants.map((g: string) => allowWords(g, r.allow ?? { keys: [] })).join(", ")})`, r.asks.settings.length && `new or changed settings (${printable(r.asks.settings.join(", "))})`].filter(Boolean).join(" and ")}`);
          if (r.moved) console.log("    the app was rolled back, changed or deleted while this was built");
          if (r.whole) console.log(r.whole === "has" ? "    all of the app waits: it gets HITL after an agent changed it without your review" : "    all of the app waits: it can use HITL after an agent changed it without your review");
          else if (r.connectionHeld) console.log(b.kind === "create" ? "    the app is a new connection, so it waits for you" : "    the app is a connection, so changes to it wait for you");
          else if (r.hitl) console.log(r.hitl === "has" ? "    the app has HITL operations, so changes to it wait for you" : "    the app can use HITL operations of another app, so changes to it wait for you");
          if (r.connection) console.log("    it's a connection: this code holds your sign-in for that service");
          for (const o of r.newOperations) {
            console.log(`    + ${printable(o.key)}: agents can then ${printable(verb[o.sideEffect] ?? o.sideEffect)}: ${printable(o.description)}`);
            // An example is lines by design: each shown on a line of its own, indented under the operation.
            if (o.example) console.log(String(o.example).split("\n").slice(0, 8).map((l: string) => `        ${printable(l)}`).join("\n"));
          }
          const c = r.changes;
          if (c) {
            const also = [c.ui && "the page", c.migrations.length && "the data", c.newGrants.length && `new access (${c.newGrants.map((g: string) => allowWords(g, r.allow ?? { keys: [] })).join(", ")})`, c.changedOperations.length && `updates ${printable(c.changedOperations.join(", "))}`, c.removedOperations.length && `removes ${printable(c.removedOperations.join(", "))}`].filter(Boolean);
            console.log(`    ${also.length ? `also changes: ${also.join("; ")}` : "nothing else changes"}`);
          }
          console.log(`    ${b.submittedBy ? "says" : "asked"}: "${printable(String(b.request.request ?? "").slice(0, 160))}"`);
        }
        console.log("\nAllow: hewn review approve <buildId>   Don't allow: hewn review reject <buildId>");
      });
      return;

    case "restore":
      await owner(async (c) => {
        await c.call("restore", positional()[0] ?? "");
        console.log(`✔ ${positional()[0]} restored`);
      });
      return;

    case "resume":
      await owner(async (c) => {
        await c.call("resume", positional()[0] ?? "");
        console.log(`✔ ${positional()[0]} resumed: its calls, schedules and widgets run again`);
      });
      return;

    case "rollback":
      await owner(async (c) => {
        const [id, v] = positional();
        // Hewn's own number, not a chip's "v4": an installed app's chips show other numbers (#791).
        if (v !== undefined && !/^\d+$/.test(v)) throw new Error(`${v} isn't a version number here: hewn rollback takes the number at the end of the version page address, in Versions › Details (#/c/${id ?? "<id>"}/v/<N>)`);
        const { from, to, words } = await c.call("rollback", id ?? "", v !== undefined ? Number(v) : undefined);
        // The versions as Hewn shows them (#791), then the numbers this command takes, where they differ.
        const own = `v${from} → v${to}`;
        console.log(`✔ ${id}: ${printable(words ?? own)}${words && words !== own ? ` (to undo: hewn rollback ${id} ${from})` : ""}`);
      });
      return;

    case "export":
      await owner(async (c) => {
        const data = JSON.stringify(await c.call("exportData", positional()[0] ?? ""), null, 2);
        const out = option("out");
        if (out) writeFileSync(out, data + "\n", { mode: 0o600 }), console.error(`✔ wrote ${out}`);
        else console.log(data);
      });
      return;

    case "share": {
      const id = positional()[0] ?? "";
      const info = supervisorInfo(home);
      if (!info) throw new Error("Hewn isn't running: start it with hewn serve (or hewn service install)");
      const version = option("version");
      const res = await tokenFetch(`${info.url}/_admin/share`, "x-hewn-admin", info.adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ capabilityId: id, ...(version ? { version: Number(version.replace(/^v/, "")) } : {}) }) });
      const out = (await res.json()) as any;
      if (!res.ok) throw new Error(out.message ?? out.error);
      const { check } = out;
      // The number Hewn shows and the file carries (#784), then the one --version takes, where they differ.
      const shown = check.shown ?? check.version;
      console.log(`${printable(check.name)} v${printable(shown)}${shown !== check.version ? ` (--version ${check.version})` : ""}: ${check.files} files${check.sample ? `, sample data (${check.sample.calls} calls)` : ""}`);
      for (const f of check.findings) console.log(`  ${f.blocks ? "✖" : "!"} ${printable(f.file)}:${f.line}  ${printable(f.label)}: ${printable(f.masked)}`);
      if (!check.findings.length) console.log("  nothing personal or shaped like a secret found");
      console.log("  never in it: your data, secrets, settings, conversations, logs");
      // The license it goes under (Share… in Hewn picks another; it's remembered for the tool).
      if (check.license) console.log(`  license: ${check.license.id === "none" ? "all rights reserved (no license)" : `${check.license.id}, ${printable(check.license.copyright)}`}`);
      // One of your own secrets, or anything shaped like one: no Hewn would install it.
      if (check.blocked && check.blocked.kind !== "no-sample") {
        process.exitCode = 1;
        const keys = check.findings.filter((f: any) => f.blocks);
        return void console.error(`✖ ${keys.every((f: any) => f.kind === "secret") ? "your own secrets are" : "secrets are"} in it (✖ above: ${keys.map((f: any) => `${printable(f.file)}:${f.line}`).join(", ")}). Remove them, then share again.`);
      }
      if (check.blocked?.kind === "no-sample") {
        process.exitCode = 1;
        return void console.error(`✖ ${id} has no sample data (sample/calls.json), and an app needs it to be shared. Open Share… on it in Hewn: Ask builder adds some, or write it yourself.`);
      }
      const file = resolve(option("out") ?? out.name);
      writeFileSync(file, Buffer.from(out.bundle, "base64"));
      console.log(`✔ wrote ${printable(file)}`);
      return;
    }

    case "data": {
      const [sub, id, mb] = positional();
      if (sub === "limit") {
        await owner((c) => dataLimit(c, id, mb));
        return;
      }
      if (sub !== "reset" || !id) throw new Error("usage: hewn data reset <id> [--sample] | hewn data limit [<MB>] | hewn data limit <id> <MB>|default");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const typed = (await rl.question(`Start ${id} over: the data is deleted and the app stays.\nType ${id} to confirm: `)).trim();
      rl.close();
      await owner(async (c) => {
        const r = await c.call("startOver", id, { confirm: typed, sample: args.includes("--sample") });
        const failed = r.sample?.failed;
        console.log(`✔ ${id} started over${r.sample && !failed ? `, with its sample data (${r.sample.calls} calls)` : ""}`);
        if (failed) console.log(`  Sample data stopped at call ${failed.index + 1}.\n  The app's data was emptied again.\n    ${printable(failed.error)}`);
      });
      return;
    }

    case "purge": {
      const id = positional()[0] ?? "";
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const typed = (await rl.question(`Permanently delete ${id}: its code, versions, data, logs and secrets. This can't be undone.\nType ${id} to confirm: `)).trim();
      rl.close();
      await owner(async (c) => {
        await c.call("purge", id, typed);
        console.log(`✔ ${id} permanently deleted`);
      });
      return;
    }

    case "backup": {
      const sub = args[0] ?? "list";
      const info = supervisorInfo(home);
      const running = info && (await fetch(`${info.url}/health`).then((r) => r.ok, () => false));
      const ctl = async (path: string, body: unknown = {}) => {
        const res = await tokenFetch(`${info!.control.url}${path}`, "x-hewn-control", info!.control.token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const out = (await res.json()) as any;
        if (!res.ok) throw new Error(out.error ?? "the request to the running Hewn failed");
        return out;
      };
      const dir = backupLocation(home, readConfig(home).backupDir).dir;
      if (sub === "dir") {
        if (!args[1]) return console.log(dir);
        try {
          writeConfig(home, { backupDir: resolve(args[1]) });
        } catch (e) {
          // The words first, then Node's own error on a line of its own (kept out of the words for the web).
          const raw = (e as { details?: { raw?: string } }).details?.raw;
          return void ((process.exitCode = 1), console.error((e as Error).message + (raw ? `\n${raw}` : "")));
        }
        return console.log(`✔ backups go to ${resolve(args[1])}`);
      }
      if (sub === "now") {
        const b = running ? await ctl("/control/backup") : backupNow(home, dir);
        return console.log(`✔ ${b.file} (${(b.bytes / 1024).toFixed(0)} KB)`);
      }
      if (sub === "list") {
        console.log(dir);
        const all = listBackups(dir);
        if (!all.length) return console.log("  no backups yet: hewn backup now");
        for (const b of all) console.log(`  ${b.date}  ${(b.bytes / 1024).toFixed(0).padStart(7)} KB  ${b.name}`);
        return;
      }
      if (sub === "restore") {
        if (!args[1]) throw new Error("usage: hewn backup restore <date|file>");
        const file = findBackup(dir, args[1]);
        // A running Hewn stops, restores and starts again; otherwise restore in place. There the home's secrets key is
        // found, or made while the home holds no secrets yet: a Hewn then starts on the restored ones (any stored with
        // another key count as not set), as one that was running does. A home that holds secrets and has lost its key
        // is refused here as it is at start.
        const key = running ? undefined : (await import("./supervisor/master-key.ts")).keyBeforeRestore(home.root);
        const r = running ? await ctl("/control/restore", { file }) : restoreBackup(home, file);
        console.log(`✔ restored ${file}\n  what it replaced is kept at ${r.aside}`);
        const held = key?.made ? (await import("./supervisor/master-key.ts")).secretsHeld(home.root) : 0;
        if (held) console.log(`! This home got a new secrets key, so the backup's ${held} secret${held === 1 ? "" : "s"} (stored with the key of the Hewn that made it) count as not set. To keep them, bring that key (docs/data.md, "Moving to a new machine").`);
        if (running) {
          const lost = ((await owner((c) => c.call("unreadableSecrets"))) ?? []) as { capabilityId: string; name: string }[];
          if (lost.length) console.log(`! ${lost.length} secret(s) were stored with another secrets key (another machine or home) and count as not set: ${lost.map((s) => printable(`${s.capabilityId} ${s.name}`)).join(", ")}\n  Set them again (open each app), or see docs/data.md to bring the old key.`);
        }
        return;
      }
      throw new Error(`unknown: backup ${sub}`);
    }

    case "logs": {
      const id = positional()[0];
      if (!id) return void ((process.exitCode = 1), console.error("usage: hewn logs <app> [-f] [-n N]"));
      const n = Number(option("n") ?? args[args.indexOf("-n") + 1] ?? 50) || 50;
      await owner(async (c) => {
        let seen: string[] = await c.call("logLines", id, n);
        if (!seen.length) console.error(`no log entries for ${id} yet`);
        // What an app's code printed: a tab stays, nothing the terminal acts on (the lines below are compared as they came).
        for (const l of seen) console.log(printable(l, { tabs: true }));
        if (!args.includes("-f")) return;
        for (;;) {
          await sleep(500);
          const now: string[] = await c.call("logLines", id, 500);
          const last = seen.at(-1);
          const from = last === undefined ? 0 : now.lastIndexOf(last) + 1;
          for (const l of now.slice(from)) console.log(printable(l, { tabs: true }));
          if (now.length) seen = now;
        }
      });
      return;
    }

    case "feedback": {
      // How recent builds worked out: the owner's answer to "Got what you asked for?" and the signs in
      // the record. Stays here; a host reads it the same way, in the machine.
      await owner(async (c) => {
        const days = Number(option("days"));
        const report = await c.call("buildReport", days ? { days } : {});
        if (flag("json")) return void console.log(JSON.stringify(report, null, 2));
        const rows = report.builds;
        if (!rows.length) return void console.log(`No builds in the last ${report.days} days.`);
        console.table(
          rows.map((r: any) => ({
            build: r.buildId,
            app: printable(r.appId),
            kind: r.kind,
            status: r.status,
            attempts: r.attempts,
            model: printable(r.ranModel ?? r.model ?? "default"),
            brief: printable(r.brief ?? ""),
            answer: r.feedback?.score ?? "",
            note: printable(r.feedback?.note ?? ""),
            signs: Object.entries(r.signals).filter(([, v]) => v).map(([k]) => k).join(" "),
          })),
        );
        const asked = rows.filter((r: any) => r.feedback && r.feedback.score !== "skip");
        if (asked.length) console.log(`${asked.filter((r: any) => r.feedback.score === "yes").length} of ${asked.length} answered builds got what was asked for.`);
      });
      return;
    }

    case "watch": {
      // Follow one build: the transcript (on this machine, where builders run) until it settles.
      await owner(async (c) => {
        let found: string | undefined = positional()[0];
        if (!found) {
          console.error("No build in progress. Waiting for the next one… (Ctrl-C to stop)");
          const before = new Set(existsSync(home.builds) ? readdirSync(home.builds) : []);
          while (!found) {
            await sleep(1000);
            found = (existsSync(home.builds) ? readdirSync(home.builds) : []).find((f) => f.endsWith(".log") && !before.has(f))?.replace(/\.log$/, "");
          }
        }
        const id: string = found;
        const b = await c.call("getBuild", id);
        console.error(`build ${id}: ${b.kind} ${printable(b.capabilityId)}, builder ${printable(b.builder)}\n`);
        const log = `${home.builds}/${id}.log`;
        let offset = 0;
        // The transcript holds what the agent asked and what the builder wrote: its lines and tabs stay, nothing else the
        // terminal acts on.
        const text = printableStream();
        const flush = () => {
          if (!existsSync(log)) return;
          const buf = readFileSync(log);
          if (buf.length > offset) process.stdout.write(text.write(buf.subarray(offset))), (offset = buf.length);
        };
        for (;;) {
          flush();
          const status = (await c.call("getBuild", id)).status;
          if (["promoted", "failed", "cancelled"].includes(status)) {
            flush();
            process.stdout.write(text.end());
            console.error(`\nbuild ${id} ${status}`);
            process.exitCode = status === "promoted" ? 0 : 1;
            return;
          }
          await sleep(500);
        }
      });
      return;
    }

    case "setup": {
      // Nothing named: the three steps only a terminal does, then Home, where Get started is (setup/first.ts).
      if (![option("agents"), flag("pointer"), flag("no-pointer"), flag("yes"), flag("dry-run")].some(Boolean)) return void (await firstSetup());
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        await owner(async (c) => {
          const result = await runSetup({
            home,
            url,
            userHome: defaultHome(),
            harnesses: harnesses(),
            io: { ask: (q, signal) => (signal ? rl.question(q, { signal }) : rl.question(q)), print: (l) => console.log(l) },
            agents: option("agents")?.split(","),
            pointer: flag("pointer") ? true : flag("no-pointer") ? false : undefined,
            yes: flag("yes"),
            dryRun: flag("dry-run"),
            approvals: { pending: () => c.call("pendingAgents"), decide: (id, d) => c.call("decideAgent", id, d) },
          });
          process.exitCode = result.failed.length ? 1 : 0;
        });
      } finally {
        rl.close();
      }
      return;
    }

    case "agents":
      return void (await owner((c) => agentsCommand(c)));

    case "tunnel":
      return void (await owner((c) => tunnelCommand(c)));

    default:
      console.log(USAGE);
      process.exitCode = cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
  }
}

/** Read a secret value from a file, or a directory as a JSON object {filename: content}. */
function readSecretSource(path: string): string {
  if (statSync(path).isDirectory()) {
    const files = readdirSync(path).filter((f) => statSync(`${path}/${f}`).isFile());
    return JSON.stringify(Object.fromEntries(files.map((f) => [f, readFileSync(`${path}/${f}`, "utf8")])));
  }
  return readFileSync(path, "utf8").replace(/\r?\n$/, "");
}

/** Prompt without echoing the typed value. */
async function askHidden(rl: ReturnType<typeof createInterface>, prompt: string): Promise<string> {
  const out = rl as unknown as { _writeToOutput?: (s: string) => void; output: NodeJS.WriteStream };
  const original = out._writeToOutput;
  out._writeToOutput = (s: string) => {
    if (s.startsWith(prompt)) out.output.write(prompt);
    else if (s === "\r\n" || s === "\n") out.output.write(s);
  };
  try {
    return (await rl.question(prompt)).trim();
  } finally {
    out._writeToOutput = original;
  }
}

/** Where the secrets key is, as `hewn doctor` says it. */
const KEY_WORDS: Record<string, string> = { keychain: "in the macOS Keychain", libsecret: "in the desktop keyring", file: "in a file", given: "handed in at start" };
const VIA_WORDS: Record<string, string> = { local: "on this computer", tunnel: "through the tunnel" };
const SCOPE_WORDS: Record<string, string> = { discover: "see your apps", invoke: "use your apps", create: "make new ones", modify: "change existing ones", inbox: "read your inbox", manage: "manage", delete: "delete" };

async function agentsCommand(c: PlatformClient) {
  const [sub, target, extra] = positional();
  const findPending = async (code: string) => {
    const all = (await c.call("pendingAgents")) as { id: string; userCode: string; clientName: string }[];
    const p = all.find((x) => x.userCode.toUpperCase() === code.toUpperCase() || x.id === code);
    if (!p) throw new Error(`no pending request with code ${code} (hewn agents pending)`);
    return p;
  };
  switch (sub ?? "list") {
    case "list": {
      const agents = (await c.call("agents")) as { id: string; name: string; scopes: string[]; capabilities: "*" | string[]; except: string[]; via: string; lastUsedAt: string | null }[];
      if (!agents.length) console.log("No agents yet. Connect one: hewn setup (local), or add this Hewn's address in the agent (hewn tunnel for cloud agents).");
      for (const a of agents) console.log(`${printable(a.id).padEnd(16)} ` + printable(`${a.scopes.map((s) => SCOPE_WORDS[s] ?? s).join(", ") || "no access"}${a.capabilities === "*" ? (a.except.length ? ` · every app except ${a.except.join(", ")}` : "") : ` · only ${a.capabilities.join(", ")}`} · ${VIA_WORDS[a.via] ?? a.via} · ${a.lastUsedAt ? `last used ${localTime(a.lastUsedAt)}` : "not used yet"}`));
      const pending = (await c.call("pendingAgents")) as unknown[];
      if (pending.length) console.log(`\n${pending.length} waiting for approval: hewn agents pending`);
      return;
    }
    case "pending": {
      const pending = (await c.call("pendingAgents")) as { userCode: string; clientName: string; redirectHost: string; requested: string[]; suggested: string[]; via: string; reconnects: string | null }[];
      if (!pending.length) return console.log("Nothing waiting.");
      for (const p of pending) {
        // The name and the address are the agent's own, given when it asked.
        console.log(printable(`${p.userCode}  ${p.clientName} (${p.via}, returns to ${p.redirectHost})${p.reconnects ? ` · reconnects ${p.reconnects}` : ""}`));
        console.log(`           asks to: ${printable(p.requested.map((s) => SCOPE_WORDS[s] ?? s).join(", "))}`);
        // Off unless you give it.
        if (p.requested.includes("inbox") && !p.suggested.includes("inbox")) console.log(`           Read your inbox starts off. To give it: --scopes ${[...p.suggested, "inbox"].join(",")}`);
      }
      console.log(`\nApprove: hewn agents approve <code> [--scopes ${pending[0].suggested.join(",")}] [--only <app ids>]   Decline: hewn agents deny <code>`);
      return;
    }
    case "approve": {
      if (!target) throw new Error("usage: hewn agents approve <code> [--scopes discover,invoke] [--name <agent name>] [--only id,id]");
      const p = await findPending(target);
      const r = (await c.call("decideAgent", p.id, { approve: true, name: option("name"), scopes: option("scopes")?.split(","), capabilities: option("only")?.split(",") })) as { agentId: string };
      return console.log(`✔ ${printable(p.clientName)} connected as '${printable(r.agentId)}'. Its browser tab returns to it now.`);
    }
    case "deny": {
      if (!target) throw new Error("usage: hewn agents deny <code>");
      const p = await findPending(target);
      await c.call("decideAgent", p.id, { approve: false });
      return console.log(`Declined ${printable(p.clientName)}.`);
    }
    case "scopes": {
      if (!target || !extra) throw new Error("usage: hewn agents scopes <agent> discover,invoke");
      await c.call("updateAgent", target, { scopes: extra.split(",").filter(Boolean) });
      return console.log(`✔ ${target}: ${extra}`);
    }
    // `tool` is its name from before tools were called apps (#649): both work. REMOVED IN 0.6.0: the `case "tool":` line, and
    // "(or tool, its old name)" in the help's agents line; `case "app":` stays.
    case "app":
    case "tool": {
      // Over its default: an agent that sees every tool switched off for this one, or one limited to some given it.
      const onOff = positional()[3];
      if (!target || !extra || (onOff !== "on" && onOff !== "off")) throw new Error("usage: hewn agents app <agent> <app> on|off");
      await c.call("setCapabilityAgent", extra, target, onOff === "on");
      return console.log(onOff === "on" ? `✔ ${target} can use ${extra}` : `✔ ${target} can no longer use ${extra}: it doesn't see it`);
    }
    case "revoke": {
      if (!target) throw new Error("usage: hewn agents revoke <agent>");
      await c.call("updateAgent", target, "revoke");
      return console.log(`✔ ${target} revoked: its next call fails. Connect it again to restore access.`);
    }
    default:
      throw new Error("usage: hewn agents [list | pending | approve <code> | deny <code> | scopes <agent> <scopes> | app <agent> <app> on|off | revoke <agent>]");
  }
}

/** `hewn data limit`: how big each app's data may grow; with <MB>, everyone's; with <id> <MB>|default, one app's own. */
async function dataLimit(c: PlatformClient, first?: string, second?: string) {
  let s = await c.settings();
  if (first !== undefined && second === undefined) s = await c.settings({ appDataLimitMB: Number(first) });
  else if (first !== undefined) {
    const own: Record<string, number> = { ...s.appDataLimitsMB };
    if (second === "default") delete own[first];
    else own[first] = Number(second);
    s = await c.settings({ appDataLimitsMB: own });
  }
  console.log(`Data per app: up to ${s.appDataLimitMB} MB`);
  for (const [id, n] of Object.entries((s.appDataLimitsMB ?? {}) as Record<string, number>)) console.log(`  ${id}: up to ${n} MB`);
}

/** hewn url: the public URL (where the owner reaches Hewn from anywhere), its DNS records and proxy. */
async function urlCommand(c: PlatformClient) {
  const value = positional()[0];
  const listen = option("listen");
  if (listen !== undefined) {
    const before = readConfig(home).publicListen;
    const after = writeConfig(home, { publicListen: listen === "off" ? null : listen }).publicListen;
    console.log(after ? `The public listener will also answer on ${after}:${port + 1}, for a reverse proxy on another machine.` : "The public listener will answer on this machine only (127.0.0.1).");
    if (publicListenFromEnv()) console.log(`HEWN_PUBLIC_LISTEN (${publicListenFromEnv()}) is set in the environment, and it wins while set.\n`);
    else if (after !== before) console.log("Restart Hewn to apply it: hewn service restart\n");
  }
  if (value || flag("clear")) {
    const r = await c.call("setPublicUrl", flag("clear") ? null : value);
    if (!r.url) return console.log("No public URL. The web client is only on this machine (hewn open). The tunnel, if any, still serves agents.");
    if (r.passkeysElsewhere) console.log(`Note: ${r.passkeysElsewhere} passkey(s) were made for another address and won't work on ${new URL(r.url).hostname}. Sign in with hewn open --print and add new ones (Settings › Remote access).\n`);
  }
  const url: string | null = await c.call("publicUrl");
  if (!url) {
    console.log("No public URL: the web client is only on this machine (hewn open).\nTo use Hewn from your phone or another computer, give it an address you own:\n  hewn url https://hewn.example.com");
    return;
  }
  const [record] = dnsRecords(url);
  console.log(`Public URL: ${url}  (sign another device in to Hewn as you: hewn open --print, or hewn open <id> --print at an app's page)\n`);
  console.log(`1. DNS: ${record.name} → ${record.value} (an A record at your DNS provider).\n`);
  console.log(proxySteps(url, port, { docker: process.env.HEWN_CONTAINER === "docker", network: publicListenFromEnv() ?? readConfig(home).publicListen }));
}

async function tunnelCommand(c: PlatformClient) {
  if (!c.control) throw new Error("the tunnel runs with Hewn itself: start it with hewn serve (or hewn service install)");
  const sub = positional()[0] ?? "status";
  const show = (t: { kind: string | null; state: string; url: string | null; error?: string }) => {
    if (!t.kind) return console.log("No tunnel. Cloud agents can't reach Hewn.\nStart one: hewn tunnel start --quick (a random trycloudflare.com address, new on every start)\n           hewn tunnel start --cloudflared <tunnel> --hostname <host> (your own domain, stable)\n           hewn tunnel start --tailscale (Tailscale Funnel)");
    // The error is the tunnel program's own line.
    console.log(`${t.kind}: ${t.state}${t.url ? `  ${printable(t.url)}` : ""}${t.error ? `\n  ${printable(t.error)}` : ""}`);
    if (t.state === "up" && t.url) console.log(`\nIn claude.ai or ChatGPT, add a custom connector with:\n  ${t.url}/mcp\nThen approve it in Hewn (Agents), or with hewn agents pending.`);
    if (t.kind === "cloudflared" && t.url) console.log(`\nThe web client can use this address too: hewn url ${t.url}`);
  };
  if (sub === "status") return show(await c.control("/control/tunnel", {}));
  if (sub === "stop") return show(await c.control("/control/tunnel", { action: "stop" }));
  if (sub === "start") {
    const kind = flag("tailscale") ? "tailscale" : option("cloudflared") ? "cloudflared" : "quick";
    const cfg = kind === "cloudflared" ? { kind, name: option("cloudflared"), hostname: option("hostname") } : { kind };
    if (kind === "cloudflared" && !cfg.hostname) throw new Error("usage: hewn tunnel start --cloudflared <tunnel name> --hostname <public host routed to it>");
    let t = await c.control("/control/tunnel", { action: "start", tunnel: cfg });
    for (let i = 0; i < 60 && t.state === "starting"; i++) {
      await sleep(1000);
      t = await c.control("/control/tunnel", {});
    }
    show(t);
    if (t.state !== "up") process.exitCode = 1;
    return;
  }
  throw new Error("usage: hewn tunnel [status | start [--quick | --cloudflared <tunnel> --hostname <host> | --tailscale] | stop]");
}

const usd = (n: number) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toFixed(4)}` : "$0");
const perM = (p?: { input: number; output: number }) => (p ? `${usd(p.input * 1e6)} / ${usd(p.output * 1e6)} per M tokens` : "no price known");

/** hewn models: the owner's model provider, tiers, budget and spend (the same as Settings → Models). */
async function models(c: PlatformClient, rl: ReturnType<typeof createInterface>) {
  const [sub, a, b, x] = positional();
  const PROVIDERS = ["anthropic", "openai", "openrouter"];
  // `key` is the old name, kept working and left out of the help (#507). REMOVED IN 0.6.0.
  if (sub === "secret" || sub === "key") {
    if (!a || !PROVIDERS.includes(a)) throw new Error("usage: hewn models secret anthropic|openai|openrouter [--from <path>|--remove] [--expires YYYY-MM-DD]");
    if (flag("remove")) return void (await c.call("setModelKey", a, null), console.log(`✔ ${a} secret removed`));
    const from = option("from");
    const key = from ? readSecretSource(from) : await askHidden(rl, `${a} secret (input hidden): `);
    if (!key) throw new Error("empty secret, nothing stored");
    // Checked before it's stored: a key that doesn't pass leaves the one you had.
    const m = await c.call("setModelKey", a, key, { expiresOn: option("expires") ?? null });
    const p = m.providers.find((p: any) => p.id === a);
    console.log(p.check?.ok ? `✔ ${a} secret works (${p.models.length} models)` : `✔ ${a} secret stored, but it couldn't be checked.${p.check?.error ? `\n    ${printable(p.check.error)}` : ""}`);
    if (m.provider === a) console.log(`  ${a} runs the tiers${Object.keys(p.tiers).length ? `: ${printable(Object.entries(p.tiers).map(([t, id]) => `${t} ${id}`).join(", "))}` : ""}`);
    return;
  }
  if (sub === "use") {
    if (!a) throw new Error("usage: hewn models use anthropic|openai|openrouter");
    await c.call("setModelSettings", { provider: a });
    return void console.log(`✔ tiers now run on ${a}`);
  }
  if (sub === "tier") {
    const m = await c.call("models");
    if (!m.provider) throw new Error("no provider yet: hewn models secret <provider>");
    const prov = m.providers.find((p: any) => p.id === m.provider);
    if (flag("suggested")) {
      await c.call("setModelSettings", { tiers: { [m.provider]: Object.fromEntries(m.tierNames.map((t: string) => [t, prov.suggested.tiers[t] ?? null])) } });
      return void console.log(`✔ tiers reset to the suggestion (${prov.suggested.by})`);
    }
    if (!a || !b) throw new Error(`usage: hewn models tier ${m.tierNames.join("|")} <${m.provider} model id> | --suggested`);
    await c.call("setModelSettings", { tiers: { [m.provider]: { [a]: b } } });
    return void console.log(`✔ ${a}: ${b}`);
  }
  if (sub === "cap") {
    const m = await c.call("models");
    if (a && b) {
      const caps = { ...m.capabilityCapsUsd };
      if (b === "none") delete caps[a];
      else caps[a] = Number(b);
      await c.call("setModelSettings", { capabilityCapsUsd: caps });
      return void console.log(b === "none" ? `✔ ${a}: no cap of its own` : `✔ ${a}: at most $${Number(b)} a month`);
    }
    if (!a) throw new Error("usage: hewn models cap <usd> | cap <app> <usd>|none");
    await c.call("setModelSettings", { monthlyCapUsd: Number(a) });
    return void console.log(`✔ monthly cap: $${Number(a)}`);
  }
  if (sub === "price") {
    if (!a || b === undefined || x === undefined) throw new Error("usage: hewn models price <provider/model> <input USD per M tokens> <output USD per M tokens>");
    const m = await c.call("models");
    const prices = Object.fromEntries(Object.entries(m.prices as Record<string, { input: number; output: number }>).map(([k, v]) => [k, { input: v.input * 1e6, output: v.output * 1e6 }]));
    prices[a] = { input: Number(b), output: Number(x) };
    await c.call("setModelSettings", { prices });
    return void console.log(`✔ ${a}: ${perM({ input: Number(b) / 1e6, output: Number(x) / 1e6 })}`);
  }
  if (sub === "check") {
    const m0 = await c.call("models");
    if (!m0.provider) throw new Error("no provider yet: hewn models secret <provider>");
    const m = await c.call("checkModelProvider", a ?? m0.provider);
    const p = m.providers.find((p: any) => p.id === (a ?? m0.provider));
    return void console.log(p.check?.ok ? `✔ ${p.id} secret works (${p.models.length} models)` : `✖ The ${p.label ?? p.id} secret couldn't be checked.${p.check?.error ? `\n    ${printable(p.check.error)}` : ""}`);
  }
  if (sub === "list") {
    const m = await c.call("models");
    const prov = m.providers.find((p: any) => p.id === (a ?? m.provider));
    if (!prov?.keySet) throw new Error(`no ${a ?? "provider"} secret yet: hewn models secret <provider>`);
    for (const y of prov.models) console.log(`  ${printable(y.id).padEnd(44)} ${perM(y.price)}${y.images ? " · images" : ""}${prov.suggested.tiers && Object.values(prov.suggested.tiers).includes(y.id) ? " · suggested" : ""}`);
    return;
  }
  if (sub === "set" || sub === "replace") {
    if (!a || !b) throw new Error("usage: hewn models set <app> light|standard|strong|max|<provider/model>");
    const build = await c.call("setCapabilityModel", a, b.includes("/") ? { model: b } : { tier: b });
    return void console.log(`✔ ${a}: a new version using ${b} is being validated (hewn watch ${build.buildId})`);
  }
  if (sub) throw new Error(`unknown: hewn models ${sub} (see hewn help)`);

  const m = await c.call("models");
  if (!m.provider) {
    console.log("No model provider yet. Apps that use a model can't run.\n  hewn models secret anthropic|openai|openrouter");
    return;
  }
  const prov = m.providers.find((p: any) => p.id === m.provider);
  console.log(`Provider  ${m.provider}  ${prov.check?.ok ? `✔ secret works (checked ${localTime(prov.check.at)})` : prov.check ? `✖ the secret couldn't be checked${prov.check.error ? `\n    ${printable(prov.check.error)}` : ""}` : "✖ not checked"}`);
  console.log("Tiers");
  for (const t of m.tierNames) {
    const id = prov.tiers[t];
    const y = prov.models.find((z: any) => z.id === id);
    const users = (m.usage[t] ?? []).map((u: any) => printable(u.name));
    console.log(`  ${t.padEnd(9)} ${printable(id ?? "(not set)").padEnd(28)} ${id ? perM(y?.price ?? m.prices[`${m.provider}/${id}`]) : ""}${users.length ? `  · used by ${users.join(", ")}` : ""}`);
  }
  for (const p of m.pinned) console.log(printable(`  pinned    ${p.name}: ${p.model}${p.retired ? `  ✖ no longer available (hewn models set ${p.id} ${p.retired.successor ?? "<provider/model>"})` : p.problem ? `  ✖ ${p.problem}` : ""}`));
  console.log(`This month  ${usd(m.spend.totalUsd)} of ${usd(m.monthlyCapUsd)}`);
  for (const r of m.spend.rows) console.log(`  ${printable(r.capabilityId).padEnd(24)} ${printable(r.model).padEnd(36)} ${String(r.calls).padStart(4)} calls  ${usd(r.costUsd)}${m.capabilityCapsUsd[r.capabilityId] !== undefined ? `  (cap ${usd(m.capabilityCapsUsd[r.capabilityId])})` : ""}`);
}

async function authority(c: PlatformClient, command: string, rl: ReturnType<typeof createInterface>) {
  const pos = positional();
  const from = option("from");
  const caps: { id: string }[] = await c.call("list");
  const show = async (id: string) => {
    if (!caps.some((x) => x.id === id)) throw new Error(`no active app '${id}'`);
    const m = await c.call("get", id);
    const st = m.status;
    console.log(`${printable(m.name)} (${id}): ${st.ready ? "ready" : "NOT READY"}`);
    const items = (await c.call("authorization", id)).items;
    for (const i of items) {
      const secret = i.kind === "secret" ? i.grant.slice(7) : null;
      const value = secret ? (st.missingSecrets.includes(secret) ? " (value missing)" : " (value set)") : "";
      console.log(`  ${i.approved ? "✔" : "·"} ${printable(i.label)}${value}${i.approved ? "" : st.declinedGrants?.includes(i.grant) ? "  [not allowed]" : st.waitingGrants?.includes(i.grant) ? "  [not installed]" : i.optional ? "  [optional]" : "  [not allowed yet]"}`);
    }
    for (const x of (await c.call("authorization", id)).config ?? []) console.log(`  ${x.value === null ? "·" : "✔"} config ${printable(x.name)}: ${printable(x.value ?? (x.suggested !== undefined ? `(not set; suggested: ${x.suggested})` : "(not set)"))}  ${printable(x.description)}`);
    for (const d of st.missingDependencies) console.log(`  ✖ depends on ${printable(d)}, which no longer exists`);
    if (st.retiredModel) console.log(`  ✖ ${printable(st.retiredModel.model)} is no longer available: hewn models set ${id} ${printable(st.retiredModel.successor ?? "<provider/model>")}`);
    else if (st.missingModel) console.log(`  ✖ model: ${printable(st.missingModel)}${/provider is set up/.test(st.missingModel) ? " (hewn models secret <provider>)" : ""}`);
    if (st.unsupportedAbi) console.log(`  ✖ ${printable(st.unsupportedAbi)}: upgrade Hewn, or roll it back`);
    if (!items.length) console.log("  requires nothing");
  };
  const setOne = async (id: string, name: string) => {
    const value = from ? readSecretSource(from) : await askHidden(rl, `${printable(name)} for ${id} (input hidden): `);
    if (!value) throw new Error("empty value, nothing stored");
    await c.call("setSecret", id, name, value);
    console.log(`✔ ${printable(name)} stored (encrypted)`);
  };
  // A grant in words, as hewn review says it: "reach api.example.com", "use the secret API_KEY".
  const grantWords = async (id: string) => {
    const items: { grant: string; kind: string; host?: string | null }[] = (await c.call("authorization", id))?.items ?? [];
    const keys = items.filter((i) => i.kind === "secret").map((i) => ({ name: i.grant.slice(7) }));
    // A site from a setting that names none yet ("host:config:NAME", no host): nothing to allow until it's set.
    const unnamed = (g: string) => g.startsWith("host:config:") && items.some((i) => i.grant === g && !i.host);
    return Object.assign((g: string) => allowWords(g, { keys }), { unnamed });
  };
  const approve = async (id: string, grant?: string) => {
    if (grant) {
      await c.call("approveGrant", id, grant);
      return void console.log(`✔ ${id} can now ${(await grantWords(id))(grant)}`);
    }
    const status: { pendingGrants: string[]; waitingGrants?: string[] } = await c.call("readiness", id);
    const asked = status.pendingGrants;
    const words = await grantWords(id);
    // Left waiting by approveGrants too: said here, so the list below is what Approve allows.
    for (const g of asked.filter(words.unnamed)) console.log(printable(`${g.slice(12)} names no site yet, so that site waits until it's set: hewn config ${id} ${g.slice(12)} <address>`));
    const pending = asked.filter((g) => !words.unnamed(g));
    // An ask to an app that isn't installed can't be allowed yet: said, with what to do, and left waiting.
    const waiting = status.waitingGrants ?? [];
    const apps = [...new Set(waiting.map((g) => g.slice("capability:".length).split("/")[0]))];
    const waits = () =>
      waiting.length &&
      console.log(`Not allowed yet, since ${printable(apps.join(", "))} ${apps.length === 1 ? "isn't" : "aren't"} installed:\n${waiting.map((g) => `  - ${words(g)}`).join("\n")}\nInstall ${apps.length === 1 ? "it" : "them"}, then run hewn grants approve ${id} again.`);
    if (!pending.length) return waiting.length ? void waits() : console.log(asked.length ? "No other grants to approve." : "No pending grants.");
    console.log(`Allowing ${id} lets it:\n${pending.map((g) => `  - ${words(g)}`).join("\n")}`);
    waits();
    const ok = flag("yes") || (await rl.question("Approve? [y/N] ")).trim().toLowerCase().startsWith("y");
    if (!ok) return console.log("Not approved.");
    // What was printed goes with it, and only that is allowed: an ask that could be allowed now but wasn't printed (an
    // app installed meanwhile) is left asked, and said.
    await c.call("approveGrants", id, pending);
    console.log("✔ approved");
    const now: { pendingGrants: string[]; waitingGrants?: string[]; declinedGrants?: string[] } = await c.call("readiness", id);
    const more = now.pendingGrants.filter((g) => !pending.includes(g) && !words.unnamed(g) && !(now.waitingGrants ?? []).includes(g) && !(now.declinedGrants ?? []).includes(g));
    if (more.length) console.log(`${id} asks for more now:\n${more.map((g) => `  - ${words(g)}`).join("\n")}\nRun hewn grants approve ${id} again to look at it.`);
  };

  if (command === "grants") {
    if (pos[0] === "approve") return approve(pos[1] ?? "", pos[2]);
    if (pos[0] === "deny") {
      if (!pos[2]) throw new Error("usage: hewn grants deny <id> <grant>   (the grant as hewn grants <id> shows it, e.g. host:api.example.com)");
      // A secret is set or not: there's nothing to say no to.
      if (pos[2].startsWith("secret:")) throw new Error(`a secret can't be denied: leave it unset, or remove it (hewn secrets rm ${pos[1]} ${pos[2].slice(7)})`);
      await c.call("declineGrant", pos[1], pos[2]);
      return console.log(`✔ said no to ${pos[2]}: nothing asks for it again until a new version (hewn grants approve ${pos[1]} ${pos[2]} allows it)`);
    }
    for (const x of pos[0] ? [{ id: pos[0] }] : caps) await show(x.id);
    return;
  }
  /** `connecting`: inside `hewn connect`, whose own approve step follows, so no line says to allow the site. */
  const setConfig = async (id: string, name: string, value?: string, connecting = false) => {
    // A setting not set yet offers its suggested value in the prompt: Enter takes it, as Save does in Hewn. Nothing
    // is stored before. One already set offers nothing (Enter doesn't swap the owner's value for the suggestion).
    const entry = value === undefined ? ((await c.call("authorization", id)).config ?? []).find((x: { name: string }) => x.name === name) : undefined;
    // Enter takes only a suggestion shown as it is: one with characters the terminal can't show is typed, and said so.
    const shownAsIs = entry?.value === null && entry.suggested !== undefined && printable(entry.suggested) === String(entry.suggested);
    if (entry?.value === null && entry.suggested !== undefined && !shownAsIs) console.log(`The suggested value for ${printable(name)} holds characters the terminal can't show, so it has to be typed.`);
    const suggested = shownAsIs ? entry.suggested : undefined;
    const v = value ?? ((await rl.question(`${printable(name)} for ${id}${suggested !== undefined ? ` [${printable(suggested)}]` : ""}: `)).trim() || suggested);
    if (!v) throw new Error("empty value, nothing stored");
    const { waits = [], host } = (await c.call("setConfig", id, name, v)) ?? {};
    console.log(`✔ ${printable(name)} set`);
    // Another site than the one allowed (or one still waiting): the site waits for Allow.
    if (!connecting) for (const g of waits as string[]) console.log(printable(`  ${id} can't reach ${host} until you allow it: hewn grants approve ${id} ${g}`));
  };
  if (command === "config") {
    const [id, name, ...value] = pos;
    if (!id) throw new Error("usage: hewn config <app> [NAME value]");
    if (!name) return show(id);
    return setConfig(id, name, value.join(" ") || undefined);
  }
  if (command === "secrets") {
    const [sub, id, name] = pos;
    if (sub === "list" || !sub) {
      for (const x of id ? [{ id }] : caps) await show(x.id);
      return;
    }
    if (!id || !name) throw new Error("usage: hewn secrets set|import|rm <app> <NAME> [--from <path>]");
    if (sub === "set" || sub === "import") return setOne(id, name);
    if (sub === "rm") return void (await c.call("deleteSecret", id, name), console.log(`✔ ${name} removed`));
    throw new Error(`unknown: secrets ${sub}`);
  }
  // connect: everything the capability needs, in one go
  const id = pos[0];
  if (!id) throw new Error("usage: hewn connect <app> [--from <path>]");
  await show(id);
  const m = await c.call("get", id);
  // A connection with a sign-in step gets the secrets it fills by signing in (those marked signIn, ABI 2.9, or all of
  // them), not by pasting them; the rest are pasted.
  const signIn = m.kind === "connection" ? m.operations.filter((o: any) => o.name === "connect").sort((a: any, b: any) => b.version - a.version)[0] : undefined;
  const fills = signInFills(m);
  for (const name of (await c.call("readiness", id)).missingConfig ?? []) {
    console.log();
    await setConfig(id, name, undefined, true);
  }
  for (const name of ((await c.call("readiness", id)).missingSecrets as string[]).filter((n) => !fills.has(n))) {
    console.log();
    await setOne(id, name);
  }
  console.log();
  await approve(id);
  if (signIn && (((await c.call("readiness", id)).missingSecrets as string[]).some((n) => fills.has(n)) || flag("again"))) {
    const service = printable(m.name);
    console.log(`\nSign in to ${service} (your answers go to ${service}'s sign-in step only, never to an agent or a log):`);
    let schema = signIn.inputSchema;
    let state: string | undefined;
    for (;;) {
      const input: Record<string, unknown> = state ? { state } : {};
      for (const [name, s] of Object.entries<any>(schema.properties ?? {})) {
        if (name === "state") continue;
        const label = `  ${printable(s.title ?? name)}${s.description ? ` (${printable(s.description)})` : ""}: `;
        const raw = s.format === "password" || s.writeOnly || /pass|token|secret|key/i.test(name) ? await askHidden(rl, label) : (await rl.question(label)).trim();
        if (raw === "") {
          if ((schema.required ?? []).includes(name)) throw new Error(`${printable(name)} is required`);
          continue;
        }
        input[name] = s.type === "integer" || s.type === "number" ? Number(raw) : s.type === "boolean" ? /^y/i.test(raw) : raw;
      }
      const r = await c.call("connect", id, input);
      if (r.status !== "needs_input") break;
      if (r.message) console.log(`  ${printable(r.message)}`);
      // A device sign-in (ABI 2.9): the code to type on the service's page, then Enter once it's done there.
      if (r.link) console.log(`  Open ${printable(r.link)}`);
      if (r.code) console.log(`  Type this code there: ${printable(r.code)}`);
      schema = r.inputSchema ?? { type: "object", properties: {} };
      state = r.state;
      if (!Object.keys(schema.properties ?? {}).some((n) => n !== "state")) await rl.question("  Press Enter once it's done there: ");
    }
    console.log("✔ signed in");
  }
  console.log();
  await show(id);
}

/** The secrets a connection's sign-in step fills: those marked signIn (ABI 2.9), or with none marked, all of them. */
function signInFills(m: any): Set<string> {
  if (m?.kind !== "connection" || !(m.operations ?? []).some((o: { name: string }) => o.name === "connect")) return new Set();
  const secrets = (m.requires?.secrets ?? []) as { name: string; signIn?: boolean }[];
  const marked = secrets.filter((s) => s.signIn);
  return new Set((marked.length ? marked : secrets).map((s) => s.name));
}

async function schedules(c: PlatformClient) {
  const [sub, ...rest] = positional();
  const print = (list: any[]) => {
    if (!list.length) return console.log("no schedules");
    console.table(list.map((s) => ({ id: s.id, app: printable(s.capabilityId), operation: printable(`${s.operation}@${s.operationVersion}`), cadence: printable(s.cadence), status: s.status, next: s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : "", last: printable(s.lastOutcome ?? "") })));
  };
  if (!sub || !["add", "pause", "resume", "rm"].includes(sub)) return print(await c.call("listSchedules", sub));
  if (sub === "add") {
    const [capabilityId, operation, cadence, input] = rest;
    if (!capabilityId || !operation || !cadence) throw new Error('usage: hewn schedules add <app> <operation> "<cadence>" [json input]');
    const s = await c.call("createSchedule", { capabilityId, operation, cadence, input: input ? JSON.parse(input) : {} });
    return console.log(`✔ ${s.id}: next ${new Date(s.nextRunAt).toLocaleString()}`);
  }
  if (sub === "rm") return void (await c.call("deleteSchedule", rest[0]), console.log("✔ removed"));
  const s = await c.call("updateSchedule", rest[0], { status: sub === "pause" ? "paused" : "active" });
  console.log(`✔ ${s.id} ${s.status}${s.nextRunAt ? `, next ${new Date(s.nextRunAt).toLocaleString()}` : ""}`);
}

await main().catch((e) => {
  console.error(printable((e as Error).message, { lines: true }));
  process.exitCode = 1;
});
