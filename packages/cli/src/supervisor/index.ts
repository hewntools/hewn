// SPDX-License-Identifier: AGPL-3.0-or-later
// The supervisor: runs workerd (the Hewn host) and does what an isolate can't: builders,
// bundling, intake, connecting local agents, deleting blobs. Hewn runs the platform and the tools
// in separate workerd processes, which talk over Unix sockets in the data dir. It also keeps both
// alive: a tool stuck in a CPU loop blocks the tools' (single-threaded) workerd, so a stalled
// /health there restarts the tools; the platform keeps answering meanwhile.
import { performance as nodePerformance } from "node:perf_hooks";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, hostname, networkInterfaces, platform as osPlatform } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapabilityBuilder } from "../builders/types.ts";
import { toBase64, fromBase64 } from "@hewntools/core/files.ts";
import { isProofNonce, tokenProof } from "@hewntools/core/token-proof.ts";
import { localeOfPosix } from "@hewntools/core/local.ts";
import { tokenFetch } from "../token-fetch.ts";
import { askedUrl, httpRequest, httpServer, listening, tcpServer } from "../guarded.ts";
import { checkFromJson } from "@hewntools/core/checks.ts";
import { STALL_MS } from "@hewntools/core/platform/stalls.ts";
import type { CheckResult, Files } from "@hewntools/core/ports.ts";
import type { Home } from "../home.ts";
import { localWorkbench } from "../workbench.ts";
import type { Intake } from "../intake.ts";
import type { SetupHooks } from "../setup/hooks.ts";
import { connectHarness } from "../setup/connect.ts";
import { harnessStatuses } from "../setup/harnesses.ts";
import { assetDirs, buildHost, TOOLS_FILES } from "./bundle.ts";
import { chromiumCheck, findBrowser } from "../visual.ts";
import { backedUpToday, backupLocation, backupNow, listBackups, restoreBackup, sameDisk } from "../backup.ts";
import { readConfig, writeConfig as saveConfig } from "../config.ts";
import { type KeySource, masterKey } from "./master-key.ts";
import { Tunnel, validTunnelConfig } from "./tunnel.ts";
import { signInsFor, type ToolStatus, toolStatus } from "../setup/tools.ts";
import { builderFetcher, builderGate, fetchPrefix, inImage, npmRun, rebuildJail } from "../builders/fetch.ts";
import { type CliAgentName, isCliAgent } from "../builders/cli-agents.ts";
import { claudeSignInCommand } from "../builders/sign-in.ts";
import { builderSandboxAvailable } from "../builders/sandbox.ts";
import { cliCatalogs } from "../builders/cli-agents.ts";
import { hostAllowance, modelCatalogs } from "../builders/models.ts";
import { remoteGenerate, type RemoteJobs } from "../builders/remote.ts";
import type { Hosted, JobModel, ModelCatalog } from "@hewntools/host-workerd/surface/host.ts";
import { networkMode, type NetworkMode } from "@hewntools/host-workerd/egress.ts";
import { readShelf, shelfImage } from "../shelf.ts";
import { DATA_FORMAT, STORAGE_KEYS, VERSION } from "./format.ts";
import { REPORT_URL, type Runs, runsFromEnv, startUsageReport } from "./usage-report.ts";
import { afterParam, idleStatus, type IdleStatus } from "./idle.ts";
import { watchHealth } from "./watch.ts";
import type { ActivityView } from "@hewntools/core/platform/activity.ts";
import type { HostAllowance } from "@hewntools/core/models.ts";
import { workerdBinary } from "../app-dir.ts";
import { usualService } from "../service.ts";
import { signalChild, signalGroup, stopLeftover } from "./group.ts";
import { makeSecretsFolder, secretsFolder, secretsFolderName } from "../secrets-dir.ts";
import { setScratch } from "../scratch.ts";
import { keepToOwner } from "../owner-only.ts";
import { oldSupervisorKeys } from "../old-names.ts";

/** The watchdog an owner's Hewn runs: a health check a second, and a restart past the stall rule's 10 s. */
export const WATCHDOG = { intervalMs: 1000, stallMs: STALL_MS };

/** A gap between the resume check's ticks longer than this goes in hewn.log (a sleep, a DarkWake, a stalled process). */
const TICK_GAP_LOGGED_MS = 15_000;
/** What a catch-up ran: a schedule's id, its tool and operation, and how it went. */
type Ran = { id: string; ok: boolean; what?: string };
const ranWords = (ran: Ran[]) => ran.map((r) => `${r.what ?? r.id} (${r.ok ? "ok" : "failed"})`).join(", ");

export interface SupervisorOptions {
  home: Home;
  port: number;
  /** The public listener tunnels point at (MCP and OAuth only). Default: port + 1. */
  publicPort?: number;
  /** An address of this machine where the public listener also answers (a reverse proxy elsewhere). */
  publicListen?: string;
  /**
   * Only requests carrying this in x-hewn-proxy-secret pass the public listener (a host behind its
   * own proxy). Default: the file HEWN_PROXY_SECRET_FILE names, else HEWN_PROXY_SECRET; unset or "" = off.
   */
  proxySecret?: string;
  /**
   * Take the visitor's address from the trusted proxy's x-hewn-proxy-client-ip (only with a proxy secret, and only
   * for a proxy that sets the header itself, replacing any copy a client sent). Default: HEWN_PROXY_CLIENT_IP=1.
   */
  proxyClientIp?: boolean;
  builders: Record<string, CapabilityBuilder>;
  /** The intake on agent `which`, running on `run` (the owner's model and effort for building). */
  /** `apiKey`: the owner's Anthropic key, when Claude Code runs on it (Settings › AI › Runs on). */
  intake?: (which: string, run: JobModel, apiKey?: string) => Intake;
  setup?: SetupHooks;
  /** Run workerd inside the OS sandbox (Seatbelt / bubblewrap). */
  sandbox?: boolean;
  /** Confine builders away from the platform home. */
  sandboxBuilders?: () => boolean;
  log?: (line: string) => void;
  /** Tests only: the tools process's V8 inspector on this address ("127.0.0.1:9229"), to count its isolates. */
  toolsInspector?: string;
  /** Health check cadence and the stall that triggers a restart. */
  watchdog?: { intervalMs: number; stallMs: number } | false;
  /**
   * The resume check, every `intervalMs`: more than `jumpMs` by the wall clock between two looks while the event loop
   * wasn't busy (a suspended machine woke, a laptop's lid opened) runs what became due, then once more `recheckMs` later;
   * and the next schedule's time coming by the wall clock runs what's due (workerd's alarm can be late after a sleep).
   * Tests only: `wall`, `mono` (the monotonic clock, for the log line) and `busy` (the event loop's busy ms so far).
   */
  resume?: { intervalMs?: number; jumpMs?: number; recheckMs?: number; wall?: () => number; mono?: () => number; busy?: () => number } | false;
  /** Where the secrets master key lives (default: handed in when HEWN_SECRETS_KEY_FILE or HEWN_SECRETS_KEY is set, else the Keychain on macOS, libsecret or a file on Linux). */
  keySource?: KeySource;
  /**
   * The platform's and the tools' processes reach each other over loopback ports, not Unix sockets in the data dir:
   * for a machine that makes no Unix sockets (HEWN_CHANNEL=ports, `channelFromEnv`).
   */
  ports?: true;
  /** Builder / intake CLI status (default: checked on this machine). Tests stub it. */
  tools?: () => ToolStatus[] | Promise<ToolStatus[]>;
  /** The browser for visual checks (default: found on this machine; "" = none, checks are skipped). */
  browser?: string;
  /** The newest release in this version's line, for Settings › About (default: none). `hewn serve` checks the release feed. */
  latest?: () => string | null;
  /** The newest release of a newer line ("0.5.0" on 0.4.x), which a plain `hewn upgrade` doesn't move to (default: none). */
  newerLine?: () => string | null;
  /** The notes of releases newer than this one, for About's upgrade card (default: none). */
  latestNotes?: () => { version: string; date?: string; items: (string | { text: string; sub: string[] })[] }[];
  /**
   * The host runs Hewn's builder and intake (HEWN_BUILD_URL): "remote" is a choice, and the
   * default. Its builder must also be in `builders` and its intake behind `intake("remote")`.
   */
  remote?: RemoteJobs;
  /** A host runs this Hewn for its owner (HEWN_HOSTED): see `hostedFromEnv`. */
  hosted?: Hosted;
  /**
   * For a copy of someone's Hewn (a smoke run, a restore drill), never the owner's own (`copySwitchesFromEnv`):
   * `schedulesOff`, no schedule runs (HEWN_SCHEDULES=off); `network`, what goes out (HEWN_NETWORK): `off`, nothing,
   * `get`, tools' GET and HEAD only. With either network mode the platform's own fetches (model providers, a
   * connection's sign-in, an install from a link) are off too: they post, or need keys a copy hasn't got.
   */
  schedulesOff?: boolean;
  network?: NetworkMode;
  /** false: a new Hewn doesn't install Get started (tests whose Hewn starts empty). Default: it does. */
  getStarted?: boolean;
  /**
   * The usage counts' daily report (docs/what-hewn-sends.md), sent only after the owner's yes and never from a hosted
   * Hewn or a copy (`network`): `url`, where to (default hewn.tools; tests give a stub, never hewn.tools);
   * `firstAfterMs` and `everyMs`, when it looks; `runs`, how this Hewn runs (default `runsFromEnv`). false: off.
   */
  usageReport?: { url?: string; firstAfterMs?: number; everyMs?: number; runs?: Runs } | false;
  /** Each agent's model list (default: read from its CLI, or the remote service). Tests stub it. */
  models?: (agent: string) => Promise<ModelCatalog>;
  /** The owner's allowance as the host's builder states it (tests; default: read from `remote`). */
  allowance?: (fresh?: boolean) => Promise<HostAllowance | null>;
  /**
   * The check on the disk with Hewn's data, every `intervalMs` (default 5 s): with less than its
   * floor free (diskFloor), tools' data doesn't grow. `space` says how big the disk is and how much
   * is free instead of asking it (tests).
   */
  disk?: { intervalMs?: number; space?: () => { free: number; total: number } };
  /**
   * The idle GC, asked every `intervalMs`: `quietMs` after the last work, one last-resort GC gives back the heap
   * workerd never returns by itself; after only an open page's refreshes and the like, at most every
   * `backgroundEveryMs` (host-workerd idle-gc.ts). Tests shorten them.
   */
  idleGc?: { intervalMs?: number; quietMs?: number; backgroundEveryMs?: number } | false;
}

/**
 * HEWN_SCHEDULES and HEWN_NETWORK, for a copy of someone's Hewn (see SupervisorOptions). Anything but the values
 * below is refused: a typo must not leave a copy's schedules or network on.
 */
export function copySwitchesFromEnv(env: NodeJS.ProcessEnv = process.env): { schedulesOff?: true; network?: NetworkMode } {
  const s = env.HEWN_SCHEDULES ?? "";
  if (!["", "on", "off"].includes(s)) throw new Error("HEWN_SCHEDULES must be off (or on, or unset)");
  const n = env.HEWN_NETWORK ?? "";
  if (!["", "on", "off", "get"].includes(n)) throw new Error("HEWN_NETWORK must be off or get (or on, or unset)");
  return { ...(s === "off" ? { schedulesOff: true as const } : {}), ...(networkMode(n) ? { network: networkMode(n) } : {}) };
}

/** How the platform's and the tools' processes reach each other: Unix sockets in the data dir, or loopback ports. */
export type ChannelKind = "sockets" | "ports";

/**
 * GET /health on a process's socket or port: true once it answers 200 within `timeoutMs`. Too slow is a failed check,
 * but the connection stays until the answer comes (`answered` hears it then): one closed before workerd has accepted
 * it made workerd exit on macOS before 1.20261126 (#328). A process that never answers is restarted by the watchdog,
 * which ends it.
 */
