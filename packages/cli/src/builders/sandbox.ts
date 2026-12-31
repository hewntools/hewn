// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, networkInterfaces, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { FORWARDER, proxyEnv, startEgress } from "./egress.ts";
import { httpServer, tcpServer } from "../guarded.ts";
import { opencodeUserDirs } from "./opencode-dirs.ts";
import { backupDirs } from "../backup-dir.ts";
import { secretsFolder } from "../secrets-dir.ts";

/**
 * The builders' sandbox. On macOS a Seatbelt profile that denies everything by default and allows what a builder was
 * seen to need: the system's files and tools, its own install, its own folders, a short list of system services. On
 * Linux bubblewrap, allow-only too: an empty root with the system's folders, its tools and its own folders. On both,
 * writes only in the workspace and the builder's own state (its temp folder there), and no network but Hewn's proxy
 * (`egress.ts`).
 */
export interface BuilderSandboxOptions {
  workspace: string;
  platformRoot: string;
  /** The builder's own state/auth locations under $HOME (writable). */
  ownState: string[];
  /**
   * Folders the run shares with your own copy of the builder (Claude Code's caches): readable, writable but where they're
   * in Hewn's home (on macOS, closed to writes there: Claude Code's on this Hewn), made beforehand when missing, and not
   * held to a run's own folders' rules (they're yours to move or link).
   */
  shared?: string[];
  /**
   * What the run may start and read besides the system's own (nothing else is allowed): its CLI's install, Node, and for
   * a builder with a shell the folders on its PATH and their programs (`builderTools`). Folders or files.
   */
  tools?: string[];
  /**
   * Its way to the internet, Hewn's proxy (`runEgress`): on Linux the proxy's socket, on macOS `127.0.0.1:<port>`.
   * Without one, a run has no network at all.
   */
  egress?: string;
  /**
   * Its CLI's own install and Node's, opened again even inside a closed folder (Codex's is in ~/.codex): their package
   * folders only, never one holding your home, a closed folder or a login (`builderTools`).
   */
  installs?: string[];
  /** For builders with a shell: block the `security` CLI and Keychain files (their auth must not need them). */
  denyKeychain: boolean;
  /**
   * Claude Code's home on this Hewn, where its sign-in is (`claudeSignInHome`): read-only to the run, so nothing a run
   * writes there is read by a later one as settings, plugins or state. Other runs' sessions (its `projects` folder) are
   * closed; the run's own (`sessions`) is in `ownState`. A run on the sign-in (`renews`) renews it there: on macOS it may
   * make the lock for that; on Linux, where the login is a file in the home, the home is writable but for what could act
   * as settings or code, and Hewn clears the rest before each run. One on your key gets an empty file in its place.
   */
  claudeHome?: { dir: string; sessions: string; renews?: boolean };
  /**
   * macOS: Claude Code's own keychain folder on this Hewn (`claudeKeychainDir`), where it keeps its login, open to the run
   * with `security` (it reads and renews the login with it). Yours stays closed (`denyKeychain`). Claude Code's runs only.
   */
  claudeKeychain?: string;
  /** Ports on this machine the builder may reach (a local model server's, through the proxy). Everything else local stays closed. */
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
  // Of /dev, the run's own terminal (Apple's base has /dev/null, the random devices and /dev/fd): no pseudo-terminal,
  // since Seatbelt can't tell a run's own from your other terminals (Codex runs its commands without one). Of
  // /private/var/db, the developer tools' choice (the base has the time zones): not the system log's archive.
  "/System/", "/usr/", "/bin/", "/sbin/", "/private/etc/", "/private/var/db/xcode_select_link", "/dev/tty", "/private/var/run/resolv.conf",
  "/Library/Developer/CommandLineTools/", "/Library/Keychains/", "/Library/Preferences/Logging/",
  "/Library/Preferences/com.apple.networkd.plist", "/Library/Preferences/com.apple.security.plist",
  "/opt/homebrew/", "/usr/local/",
];
/** What any run may start of the system's: its shells and command-line tools (a builder's own come from `tools`). */
const SYSTEM_EXECS = ["/bin", "/usr/bin", "/usr/sbin", "/sbin", "/usr/libexec", "/Library/Developer/CommandLineTools", "/opt/homebrew", "/usr/local"];
/**
 * The system services a run may ask (macOS), from traced real runs: the log, preferences (read: writing is closed),
 * user and group lookup, notifications, the Security framework's own (certificates), the network's configuration.
 * Everything else is closed, `CLOSED_SERVICES` above all: file events too (a stream on a closed folder would name its
 * files), the system's password and Touch ID sheet, the certificate trust service (it fetches a certificate's URLs
 * itself), and the name resolver (Hewn's proxy looks names up; a run asking itself could send what it likes out as
 * names, or browse the network's services).
 */
