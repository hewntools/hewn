// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { FORWARDER, startEgress } from "./egress.ts";
import { opencodeUserDirs } from "./opencode-dirs.ts";

/**
 * Seatbelt profile for headless builders. Reads are deny-based (builders legitimately need their
 * own CLI install, auth files and model API): no reads of the platform home except the build
 * workspace, no reads of the user's repos and credential stores. Writes are allow-based: only the
 * workspace, temp and the builder's own state dirs, anywhere on the disk (a builder that could
 * write to /opt/homebrew/bin or /Applications could plant a program the user runs unsandboxed).
 */
export interface BuilderSandboxOptions {
  workspace: string;
  platformRoot: string;
  /** The builder's own state/auth locations under $HOME (writable). */
  ownState: string[];
  /**
   * Folders the run shares with your own copy of the builder (Claude Code's caches): writable, made beforehand when
   * missing, and not held to a run's own folders' rules (they're yours to move or link).
   */
  shared?: string[];
  /**
   * What the run may start and read besides the system's own (macOS, which allows nothing else): its CLI's install,
   * Node, and for a builder with a shell the folders on its PATH (`builderTools`). Folders or files.
   */
  tools?: string[];
  /**
   * Linux: the proxy's socket (`startEgress`) its way to the internet goes through; its own network has nothing else.
   * Without one, a run has no network at all.
   */
  egress?: string;
  /** Its CLI's own install, opened again even inside a closed folder (Codex's is in ~/.codex): itself only. */
  install?: string;
  /** For builders with a shell: block the `security` CLI and Keychain files (their auth must not need them). */
  denyKeychain: boolean;
  /** Ports on this machine the builder may reach (macOS; a local model server's). Everything else local stays closed. */
  allowLoopback?: number[];
  home?: string;
  /** The environment whose XDG variables may move your OpenCode directories (default: this process's). */
  env?: NodeJS.ProcessEnv;
}

const q = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/**
 * Your OpenCode's directories where the XDG variables put them: closed to builders like their default
 * places (those are in PRIVATE_HOME_DIRS; with the variables unset this repeats them, harmlessly).
 */
const xdgOpencodeDirs = (o: Pick<BuilderSandboxOptions, "home" | "env">) => Object.values(opencodeUserDirs(o.home ?? homedir(), o.env));
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * Locations under $HOME that hold the user's work and credentials. The builders' own logins are
 * here too (.claude, .codex, .config/opencode and .local/share/opencode): each builder re-opens only
 * its own (`ownState`).
 */
export const PRIVATE_HOME_DIRS = [
  "github", "Documents", "Desktop", "Downloads",
  ".ssh", ".aws", ".azure", ".gnupg", ".config", ".docker", ".kube", ".gem", ".cargo", ".password-store", ".local/share/keyrings", ".mozilla",
  ".claude", ".codex", ".local/share/opencode", ".local/state/opencode", ".agents",
  "Library/Keychains", "Library/Application Support", "Library/Cookies", "Library/Mail", "Library/Messages", "Library/Safari",
];
/** Files directly under $HOME with credentials or history. */
export const PRIVATE_HOME_FILES = [".npmrc", ".netrc", ".pypirc", ".git-credentials", ".zsh_history", ".bash_history", ".claude.json", ".claude.json.backup"];

/**
 * A folder a run may write, as the sandbox names it: its parent's real path (a run can't replace that) and its own
 * name, never the folder's own real path.
 */
const ownPath = (p: string) => join(real(dirname(p)), basename(p));

/**
 * The system services a run may not ask (macOS): ones that start apps outside its sandbox (LaunchServices, its
 * quarantine resolver, RunningBoard) or register one as a link's or file's handler, attach or mount disk images, read
 * or write the clipboard, run your Shortcuts, add login or background items, or post notifications or Dock changes.
 */