export function askHealth(at: { socketPath: string } | { host: string; port: number }, timeoutMs: number, answered?: (status: number) => void): Promise<boolean> {
  return new Promise<boolean>((done) => {
    const req = httpRequest(
      { ...at, path: "/health", timeout: timeoutMs },
      {
        response: (res) => {
          res.resume();
          answered?.(res.statusCode ?? 0);
          done(res.statusCode === 200);
        },
        failed: () => done(false),
      },
    );
    req.on("timeout", () => done(false));
    req.end();
  });
}

/**
 * HEWN_CHANNEL=ports: the platform and the tools talk over loopback ports, for a machine that makes no Unix sockets.
 * Unset is sockets. Anything else is refused, so that a typo doesn't pass for a choice.
 */
export function channelFromEnv(env: NodeJS.ProcessEnv = process.env): { ports?: true } {
  const c = env.HEWN_CHANNEL ?? "";
  if (c !== "" && c !== "ports") throw new Error("HEWN_CHANNEL must be ports, or unset");
  return c === "ports" ? { ports: true } : {};
}

/** How long after a schedule's time the resume check runs what's due itself (workerd's alarm, when it fires, comes first). */
export const ALARM_GRACE_MS = 5000;

/** The most free space Hewn keeps for itself and the system: below it, tools can't add data. */
export const DISK_FLOOR = 1024 ** 3;

/** The floor on a disk of `total` bytes: 1 GB, or a tenth of a small disk (a disk of 1 GB or less would never have 1 GB free). */
export const diskFloor = (total: number) => Math.floor(Math.min(DISK_FLOOR, total / 10));

/** "1.4 GB", "80 MB". */
/** Files the workerd host sent (base64 by path). */
const decodeFiles = (files: unknown): Files => Object.fromEntries(Object.entries(files as Record<string, string>).map(([p, x]) => [p, fromBase64(x)]));
const sized = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

export type { Hosted };

/**
 * Hosted mode (HEWN_HOSTED=1): a host runs this Hewn for its owner, who has no terminal and no
 * agents on the machine, so the host must also build (HEWN_BUILD_URL). Unset: self-hosted.
 */
export function hostedFromEnv(env: NodeJS.ProcessEnv = process.env): Hosted | undefined {
  if (!env.HEWN_HOSTED || env.HEWN_HOSTED === "0") return undefined;
  if (env.HEWN_HOSTED !== "1") throw new Error("HEWN_HOSTED must be 1 (or 0, or unset)");
  if (!env.HEWN_BUILD_URL) throw new Error("HEWN_HOSTED needs HEWN_BUILD_URL: a hosted owner has no agent on the machine to build with");
  const url = env.HEWN_HOST_SIGNIN_URL;
  if (url && !(URL.canParse(url) && new URL(url).protocol === "https:")) throw new Error("HEWN_HOST_SIGNIN_URL must be an https URL");
  return url ? { signInUrl: url } : {};
}

export interface Supervisor {
  url: string;
  adminToken: string;
  /** The CLI's channel to the supervisor itself (backups, restore, status). */
  control: { url: string; token: string };
  /** Call the admin channel (as the owner). */
  admin<T = any>(path: string, body?: unknown): Promise<T>;
  /** Where tunnels point (only MCP and OAuth answer there). */
  publicUrl: string;
  /** The public listener on the network too (`publicListen`), for a reverse proxy on another machine. */
  publicNetwork?: string;
  tunnel: Tunnel;
  /** Restarts of the platform's workerd. */
  restarts: () => number;
  /** Restarts of the tools' workerd (a tool stuck in a loop, a crash). */
  toolsRestarts: () => number;
  /** How the platform's and the tools' processes reach each other on this start. */
  channel: ChannelKind;
  /** The idle report: whether Hewn is idle, and when it next needs to be awake (`afterSeconds`: the host's quiet time). */
  status(afterSeconds?: number): Promise<IdleStatus>;
  /** Restart both workerd processes (state is on disk; in-memory caches go). */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/** The binary itself, not the workerd package's Node launcher (a stopped launcher can orphan it). */
const workerd = () => {
  try {
    return workerdBinary();
  } catch {
    return undefined;
  }
};

/** Where the two processes reach each other: Unix sockets in the data dir, or loopback ports (HEWN_CHANNEL=ports, or a path too long for a socket). */
export interface Channel {
  /** The tools process's socket (the platform's calls). */
  tools: string;
  /** The platform's socket for a running call's callbacks (only the tools process is given it). */
  calls: string;
}

/** The platform's workerd config (capnp) for this home. Exported for tests. */
export function config(o: { dir: string; keys: typeof STORAGE_KEYS; port: number; publicPort: number; publicListen?: string; supervisorPort: number; data: string; assets: { web: string; ui: string; docs: string; spec: string }; channel: Channel; schedulesOff?: boolean; getStarted?: boolean; network?: NetworkMode; secrets?: string; loopback6?: boolean }) {
  // Its secret files' folder, relative to this config's (workerd reads no absolute path in an `embed`).
  const secrets = o.secrets ?? "secrets";
  return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .hewn),
    (name = "blobs", disk = (path = "${o.data}/blobs", writable = true)),
    (name = "do-storage", disk = (path = "${o.data}/do", writable = true)),
    (name = "assets-web", disk = (path = "${o.assets.web}")),
    (name = "assets-ui", disk = (path = "${o.assets.ui}")),
    (name = "assets-docs", disk = (path = "${o.assets.docs}")),
    (name = "assets-spec", disk = (path = "${o.assets.spec}")),
    (name = "supervisor", external = (address = "127.0.0.1:${o.supervisorPort}", http = ())),
    (name = "tools", external = (address = "${o.channel.tools}", http = ())),
    (name = "internet", network = (allow = [${o.network ? "" : '"public"'}], tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [
    (name = "http", address = "127.0.0.1:${o.port}", http = (), service = "main"),${
      // IPv6's loopback too, where there's one: a browser opening hewn.localhost tries [::1] first.
      o.loopback6 ? `\n    (name = "http-v6", address = "[::1]:${o.port}", http = (), service = "main"),` : ""
    }
    (name = "tool-calls", address = "${o.channel.calls}", http = (), service = (name = "main", entrypoint = "ToolCalls")),
    (name = "public", address = "${o.publicListen === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1"}:${o.publicPort}", http = (), service = (name = "main", entrypoint = "Public")),${
      // On IPv6's loopback too, when it's on loopback: a proxy of the owner's set to localhost may try [::1] first.
      o.loopback6 && o.publicListen !== "0.0.0.0" ? `\n    (name = "public-v6", address = "[::1]:${o.publicPort}", http = (), service = (name = "main", entrypoint = "Public")),` : ""
    }${
      // Another address too (a LAN address for a proxy on another machine). 0.0.0.0 already
      // covers loopback, and a second socket on the same port would fail to bind.
      o.publicListen && o.publicListen !== "0.0.0.0" ? `\n    (name = "public-network", address = "${o.publicListen}:${o.publicPort}", http = (), service = (name = "main", entrypoint = "Public")),` : ""
    }
  ],
  # gc() for the idle GC (the supervisor's tick, /_admin/idle-gc). The tools' process has it too, for its own release
  # of replaced isolates; there the guard takes it off every tool's global before the tool's code runs.
  v8Flags = ["--expose-gc"],
);
const hewn :Workerd.Worker = (
  modules = [
    (name = "worker.js", esModule = embed "worker.js"),
    (name = "builder-brief.md", text = embed "builder-brief.md"),
  ],
  compatibilityDate = "2026-09-01",
  # enable_request_signal: a request's signal aborts when its client goes (Stop in the chat stops the intake's CLI).
  compatibilityFlags = ["experimental", "enable_request_signal"],
  bindings = [
    (name = "HEWN", durableObjectNamespace = "HewnDO"),
    (name = "TOOLS", service = "tools"),
    (name = "TOOLS_TOKEN", text = embed "${secrets}/tools-token"),
    (name = "BLOBS", service = "blobs"),
    (name = "ASSETS_WEB", service = "assets-web"),
    (name = "ASSETS_UI", service = "assets-ui"),
    (name = "ASSETS_DOCS", service = "assets-docs"),
    (name = "ASSETS_SPEC", service = "assets-spec"),
    (name = "SUPERVISOR", service = "supervisor"),
    # Secrets come from files only workerd reads (\`writeSecrets\`), never its environment, which other programs can read.
    (name = "ADMIN_TOKEN", text = embed "${secrets}/admin-token"),
    (name = "SUPERVISOR_TOKEN", text = embed "${secrets}/supervisor-token"),
    (name = "SECRETS_KEY", text = embed "${secrets}/secrets-key"),
    (name = "TIMEZONE", fromEnvironment = "HEWN_TIMEZONE"),
    (name = "LOCALE", fromEnvironment = "HEWN_LOCALE"),
    (name = "PROXY_SECRET", text = embed "${secrets}/proxy-secret"),
    (name = "PROXY_CLIENT_IP", fromEnvironment = "HEWN_PROXY_CLIENT_IP"),
    (name = "REMOTE_JOBS", fromEnvironment = "HEWN_REMOTE_JOBS"),
    (name = "HOSTED", fromEnvironment = "HEWN_HOSTED"),
    (name = "HOST_SIGNIN_URL", fromEnvironment = "HEWN_HOST_SIGNIN_URL"),
    (name = "PORT", text = "${o.port}"),
    (name = "VERSION", text = "${VERSION}"),${o.schedulesOff ? `\n    (name = "SCHEDULES", text = "off"),` : ""}${o.getStarted === false ? `\n    (name = "GET_STARTED", text = "off"),` : ""}
  ],
  durableObjectNamespaces = [
    (className = "HewnDO", uniqueKey = "${o.keys.owner}", enableSql = true, preventEviction = true),
  ],
  durableObjectStorage = (localDisk = "do-storage"),
);
`;
}

/**
 * The tools' workerd config: every tool's CapabilityHost (the same do/ directory, its own namespace in it), the
 * loader and Egress. No secrets key, no blobs, no assets, no owner DO. Exported for tests.
 */
export function toolsConfig(o: { keys: typeof STORAGE_KEYS; data: string; channel: Channel; network?: NetworkMode; secrets?: string }) {
  // Its secret files' folder, relative to this config's (as the platform's).
  const secrets = o.secrets ?? "tools-secrets";
  return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .tools),
    (name = "do-storage", disk = (path = "${o.data}/do", writable = true)),
    (name = "platform", external = (address = "${o.channel.calls}", http = ())),
    (name = "internet", network = (allow = [${o.network === "off" ? "" : '"public"'}], tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [
    (name = "tools", address = "${o.channel.tools}", http = (), service = "main"),
  ],
  # gc() for CapabilityHost's release of replaced isolates (tools-worker.ts, \`flush\`). Tool isolates get it too: the
  # guard (capability-guard.ts) redefines theirs as undefined and read-only before their code runs, and checks it.
  v8Flags = ["--expose-gc"],
);
const tools :Workerd.Worker = (
  modules = [
    (name = "tools-worker.js", esModule = embed "tools-worker.js"),
    (name = "capability-runtime.js", text = embed "capability-runtime.js"),
    (name = "capability-guard.js", text = embed "capability-guard.js"),
  ],
  compatibilityDate = "2026-09-01",
  compatibilityFlags = ["experimental"],
  bindings = [
    (name = "CAPS", durableObjectNamespace = "CapabilityHost"),
    (name = "LOADER", workerLoader = (id = "capabilities")),
    (name = "PLATFORM", service = "platform"),
    (name = "TOOLS_TOKEN", text = embed "${secrets}/tools-token"),${o.network ? `\n    (name = "NETWORK", text = "${o.network}"),` : ""}
  ],
  durableObjectNamespaces = [
    (className = "CapabilityHost", uniqueKey = "${o.keys.capability}", enableSql = true, preventEviction = true),
  ],
  durableObjectStorage = (localDisk = "do-storage"),
);
`;
}