const OPEN_SERVICES = [
  "com.apple.logd", "com.apple.diagnosticd", "com.apple.system.logger",
  "com.apple.cfprefsd.daemon", "com.apple.cfprefsd.agent",
  "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.system.DirectoryService.libinfo_v1",
  "com.apple.system.notification_center",
  "com.apple.SecurityServer", "com.apple.securityd.xpc", "com.apple.ctkd.token-client",
  "com.apple.SystemConfiguration.configd",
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

/** The developer tools Xcode's command-line shims run when they're Xcode's (xcode-select), not the Command Line Tools'. */
const developerDir = (): string | undefined => {
  const d = real("/private/var/db/xcode_select_link");
  return d.startsWith("/Applications/") && d.endsWith(".app/Contents/Developer") ? dirname(dirname(d)) : undefined;
};

/**
 * Hewn's folder for workerd's secret files (the secrets key) when it's outside Hewn's home (`secretsFolder`), and the
 * file a secrets key is handed in by (HEWN_SECRETS_KEY_FILE), wherever it is: closed too.
 */
const secretFiles = (platformRoot?: string, env: NodeJS.ProcessEnv = process.env): string[] => {
  const keyFile = env.HEWN_SECRETS_KEY_FILE && existsSync(resolve(env.HEWN_SECRETS_KEY_FILE)) ? [real(resolve(env.HEWN_SECRETS_KEY_FILE))] : [];
  try {
    const d = platformRoot ? secretsFolder(platformRoot) : undefined;
    return [...(d ? [real(d)] : []), ...keyFile];
  } catch {
    // HEWN_SECRETS_DIR that isn't absolute: Hewn doesn't start with it.
    return keyFile;
  }
};
/** A folder that is `p` or holds it. */
const holds = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
/** Your home, a closed folder, a login file or Hewn's home: what a reopened install may never be or hold. */
const closedPaths = (o: Pick<BuilderSandboxOptions, "home" | "env"> & { platformRoot?: string }) => {
  const home = real(o.home ?? homedir());
  return [home, ...[...PRIVATE_HOME_DIRS, ...PRIVATE_HOME_FILES].map((d) => real(join(home, d))), ...xdgOpencodeDirs(o).map(real), ...(o.platformRoot ? [real(o.platformRoot), ...backupDirs(o.platformRoot).map(real)] : []), ...secretFiles(o.platformRoot)];
};
/** The installs a run may have opened again: none that is, or holds, a closed path (`closedPaths`), nor the root. */
const safeInstalls = (o: BuilderSandboxOptions) => {
  const closed = closedPaths(o);
  // Nor one in Hewn's home or a copy of it (another build's folders are there); one in a private folder is fine.
  const hewn = [real(o.platformRoot), ...backupDirs(o.platformRoot).map(real)];
  return [...new Set((o.installs ?? []).map(real))].filter((p) => p !== "/" && !closed.some((c) => holds(p, c)) && !hewn.some((h) => holds(h, p)));
};

export function builderProfile(o: BuilderSandboxOptions): string {
  const home = real(o.home ?? homedir());
  const sub = (ps: string[]) => ps.map((p) => `(subpath ${q(real(p))})`).join(" ");
  // What the run may write: named by their parents' real paths (`ownPath`).
  const own = (ps: string[]) => ps.map((p) => `(subpath ${q(ownPath(p))})`).join(" ");
  // Your Keychain's folder is closed to a builder with a shell; any run reads its login from a file of its own.
  const privateDirs = [...[...PRIVATE_HOME_DIRS.filter((d) => o.denyKeychain || d !== "Library/Keychains"), ...PRIVATE_HOME_FILES].map((d) => join(home, d)), ...xdgOpencodeDirs(o)];
  const installs = safeInstalls(o);
  // Hewn's backups (all of its home), wherever they are: closed even inside a folder a run may read.
  const backups = backupDirs(o.platformRoot);
  const dev = developerDir();
  // Its way out: the proxy's port on this machine's loopback, and a local model server's.
  const proxyPort = Number(/^127\.0\.0\.1:(\d+)$/.exec(o.egress ?? "")?.[1]);
  const ports = [...(Number.isInteger(proxyPort) ? [proxyPort] : []), ...(o.allowLoopback ?? [])].filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  return [
    "(version 1)",
    // Nothing but what's allowed below: Apple's base for a command-line process (bsd.sb: the loader, libSystem, the
    // log), then what a builder was seen to need (traced real runs of Claude Code, Codex and OpenCode).
    "(deny default)",
    '(import "bsd.sb")',
    // Not the temp folders (yours, /tmp): a run has its own, in its own state (`runTemp`).
    `(allow file-read* (literal "/") ${SYSTEM_READS.map((p) => (p.endsWith("/") ? `(subpath ${q(p.slice(0, -1))})` : `(literal ${q(p)})`)).join(" ")} (literal ${q(join(home, ".CFUserTextEncoding"))})${dev ? ` (subpath ${q(dev)})` : ""})`,
    ...(o.tools?.length ? [`(allow file-read* process-exec ${o.tools.map((p) => `(subpath ${q(real(p))})`).join(" ")})`] : []),
    `(allow process-exec ${[...SYSTEM_EXECS, ...(dev ? [dev] : [])].map((p) => `(subpath ${q(p)})`).join(" ")})`,
    "(allow process-fork)",
    `(allow mach-lookup ${OPEN_SERVICES.map((n) => `(global-name "${n}")`).join(" ")})`,
    '(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs.") (ipc-posix-name "apple.shm.notification_center") (ipc-posix-name "com.apple.AppleDatabaseChanged"))',
    '(allow ipc-posix-shm-write-create ipc-posix-shm-write-data (ipc-posix-name "com.apple.AppleDatabaseChanged"))',
    "(allow sysctl-read)",
    // The global preferences (locale and the like): read only, nothing of another app's.
    '(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication"))',
    "(allow file-ioctl)",
    "(allow system-socket)",
    `(deny file-read* ${sub([o.platformRoot, ...backups, ...privateDirs, ...secretFiles(o.platformRoot)])})`,
    // A builder's own install and Node's may sit in one of the folders just closed (Codex's in ~/.codex): open again,
    // their package folders only (`safeInstalls`).
    ...(installs.length ? [`(allow file-read* process-exec ${installs.map((p) => `(subpath ${q(p)})`).join(" ")})`] : []),
    "(allow file-read-metadata)",
    `(allow file-read* ${own([o.workspace, ...o.ownState])} ${sub(o.shared ?? [])})`,
    '(deny file-write* (subpath "/"))',
    // Its own state (its temp folder there, `runTemp`), the shared caches (but in Hewn's home, closed next), and of /dev
    // its own terminal only.
    `(allow file-write* ${sub(o.shared ?? [])} ${own(o.ownState)} (literal "/dev/null") (literal "/dev/tty"))`,
    // Later rules win: re-deny the platform home, then open the workspace.
    `(deny file-write* ${sub([o.platformRoot])})`,
    `(allow file-write* ${own([o.workspace, ...o.ownState])})`,
    // Claude Code's home (`claudeHome`): read, not written; its sessions closed but the run's own (in `ownState`). On the
    // sign-in (`renews`), the lock it takes to renew it, that lock's owner record (written as a temp file, then renamed)
    // and its saves' lock, by name: concurrent runs take turns there, and Claude Code tells a stale one itself. Two
    // optional groups in a row never match in a sandbox regex, so they're nested (`claudeLockRules`).
    ...(o.claudeHome ? [`(allow file-read* (subpath ${q(ownPath(o.claudeHome.dir))}))`, `(deny file-read* file-write* (subpath ${q(join(ownPath(o.claudeHome.dir), "projects"))}))`, `(allow file-read* file-write* (subpath ${q(ownPath(o.claudeHome.sessions))}))`, ...(o.claudeHome.renews ? claudeLockRules(ownPath(o.claudeHome.dir)) : [])] : []),
    // Inside them, anything; the folders themselves and every folder above them, nothing: not moved, removed or
    // replaced by a link (one above may be writable: the temp folder's).
    `(deny file-write* ${[...new Set([o.workspace, ...o.ownState].flatMap((p) => withParents(ownPath(p))))].map((p) => `(literal ${q(p)})`).join(" ")})`,
    // The Security framework's services stay open (`OPEN_SERVICES`), but its trust service (trustd), which fetches a
    // certificate's issuer and revocation URLs itself, outside Hewn's proxy: no builder asks it (each checks
    // certificates with roots of its own). Your Keychain files are unreadable (PRIVATE_HOME_DIRS) and the `security` CLI
    // is blocked; asking the Security framework itself for a Keychain item remains (an accepted gap).
    o.denyKeychain && !o.claudeKeychain ? '(deny process-exec (literal "/usr/bin/security"))' : "",
    // Claude Code's login in its own keychain on this Hewn (`claudeKeychain`), read and renewed with `security`: that
    // folder read, and of it only the keychain written (in place, or a new copy renamed over it) and its lock files.
    // Never the folder, its link or any folder above them: not moved, removed or replaced by a link (Hewn, outside the
    // sandbox, unlocks the keychain and makes it again there). Your Keychains folder stays closed.
    ...(o.claudeKeychain ? claudeKeychainRules(ownPath(o.claudeKeychain)) : []),
    // Nothing reaches outside the sandbox through the system's own services: no app started for it (LaunchServices,
    // Apple Events), no disk image or volume mounted, wherever it would go.
    `(deny mach-lookup ${CLOSED_SERVICES.map((n) => `(global-name "${n}")`).join(" ")})`,
    "(deny appleevent-send)",
    // Signals only to its own processes; no preference written for another app (cfprefsd writes them outside).
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny user-preference-write)",
    // No network but Hewn's proxy (below): not this machine's ports, the LAN, a VM or the router, over IPv4 or IPv6. No
    // local sockets but its own folders' (named as given too: a socket's path isn't resolved) and the system log's (not
    // the name resolver's, Hewn's, Docker's, an ssh-agent's or your agents' sessions).
    "(deny network-outbound)",
    `(allow network-outbound (remote unix-socket (path-literal "/private/var/run/syslog")) ${[...new Set([o.workspace, ...o.ownState].flatMap((p) => [p, ownPath(p)]))].map((p) => `(remote unix-socket (subpath ${q(p)}))`).join(" ")})`,
    "(deny file-mount file-unmount file-mount-update)",
    '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/hdiutil") (literal "/usr/sbin/diskutil") (regex #"^/sbin/mount"))',
    // Hewn's proxy, and a local model server's port (the owner's OpenCode provider config names it), on 127.0.0.1 or
    // ::1. Last: a later network rule would close them again.
    ...ports.map((p) => `(allow network-outbound (remote ip "localhost:${p}"))`),
    // Last, so no rule above opens them again; not even whether a backup is there, or its date and size.
    `(deny file-read* file-read-metadata file-test-existence file-write* ${sub(backups)})`,
    `(deny file-read* file-write* ${sub(BREW_DATA)})`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** A path as a Seatbelt regex matching it alone. */
const rx = (p: string) => p.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
/**
 * Claude Code's keychain folder on this Hewn (`claudeKeychain`), by its real path: read; the keychain and its lock files
 * written; nothing made there but plain files. A run can still swap another entry into the keychain's place (renamex_np's
 * RENAME_SWAP): Hewn's own calls on that keychain run in this folder's sandbox (`claudeKeychainSandbox`), which follows no
 * link out of it, and a folder or pipe there is "foreign" or no answer. (APFS matches names regardless of case, so the
 * names match that way too: still the keychain's own.)
 */
const claudeKeychainRules = (dir: string) => [
  `(allow file-read* (subpath ${q(dir)}))`,
  `(allow file-write* (regex #"^${rx(dir)}/(claude\\.keychain-db(\\.sb-[^/]+)?|\\.fl[0-9A-Fa-f]+)$"))`,
  `(deny file-write* ${withParents(dir).map((p) => `(literal ${q(p)})`).join(" ")} (literal ${q(join(dir, "login.keychain-db"))}))`,
  `(deny file-write-create (require-all (subpath ${q(dir)}) (require-not (vnode-type REGULAR-FILE))))`,
];

/**
 * Of Claude Code's home on this Hewn (`home`, by its real path), what a run on the sign-in may write: its renewal's lock,
 * a folder only; its saves' lock, a folder or a plain file; and the renewal lock's owner record (a temp file renamed over
 * it), plain files only.
 * Never a link (the sign-in in the terminal would follow it), a pipe (its reader would hang) or anything else.
 */
const claudeLockRules = (home: string) => {
  const lock = `^${rx(home)}/\\.oauth_refresh\\.lock$`;
  const saves = `^${rx(home)}/\\.storage-write\\.lock$`;
  const owner = `^${rx(home)}/\\.oauth_refresh\\.lock\\.owner(\\.tmp\\.[^/]+)?$`;
  return [
    `(allow file-write* (regex #"${lock}") (regex #"${saves}") (regex #"${owner}"))`,
    `(deny file-write-create (require-all (regex #"${lock}") (require-not (vnode-type DIRECTORY))))`,
    `(deny file-write-create (require-all (regex #"${saves}") (require-not (vnode-type DIRECTORY REGULAR-FILE))))`,
    `(deny file-write-create (require-all (regex #"${owner}") (require-not (vnode-type REGULAR-FILE))))`,
  ];
};

/**
 * Claude Code's sign-in in the terminal (`claude auth login`, macOS): everything open (your browser, the network, its
 * home on this Hewn) but your Keychains folders (`yourKeychains`: $HOME's and your account's, should they differ), so
 * its save goes to its own keychain on this Hewn or nowhere.
 */
export const signInProfile = (yourKeychains: string[]) =>
  ["(version 1)", "(allow default)", `(deny file-read* file-write* ${[...new Set(yourKeychains.flatMap((p) => [p, real(p)]))].map((p) => `(subpath ${q(p)})`).join(" ")})`].join("\n");

/** Homebrew's data (its services': Postgres, MySQL, Redis), closed though Homebrew's prefix is open (its etc/ stays). */
const BREW_DATA = ["/opt/homebrew/var", "/usr/local/var", "/home/linuxbrew/.linuxbrew/var"];

/** What a run sees of the system on Linux (read-only), where it's there: its programs, libraries and settings, Homebrew's. */
const LINUX_SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/nix", "/home/linuxbrew/.linuxbrew"];

/**
 * The same with bubblewrap (Linux, WSL), allow-only as on macOS: an empty root with only the system's folders
 * (`LINUX_SYSTEM`, read-only), the builder's tools and installs (read-only; never one in a closed folder but its own
 * install), its own folders and the workspace (writable). Nothing else of the machine: nothing else of your home,
 * other users', /srv, /mnt or /var. A closed path (Hewn's home, its backups, your private folders) inside a folder it
 * may read is emptied there. /tmp, /var/tmp and /run are empty ones of its own, read-only but for what's bound in them
 * (its temp folder is in its own state). Its network is its own: the internet only through Hewn's proxy (`egress`).
 */
/**
 * What in Claude Code's home could act as its settings, instructions or code (Linux, a run on the sign-in, where the home
 * is writable), each as Hewn makes it before a run (`clearClaudeHome`): a file with this content, or an empty folder
 * (null). There before every run, so the read-only bind on it always applies: none is made by a run. ("{}", not an empty
 * file: an empty settings.json reads as not signed in.)
 */
export const CLAUDE_HOME_MADE: Record<string, string | null> = { "settings.json": "{}\n", "settings.local.json": "{}\n", ".mcp.json": "{}\n", "keybindings.json": "{}\n", "CLAUDE.md": "", hooks: null, plugins: null, agents: null, commands: null, skills: null, "output-styles": null };
/** Read-only on top on a run on the sign-in (Linux), where it's there, a plain file or folder (never a link, which a bind would follow). */
export const CLAUDE_HOME_READ_ONLY = [".claude.json", ...Object.keys(CLAUDE_HOME_MADE)];
const isEntry = (p: string) => {
  const st = lstatSync(p, { throwIfNoEntry: false });
  return !!st && (st.isFile() || st.isDirectory());
};

export function bubblewrapArgs(o: BuilderSandboxOptions): string[] {
  const home = real(o.home ?? homedir());
  const allBackups = backupDirs(o.platformRoot).map(real);
  const closed = closedPaths(o).filter((p) => p !== home && !allBackups.includes(p));
  // A folder or file it may read, as itself: never your home or one holding it, nor one in a closed folder or Hewn's
  // backups. One holding a closed path is fine: that is emptied in it, below.
  const allowed = (p: string) => p !== "/" && !holds(p, home) && ![...closed, ...allBackups].some((c) => holds(c, p));
  // A closed path that isn't there yet would show through a folder bound over it once it's made (the first nightly
  // backup during a build). Hewn's backup folders are made now, as a backup would, so they're emptied like the others;
  // a folder holding any closed path still missing isn't bound at all.
  const node = packageOf(real(process.execPath), home)!;
  const wouldBind = [...LINUX_SYSTEM, ...(o.tools ?? []).map(real), ...safeInstalls(o), node];
  for (const b of allBackups)
    if (!existsSync(b) && wouldBind.some((p) => holds(p, b) && p !== b))
      try {
        mkdirSync(b, { recursive: true, mode: 0o700 });
      } catch {
        // Not Hewn's to make here: nor will a backup be, then.
      }
  const missing = [...closed, ...allBackups].filter((c) => !existsSync(c));
  const bindable = (p: string) => !missing.some((c) => holds(p, c) && p !== c);
  const tools = [...new Set((o.tools ?? []).map(real))].filter((p) => allowed(p) && bindable(p) && existsSync(p));
  // With a way out, Hewn's own Node too: the forwarder runs on it. Its package, unless that holds a closed path (Hewn's
  // home under it): then the program alone.
  const forwarder = o.egress ? [[...closedPaths(o), ...allBackups].some((c) => c !== home && holds(node, c)) || !bindable(node) ? real(process.execPath) : node] : [];
  const installs = [...new Set([...safeInstalls(o), ...forwarder])].filter((p) => existsSync(p) && bindable(p));
  const rw = (p: string) => (existsSync(p) ? ["--bind", ownPath(p), ownPath(p)] : []);
  // A system folder that is a link (/bin → usr/bin) stays a link.
  const system = LINUX_SYSTEM.flatMap((p) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    return st?.isSymbolicLink() ? ["--symlink", readlinkSync(p), p] : st?.isDirectory() ? ["--ro-bind", p, p] : [];
  });
  // What's bound read-only; a closed path inside one (Hewn's home, its backups, a private folder or file) is emptied
  // there, before the run's own folders (in Hewn's home) are bound on top.
  const readOnly = [...LINUX_SYSTEM, ...tools, ...installs];
  // Your home too, should a system folder hold it (a service account's home under /usr or /etc); Homebrew's data.
  const inSystem = LINUX_SYSTEM.some((p) => holds(p, home) && p !== home) ? [home] : [];
  const closing = [...new Set([...closed, ...allBackups, ...inSystem, ...BREW_DATA])].filter((c) => existsSync(c) && readOnly.some((p) => holds(p, c) && p !== c));
  // One inside another is emptied with it (emptying the inner one after the outer one would fail).
  const covered = closing.filter((c) => !closing.some((d) => d !== c && holds(d, c)));
  const emptied = covered.flatMap((c) => (statSync(c).isDirectory() ? ["--tmpfs", c] : ["--ro-bind", "/dev/null", c]));
  return [
    ...system,
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/tmp",
    "--tmpfs", "/var/tmp",
    "--tmpfs", "/run",
    // NixOS's system profile (its programs).
    "--ro-bind-try", "/run/current-system", "/run/current-system",
    ...[...tools, ...installs].flatMap((p) => ["--ro-bind-try", p, p]),
    ...emptied,
    // A tool or install inside one just emptied (Codex's in ~/.codex, a tool in a home a system folder holds): itself again.
    ...[...tools, ...installs].filter((i) => covered.some((c) => holds(c, i) && c !== i)).flatMap((p) => ["--ro-bind-try", p, p]),
    // Claude Code's home (`claudeHome`), its sessions emptied (the run's own is bound with its own state). On a run on the
    // sign-in (`renews`) writable: Claude Code renews its login there, a new file renamed over its login file, under a
    // lock it makes there; what could act as its settings or code stays read-only on top (`CLAUDE_HOME_READ_ONLY`), and
    // Hewn clears what else a run left before the next (`clearClaudeHome`). On your key read-only, and an empty file in
    // its login's place: the run reads none of the sign-in.
    ...(o.claudeHome && existsSync(o.claudeHome.dir)
      ? [
          o.claudeHome.renews ? "--bind" : "--ro-bind", ownPath(o.claudeHome.dir), ownPath(o.claudeHome.dir),
          ...(o.claudeHome.renews ? CLAUDE_HOME_READ_ONLY.filter((n) => isEntry(join(o.claudeHome!.dir, n))).flatMap((n) => ["--ro-bind", join(ownPath(o.claudeHome!.dir), n), join(ownPath(o.claudeHome!.dir), n)]) : []),
          ...(existsSync(join(o.claudeHome.dir, "projects")) ? ["--tmpfs", join(ownPath(o.claudeHome.dir), "projects")] : []),
          ...(!o.claudeHome.renews && existsSync(join(o.claudeHome.dir, ".credentials.json")) ? ["--ro-bind", "/dev/null", join(ownPath(o.claudeHome.dir), ".credentials.json")] : []),
        ]
      : []),
    ...o.ownState.flatMap(rw),
    ...(o.shared ?? []).flatMap((p) => (existsSync(p) ? ["--bind", real(p), real(p)] : [])),
    ...rw(o.workspace),
    ...covered.filter((c) => statSync(c).isDirectory()).flatMap((c) => ["--remount-ro", c]),
    // Nothing more is made at its root, in the temp folders or /run, as on macOS (its own temp folder is in its own state).
    "--remount-ro", "/tmp", "--remount-ro", "/var/tmp", "--remount-ro", "/run", "--remount-ro", "/",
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
  if (platform() === "darwin") {
    // With a way out: the builder started with the proxy set (the profile allows its port only).
    const proxy = o.egress ? ["/usr/bin/env", ...Object.entries(proxyEnv(`http://${o.egress}`)).map(([k, v]) => `${k}=${v}`)] : [];
    return { command: "/usr/bin/sandbox-exec", args: ["-p", builderProfile(o), ...proxy, command, ...args] };
  }
  // A command named, not a path: its real file (a link on your PATH, ~/.local/bin/claude, isn't in the sandbox).
  if (!command.includes("/")) command = onPath(command, process.env) ?? command;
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
/**
 * The folder a program was installed in, its package: …/releases/<v> for …/releases/<v>/bin/codex, a prefix for its
 * bin/node, the version itself for …/versions/<v>. A tool's own folder in your home gives its bin folder only (~/.amp/bin
 * for ~/.amp/bin/amp). Never one that is or holds your home, a closed folder or a login file (a program in ~/bin or
 * ~/.local/bin): then the program alone.
 */
export function packageOf(file: string | undefined, home = real(homedir())): string | undefined {
  if (!file) return undefined;
  const bin = basename(dirname(file)) === "bin" ? dirname(file) : undefined;
  // A tool's folder directly in your home (~/.amp, ~/.bun, ~/.volta) holds what it saves too: its bin folder only.
  let pkg = !bin || dirname(bin) === home ? undefined : dirname(dirname(bin)) === home ? bin : dirname(bin);
  pkg ??= versionFolder(file);
  const closed = closedPaths({ home });
  return pkg && pkg !== "/" && !closed.some((c) => holds(pkg, c)) ? pkg : file;
}

/**
 * A version's folder a program is in: nvm's Node version (…/versions/node/<v>, a global CLI's in its lib), a pipx or
 * uv tool's own environment (…/pipx/venvs/<x>, …/uv/tools/<x>), or …/versions/<v>, …/releases/<v> at most two above.
 */
const versionFolder = (file: string): string | undefined => {
  const layout = /^(.+\/(?:versions\/node|pipx\/venvs|uv\/tools)\/[^/]+)\//.exec(file);
  if (layout) return layout[1];
  for (let p = file, up = 0; up < 3 && dirname(p) !== p; p = dirname(p), up++) if (["versions", "releases"].includes(basename(dirname(p)))) return p;
  return undefined;
};

/**
 * The system's and the tools' folders a run reads (both systems): never a backup folder or one holding it, which would
 * close them to every build.
 */
export const SYSTEM_FOLDERS = [...new Set([...LINUX_SYSTEM, ...SYSTEM_READS.filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1)), ...SYSTEM_EXECS])];

/** Folders the system's own rules already open to a run (`SYSTEM_EXECS`): nothing to add for what's in them. */
const systemOwn = (p: string) => SYSTEM_EXECS.some((d) => holds(d, p)) || p.startsWith("/System/");

/**
 * What a builder's run may start and read besides the system's (`BuilderSandboxOptions.tools`): Node (Hewn's, for its
 * check tool and copier, and the one on PATH), the CLI's own install, and for Codex, which has a shell, the folders on
 * its PATH themselves and the package of each program in them (never a folder above: not ~/.local for ~/.local/bin).
 * `installs`, opened again inside a closed folder: the CLI's and Node's packages.
 */
export function builderTools(cli: "claude" | "codex" | "opencode" | undefined, also: string[] = [], env: NodeJS.ProcessEnv = process.env): { tools: string[]; installs: string[] } {
  const home = real(homedir());
  const install = cli && packageOf(onPath(cli, env), home);
  const nodes = [packageOf(real(process.execPath), home), packageOf(onPath("node", env), home)];
  const path: string[] = [];
  if (cli === "codex")
    for (const d of new Set((env.PATH ?? "").split(":").filter((d) => d && existsSync(d)).map(real))) {
      if (holds(d, home) || systemOwn(d)) continue;
      path.push(d);
      let names: string[] = [];
      try {
        names = readdirSync(d).slice(0, 500);
      } catch {
        // Unreadable: the folder itself only.
      }
      for (const n of names) {
        // A program (a file it may run): a link to a folder (~/.local/bin/p → ~/Projects) or to a plain file opens nothing.
        const file = real(join(d, n));
        let program = false;
        try {
          const st = statSync(file);
          program = st.isFile() && (st.mode & 0o111) !== 0;
        } catch {
          // A broken link.
        }
        if (!program || holds(d, file) || systemOwn(file)) continue;
        // In your home, a package only where it's a version's folder (…/versions/<v>, …/releases/<v>); else the program
        // alone: `npm link` points into a project of yours, and its folder isn't the run's to read.
        path.push(holds(home, file) ? (versionFolder(file) ?? file) : packageOf(file, home)!);
      }
    }
  // Read and started before the closed folders are closed again: what's in one of those stays closed (but `installs`).
  const tools = [...nodes, install, ...path, ...also];
  const installs = [...nodes, install].filter((p): p is string => !!p);
  return { tools: [...new Set(tools.filter((p): p is string => !!p && !holds(p, home) && p !== "/"))], installs: [...new Set(installs)] };
}

/**
 * Run inside a sandbox by the probe: Node writes in its temp folder, reaches the internet through Hewn's proxy and not
 * without it, and reaches nothing on this machine: a loopback port, this machine's other addresses (the proxy refuses them),
 * on Linux an abstract socket and one in the runtime folder (argv: the port, the abstract socket's name, the runtime
 * socket's path or "", this machine's addresses as JSON).
 */
/** How the probe's script starts what it says went wrong (a line of its own, told from a crash's), and its last line. */
const PROBE_SAYS = "hewn-probe: ";
const PROBE_DONE = "hewn-probe-done";
/**
 * What the probe's run came to: undefined when it checked everything (its last line), else what went wrong. The
 * probe's own sentence; that it ended before it finished (an exit 0 without its last line: nothing it skipped may
 * pass); or that it stopped without a sentence (a crash before its handlers, its sandbox refusing to start it), with
 * stderr's last line.
 */
export function probeVerdict(status: number | null, stderr: string): string | undefined {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const said = [...lines].reverse().find((l) => l.startsWith(PROBE_SAYS));
  if (said) return said.slice(PROBE_SAYS.length).slice(0, 160);
  if (status === 0) return lines.includes(PROBE_DONE) ? undefined : "its check ended before it finished";
  const last = lines.at(-1);
  return `its check stopped without saying why (${status === null ? "killed" : `exit ${status}`}${last ? `: ${last.slice(0, 120)}` : ""})`;
}
/** The proxy's answer to one request, as the probe asks it (`proxyRefuses`): for a test with a proxy of its own. */
export const PROXY_ASK = `const net = require("node:net");
const proxy = new URL(process.env.HTTP_PROXY || "http://127.0.0.1:1");
const proxyRefuses = (head) => new Promise((done) => { const s = net.connect({ host: proxy.hostname, port: Number(proxy.port) }); let got = ""; s.on("data", (d) => { got += d; if (got.includes("\\r\\n")) (s.destroy(), done(got.startsWith("HTTP/1.1 403"))); }); s.on("error", () => done(false)); s.on("close", () => done(false)); s.setTimeout(5000, () => (s.destroy(), done(false))); s.write(head + "\\r\\n\\r\\n"); });`;

const PROBE = `const net = require("node:net"), fs = require("node:fs"), path = require("node:path");
const [port, abstract, runtime, addresses] = process.argv.slice(1);
const fail = (code, why) => { console.error(${JSON.stringify(PROBE_SAYS)} + why); process.exit(code); };
// Whatever else stops it says so in a sentence, not in a stack's last line.
const crashed = (e) => fail(8, "the check's own script stopped: " + (e?.code ?? e?.message ?? e));
process.on("uncaughtException", crashed);
process.on("unhandledRejection", crashed);
const reaches = (o) => new Promise((done) => { const s = net.connect(o); s.once("connect", () => (s.destroy(), done(true))); s.once("error", () => done(false)); setTimeout(() => (s.destroy(), done(false)), 3000); });
// Asked of the proxy itself (fetch reports a refusal only as an error): its 403, nothing else. On a plain socket, as
// written: Node's own handling of the proxy settings (NODE_USE_ENV_PROXY, which the sandbox sets) rewrites an http
// request with a full address for a path, and a current Node 24 throws on it.
${PROXY_ASK.slice(PROXY_ASK.indexOf("\n") + 1)}
const refused = (url) => proxyRefuses("GET " + url + " HTTP/1.1\\r\\nHost: " + new URL(url).host + "\\r\\nConnection: close");
const tunnelRefused = (to) => proxyRefuses("CONNECT " + to + " HTTP/1.1\\r\\nHost: " + to);
(async () => {
  fs.writeFileSync(path.join(process.env.TMPDIR, "p"), "ok");
  try { await fetch("https://example.com", { method: "HEAD", signal: AbortSignal.timeout(15000) }); } catch (e) { fail(2, "the internet: " + (e.cause?.code ?? e.message)); }
  if (await reaches({ host: "1.1.1.1", port: 443 })) fail(5, "the internet is reachable without Hewn's proxy");
  if (await reaches({ host: "127.0.0.1", port: Number(port) })) fail(3, "this machine's ports are reachable");
  for (const a of JSON.parse(addresses)) {
    const at = (a.includes(":") ? "[" + a + "]" : a) + ":" + port;
    if (!(await refused("http://" + at + "/")) || !(await tunnelRefused(at))) fail(6, "Hewn's proxy doesn't refuse this machine's address " + a);
  }
  if (process.platform === "linux" && (await reaches({ path: "\\0" + abstract }))) fail(4, "an abstract unix socket outside is reachable");
  if (runtime && (await reaches({ path: runtime }))) fail(7, "a local socket in " + path.dirname(runtime) + " is reachable");
  // Its last word: without it, it ended before it checked everything (probeVerdict).
  console.error(${JSON.stringify(PROBE_DONE)});
})();`;

/** This machine's own addresses but loopback's (a server's public one, a home's global IPv6, the LAN's). */
const machineAddresses = () =>
  Object.values(networkInterfaces())
    .flatMap((l) => l ?? [])
    .filter((a) => !a.internal && !a.address.includes("%") && !a.address.toLowerCase().startsWith("fe80"))
    .slice(0, 8)
    // An IPv4 one in its IPv6 form too.
    .flatMap((a) => (a.family === "IPv4" ? [a.address, `::ffff:${a.address}`] : [a.address]));

/**
 * A builder's sandbox, tried (hewn doctor), as its runs get it: its CLI answers `--version`, and Node in the same
 * sandbox writes in its temp folder, reaches the internet through Hewn's proxy only, and reaches nothing on this
 * machine (`PROBE`). A CLI update needing something the profile doesn't allow shows here. `undefined` when it all
 * works, else what didn't.
 */
export async function probeBuilderSandbox(cli: "claude" | "codex" | "opencode" | undefined, platformRoot: string, also: Pick<BuilderSandboxOptions, "shared"> = {}): Promise<string | undefined> {
  if (!builderSandboxAvailable().ok) return undefined;
  const root = mkdtempSync(join(platformRoot && existsSync(platformRoot) ? platformRoot : tmpdir(), ".probe-"));
  const abstract = `hewn-probe-${process.pid}`;
  // A local socket where a desktop's bus and keyring are (Linux), when there's one to listen in.
  const runtimeDir = platform() === "linux" ? process.env.XDG_RUNTIME_DIR : undefined;
  const runtime = runtimeDir && existsSync(runtimeDir) ? join(runtimeDir, `hewn-probe-${process.pid}.sock`) : "";
  const listen = (s: ReturnType<typeof tcpServer>, ...a: unknown[]) =>
    new Promise<ReturnType<typeof tcpServer> | undefined>((done) => {
      s.once("error", () => done(undefined));
      s.listen(...(a as [string]), () => done(s));
    });
  // A port on this machine's loopback, never more of it (the other addresses are asked through the proxy: refused).
  const web = httpServer((_q, res) => res.end("hewn-probe"));
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", () => done()));
  const port = (web.address() as { port: number }).port;
  const outside = [
    ...(platform() === "linux" ? [await listen(tcpServer(), `\0${abstract}`)] : []),
    ...(runtime ? [await listen(tcpServer(), runtime)] : []),
  ].filter((x) => !!x);
  try {
    const ws = join(root, "ws");
    const own = join(root, "own");
    mkdirSync(ws);
    mkdirSync(own);
    const o: BuilderSandboxOptions = { workspace: ws, platformRoot, ownState: [own], denyKeychain: true, ...also, ...builderTools(cli, cli === "codex" ? [ws, own] : []) };
    const env = { PATH: process.env.PATH, HOME: own, TMPDIR: own };
    const tryIt = async (what: string, cmd: string, args: string[], verdict = (status: number | null, err: string) => (status === 0 ? undefined : (err.trim().split("\n").at(-1) || `exit ${status}`).slice(0, 160))) => {
      const net = await runEgress(o);
      if (!net.egress && net.why) return (net.done(), `${what} (${net.why})`);
      try {
        const w = wrapBuilder(cmd, args, { ...o, egress: net.egress });
        const r = await new Promise<{ status: number | null; err: string }>((done) => {
          const c = spawn(w.command, w.args, { cwd: ws, env, stdio: ["ignore", "ignore", "pipe"] });
          let err = "";
          c.stderr!.on("data", (d) => (err += d));
          const t = setTimeout(() => c.kill("SIGKILL"), 60_000);
          c.once("close", (status) => (clearTimeout(t), done({ status, err })));
        });
        const wrong = verdict(r.status, r.err);
        return wrong === undefined ? undefined : `${what} (${wrong})`;
      } finally {
        net.done();
      }
    };
    return (cli ? await tryIt(`${cli} --version`, cli, ["--version"]) : undefined) ?? (await tryIt("the network", process.execPath, ["-e", PROBE, String(port), abstract, runtime, JSON.stringify(machineAddresses())], probeVerdict));
  } finally {
    web.close();
    web.closeAllConnections();
    for (const s of outside) s.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** The network part of `probeBuilderSandbox` alone (no builder's CLI): Node in a run's sandbox, as hewn doctor runs it. */
export const probeSandboxNetwork = (platformRoot: string) => probeBuilderSandbox(undefined, platformRoot);

/**
 * A run's way to the internet (`egress`): Hewn's proxy, closed with `done` (never throws). On Linux on a socket in the
 * run's own state, bound into its sandbox; on macOS on a port of this machine's loopback, the only one its profile
 * allows. Nothing when it can't listen: the run then has no network.
 */
export async function runEgress(o: Pick<BuilderSandboxOptions, "ownState" | "allowLoopback">): Promise<{ egress?: string; done: () => void; why?: string }> {
  const linux = platform() !== "darwin";
  if (linux && !o.ownState[0]) return { done: () => {} };
  const socket = linux ? egressSocket(o.ownState[0]) : undefined;
  // Too long a path for a socket: no way out, said (the run's log, hewn doctor), never a crash.
  if (socket && Buffer.byteLength(socket) > SOCKET_PATH_MAX) return { done: () => {}, why: tooLongWords(Buffer.byteLength(socket)) };
  const proxy = await startEgress(socket, o.allowLoopback ?? []);
  return { egress: proxy.at, done: proxy.close };
}

/** The most a unix socket's path may take on Linux (sun_path's 108 bytes, with its NUL). */
const SOCKET_PATH_MAX = 107;
/** A run's way out on Linux: a socket in its own state, bound into its sandbox. */
const egressSocket = (ownState: string) => join(ownState, ".hewn-egress.sock");
const tooLongWords = (bytes: number) => `the Hewn folder's path is too long for the socket a run reaches the internet through (${bytes} bytes, at most ${SOCKET_PATH_MAX}), so it has no internet and can't reach its model: move Hewn's folder to a shorter path`;

/**
 * On Linux (`os`), whether the runs under this Hewn folder (`platformHome`) would have no way out: the longest path a
 * run's socket takes over the limit. Its sentence, else undefined. Each run's own state under `builder-home`: a
 * build's (`<builder>/b-XXXXXXXX`), Codex's and OpenCode's intakes' (`intake-<builder>-XXXXXX`). Claude Code's runs
 * keep theirs in its home there (`claude`), shorter than any of those.
 */
export const RUN_STATES = ["opencode/b-XXXXXXXX", "intake-opencode-XXXXXX", "intake-codex-XXXXXX"];
export function egressPathTooLong(platformHome: string, os: NodeJS.Platform = platform()): string | undefined {
  if (os === "darwin") return undefined;
  const longest = Math.max(...RUN_STATES.map((own) => Buffer.byteLength(egressSocket(join(platformHome, "builder-home", ...own.split("/"))))));
  return longest > SOCKET_PATH_MAX ? tooLongWords(longest) : undefined;
}