const CLOSED_SERVICES = [
  "com.apple.coreservices.launchservicesd",
  "com.apple.lsd.modifydb",
  "com.apple.coreservices.quarantine-resolver",
  "com.apple.runningboard",
  "com.apple.DiskArbitration.diskarbitrationd",
  "com.apple.diskimagesiod.xpc",
  "com.apple.diskimagesiod.ram.xpc",
  "com.apple.diskimagesiod.spb.xpc",
  "com.apple.pasteboard.1",
  "com.apple.siri.VoiceShortcuts.xpc",
  "com.apple.siriactionsd.xpc",
  "com.apple.aps.siriactionsd",
  "com.apple.coreservices.sharedfilelistd.xpc",
  "com.apple.coreservices.uasharedpasteboardmanager.xpc",
  "com.apple.coreservices.uasharedpasteboardaux.xpc",
  "com.apple.coreservices.uasharedpasteboardcontroll.xpc",
  "com.apple.coreservices.uasharedpasteboardprogressui.xpc",
  "com.apple.backgroundtaskmanagement",
  "com.apple.backgroundtaskmanagement.registrar",
  "com.apple.backgroundtaskmanagement.sfl",
  "com.apple.backgroundtaskmanagementagent",
  "com.apple.xpc.smd",
  "com.apple.dock.server",
  "com.apple.usernoted.client",
  "com.apple.usernoted.multi_client",
  "com.apple.usernoted.daemon_client",
];

/** What any run may read of the system (a trailing / is a folder and what's in it). */
const SYSTEM_READS = [
  "/System/", "/usr/", "/bin/", "/sbin/", "/private/etc/", "/private/var/db/", "/dev/", "/private/var/run/resolv.conf",
  "/Library/Developer/CommandLineTools/", "/Library/Keychains/", "/Library/Preferences/Logging/",
  "/Library/Preferences/com.apple.networkd.plist", "/Library/Preferences/com.apple.security.plist",
  "/opt/homebrew/", "/usr/local/",
];
/** What any run may start of the system's: its shells and command-line tools (a builder's own come from `tools`). */
const SYSTEM_EXECS = ["/bin", "/usr/bin", "/usr/sbin", "/sbin", "/usr/libexec", "/Library/Developer/CommandLineTools", "/opt/homebrew", "/usr/local"];
/**
 * The system services a run may ask (macOS), from traced real runs: the log, preferences (read: writing is closed),
 * user and group lookup, notifications, TLS trust and the Security framework's own (certificates), file events, the
 * network's configuration (DNS, proxies). Everything else is closed, `CLOSED_SERVICES` above all.
 */
const OPEN_SERVICES = [
  "com.apple.logd", "com.apple.diagnosticd", "com.apple.system.logger",
  "com.apple.cfprefsd.daemon", "com.apple.cfprefsd.agent",
  "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.system.DirectoryService.libinfo_v1",
  "com.apple.system.notification_center",
  "com.apple.trustd", "com.apple.trustd.agent", "com.apple.SecurityServer", "com.apple.securityd.xpc", "com.apple.CoreAuthentication.agent", "com.apple.ctkd.token-client",
  "com.apple.FSEvents",
  "com.apple.SystemConfiguration.configd", "com.apple.SystemConfiguration.DNSConfiguration", "com.apple.dnssd.service",
  "com.apple.CoreServices.coreservicesd",
];

/** A path and every folder above it, up to (not including) the root. */
const withParents = (p: string): string[] => (dirname(p) === p ? [] : [p, ...withParents(dirname(p))]);

/** A run's folder (its workspace, its own state) that is now a link: never followed, nor opened to a run. */
export const folderReplaced = (p: string) => Object.assign(new Error(`${p} was replaced by a link: Hewn won't follow it`), { folderReplaced: true, unavailable: true });
/** Throws `folderReplaced` when `p` is a link (missing is fine: nothing to follow). */
export function realFolder(p: string) {
  if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw folderReplaced(p);
}

/** $TMPDIR, the temp folder (on macOS its T/ only: not the caches beside it, nor LaunchServices' database). */
const userTempRoot = (): string => real(tmpdir());