/**
 * The OS sandbox around a workerd: it may read `readable` (directories, or files) and `writable`, write only
 * `writable`, and nothing in `hidden` past those (the tools' process: the data dir is hidden but for its own
 * storage and the sockets). On macOS its profile goes in the command itself, so nothing the sandboxed workerd may write
 * is read to make it, at this start or the next.
 */
export function sandboxed(cmd: string[], o: { readable: string[]; writable: string[]; hidden?: string[]; listable?: string[] }): string[] {
  // A hidden file (the file a secrets key is handed in by) stays hidden even inside a folder that's open.
  const hiddenFiles = (o.hidden ?? []).filter(isFile);
  if (osPlatform() === "darwin") {
    const home = process.env.HOME!;
    // A file as itself; a directory, or one made later, with what's in it.
    const path = (p: string) => (isFile(p) ? `(literal "${p}")` : `(subpath "${p}")`);
    // `listable`: a directory itself (to open it), not what's in it.
    const profile = `(version 1)
(allow default)
(deny file-read* (subpath "${home}")${(o.hidden ?? []).map((p) => ` (subpath "${p}")`).join("")})
(allow file-read* ${[...o.readable, ...o.writable].map(path).join(" ")}${(o.listable ?? []).map((p) => ` (literal "${p}")`).join("")})${hiddenFiles.length ? `\n(deny file-read* ${hiddenFiles.map((p) => `(literal "${p}")`).join(" ")})` : ""}
(deny file-write* (subpath "/"))
(allow file-write* ${o.writable.map(path).join(" ")} (subpath "/private/var/folders") (subpath "/private/tmp") (literal "/dev/null"))
`;
    return ["/usr/bin/sandbox-exec", "-p", profile, ...cmd];
  }
  return [
    // By its full path, as macOS's: not whatever a PATH finds first.
    ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"].find((b) => existsSync(b)) ?? "bwrap", "--ro-bind", "/usr", "/usr", "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/bin", "/bin",
    "--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf", "--ro-bind-try", "/etc/ssl", "/etc/ssl", "--ro-bind-try", "/etc/ca-certificates", "/etc/ca-certificates",
    "--ro-bind-try", "/etc/hosts", "/etc/hosts", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    // A readable path that isn't there (the tools' secrets, gone once workerd has read them) is left out, as on macOS.
    ...o.readable.flatMap((p) => ["--ro-bind-try", p, p]), ...o.writable.flatMap((p) => ["--bind", p, p]),
    ...hiddenFiles.filter((f) => [...LINUX_TOOLS_BOUND, ...o.readable, ...o.writable].some((d) => f === d || f.startsWith(`${d}/`))).flatMap((f) => ["--ro-bind", "/dev/null", f]),
    "--unshare-all", "--share-net", "--die-with-parent", ...cmd,
  ];
}

/** What the tools' bubblewrap binds of the system (`sandboxed`). */
const LINUX_TOOLS_BOUND = ["/usr", "/lib", "/lib64", "/bin", "/etc/resolv.conf", "/etc/ssl", "/etc/ca-certificates", "/etc/hosts"];

/**
 * The proxy's secret from its file: refused when the file is empty (the check would be off) or others can read it.
 * Exported for tests.
 */
export function proxySecretFile(file: string): string {
  const st = statSync(file);
  if (st.mode & 0o077) throw new Error(`HEWN_PROXY_SECRET_FILE (${file}) can be read by other users: make it yours alone (chmod 600)`);
  const secret = readFileSync(file, "utf8").trim();
  if (!secret) throw new Error(`HEWN_PROXY_SECRET_FILE (${file}) is empty: write the proxy's secret in it, or unset it`);
  return secret;
}

/** What a workerd process gets from this one's environment: what it needs from the system, nothing else. */
export const systemEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ"].filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));

/**
 * workerd's secrets, as files in a folder only this user can enter, which its config embeds as text: never in its
 * environment (another program running as you can read a process's environment). Written before each start, and
 * removed once it answers (it has read them by then): the secrets key isn't left on disk.
 */
export function writeSecrets(dir: string, files: Record<string, string>) {
  rmSync(dir, { recursive: true, force: true });
  // In a folder already checked (the data dir, or `makeSecretsFolder`'s): nothing above it is made here.
  mkdirSync(dir, { mode: 0o700 });
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), value, { mode: 0o600, flag: "wx" });
}

/**
 * The tools' sandbox: their files, their storage, their secret files (in the data dir, and `secrets` where they're kept
 * elsewhere) and the sockets; nothing else of the data dir (not the owner's DO, the blobs, the platform's files), nor
 * of the folder their secret files are kept in elsewhere (the platform's are there too). Exported for tests.
 */
export const toolsSandbox = (home: string, data: string, binDir: string, secrets = join(data, "tools-secrets"), keyFile?: string) => ({
  // The data dir's too: a start whose runtime folder has gone writes them there (`secretsHome`).
  readable: [binDir, ...["tools.capnp", ...TOOLS_FILES, "tools-secrets"].map((f) => join(data, f)), ...(secrets === join(data, "tools-secrets") ? [] : [secrets])],
  listable: [join(data, "do")],
  writable: [join(data, "do", STORAGE_KEYS.capability), join(data, "run")],
  // The file a secrets key is handed in by, wherever it is (HEWN_SECRETS_KEY_FILE): the tools never read it.
  hidden: [realpathSync(home), data, ...(secrets === join(data, "tools-secrets") ? [] : [dirname(secrets)]), ...(keyFile ? [keyFile] : [])],
});

/**
 * The platform's own sandbox: it reads the data dir, Hewn's code and its secret files, and writes only its storage, the
 * blobs and the sockets' directory. Nothing at the data dir's top (the tools' config and files, their storage, the
 * sockets' directory itself) can it change: what the tools' sandbox binds stays what the supervisor made. Exported for
 * tests.
 */
export const platformSandbox = (data: string, readable: string[]) => ({
  readable: [...readable, data],
  writable: [join(data, "do", STORAGE_KEYS.owner), join(data, "blobs"), join(data, "run")],
});

/**
 * Refuses to start a sandbox through a link: each of `paths` under `data` that's there must be where it says (bwrap
 * binds where a link points, and the supervisor's own steps there would follow it). Checked before each start of either
 * workerd (`what`). Exported for tests.
 */
export function noLinks(paths: string[], data: string, what = "the tools' workerd") {
  for (const p of paths) {
    if (p !== data && !p.startsWith(`${data}/`)) continue;
    let real: string;
    try {
      real = realpathSync(p);
    } catch {
      // Not there (one bound only if it is).
      continue;
    }
    if (real !== p) throw new Error(`${p} is a link to ${real}, and Hewn doesn't start ${what} in its sandbox through a link: make it a folder (or file) of its own again; to keep Hewn's data somewhere else, link the whole workerd folder instead`);
  }
}

/** The build ids the core makes: `b-<8 hex>`, a client's check's `chk-<8 hex>`, and their `-validate` and `-check` copies. */
const BUILD_ID = /^(b|chk)-[0-9a-f]{8}(-validate|-check)?$/;

/**
 * A build's id as workerd names it to the workbench's routes, checked: one the core makes, whose workspace (when it's
 * there) is a folder of its own, not a link. Nothing else of the home is reached through those routes. Exported for
 * tests.
 */
export function buildIdOf(v: unknown, builds: string): string {
  if (typeof v !== "string" || !BUILD_ID.test(v)) throw new Error(`not a build's id: ${JSON.stringify(v)?.slice(0, 60)}`);
  if (lstatSync(join(builds, v), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${join(builds, v)} is a link, not a build's workspace`);
  return v;
}

/**
 * Where the blob `key` is under `root`: a blob's key (a folder, a name, a build's shots one deeper) with no link on the
 * folders' way to it; else undefined. workerd names it, and may have put links in its blobs folder. Exported for tests.
 */
export function blobFile(key: unknown, root: string): string | undefined {
  if (typeof key !== "string" || !/^[a-z]+(\/[A-Za-z0-9][A-Za-z0-9._-]*){1,2}$/.test(key)) return undefined;
  const p = join(root, key);
  try {
    return realpathSync(dirname(p)) === dirname(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this machine has IPv6's loopback (`::1`): then a browser opening hewn.localhost tries it first. */
export const hasLoopback6 = () => Object.values(networkInterfaces()).some((as) => as?.some((a) => a.internal && a.family === "IPv6" && a.address === "::1"));

/** Whether `[::1]:port` is free to listen on: "free", or why not (EADDRINUSE: something else holds it). */
export const freeOnLoopback6 = (port: number) =>
  new Promise<string>((done) => {
    const probe = tcpServer();
    probe.once("error", (e: NodeJS.ErrnoException) => done(e.code ?? "error"));
    probe.listen({ host: "::1", port, ipv6Only: true }, () => probe.close(() => done("free")));
  });

/**
 * Whether Hewn listens on IPv6's loopback too: where this machine has one that can be listened on. Where not, Hewn
 * says so and listens on 127.0.0.1 only.
 */
export async function onLoopback6(log: (line: string) => void): Promise<boolean> {
  if (!hasLoopback6()) return (log("this machine has no IPv6 loopback: Hewn listens on 127.0.0.1 only"), false);
  const free = await freeOnLoopback6(0);
  if (free !== "free") return (log(`[::1] can't be listened on here (${free}): Hewn listens on 127.0.0.1 only`), false);
  return true;
}

/**
 * Refuses to start beside something already listening on [::1] at one of `ports`: it would get a browser's visits to
 * hewn.localhost (its ticket, its session). Asked right before workerd's first start, once this home's own workerd left
 * from an earlier run has been stopped.
 */
export async function claimLoopback6(ports: number[]) {
  for (const port of ports) {
    const free = await freeOnLoopback6(port);
    if (free === "EADDRINUSE") throw new Error(`something else listens on [::1]:${port} (another program, or another account on this machine), where a browser opening hewn.localhost goes first, so Hewn won't start beside it: stop it, or start Hewn on another port (HEWN_PORT=<port>)`);
    if (free !== "free") throw new Error(`[::1]:${port} can't be listened on (${free}), so Hewn won't start: start it on another port (HEWN_PORT=<port>)`);
  }
}

/** Whether `p` is a file (false for a directory, or anything missing or unreadable). */
function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

/**
 * Said before anything starts: workerd runs inside the OS sandbox, which isn't here. Without this, a missing bwrap
 * is an unhandled spawn error. The words are `hewn doctor`'s. Exported for tests.
 */
export function requireSandbox(available = builderSandboxAvailable()) {
  if (available.ok) return;
  throw new Error(
    available.how === "Seatbelt"
      ? "Hewn runs workerd in the OS sandbox, and Seatbelt (sandbox-exec) isn't available: it is part of macOS, so check this Mac's security settings (or start with --no-sandbox, which runs workerd unconfined)"
      : "Hewn runs workerd in the OS sandbox, and bubblewrap isn't installed: install it (sudo apt install bubblewrap); on Ubuntu 24.04, also allow it in AppArmor (docs/troubleshooting.md → Sandbox). Or start with --no-sandbox, which runs workerd unconfined",
  );
}

export async function startSupervisor(o: SupervisorOptions): Promise<Supervisor> {
  // What's opened before Hewn is up, closed again if it doesn't come up (a refused folder, workerd missing): nothing
  // left holding `hewn serve` (or a test) open.
  const undo: (() => unknown)[] = [];
  if (o.sandbox) requireSandbox();
  try {
    return await startSupervisorWith(o, undo);
  } catch (e) {
    for (const f of undo.reverse()) await f();
    throw e;
  }
}

async function startSupervisorWith(o: SupervisorOptions, undo: (() => unknown)[]): Promise<Supervisor> {
  const log = o.log ?? ((l: string) => console.error(`[${new Date().toISOString()}] ${l}`));
  const publicPort = o.publicPort ?? o.port + 1;
  const tunnel = new Tunnel(o.home, publicPort, log);
  undo.push(() => tunnel.halt());
  mkdirSync(resolve(o.home.root, "workerd"), { recursive: true });
  // Real paths: the OS sandbox matches them (on macOS /tmp is /private/tmp).
  const data = realpathSync(resolve(o.home.root, "workerd"));
  keepToOwner(o.home.root, data);
  // Whether workerd listens on IPv6's loopback too (config): its local port, and its public one where that's on loopback.
  const publicOnLoopback = o.publicListen !== "0.0.0.0";
  const loopback6 = await onLoopback6(log);
  for (const d of ["blobs", "do"]) mkdirSync(join(data, d), { recursive: true });
  // The sandbox profiles a Hewn before 0.4.16 wrote here: none is read now (sandboxed).
  for (const f of ["workerd.sb", "workerd-tools.sb"]) rmSync(join(data, f), { force: true });
  // The secrets key, before anything is built or started: a home that holds secrets and has lost its key stops here.
  const secretsKey = masterKey(o.home.root, o.keySource, { log });
  log(`secrets key: ${secretsKey.source}`);
  /** A key handed in is never written to the data folder, not even for a moment: its folder must be one off the disk. */
  const handedIn = secretsKey.source === "given";
  const offDisk = `a secrets key handed in never goes to the data folder: set HEWN_SECRETS_DIR to a folder outside the Hewn home${osPlatform() === "linux" ? ", in memory (tmpfs)" : " (macOS has no folder in memory Hewn can use)"}`;
  await buildHost(data);
  // workerd's secret files (the secrets key among them), written before each start and gone once it answers: in the
  // runtime folder on Linux (in memory) or HEWN_SECRETS_DIR, so they never reach the data disk; else in the data dir.
  // Chosen and checked before anything is opened: a refusal leaves nothing running.
  const secretsAt = secretsFolder(o.home.root);
  const chosen = !!process.env.HEWN_SECRETS_DIR;
  /** Hewn's own folder for them, once it has been made (removed when Hewn stops). */
  let ownFolder: string | undefined;
  /** Where the folder was, for the next start (one after a kill clears what that left). */
  const folderNote = join(data, "secrets-folder");
  {
    // What a run that was killed left in its folder, wherever that was: only this home's own folder (a copied home's
    // note names another's), a folder of yours, not a link.
    const left = existsSync(folderNote) ? readFileSync(folderNote, "utf8") : "";
    const st = basename(left) === secretsFolderName(o.home.root) ? lstatSync(left, { throwIfNoEntry: false }) : undefined;
    if (st?.isDirectory() && st.uid === process.getuid?.()) rmSync(left, { recursive: true, force: true });
    rmSync(folderNote, { force: true });
  }
  /**
   * Where a start's secret files go: Hewn's folder, made again (and checked) if it went. If the runtime folder has gone
   * since (logind removes it when you log out without lingering), or fails the checks, the data dir for that start, as
   * before; never when it's HEWN_SECRETS_DIR, which is refused instead.
   */
  let fellBack = "";
  const secretsHome = (): string => {
    if (!secretsAt) {
      if (handedIn) throw new Error(offDisk);
      return data;
    }
    const runtime = dirname(secretsAt);
    const fallBack = (why: string) => {
      if (handedIn) throw new Error(`${why}, and ${offDisk}`);
      // Said once, not at each process's start.
      if (fellBack !== why) log(`workerd's secret files are in the data folder this time: ${why}; set HEWN_SECRETS_DIR to keep them off the disk`);
      fellBack = why;
      return data;
    };
    if (!chosen && !existsSync(runtime)) return fallBack(`${runtime} is gone (log out without lingering?)`);
    try {
      ownFolder = makeSecretsFolder(secretsAt);
    } catch (e) {
      if (chosen) throw e;
      return fallBack(`${runtime} can't hold them (${(e as Error).message})`);
    }
    fellBack = "";
    // Noted in the home, so a start after a crash finds it even if the folder has changed since (`leftFolder`).
    if ((existsSync(folderNote) ? readFileSync(folderNote, "utf8") : "") !== ownFolder) writeFileSync(folderNote, ownFolder);
    return ownFolder;
  };
  secretsHome();
  // A key handed in is noted in the home (and a master.key it moved from goes) once this start has passed its checks.
  secretsKey.settle?.();
  /** Where they're kept outside the data dir (or would be: a start may fall back), for the workerd sandboxes. */
  const secretsPlace = ownFolder ?? secretsAt;
  const adminToken = randomBytes(24).toString("hex");
  const supervisorToken = randomBytes(24).toString("hex");
  // Never logged: only whether it's on.
  // From a file (HEWN_PROXY_SECRET_FILE) when it's given: a process's environment can be read by other programs.
  const proxySecret = o.proxySecret ?? (process.env.HEWN_PROXY_SECRET_FILE ? proxySecretFile(process.env.HEWN_PROXY_SECRET_FILE) : process.env.HEWN_PROXY_SECRET) ?? "";
  if (proxySecret) log(`public listener: only requests from the trusted proxy (${o.proxySecret ? "given" : process.env.HEWN_PROXY_SECRET_FILE ? "HEWN_PROXY_SECRET_FILE" : "HEWN_PROXY_SECRET"})`);
  const proxyClientIp = !!proxySecret && (o.proxyClientIp ?? process.env.HEWN_PROXY_CLIENT_IP === "1");
  if (proxyClientIp) log("public listener: the visitor's address from the trusted proxy (HEWN_PROXY_CLIENT_IP)");
  if (o.schedulesOff) log("schedules: off (HEWN_SCHEDULES=off): none runs");
  if (o.network) log(`network: ${o.network === "off" ? "off (HEWN_NETWORK=off): nothing goes out" : "GET and HEAD only (HEWN_NETWORK=get)"}; the platform's own fetches are off`);
  // Hewn's own temp work, in its home (out of the builders' reach), not the system's temp folder.
  setScratch(join(o.home.root, "tmp"));
  const controlToken = randomBytes(24).toString("hex");
  const startedAt = Date.now();
  const backupDir = () => backupLocation(o.home, readConfig(o.home).backupDir).dir;
  const models = o.models ?? modelCatalogs({ catalogs: cliCatalogs(), ...(o.remote ? { remote: { url: o.remote.url, token: o.remote.token } } : {}) });
  // What the host's builder says of the owner's allowance (hosted); none without one.
  const allowance = o.allowance ?? (o.remote ? hostAllowance({ url: o.remote.url, token: o.remote.token }) : async () => null);
  const workbench = localWorkbench({ root: o.home.builds, builders: o.builders, confineTo: () => (o.sandboxBuilders?.() ? o.home.root : undefined), builderIdleMs: () => {
      const minutes = readConfig(o.home).builderIdleMinutes;
      return minutes === undefined ? undefined : minutes * 60_000;
    },
  });
  const blobRoot = join(data, "blobs");

  // ---------- the supervisor's own HTTP channel (workerd → supervisor) ----------
  const ndjson = (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    return (e: unknown) => res.write(JSON.stringify(e) + "\n");
  };
  /** Builders' checks waiting for the core's answer (`${buildId}/${id}`). */
  const checks = new Map<string, { resolve: (r: CheckResult) => void; reject: (e: Error) => void }>();
  // Hewn's Docker image: the builder the owner picks is downloaded into the builders' volume and kept current (fetch.ts).
  // Builds and intakes are counted, so an update never runs under one, and one whose builder is downloading or updating
  // waits for it, and says so (builderGate).
  // The publisher's install script runs in a sandbox of its own (rebuildJail): it can't read the key or Hewn's data.
  // Builders' sign-ins, a minute at a time for the ones that start a process to tell (setup/tools.ts signInsFor).
  const signIns = signInsFor(o.home.root);
  const fetcher = !o.hosted && inImage() ? builderFetcher({ prefix: fetchPrefix(), log, run: (steps, signal) => npmRun(steps, { jail: rebuildJail(fetchPrefix()), signal }) }) : undefined;
  const gate = builderGate(fetcher);
  /** In the image: download a builder; `wait`: answer once it's done (the terminal), else at once (the web). */
  const fetchBuilder = async (name: unknown, wait: boolean) => {
    if (!fetcher) throw new Error("A builder is downloaded only in the Docker image");
    if (!isCliAgent(String(name))) throw new Error(`no builder named ${String(name)}`);
    const n = name as CliAgentName;
    const done = fetcher.fetch(n);
    // The web and the terminal read its state as it goes (fetchState): the outcome is in it, never thrown here.
    done.catch(() => {});
    return wait ? await done : fetcher.status(n);
  };
  const fetchState = (name: unknown) => {
    if (!fetcher) throw new Error("A builder is downloaded only in the Docker image");
    if (!isCliAgent(String(name))) throw new Error(`no builder named ${String(name)}`);
    return fetcher.status(name as CliAgentName) ?? null;
  };
  // Updates: 2 minutes after the start, then daily; one that met a build is tried again 10 minutes later.
  const updateTimers: ReturnType<typeof setTimeout>[] = [];
  if (fetcher) {
    const update = () =>
      void fetcher.update(() => gate.running()).then(
        (all) => {
          if (!all) updateTimers.push(setTimeout(update, 10 * 60_000).unref());
        },
        (e) => log(`builder: updates failed: ${(e as Error).message}`),
      );
    updateTimers.push(setTimeout(update, 2 * 60_000).unref(), setInterval(update, 24 * 60 * 60_000).unref());
  }
  const routes: Record<string, (body: any, req: IncomingMessage, res: ServerResponse) => Promise<unknown>> = {
    "/workbench/open": async (b) => workbench.open(buildIdOf(b.buildId, o.home.builds), decodeFiles(b.files)),
    "/workbench/read": async (b) => ({ files: Object.fromEntries(Object.entries(await workbench.read(buildIdOf(b.buildId, o.home.builds))).map(([p, x]) => [p, toBase64(x)])) }),
    "/workbench/file": async (b) => {
      const f = await workbench.file(buildIdOf(b.buildId, o.home.builds), b.path);
      return { data: f ? toBase64(f) : null };
    },
    "/workbench/remove": async (b) => workbench.remove(buildIdOf(b.buildId, o.home.builds)),
    "/workbench/snapshot": async (b) => workbench.snapshot(buildIdOf(b.buildId, o.home.builds), buildIdOf(b.to, o.home.builds)),
    "/workbench/carry-over": async (b) => ({ carried: await workbench.carryOver(buildIdOf(b.from, o.home.builds), buildIdOf(b.to, o.home.builds), decodeFiles(b.overlay)) }),
    "/workbench/write-folder": async (b) => workbench.writeFolder(buildIdOf(b.buildId, o.home.builds), String(b.folder), decodeFiles(b.files)),
    "/workbench/bundle": async (b) => workbench.bundle(buildIdOf(b.buildId, o.home.builds)),
    "/workbench/note": async (b) => workbench.note(buildIdOf(b.buildId, o.home.builds), b.line),
    "/workbench/transcript": async (b) => ({ text: (await workbench.transcript(buildIdOf(b.buildId, o.home.builds))) ?? null }),
    "/workbench/remove-transcript": async (b) => workbench.removeTranscript(buildIdOf(b.buildId, o.home.builds)),
    "/workbench/build": async (b, req, res) => {
      // Streams activity; the host aborting the request cancels the builder.
      const send = ndjson(res);
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      // `check`: the core answers the builder's checks. Each goes up as an event; its result comes back on /workbench/check-result.
      const { check, ...job } = b;
      job.buildId = buildIdOf(job.buildId, o.home.builds);
      const asked = new Set<string>();
      const onCheck = (id: string) =>
        new Promise<CheckResult>((resolve, reject) => {
          const key = `${job.buildId}/${id}`;
          asked.add(key);
          checks.set(key, { resolve, reject });
          send({ check: { id } });
        });
      try {
        await gate.run(
          String(job.builder),
          () => workbench.build(job, { signal: abort.signal, onActivity: (activity) => send({ activity }), onModel: (model) => send({ model }), onCharge: (charge) => send({ charge }), ...(check === true ? { onCheck } : {}) }),
          (activity) => send({ activity }),
        );
        send({ done: true });
      } catch (e) {
        send({ error: (e as Error).message, retryAfterMs: (e as { retryAfterMs?: number }).retryAfterMs, unavailable: (e as { unavailable?: boolean }).unavailable, refused: (e as { refused?: boolean }).refused, paused: (e as { paused?: boolean }).paused, modelUnavailable: (e as { modelUnavailable?: boolean }).modelUnavailable, signIn: (e as { signIn?: boolean }).signIn, notSignedIn: (e as { notSignedIn?: boolean }).notSignedIn, signInUnused: (e as { signInUnused?: boolean }).signInUnused, keyRefused: (e as { keyRefused?: boolean }).keyRefused });
      }
      // Checks still waiting when the build ends get no answer from the core: say so.
      for (const key of asked) {
        checks.get(key)?.reject(new Error("the build ended"));
        checks.delete(key);
      }
      res.end();
      return STREAMED;
    },
    "/workbench/check-result": async (b) => {
      const key = `${b.buildId}/${b.id}`;
      const waiting = checks.get(key);
      checks.delete(key);
      if (!waiting) return;
      if (typeof b.error === "string") waiting.reject(new Error(b.error));
      else {
        try {
          waiting.resolve(checkFromJson(b.result));
        } catch (e) {
          waiting.reject(e as Error);
        }
      }
    },
    // The Official shelf (seeds/, shipped with this release): every tool's listing and files, and a card image.
    "/shelf/tools": async () => {
      const s = readShelf();
      return { tools: s.tools.map((t) => ({ ...t, files: Object.fromEntries(Object.entries(t.files).map(([p, b]) => [p, toBase64(b)])) })) };
    },
    "/shelf/image": async (b) => {
      const png = shelfImage(String(b.id), String(b.name));
      return { data: png ? toBase64(png) : null };
    },
    "/backups/list": async () => ({ dir: backupDir(), backups: listBackups(backupDir()), sameDisk: sameDisk(o.home.root, backupDir()) }),
    // The folder the owner chose (Settings › Backups, Get started), or null for the default; with `dir`, saved first.
    // A folder typed as ~/… is under the home of the account Hewn runs as, as a shell would read it. A folder that can't
    // be used is an answer (`refused`, in words for Settings), not a failure: the worker tells the two apart.
    "/backups/dir": async (b) => {
      if (b && "dir" in b) {
        const dir = b.dir === null ? null : String(b.dir);
        try {
          saveConfig(o.home, { backupDir: dir === "~" ? homedir() : dir?.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir });
        } catch (e) {
          if ((e as { code?: string }).code === "invalid_request") {
            const raw = (e as { details?: { raw?: string } }).details?.raw;
            if (raw) log(`backup folder ${dir} refused: ${raw}`);
            return { refused: (e as Error).message };
          }
          throw e;
        }
      }
      return { backupDir: readConfig(o.home).backupDir ?? null };
    },
    "/backups/now": async () => backupNow(o.home, backupDir()),
    "/workbench/visual": async (b) => {
      // Render the candidate UI from its workspace; its API calls go back to the owner's DO.
      const browser = o.browser === undefined ? findBrowser() : o.browser || undefined;
      const check = chromiumCheck(browser);
      const r = await check({
        uiDir: join(o.home.builds, buildIdOf(b.buildId, o.home.builds), "ui"),
        manifest: b.manifest,
        ...(Array.isArray(b.widgets) ? { widgets: b.widgets } : {}),
        ...(b.measure === true ? { measure: true } : {}),
        invoke: async (body) => {
          const res = await tokenFetch(`${url}/_admin/visual-invoke`, "x-hewn-admin", adminToken, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ buildId: b.buildId, body }) });
          return res.json();
        },
      });
      return {
        skipped: r.skipped,
        errors: r.errors,
        screenshot: r.screenshot ? toBase64(new Uint8Array(r.screenshot)) : undefined,
        screenshotDark: r.screenshotDark ? toBase64(new Uint8Array(r.screenshotDark)) : undefined,
        ...(r.shots ? { shots: r.shots.map((s) => ({ name: s.name, png: toBase64(new Uint8Array(s.png)) })) } : {}),
        ...(r.defects ? { defects: r.defects } : {}),
        ...(r.notes ? { notes: r.notes } : {}),
      };
    },
    // The platform's stop of a call past its deadline went unanswered: the tools are stuck.
    "/tools/stalled": async (b) => toolsStalled(String(b.reason ?? "a call didn't stop")),
    "/blobs/delete": async (b) => {
      // The blob alone (no link followed on the way; the last part, a link itself, is what goes).
      const p = blobFile(b.key, blobRoot);
      if (p) rmSync(p, { force: true });
    },
    "/intake": async (b, req, res) => {
      const send = ndjson(res);
      // The owner stopped it (the request closed early): stop the intake's CLI too.
      const abort = new AbortController();
      res.on("close", () => !res.writableFinished && abort.abort());
      try {
        if (!o.intake) throw new Error("intake is not configured");
        const intake = o.intake;
        const reply = await gate.run(
          String(b.intake),
          () => intake(b.intake, b.run ?? {}, typeof b.apiKey === "string" && b.apiKey ? b.apiKey : undefined)(b.req, (progress) => send({ progress }), abort.signal),
          (activity) => send({ progress: { activity } }),
        );
        send({ reply });
      } catch (e) {
        send({ error: (e as Error).message });
      }
      res.end();
      return STREAMED;
    },
    // Hosted: a tool's model call, on the host's keys. Errors come back as data (refused, charge).
    "/models/generate": async (b, _req, res) => {
      const abort = new AbortController();
      res.on("close", () => !res.writableFinished && abort.abort());
      if (!o.hosted || !o.remote) return { error: "tools' model calls aren't run by the host here" };
      try {
        return { result: await remoteGenerate(o.remote)(b, abort.signal) };
      } catch (e) {
        const x = e as Error & { refused?: boolean; charge?: unknown; stop?: string };
        return { error: x.message, ...(x.refused ? { refused: true } : {}), ...(x.charge ? { charge: x.charge } : {}), ...(x.stop ? { stop: x.stop } : {}) };
      }
    },
    "/intake/log": async (b) => {
      const dir = join(o.home.root, "intake");
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${new Date().toISOString().slice(0, 10)}.log`), JSON.stringify(b) + "\n");
    },
    "/setup/list": async () => {
      const s = o.setup;
      if (!s) return [];
      return harnessStatuses(s.harnesses(), s.userHome);
    },
    "/tunnel/status": async () => tunnel.current(),
    // Hosted: no agents on the machine, only the host's builder.
    // The command that signs Claude Code in for this Hewn, as Hewn makes it: the only one the web shows to copy.
    "/setup/sign-in-command": async () => (o.hosted ? {} : { command: claudeSignInCommand(o.home.root) }),
    // In the image: download a builder the owner picked in the web client (it answers at once; /setup/tools says how it goes).
    "/setup/fetch-builder": async (b) => fetchBuilder(b.name, false),
    "/setup/tools": async () => [...(o.hosted ? [] : await (o.tools ?? (() => toolStatus(o.home.root, undefined, signIns, fetcher)))()), ...(o.remote ? [{ name: "remote", label: o.remote.label, found: true, loggedIn: true, remote: true }] : [])],
    "/models/catalog": async (b) => models(String(b.agent), b.fresh === true),
    "/models/allowance": async (b) => ({ allowance: await allowance(b.fresh === true) }),
    "/status/info": async (b) => {
      // The release check: off when the owner turned it off, or on a copy whose network is off (HEWN_NETWORK=off).
      const check = b.releaseCheck !== false && o.network !== "off";
      // Get started's Set up (hewn.setup): Hewn runs in the background when its service started it (the service sets
      // HEWN_LOG_FILE) or Docker did; in Docker, a terminal's command goes through `docker compose exec`.
      const docker = process.env.HEWN_CONTAINER === "docker";
      const background = docker || !!process.env.HEWN_LOG_FILE;
      // Where Hewn runs and where its secrets key is kept, for Get started's words ("this Mac", "this Mac's Keychain");
      // and whether `hewn service install` in a new terminal sets up this Hewn (the usual home and port).
      const mac = !docker && process.platform === "darwin";
      return { machine: hostname().replace(/\.local$/, ""), background, docker, mac, secretsKey: secretsKey.source, usualService: !docker && usualService(o.home.root, o.port), version: VERSION, dataFormat: DATA_FORMAT, lastBackup: listBackups(backupDir())[0]?.at ?? null, backupDir: backupDir(), latest: check ? (o.latest?.() ?? null) : null, newerLine: check ? (o.newerLine?.() ?? null) : null, notes: check ? (o.latestNotes?.() ?? []) : [] };
    },
    "/setup/connect": async (b, req, res) => {
      const send = ndjson(res);
      const s = o.setup!;
      const h = s.harnesses().find((x) => x.agentId === b.agentId)!;
      await connectHarness(h, { url: b.mcpUrl, userHome: s.userHome }, (name, data) => send({ name, data }), { login: s.login, log });
      res.end();
      return STREAMED;
    },
  };
  // The CLI (owner, same machine) → supervisor. Separate token from workerd's.
  const control: typeof routes = {
    "/control/tunnel": async (b) => {
      if (b.action === "start") {
        // A copy (HEWN_NETWORK) never goes on a public address.
        if (o.network) throw new Error("no tunnel here: this Hewn's network is off (HEWN_NETWORK)");
        return tunnel.start(validTunnelConfig(b.tunnel));
      }
      if (b.action === "stop") return tunnel.stop();
      return tunnel.current();
    },
    "/control/status": async (b) => ({
      pid: process.pid,
      workerdPid: platform.child?.pid ?? null,
      // The apps' process: the second workerd, where the apps' own code runs.
      appsPid: tools.child?.pid ?? null,
      restarts: platform.restarts,
      appsRestarts: tools.restarts,
      ...oldSupervisorKeys({ appsPid: tools.child?.pid ?? null, appsRestarts: tools.restarts }),
      channel: unix ? "sockets" : "ports",
      // Where workerd's secret files go now, and why a start failed before workerd ran (if the last one did).
      secrets: { folder: secretDirs.platform ? dirname(secretDirs.platform) : data, startError: platform.startError ?? tools.startError },
      // A workerd that couldn't listen on its port, while it isn't running: why.
      portTaken: [platform, tools].map((p) => (!p.child || p.child.exitCode !== null || p.child.signalCode !== null ? p.portTaken : null)).find(Boolean) ?? null,
      upSeconds: Math.round((Date.now() - startedAt) / 1000),
      keySource: secretsKey.source,
      sandbox: !!o.sandbox,
      schedules: o.schedulesOff ? "off" : "on",
      network: o.network ?? "on",
      backups: { dir: backupDir(), last: listBackups(backupDir())[0] ?? null },
      // Wrapped: a call during startup, before `status` is defined, is a rejection here, not a thrown route.
      idle: await (async () => status(afterParam(b.after === undefined ? null : String(b.after))))().catch(() => null),
    }),
    "/control/backup": async () => backupNow(o.home, backupDir()),
    // `hewn builder fetch <name>` (the image): answers once the download is done or failed.
    // The terminal starts a download, then asks how it goes: npm can take longer than a request may wait for headers.
    "/control/fetch-builder": async (b) => (b.poll ? fetchState(b.name) : fetchBuilder(b.name, false)),
    "/control/backups": async () => ({ dir: backupDir(), backups: listBackups(backupDir()) }),
    "/control/restore": async (b) => {
      // Stop both workerd processes, swap the data in, start them again.
      await stopWorkerd();
      try {
        return restoreBackup(o.home, String(b.file));
      } finally {
        await startBoth((p) => p.resume());
        // What's live now may not be the newest backup: the idle report asks for one today.
        await admin("changed", {}).catch(() => {});
      }
    },
  };
  const tokenOk = (presented: unknown, expected: string) => {
    const a = Buffer.from(String(presented ?? ""));
    const e = Buffer.from(expected);
    return a.length === e.length && timingSafeEqual(a, e);
  };
  const supervisorServer: Server = httpServer(async (req, res) => {
    // An address that can't be read as one, from whoever sent it: refused before anything else is looked at.
    const asked = askedUrl(req);
    if (!asked) return void res.writeHead(400).end();
    const path = asked.pathname;
    // Asked before the control token is sent (token-fetch.ts): that this is the supervisor that holds it.
    if (path === "/control/proof") {
      const nonce = asked.searchParams.get("nonce") ?? "";
      if (!isProofNonce(nonce)) return void res.writeHead(400).end();
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ proof: await tokenProof(controlToken, nonce, "control") }));
    }
    const isControl = path.startsWith("/control/");
    if (!tokenOk(isControl ? req.headers["x-hewn-control"] : req.headers["x-hewn-token"], isControl ? controlToken : supervisorToken)) return void res.writeHead(401).end();
    const route = (isControl ? control : routes)[path];
    if (!route) return void res.writeHead(404).end();
    try {
      const out = await route(await readBody(req), req, res);
      if (out !== STREAMED) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out ?? { ok: true }));
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message, unavailable: (e as { unavailable?: boolean }).unavailable }));
    }
  }, { failed: (e) => log(`a request to the supervisor's own server failed: ${(e as Error)?.message ?? e}`) });
  await listening(supervisorServer, 0, "127.0.0.1");
  undo.push(() => new Promise((r) => supervisorServer.close(() => r(undefined))));
  const supervisorPort = (supervisorServer.address() as AddressInfo).port;

  // ---------- workerd: the platform's process and the tools' ----------
  const bin = workerd();
  if (!bin) throw new Error("the workerd runtime is missing: reinstall Hewn");
  const binDir = realpathSync(resolve(bin, "..", ".."));
  // The sockets between the two: in a directory only this user can enter. Loopback ports instead when they're asked
  // for (HEWN_CHANNEL=ports), or when the data dir is too deep for a socket's path (at most 103 bytes on macOS, 107 on
  // Linux). Each call still carries its token, but any program on this machine can reach a port
  // (docs/threat-model.md).
  const run = join(data, "run");
  mkdirSync(run, { recursive: true, mode: 0o700 });
  // Not through a link a sandboxed workerd could have left there (on macOS it may replace the folder itself).
  if (o.sandbox) noLinks([run], data, "its workerds");
  chmodSync(run, 0o700);
  const socketPath = (name: "tools" | "calls") => join(run, `${name}.sock`);
  const tooLong = Buffer.byteLength(socketPath("tools")) > (osPlatform() === "darwin" ? 103 : 107);
  const unix = !o.ports && !tooLong;
  const ports = unix ? undefined : { tools: await freePort(), calls: await freePort() };
  const channel: Channel = ports ? { tools: `127.0.0.1:${ports.tools}`, calls: `127.0.0.1:${ports.calls}` } : { tools: `unix:${socketPath("tools")}`, calls: `unix:${socketPath("calls")}` };
  /** Where the supervisor reaches the tools process (its health check). */
  const toolsAt = ports ? { host: "127.0.0.1", port: ports.tools } : { socketPath: socketPath("tools") };
  if (!unix) log(`${o.ports ? "HEWN_CHANNEL=ports" : "the data dir's path is too long for a socket"}: the platform and the tools talk over loopback ports`);
  const toolsToken = randomBytes(24).toString("hex");
  /** Each process's folder for its secret files now, and what its config embeds. */
  const secretDirs = { platform: "", tools: "" };
  const writeConfig = {
    platform: () => writeFileSync(join(data, "config.capnp"), config({ dir: data, keys: STORAGE_KEYS, port: o.port, publicPort, publicListen: o.publicListen, supervisorPort, data, assets: assetDirs(), channel, schedulesOff: o.schedulesOff, getStarted: o.getStarted, network: o.network, secrets: relative(data, secretDirs.platform), loopback6 })),
    tools: () => writeFileSync(join(data, "tools.capnp"), toolsConfig({ keys: STORAGE_KEYS, data, channel, network: o.network, secrets: relative(data, secretDirs.tools) })),
  };
  /** The folder for this start of `which`: its config is written again when that changed (a fallback, or back from one). */
  const placeSecrets = (which: "platform" | "tools") => {
    const dir = join(secretsHome(), which === "platform" ? "secrets" : "tools-secrets");
    if (dir !== secretDirs[which]) ((secretDirs[which] = dir), writeConfig[which]());
    return dir;
  };
  placeSecrets("platform");
  placeSecrets("tools");
  if (ownFolder) log(`workerd's secret files: ${ownFolder}${chosen ? " (HEWN_SECRETS_DIR)" : ""}`);
  // The tools' own storage (made before each start): the tools process can write nowhere else in the data dir.
  const toolsStorage = join(data, "do", STORAGE_KEYS.capability);
  const platformBase = [bin, "serve", "--experimental", join(data, "config.capnp")];
  const toolsBase = [bin, "serve", "--experimental", join(data, "tools.capnp"), ...(o.toolsInspector ? ["--inspector-addr", o.toolsInspector] : [])];
  const ownerStorage = join(data, "do", STORAGE_KEYS.owner);
  const platformRules = platformSandbox(data, [binDir, ...Object.values(assetDirs()).map((d) => realpathSync(d)), ...(secretsPlace ? [join(secretsPlace, "secrets")] : [])]);
  const platformCommand = o.sandbox ? sandboxed(platformBase, platformRules) : platformBase;
  const keyFile = handedIn && process.env.HEWN_SECRETS_KEY_FILE ? realpathSync(resolve(process.env.HEWN_SECRETS_KEY_FILE)) : undefined;
  const toolsRules = toolsSandbox(o.home.root, data, binDir, secretsPlace ? join(secretsPlace, "tools-secrets") : undefined, keyFile);
  const toolsCommand = o.sandbox ? sandboxed(toolsBase, toolsRules) : toolsBase;
  const url = `http://127.0.0.1:${o.port}`;
  /** The admin channel to the platform (as the owner). */
  const admin = async (path: string, body?: unknown, timeoutMs?: number) => {
    const res = await tokenFetch(`${url}/_admin/${path}`, "x-hewn-admin", adminToken, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
    const out = await res.json();
    if (!res.ok) throw Object.assign(new Error((out as any).message ?? (out as any).error), out);
    return out;
  };
  let stopping = false;
  /**
   * One workerd: started, restarted when it exits (backing off from a crash loop), its pid on disk. `label` starts
   * its lines in the log; `onExit`, when it exits by itself (not stopped on purpose); `onStarted`, after each start.
   */
  /** Each of workerd's sockets by its name in the configs, at its address: what workerd says it couldn't bind names only the socket. */
  const socketAt: Record<string, string> = {
    http: `127.0.0.1:${o.port}`,
    "http-v6": `[::1]:${o.port}`,
    public: `${o.publicListen === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1"}:${publicPort}`,
    "public-v6": `[::1]:${publicPort}`,
    ...(o.publicListen && o.publicListen !== "0.0.0.0" ? { "public-network": `${o.publicListen}:${publicPort}` } : {}),
    "tool-calls": channel.calls,
  };
  const workerdProcess = (o: { label: string; command: string[]; env: () => NodeJS.ProcessEnv; links?: () => void; beforeStart?: () => void; secretsDir?: () => string; pidFile: string; socket?: string; cwd: string; onExit?: () => void; onStarted?: () => void }) => {
    const p = {
      child: undefined as ChildProcess | undefined,
      restarts: 0,
      quickExits: 0,
      restartTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      /** Set while it's stopped on purpose (a restore): no restart on exit. */
      held: false,
      /** Set when it's killed to be restarted at once (it stopped responding), not after the usual pause. */
      restartNow: false,
      /** Why its last start failed before workerd ran (its secret files' folder refused), until one goes through. */
      startError: null as { message: string; at: string } | null,
      /** What workerd said when it couldn't listen (another program on one of its ports), on its last run. */
      portTaken: null as string | null,
      start() {
        const startedAt = Date.now();
        // No link where a sandboxed workerd may write, before the steps below follow one (and before bwrap binds one).
        o.links?.();
        // The sockets' directory and the tools' storage, again (a restore swaps do/ for the backup's).
        mkdirSync(run, { recursive: true, mode: 0o700 });
        mkdirSync(toolsStorage, { recursive: true });
        mkdirSync(ownerStorage, { recursive: true });
        // workerd doesn't remove its socket when it ends, and won't bind over one that's there.
        if (o.socket) rmSync(o.socket, { force: true });
        // Its secrets, written again before every start (a restart, a restore).
        o.beforeStart?.();
        const child = spawn(o.command[0], o.command.slice(1), {
          // workerd opens its working directory: one its sandbox allows (the data dir; the tools', their sockets' dir).
          cwd: o.cwd,
          env: { ...o.env(), PWD: o.cwd },
          stdio: ["ignore", "pipe", "pipe"],
          // A process group of its own, signalled as one: its sandbox's processes go with it (group.ts).
          detached: true,
        });
        p.child = child;
        p.portTaken = null;
        const forward = (b: Buffer) =>
          b
            .toString()
            .split("\n")
            .filter(Boolean)
            .forEach((l) => {
              log(`${o.label}${l.replace(/^\[\S+\] /, "")}`);
              if (/address already in use/i.test(l)) p.portTaken = `something else listens on ${socketAt[/Socket "([^"]+)"/.exec(l)?.[1] ?? ""] ?? "one of Hewn's ports"} (another program, or another account on this machine), so workerd can't start until it's gone`;
            });
        child.stdout!.on("data", forward);
        child.stderr!.on("data", forward);
        o.onStarted?.();
        child.on("exit", (code, signal) => {
          // Whatever it started and left (the inner bwrap and its workerd, when the outer one went first) goes too.
          if (child.pid) signalGroup(child.pid, "SIGKILL", true);
          // Its secret files too (a crash before it answered; the next start writes them again).
          if (o.secretsDir) rmSync(o.secretsDir(), { recursive: true, force: true });
          if (stopping || p.held) return;
          // A crash loop (e.g. a bad config) backs off instead of spinning.
          p.quickExits = Date.now() - startedAt < 3000 ? p.quickExits + 1 : 0;
          const delay = p.restartNow ? 0 : p.quickExits > 3 ? Math.min(30_000, 1000 * 2 ** (p.quickExits - 3)) : 200;
          p.restartNow = false;
          log(`${o.label}workerd exited (${signal ?? code}); restarting${delay > 200 ? ` in ${Math.round(delay / 1000)}s` : ""}`);
          p.restarts++;
          p.restartTimer = setTimeout(() => p.again(), delay);
          o.onExit?.();
        });
        // Its pid, for a supervisor after this one that finds it left behind; a disk that can't take it stops nothing.
        try {
          if (child.pid) writeFileSync(o.pidFile, String(child.pid));
        } catch (e) {
          log(`${o.label}couldn't note workerd's pid: ${(e as Error).message}`);
        }
        p.startError = null;
      },
      /** Stop it, held (no restart on exit, for a restore) or restarted at once. */
      stop(signal: NodeJS.Signals = "SIGTERM", then: "hold" | "restart now" = "hold") {
        return new Promise<void>((done) => {
          const c = p.child;
          // Held even when nothing runs (a start being tried again, `again`): no start comes between this and resume().
          if (then === "hold") (clearTimeout(p.restartTimer), (p.held = true));
          if (!c || c.exitCode !== null || c.signalCode !== null) return done();
          if (then !== "hold") p.restartNow = true;
          c.once("exit", () => done());
          signalChild(c, signal);
        });
      },
      resume() {
        p.held = false;
        p.again();
      },
      /**
       * A start from a restart or a restore: one that fails before workerd runs (its secret files' folder refused) is
       * logged and tried again, backing off, never thrown where nothing would catch it.
       */
      again() {
        if (stopping || p.held) return;
        try {
          p.start();
        } catch (e) {
          p.quickExits++;
          const delay = Math.min(30_000, 1000 * 2 ** Math.max(0, p.quickExits - 3));
          // Kept for `hewn status` and `hewn doctor`, until a start goes through.
          p.startError = { message: (e as Error).message, at: new Date().toISOString() };
          log(`${o.label}workerd couldn't start (${(e as Error).message}); trying again in ${Math.round(delay / 1000)}s`);
          p.restartTimer = setTimeout(() => p.again(), delay);
        }
      },
    };
    return p;
  };
  // A workerd left behind by a supervisor that died (macOS has no die-with-parent) would hold the port.
  const pidFiles = { platform: join(data, "workerd.pid"), tools: join(data, "workerd-tools.pid") };
  // Each found by its own config, this home's: never another Hewn's on the machine.
  for (const [pidFile, config] of [[pidFiles.platform, platformBase.at(-1)!], [pidFiles.tools, toolsBase.at(-1)!]]) {
    if (!existsSync(pidFile)) continue;
    const old = Number(readFileSync(pidFile, "utf8"));
    if (stopLeftover(old, config)) log(`stopped a workerd left over from a previous run (pid ${old})`);
  }
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** Platform starts so far (`healthy` tells an answer to this start from the one before). */
  let platformStarts = 0;
  // Any left by a supervisor that was killed (or, in the data dir, by a Hewn that kept them there): written again before each start.
  for (const d of new Set([join(data, "secrets"), join(data, "tools-secrets"), ...Object.values(secretDirs)])) rmSync(d, { recursive: true, force: true });
  const platform = workerdProcess({
    label: "",
    command: platformCommand,
    // What workerd needs from the system and Hewn's settings; never a secret (`writeSecrets`), nor the rest of this
    // process's environment: another program can read a process's environment.
    env: () => ({ ...systemEnv(), HEWN_TIMEZONE: timezone, HEWN_LOCALE: localeOfPosix(process.env.LC_ALL || process.env.LANG) ?? "", HEWN_PROXY_CLIENT_IP: proxyClientIp ? "1" : "", HEWN_REMOTE_JOBS: o.remote ? "1" : "", HEWN_HOSTED: o.hosted ? "1" : "", HEWN_HOST_SIGNIN_URL: o.hosted?.signInUrl ?? "" }),
    secretsDir: () => secretDirs.platform,
    links: () => o.sandbox && noLinks(platformRules.writable, data, "its own workerd"),
    beforeStart: () => {
      platformStarts++;
      writeSecrets(placeSecrets("platform"), { "admin-token": adminToken, "supervisor-token": supervisorToken, "secrets-key": secretsKey.key, "tools-token": toolsToken, "proxy-secret": proxySecret });
    },
    pidFile: pidFiles.platform,
    socket: unix ? socketPath("calls") : undefined,
    cwd: data,
    // The calls running in the tools process went with the platform that made them (their callbacks, their deadlines): the tools restart too.
    onExit: () => void tools.stop("SIGTERM", "restart now"),
  });
  // The tools' environment: their token, and what workerd needs from the system (PATH, HOME, TMPDIR, the locale, the
  // time zone); none of the supervisor's own variables (its secrets among them).
  const toolsEnv = (): NodeJS.ProcessEnv => ({ ...systemEnv(), TZ: process.env.TZ ?? timezone });
  /**
   * Tools processes started, and the latest that has answered (or been given up on): until the one running now has,
   * the watchdog doesn't count it as stalled. Its first answer to any health check ends that, not only the start's own
   * wait: a tool that loops right after a start must still be cut off at the stall rule's time.
   */
  let toolsStarts = 0;
  let toolsAnswered = 0;
  const toolsStarting = () => toolsAnswered !== toolsStarts;
  const tools = workerdProcess({
    label: "tools: ",
    command: toolsCommand,
    env: toolsEnv,
    secretsDir: () => secretDirs.tools,
    links: () => o.sandbox && noLinks([...toolsRules.readable, ...(toolsRules.listable ?? []), ...toolsRules.writable], data),
    beforeStart: () => writeSecrets(placeSecrets("tools"), { "tools-token": toolsToken }),
    pidFile: pidFiles.tools,
    socket: unix ? socketPath("tools") : undefined,
    cwd: run,
    // The platform holds its calls while the tools are away, and sends them once a new process answers: never to a
    // socket nothing listens on yet.
    onExit: () => void admin("tools-gone", {}, 2000).catch(() => {}),
    onStarted: () => {
      const start = ++toolsStarts;
      void waitFor(toolsHealthy, "the tools' workerd")
        .catch((e) => {
          // Never answered: the stall rule counts it from here.
          if (toolsStarts === start) toolsAnswered = start;
          throw e;
        })
        .then(() => admin("tools-back", {}, 2000))
        .catch(() => {});
    },
  });
  const healthy = async (timeoutMs: number) => {
    // An answer to a check sent before the latest start (the old process's) doesn't count for the new one's files.
    const start = platformStarts;
    try {
      const ok = (await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) })).ok;
      // It has read its secrets by the time it answers: gone, so the key is never kept there.
      if (ok && platformStarts === start) rmSync(secretDirs.platform, { recursive: true, force: true });
      return ok;
    } catch {
      return false;
    }
  };
  /** The tools process's /health, on its socket. */
  const toolsHealthy = (timeoutMs: number) => {
    // An answer to a check sent before the latest start (the old process's) doesn't count for the new one.
    const start = toolsStarts;
    return askHealth(toolsAt, timeoutMs, (status) => {
      if (status === 200 && toolsStarts === start) {
        toolsAnswered = start;
        rmSync(secretDirs.tools, { recursive: true, force: true });
      }
    });
  };
  const waitFor = async (check: (ms: number) => Promise<boolean>, what: string) => {
    for (let i = 0; !(await check(500)); i++) {
      if (i > 150) throw new Error(`${what} did not start`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  /** The tools first, answering, then the platform (it calls them as it starts: interrupted builds, schedules). */
  const startBoth = async (start: (p: typeof tools) => void) => {
    start(tools);
    await waitFor(toolsHealthy, "the tools' workerd");
    start(platform);
    await waitFor(healthy, "workerd");
  };
  const waitHealthy = async () => {
    await waitFor(toolsHealthy, "the tools' workerd");
    await waitFor(healthy, "workerd");
  };
  /** Stop both without the restart-on-exit (for a restore): the platform first, so nothing calls the tools meanwhile. */
  const stopWorkerd = async () => {
    await platform.stop();
    await tools.stop();
  };
  // This process exiting (a crash, a forced exit) takes workerd with it; after a kill -9, the pid files above.
  /** workerd's secret files go when it does. */
  const removeSecrets = () => {
    for (const d of Object.values(secretDirs)) rmSync(d, { recursive: true, force: true });
    // Hewn's own folder outside the data dir goes too (made again at the next start), and the note of it.
    if (ownFolder) rmSync(ownFolder, { recursive: true, force: true });
    rmSync(folderNote, { force: true });
  };
  const killOnExit = () => {
    signalChild(platform.child, "SIGKILL");
    signalChild(tools.child, "SIGKILL");
  };
  /** Stop both for good (and a restart they had coming) and close the supervisor's channel. */
  const shutdown = async () => {
    stopping = true;
    process.off("exit", removeSecrets);
    clearTimeout(platform.restartTimer);
    clearTimeout(tools.restartTimer);
    process.off("exit", killOnExit);
    tunnel.halt();
    // The platform first, so nothing calls the tools meanwhile; the tools when it has gone (or after a moment).
    const toolsChild = tools.child;
    const platformChild = platform.child;
    /** SIGTERM, then up to 2 s for it to go. */
    const end = async (c: typeof toolsChild) => {
      if (!c || c.exitCode !== null || c.signalCode !== null) return;
      const gone = new Promise((r) => c.once("exit", r));
      signalChild(c, "SIGTERM");
      await Promise.race([gone, new Promise((r) => setTimeout(r, 2000))]);
    };
    await end(platformChild);
    await end(toolsChild);
    // Nothing of either outlives this: a tools workerd stuck in a loop ignores SIGTERM, and a sandbox's inner processes
    // may still be going. Their groups only: a leader's pid may be another process's by now.
    for (const c of [platformChild, toolsChild]) if (c?.pid) signalGroup(c.pid, "SIGKILL", true);
    removeSecrets();
    await new Promise((r) => supervisorServer.close(r));
  };
  process.on("exit", killOnExit);
  process.on("exit", removeSecrets);
  try {
    // Its ports on [::1] free, now that a workerd of this home's left from an earlier run is gone.
    if (loopback6) await claimLoopback6([o.port, ...(publicOnLoopback ? [publicPort] : [])]);
    await startBoth((p) => p.start());
  } catch (e) {
    // Leave nothing running: workerd restarting forever would keep this process (hewn serve, a test) alive.
    await shutdown();
    throw e;
  }
  /** Set while the tools are being restarted for not responding (one restart at a time). */
  let toolsRestarting = false;
  /**
   * The tools stopped responding (code that never yields): the platform is told first, while what was running there
   * is still running (it says which tools did, and fails the builds whose code did), then the tools are restarted.
   */
  const toolsStalled = async (why: string) => {
    if (toolsRestarting) return;
    toolsRestarting = true;
    try {
      log(`Hewn's apps stopped responding (${why}; an app may be stuck in a loop); restarting them`);
      await admin("tools-stalled", { at: new Date().toISOString(), why }, 3000).catch((e) => log(`couldn't tell Hewn what was running: ${(e as Error).message}`));
      await tools.stop("SIGKILL", "restart now");
    } finally {
      toolsRestarting = false;
    }
  };
  if (!o.network) tunnel.resume();

  // Nightly backup: one per day, checked hourly (and a minute after start, for machines that sleep at night).
  const nightly = () => {
    void admin("call", { method: "cleanup", args: [] }).catch((e) => log(`cleanup failed: ${(e as Error).message}`));
    try {
      if (backedUpToday(backupDir())) return;
      const b = backupNow(o.home, backupDir());
      log(`backup: ${b.file} (${Math.round(b.bytes / 1024)} KB)`);
    } catch (e) {
      log(`backup failed: ${(e as Error).message}`);
    }
  };
  const backupTimers = [setTimeout(nightly, 60_000), setInterval(nightly, 3600_000)];
  for (const t of backupTimers) t.unref();

  // The usage counts, once a day after the owner's yes (the platform says whether there is one). Never from a hosted
  // Hewn, which isn't asked, nor from a copy whose network is off or GET-only (HEWN_NETWORK): neither reads how it runs.
  const report = o.usageReport === false || o.hosted || o.network ? undefined : (o.usageReport ?? {});
  const how = report ? (report.runs ? { runs: report.runs } : runsFromEnv()) : undefined;
  if (how && "why" in how) log(`usage counts: never sent from this Hewn, since ${how.why}`);
  const usage =
    report && how && "runs" in how
      ? startUsageReport({
          file: join(o.home.root, "usage-report.json"),
          counts: () => admin("usage", {}, 10_000),
          version: VERSION,
          runs: how.runs,
          url: report.url ?? REPORT_URL,
          log,
          ...(report.firstAfterMs !== undefined ? { firstAfterMs: report.firstAfterMs } : {}),
          ...(report.everyMs !== undefined ? { everyMs: report.everyMs } : {}),
        })
      : undefined;

  // ---------- watchdog ----------
  // Each process answers /health; one that stops answering for `stallMs` (the stall rule's 10 s) is restarted. The tools stop
  // answering when a tool's code never yields (the platform is told what was running, then they're restarted);
  // the platform is restarted alone, and backs off: on a machine short of CPU a restart only costs more of it, so each
  // one doubles the wait before the next (up to 2 minutes) until workerd has answered for a minute (watch.ts). The
  // tools don't back off: a tool stuck in a loop is cut off at the stall rule's time, every time.
  const timers: ReturnType<typeof setInterval>[] = [];
  if (o.watchdog !== false) {
    const { intervalMs, stallMs } = o.watchdog ?? WATCHDOG;
    // A tools process that's starting (after a stall, or with the platform) isn't stalled: on a machine short of CPU
    // its start can take longer than the stall rule, and restarting it then would only start it again.
    timers.push(watchHealth({ intervalMs, stallMs, check: toolsHealthy, ready: () => !toolsStarting(), onStall: (seconds) => toolsStalled(`no answer for ${seconds} s`) }));
    timers.push(watchHealth({ intervalMs, stallMs, backoff: true, check: healthy, onStall: (seconds, next, again) => {
      log(`workerd unresponsive for ${seconds}s; restarting it${again ? ` (restarted again before it answered for a minute: the next restart waits for ${Math.round(next / 1000)}s without an answer)` : ""}`);
      signalChild(platform.child, "SIGKILL");
    } }));
  }

  // The resume check: time passed by the wall clock while this process didn't run (the machine was suspended, or asleep). Due schedules run
  // by the wall clock and the alarm is re-armed (whether workerd's own alarm fires after such a jump isn't assumed),
  // the backup check runs, and all of it once more a little later: after a wake the clock may lag until NTP catches up.
  // And when the next schedule's time comes by the wall clock, what's due runs too: workerd's alarm waits on a clock
  // that stops while the machine sleeps, and re-arming it for the same time changes nothing, so after a wake it can
  // fire hours late.
  let resumeTimer: ReturnType<typeof setInterval> | undefined;
  /** When the last resume was noticed: the idle report's grace starts again from it. */
  let resumedAt: number | null = null;
  const recheckTimers = new Set<ReturnType<typeof setTimeout>>();
  if (o.resume !== false) {
    const { intervalMs = 5000, jumpMs = 30_000, recheckMs = 15_000, wall = Date.now, mono = () => performance.now(), busy = () => nodePerformance.eventLoopUtilization().active } = o.resume ?? {};
    /** When the next schedule is due (ms), as the platform last said: at start, and in every catch-up's reply. */
    let nextAlarmAt: number | null = null;
    /** Whether a catch-up has replied (the start's read then says nothing newer). */
    let replied = false;
    /** Catch-ups in flight: the schedule's-time check starts none meanwhile. */
    let catchingUp = 0;
    /** The schedule time a catch-up last ran for (once per time: a reply that says it again starts none), and one that failed (said once). */
    let caughtUpFor: number | null = null;
    let failedFor: number | null = null;
    /** Run what's due by the wall clock and re-arm the alarm. The reply says the next schedule's time. */
    const catchUp = async () => {
      catchingUp++;
      try {
        const r = await admin("resumed", {});
        nextAlarmAt = r.nextAlarmAt ?? null;
        replied = true;
        return r as { nextAlarmAt: number | null; ran?: Ran[] };
      } finally {
        catchingUp--;
      }
    };
    /** After a resume: catch up, and the backup check. */
    const caughtUp = async () => {
      try {
        const r = await catchUp();
        log(`caught up after a resume${r.ran?.length ? `: ${ranWords(r.ran)}` : ""}${r.nextAlarmAt ? `; next alarm ${new Date(r.nextAlarmAt).toISOString()}` : ""}`);
      } catch (e) {
        log(`catching up after a resume failed: ${(e as Error).message}`);
      }
      nightly();
    };
    /** The next schedule's time came by the wall clock: catch up, once for that time (tried again if it fails). */
    const scheduleTime = (at: number) => {
      caughtUpFor = at;
      void catchUp().then((r) => {
        // The alarm was late (it waits on a clock that stops while the machine sleeps): what this look ran instead.
        if (r.ran?.length) log(`the schedule due ${new Date(at).toISOString()} ran by the wall clock (its alarm was late): ${ranWords(r.ran)}`);
      }, (e) => {
        caughtUpFor = null;
        if (failedFor !== at) log(`running the schedule due ${new Date(at).toISOString()} failed: ${(e as Error).message}; trying again`);
        failedFor = at;
      });
    };
    // Its first value. If workerd doesn't answer this yet, it stays unset until the first catch-up: only a sleep makes
    // the alarm late, and a resume's catch-up says the time.
    void admin("call", { method: "nextScheduleAt" }).then(
      (r) => {
        if (!replied) nextAlarmAt = r.result ?? null;
      },
      (e) => log(`couldn't read the next schedule's time at start: ${(e as Error).message}`),
    );
    let last = { wall: wall(), mono: mono(), busy: busy() };
    resumeTimer = setInterval(() => {
      const now = { wall: wall(), mono: mono(), busy: busy() };
      // A sleep shows as the ticks' gap by the wall clock: the process didn't run meanwhile. The monotonic clock
      // can't tell it: on macOS it may run on through a sleep (and a DarkWake runs the process for moments). A gap
      // the event loop was busy for (a big backup made in this process, a debugger's pause) isn't one.
      const gap = now.wall - last.wall - (now.busy - last.busy);
      const monoGap = now.mono - last.mono;
      last = now;
      // What the owner's sleep test reads in hewn.log: each long gap, by both clocks (one over jumpMs says so below).
      const secs = (ms: number) => Math.round(ms / 1000);
      if (gap > Math.max(TICK_GAP_LOGGED_MS, 3 * intervalMs) && gap <= jumpMs) log(`tick gap: ${secs(gap)}s by the wall clock, ${secs(monoGap)}s by the monotonic one`);
      if (gap <= jumpMs) {
        // The next schedule's time came by the wall clock (and a little more: the alarm, when it fires, comes first).
        if (!catchingUp && nextAlarmAt !== null && nextAlarmAt !== caughtUpFor && now.wall >= nextAlarmAt + ALARM_GRACE_MS) scheduleTime(nextAlarmAt);
        return;
      }
      log(`${secs(gap)}s passed between two looks (${secs(monoGap)}s by the monotonic clock; the machine slept, or Hewn was suspended): resumed; catching up`);
      resumedAt = Date.now();
      void caughtUp();
      const t = setTimeout(() => (recheckTimers.delete(t), void caughtUp()), recheckMs);
      t.unref();
      recheckTimers.add(t);
    }, intervalMs);
    resumeTimer.unref();
  }

  const status = async (afterSeconds?: number) => {
    // Bounded: a platform that doesn't answer may stay up a while (the watchdog backs off), and a host asks every minute.
    const { result } = (await admin("call", { method: "idleActivity" }, 5000)) as { result: ActivityView };
    const backups = listBackups(backupDir());
    const lastAt = backups.length ? Math.max(...backups.map((b) => Date.parse(b.at))) : null;
    return idleStatus(result, { lastAt, backedUpToday: backedUpToday(backupDir()) }, { afterSeconds, resumedAt });
  };


  // ---------- the disk ----------
  // A tool's data can't grow while the disk with Hewn's data is nearly full. workerd is told while it is
  // (on every check: a restarted workerd starts out not knowing), and once when it no longer is.
  const { intervalMs: diskMs = 5000, space = () => { const f = statfsSync(data); return { free: f.bavail * f.bsize, total: f.blocks * f.bsize }; } } = o.disk ?? {};
  let diskLow = false;
  let diskChecking = false;
  const checkDisk = async () => {
    if (diskChecking) return;
    diskChecking = true;
    try {
      const { free, total } = space();
      const floor = diskFloor(total);
      const low = free < floor;
      if (low || diskLow) await admin("disk", { low, free, floor });
      if (low !== diskLow) log(low ? `the disk with Hewn's data has ${sized(free)} free, under ${sized(floor)}: tools can't add data until there's more room` : `the disk with Hewn's data has ${sized(free)} free again: tools can add data`);
      diskLow = low;
    } catch {
      // workerd restarting, or the disk unreadable for a moment: the next check
    } finally {
      diskChecking = false;
    }
  };
  void checkDisk();
  const diskTimer = setInterval(checkDisk, diskMs);
  diskTimer.unref();

  // ---------- the idle GC ----------
  // workerd never runs V8's idle-time GC, so the platform's heap stays as big as its last burst of requests made it.
  // Asked on a tick; the platform decides when (idle-gc.ts), and the tick itself counts as nothing.
  let gcTimer: ReturnType<typeof setInterval> | undefined;
  if (o.idleGc !== false) {
    const { intervalMs = 5000, ...times } = o.idleGc ?? {};
    let asking = false;
    gcTimer = setInterval(async () => {
      if (asking) return;
      asking = true;
      try {
        await admin("idle-gc", times, 5000);
      } catch {
        // workerd restarting: the next tick
      } finally {
        asking = false;
      }
    }, intervalMs);
    gcTimer.unref();
  }

  return {
    url,
    adminToken,
    control: { url: `http://127.0.0.1:${supervisorPort}`, token: controlToken },
    publicUrl: `http://127.0.0.1:${publicPort}`,
    ...(o.publicListen ? { publicNetwork: `http://${o.publicListen}:${publicPort}` } : {}),
    tunnel,
    admin,
    restarts: () => platform.restarts,
    toolsRestarts: () => tools.restarts,
    channel: unix ? "sockets" : "ports",
    status,
    async restart() {
      const before = { platform: platform.restarts, tools: tools.restarts };
      signalChild(platform.child, "SIGTERM");
      signalChild(tools.child, "SIGTERM");
      while (platform.restarts === before.platform || tools.restarts === before.tools) await new Promise((r) => setTimeout(r, 50));
      await waitHealthy().catch(() => {
        throw new Error("workerd did not come back");
      });
    },
    async stop() {
      for (const t of timers) clearInterval(t);
      clearInterval(diskTimer);
      clearInterval(gcTimer);
      if (resumeTimer) clearInterval(resumeTimer);
      for (const t of recheckTimers) clearTimeout(t);
      for (const t of updateTimers) clearTimeout(t);
      fetcher?.stop();
      for (const t of backupTimers) clearTimeout(t as ReturnType<typeof setTimeout>);
      usage?.stop();
      await shutdown();
    },
  };
}

const STREAMED = Symbol("streamed");

export const supervisorFile = (home: Home) => join(home.root, "supervisor.json");
export const hasWorkerd = () => { const b = workerd(); return !!b && existsSync(b); };

/** A free loopback port (for the processes' channel when it's on ports). */
const freePort = () =>
  new Promise<number>((done, fail) => {
    const srv = tcpServer();
    srv.on("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => done(port));
    });
  });