export function builderProfile(o: BuilderSandboxOptions): string {
  const home = real(o.home ?? homedir());
  const sub = (ps: string[]) => ps.map((p) => `(subpath ${q(real(p))})`).join(" ");
  // What the run may write: named by their parents' real paths (`ownPath`).
  const own = (ps: string[]) => ps.map((p) => `(subpath ${q(ownPath(p))})`).join(" ");
  // Claude loads its own login from the Keychain; builders without a shell keep the Keychain dir readable.
  const privateDirs = [...[...PRIVATE_HOME_DIRS.filter((d) => o.denyKeychain || d !== "Library/Keychains"), ...PRIVATE_HOME_FILES].map((d) => join(home, d)), ...xdgOpencodeDirs(o)];
  return [
    "(version 1)",
    // Nothing but what's allowed below: Apple's base for a command-line process (bsd.sb: the loader, libSystem, the
    // log), then what a builder was seen to need (traced real runs of Claude Code, Codex and OpenCode).
    "(deny default)",
    '(import "bsd.sb")',
    `(allow file-read* (literal "/") ${SYSTEM_READS.map((p) => (p.endsWith("/") ? `(subpath ${q(p.slice(0, -1))})` : `(literal ${q(p)})`)).join(" ")} (literal ${q(join(home, ".CFUserTextEncoding"))}) (subpath ${q(userTempRoot())}) (subpath "/private/tmp"))`,
    ...(o.tools?.length ? [`(allow file-read* process-exec ${o.tools.map((p) => `(subpath ${q(real(p))})`).join(" ")})`] : []),
    `(allow process-exec ${SYSTEM_EXECS.map((p) => `(subpath ${q(p)})`).join(" ")})`,
    "(allow process-fork)",
    `(allow mach-lookup ${OPEN_SERVICES.map((n) => `(global-name "${n}")`).join(" ")})`,
    '(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs.") (ipc-posix-name "apple.shm.notification_center") (ipc-posix-name "com.apple.AppleDatabaseChanged"))',
    '(allow ipc-posix-shm-write-create ipc-posix-shm-write-data (ipc-posix-name "com.apple.AppleDatabaseChanged"))',
    "(allow sysctl-read)",
    // The global preferences (locale and the like): read only, nothing of another app's.
    '(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication"))',
    "(allow file-ioctl)",
    "(allow system-socket)",
    "(allow pseudo-tty)",
    "(allow network-outbound)",
    `(deny file-read* ${sub([o.platformRoot, ...privateDirs])})`,
    // A builder's own install may sit in one of the folders just closed (Codex's in ~/.codex): open again, itself only.
    ...(o.install ? [`(allow file-read* process-exec (subpath ${q(real(o.install))}))`] : []),
    // Not Hewn's own ports (or anything else on this machine): builders only need their model API.
    '(deny network-outbound (remote ip "localhost:*"))',
    "(allow file-read-metadata)",
    `(allow file-read* ${own([o.workspace, ...o.ownState])} ${sub(o.shared ?? [])})`,
    '(deny file-write* (subpath "/"))',
    // Temp: $TMPDIR (on macOS the per-user T/ only) and /tmp; a run gets a temp folder of its own too (`runTemp`).
    `(allow file-write* ${sub([userTempRoot(), "/private/tmp", ...(o.shared ?? [])])} ${own(o.ownState)} (literal "/dev/null") (regex #"^/dev/tty"))`,
    // Later rules win: re-deny the platform home (it may sit under tmp), then open the workspace.
    `(deny file-write* ${sub([o.platformRoot])})`,
    `(allow file-write* ${own([o.workspace, ...o.ownState])})`,
    // Inside them, anything; the folders themselves and every folder above them, nothing: not moved, removed or
    // replaced by a link (one above may be writable: the temp folder's).
    `(deny file-write* ${[...new Set([o.workspace, ...o.ownState].flatMap((p) => withParents(ownPath(p))))].map((p) => `(literal ${q(p)})`).join(" ")})`,
    // The Security framework's services stay open (`OPEN_SERVICES`): TLS root certificates load through them (Codex
    // fails with "UnknownIssuer" otherwise). Your Keychain files are unreadable (PRIVATE_HOME_DIRS) and the `security`
    // CLI is blocked; asking the Security framework itself for a Keychain item remains (an accepted gap).
    o.denyKeychain ? '(deny process-exec (literal "/usr/bin/security"))' : "",
    // Nothing reaches outside the sandbox through the system's own services: no app started for it (LaunchServices,
    // Apple Events), no disk image or volume mounted, wherever it would go.
    `(deny mach-lookup ${CLOSED_SERVICES.map((n) => `(global-name "${n}")`).join(" ")})`,
    "(deny appleevent-send)",
    // Signals only to its own processes; no preference written for another app (cfprefsd writes them outside).
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny user-preference-write)",
    // No IPv6 (an IPv4-mapped loopback address would get round the localhost rule), and no local sockets but its own
    // folders' (named as given too: a socket's path isn't resolved), the name resolver's and the system log's (not
    // Hewn's, Docker's, an ssh-agent's or your agents' sessions).
    '(deny network-outbound (remote tcp6 "*:*"))',
    '(deny network-outbound (remote udp6 "*:*"))',
    "(deny network-outbound (remote unix-socket))",
    `(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")) (remote unix-socket (path-literal "/private/var/run/syslog")) ${[...new Set([o.workspace, ...o.ownState].flatMap((p) => [p, ownPath(p)]))].map((p) => `(remote unix-socket (subpath ${q(p)}))`).join(" ")})`,
    "(deny file-mount file-unmount file-mount-update)",
    '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/hdiutil") (literal "/usr/sbin/diskutil") (regex #"^/sbin/mount"))',
    // Except a local model server's port (the owner's OpenCode provider config names it), on 127.0.0.1 or ::1. Last: a later
    // network rule would close it again.
    ...(o.allowLoopback ?? []).filter((p) => Number.isInteger(p) && p > 0 && p < 65536).map((p) => `(allow network-outbound (remote ip "localhost:${p}"))`),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The same deny model with bubblewrap (Linux, WSL): the filesystem is read-only, the platform home
 * and the private dirs are hidden behind empty tmpfs mounts, and only the workspace, temp and
 * the builder's own state are writable. Network is shared (builders need their model API), loopback
 * included: unlike Seatbelt, bubblewrap can't take loopback away and keep the rest (a known gap on Linux).
 */
export function bubblewrapArgs(o: BuilderSandboxOptions): string[] {
  const home = real(o.home ?? homedir());
  // An empty tmpfs over the path (nothing to read), made read-only after the binds below are in place.
  const hidden: string[] = [];
  const own = new Set(o.ownState.map(ownPath));
  const hide = (p: string) => (existsSync(p) && !own.has(real(p)) ? (hidden.push(real(p)), ["--tmpfs", real(p)]) : []);
  // A file: an empty one bound over it.
  const hideFile = (p: string) => (existsSync(p) && !own.has(real(p)) ? ["--ro-bind", "/dev/null", real(p)] : []);
  const rw = (p: string) => (existsSync(p) ? ["--bind", ownPath(p), ownPath(p)] : []);
  const privateDirs = [...new Set([...PRIVATE_HOME_DIRS.filter((d) => !d.startsWith("Library/")).map((d) => join(home, d)), ...xdgOpencodeDirs(o)])];
  // A builder with a shell may not reach the desktop keyring over D-Bus either.
  const runtime = process.env.XDG_RUNTIME_DIR;
  const hides = [...privateDirs.flatMap(hide), ...PRIVATE_HOME_FILES.map((f) => join(home, f)).flatMap(hideFile), ...hide(o.platformRoot), ...(o.denyKeychain && runtime ? hide(runtime) : [])];
  return [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/tmp",
    ...hides,
    // Mounted last, so they show through the hidden parents.
    ...o.ownState.flatMap(rw),
    ...(o.shared ?? []).flatMap((p) => (existsSync(p) ? ["--bind", real(p), real(p)] : [])),
    ...rw(o.workspace),
    ...hidden.flatMap((p) => ["--remount-ro", p]),
    // A network of its own (only its loopback): nothing on this machine or its LAN, abstract unix sockets (an X server's,
    // a D-Bus bus) included. The internet comes through Hewn's proxy (`egress`).
    "--unshare-user-try", "--unshare-net", "--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup-try",
    "--die-with-parent", "--new-session",
    "--chdir", ownPath(o.workspace),
  ];
}

export function wrapBuilder(command: string, args: string[], o: BuilderSandboxOptions): { command: string; args: string[] } {
  for (const p of o.shared ?? []) mkdirSync(p, { recursive: true });
  for (const p of [o.workspace, ...o.ownState]) realFolder(p);
  if (platform() === "darwin") return { command: "/usr/bin/sandbox-exec", args: ["-p", builderProfile(o), command, ...args] };
  // With a way out: Hewn's forwarder first, in the run's own network, starting the builder with the proxy set.
  return { command: "bwrap", args: [...bubblewrapArgs(o), ...(o.egress ? [process.execPath, "-e", FORWARDER, o.egress] : []), command, ...args] };
}

/** Whether builders can be confined on this machine (and how). */
export function builderSandboxAvailable(): { ok: boolean; how: string } {
  if (platform() === "darwin") return { ok: existsSync("/usr/bin/sandbox-exec"), how: "Seatbelt" };
  return { ok: ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"].some(existsSync), how: "bubblewrap" };
}

/** Process groups of builder runs still going: killed if Hewn exits first. */
const groups = new Set<number>();
process.once("exit", () => {
  for (const g of groups) killGroup(g, "SIGKILL");
});
const killGroup = (g: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-g, signal);
  } catch {
    // Gone already.
  }
};

/**
 * Spawn a builder's run in a process group of its own (POSIX), killed whole when the run ends: what it started in the
 * background (`… &`, `nohup`) goes with it. A process that leaves the group itself (setsid) isn't caught on macOS
 * (bubblewrap's pid namespace ends it on Linux); the sandbox still holds it.
 */
export function spawnRun(command: string, args: string[], opts: SpawnOptions): ChildProcess {
  const group = process.platform !== "win32";
  const child = spawn(command, args, { ...opts, detached: group });
  const g = child.pid;
  if (group && g) {
    groups.add(g);
    child.once("exit", () => (killGroup(g, "SIGKILL"), groups.delete(g)));
  }
  return child;
}

/** Stop a run started by `spawnRun`: its whole process group. */
export const stopRun = (child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") => (child.pid && process.platform !== "win32" ? killGroup(child.pid, signal) : child.kill(signal));

/** A command's real path on `PATH` (links followed), or undefined. */
const onPath = (cmd: string, env: NodeJS.ProcessEnv): string | undefined => {
  for (const d of (env.PATH ?? "").split(":").filter(Boolean)) {
    try {
      return realpathSync(join(d, cmd));
    } catch {
      // Not in this one.
    }
  }
  return undefined;
};
/** The folder a program was installed in: two up from its real path (…/versions/2.1, …/release/bin/codex, a prefix's bin/node). */
const installOf = (file: string | undefined) => (file ? dirname(dirname(file)) : undefined);

/**
 * What a builder's run may start and read besides the system's (`BuilderSandboxOptions.tools`): Node (Hewn's, for its
 * check tool and copier, and the one on PATH), the CLI's own install, and for Codex, which has a shell, the folders on
 * its PATH (a `bin` folder's prefix, for what its links point into), never your home folder itself.
 */
export function builderTools(cli: "claude" | "codex" | "opencode" | undefined, also: string[] = [], env: NodeJS.ProcessEnv = process.env): { tools: string[]; install?: string } {
  const home = real(homedir());
  const install = cli && installOf(onPath(cli, env));
  const path = cli === "codex" ? (env.PATH ?? "").split(":").filter((d) => d && existsSync(d)).map((d) => real(d)).map((d) => (basename(d) === "bin" && dirname(d) !== home && dirname(d) !== "/" ? dirname(d) : d)) : [];
  // Read and started before the closed folders are closed again: what's in one of those stays closed.
  const tools = [installOf(real(process.execPath)), installOf(onPath("node", env)), install, ...path, ...also];
  return { tools: [...new Set(tools.filter((p): p is string => !!p && p !== home && p !== "/"))], ...(install ? { install } : {}) };
}

/** Run inside a sandbox by the probe: Node reaches the internet (directly, or through Hewn's proxy), writes in its temp folder, and reaches nothing on this machine (argv: an abstract socket's name, a loopback port). */
const PROBE = `const net = require("node:net"), fs = require("node:fs"), path = require("node:path");
const [abstract, port] = process.argv.slice(1);
const reaches = (o) => new Promise((done) => { const s = net.connect(o); s.once("connect", () => (s.destroy(), done(true))); s.once("error", () => done(false)); setTimeout(() => (s.destroy(), done(false)), 3000); });
(async () => {
  fs.writeFileSync(path.join(process.env.TMPDIR, "p"), "ok");
  try { await fetch("https://example.com", { method: "HEAD", signal: AbortSignal.timeout(15000) }); } catch (e) { console.error("the internet: " + (e.cause?.code ?? e.message)); process.exit(2); }
  if (await reaches({ host: "127.0.0.1", port: Number(port) })) { console.error("this machine's ports are reachable"); process.exit(3); }
  if (process.platform === "linux" && (await reaches({ path: "\\0" + abstract }))) { console.error("an abstract unix socket outside is reachable"); process.exit(4); }
})();`;

/**
 * A builder's sandbox, tried (hewn doctor): its CLI answers `--version`, and Node in the same sandbox reaches the
 * internet and writes in its temp folder but reaches nothing on this machine (a port; on Linux an abstract unix socket,
 * as an X server's). A CLI update needing something the profile doesn't allow shows here. `undefined` when it all
 * works, else what didn't.
 */
export async function probeBuilderSandbox(cli: "claude" | "codex" | "opencode", platformRoot: string): Promise<string | undefined> {
  if (!builderSandboxAvailable().ok) return undefined;
  const root = mkdtempSync(join(tmpdir(), "hewn-probe-"));
  const abstract = `hewn-probe-${process.pid}`;
  const outside = [createServer().listen(0, "127.0.0.1"), ...(platform() === "linux" ? [createServer().listen(`\0${abstract}`)] : [])];
  await Promise.all(outside.map((s) => new Promise((r) => s.once("listening", r))));
  const port = (outside[0].address() as { port: number }).port;
  try {
    const ws = join(root, "ws");
    const own = join(root, "own");
    mkdirSync(ws);
    mkdirSync(own);
    const o: BuilderSandboxOptions = { workspace: ws, platformRoot, ownState: [own], denyKeychain: true, ...builderTools(cli, cli === "codex" ? [ws, own] : []) };
    const env = { PATH: process.env.PATH, HOME: own, TMPDIR: own, NODE_USE_ENV_PROXY: "1" };
    const tryIt = async (what: string, cmd: string, args: string[]) => {
      const net = runEgress(o);
      try {
        const w = wrapBuilder(cmd, args, { ...o, egress: net.egress });
        const r = await new Promise<{ status: number | null; err: string }>((done) => {
          const c = spawn(w.command, w.args, { cwd: ws, env, stdio: ["ignore", "ignore", "pipe"] });
          let err = "";
          c.stderr!.on("data", (d) => (err += d));
          const t = setTimeout(() => c.kill("SIGKILL"), 30_000);
          c.once("close", (status) => (clearTimeout(t), done({ status, err })));
        });
        return r.status === 0 ? undefined : `${what} (${(r.err.trim().split("\n").at(-1) || `exit ${r.status}`).slice(0, 160)})`;
      } finally {
        net.done();
      }
    };
    return (await tryIt(`${cli} --version`, cli, ["--version"])) ?? (await tryIt("the network", process.execPath, ["-e", PROBE, abstract, String(port)]));
  } finally {
    for (const s of outside) s.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * A run's way to the internet on Linux (`egress`): Hewn's proxy on a socket in its own state, closed with `done`. On
 * macOS the run has the network itself (its sandbox profile decides where it may go): nothing to do.
 */
export function runEgress(o: Pick<BuilderSandboxOptions, "ownState" | "allowLoopback">): { egress?: string; done: () => void } {
  if (platform() === "darwin" || !o.ownState[0]) return { done: () => {} };
  const socket = join(o.ownState[0], ".hewn-egress.sock");
  const proxy = startEgress(socket, o.allowLoopback ?? []);
  return { egress: socket, done: proxy.close };
}
