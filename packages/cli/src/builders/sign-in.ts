// SPDX-License-Identifier: AGPL-3.0-or-later
// Claude Code's own sign-in on this Hewn (`hewn builder sign-in claude`): a home of its own, signed in by Anthropic's
// own flow, that every Claude Code run Hewn starts (builds, talks with the builder) uses. Hewn never reads, copies or
// writes the login in it: whether Claude Code is signed in is asked of Claude Code. Codex and OpenCode run on a copy of
// your own login (cli.ts), as before.
import { DOCKER_SIGN_IN, inImage } from "./fetch.ts";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, type Stats, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DEFAULT_HOME } from "../app-dir.ts";
import { removeInside } from "../inside.ts";
import { CLAUDE_HOME_MADE, type BuilderSandboxOptions, builderSandboxAvailable, builderTools, realFolder, signInProfile, wrapBuilder } from "./sandbox.ts";

/**
 * Claude Code's home on this Hewn: its config dir (CLAUDE_CONFIG_DIR) for the sign-in and every run. Absolute and the
 * same at sign-in and at every run: Claude Code names its login after the path. `HEWN_BUILDER_HOME` puts it elsewhere
 * (the bench: one sign-in for many throwaway Hewns).
 */
export const claudeSignInHome = (platformHome: string) => (process.env.HEWN_BUILDER_HOME ? resolve(process.env.HEWN_BUILDER_HOME, "claude") : resolve(platformHome, "builder-home", "claude"));

/**
 * Claude Code's HOME on this Hewn, beside its home: a folder of Hewn's own, so what Claude Code and its children keep under
 * HOME is this Hewn's, never yours. On macOS its keychain is there (`claudeKeychain`), where Claude Code keeps its login:
 * the default keychain follows HOME, so neither the sign-in nor a run ever reaches your login keychain.
 */
export const claudeUserHome = (platformHome: string) => resolve(claudeSignInHome(platformHome), "..", "claude-user");

/** The command that signs Claude Code in. Only a terminal can run it: the web shows it to copy (`claudeSignInCommand`). */
export const SIGN_IN_COMMAND = "hewn builder sign-in claude";

const realOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The command that signs Claude Code in for this Hewn, as a terminal runs it: with this Hewn's home in front when the
 * CLI wouldn't find it by itself (HEWN_HOME set where Hewn started, not in your terminal), and Claude Code's home when
 * that's elsewhere too. The web, the terminal and `hewn doctor` all show this one.
 */
export const claudeSignInCommand = (platformHome: string) => {
  // Hewn's Docker image: from the machine that runs Docker, into Hewn's container.
  if (inImage()) return DOCKER_SIGN_IN.claude;
  const env = [
    ...(realOr(platformHome) === realOr(DEFAULT_HOME) ? [] : [`HEWN_HOME=${shArg(resolve(platformHome))}`]),
    ...(process.env.HEWN_BUILDER_HOME ? [`HEWN_BUILDER_HOME=${shArg(resolve(process.env.HEWN_BUILDER_HOME))}`] : []),
  ];
  return [...env, SIGN_IN_COMMAND].join(" ");
};

/** A path as one shell word: as it is when it's plain, else in single quotes. */
const shArg = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : shWord(p));

/** What a build or a talk says when Claude Code isn't signed in on this Hewn: where to go, and the command to run there. */
export const notSignedInWords = (platformHome: string) => `Claude Code is not signed in.\nRun this once in a terminal on the machine that runs Hewn:\n${claudeSignInCommand(platformHome)}`;

/** A build or a talk stops with this when Claude Code isn't signed in on this Hewn: retrying won't help. */
export const notSignedIn = (platformHome: string) => Object.assign(new Error(notSignedInWords(platformHome)), { unavailable: true, notSignedIn: true });

/** Signed in, as Claude Code says, but the run's login failed all the same: expired, or signed out elsewhere. */
export const signInFailed = (platformHome: string) =>
  Object.assign(new Error(`The Claude Code sign-in stopped working.\nRun this in a terminal on the machine that runs Hewn:\n${claudeSignInCommand(platformHome)}`), { unavailable: true, notSignedIn: true });

/**
 * Its sign-in due for renewal while another run's lock on that stood: one stopped partway through a renewal leaves it,
 * and Claude Code takes it over a minute or so later (traced on 2.1.339). Trying again then works: a passing fault, so
 * the build tries again (no `unavailable`), and its words are the last attempt's if none gets through.
 */
export const renewalHeld = () => Object.assign(new Error("A run that renewed the Claude Code sign-in stopped partway.\nTry again in a minute or two."), { retryAfterMs: 90_000 });

/**
 * Signed in, but `claude -p` didn't use the sign-in, and Claude Code's own help says `--bare` (which "never reads OAuth
 * credentials") is now the default for `-p`: Anthropic's announced change. Loud, so it's noticed the day it lands.
 */
export const claudeSignInIgnored = () =>
  Object.assign(new Error("This Claude Code no longer lets builds use its sign-in. Keep the Claude Code version you had until a Hewn update handles it."), { unavailable: true, signInUnused: true });

/** The Anthropic API key a run started with (Settings › AI › Runs on), refused by Anthropic. */
export const keyRefused = (said: string) =>
  Object.assign(new Error(`Anthropic refused your Anthropic secret from Settings › AI (${said.trim().slice(0, 200)}). Replace it under Models, or set Runs on to Your sign-in.`), { unavailable: true, keyRefused: true });

/** Claude Code's caches outside its config dir, under its HOME on this Hewn (`userHome`): its runs read them, and write them on Linux. */
export const claudeCachesIn = (userHome: string) => [join(userHome, ...(platform() === "darwin" ? ["Library", "Caches"] : [".cache"]), "claude-cli-nodejs")];
export const claudeCaches = (platformHome: string) => claudeCachesIn(claudeUserHome(platformHome));

/** A login in the environment (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`…): never Claude Code's on this Hewn. */
const LOGIN_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIALS?|HEADERS)$/;
/**
 * Claude Code on this Hewn: its home (CLAUDE_CONFIG_DIR) and its HOME there, on its sign-in: `base` is the rest of its
 * environment, without any login in it.
 */
export const claudeEnv = (platformHome: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(base).filter(([k]) => !LOGIN_ENV.test(k))),
  HOME: claudeUserHome(platformHome),
  CLAUDE_CONFIG_DIR: claudeSignInHome(platformHome),
});

/**
 * macOS: Claude Code's keychain on this Hewn, under its HOME (`claudeUserHome`), where Claude Code keeps its login. A
 * keychain file named login.keychain-db there would be taken for a login keychain (it wouldn't unlock with its own
 * password once locked, and the system would ask you for one), so the keychain is claude.keychain-db, and
 * login.keychain-db beside it is a link to it: the default keychain under that HOME, where Claude Code's first save goes.
 */
export const claudeKeychainDir = (platformHome: string) => join(claudeUserHome(platformHome), "Library", "Keychains");
export const CLAUDE_KEYCHAIN_NAME = "claude.keychain-db";
export const claudeKeychainFile = (platformHome: string) => join(claudeKeychainDir(platformHome), CLAUDE_KEYCHAIN_NAME);
const claudeKeychainLink = (platformHome: string) => join(claudeKeychainDir(platformHome), "login.keychain-db");
/**
 * The service of the item in your login keychain that holds the password of Claude Code's keychain on this Hewn. Its
 * account: the builder home the keychain is in (`HEWN_BUILDER_HOME`, else the Hewn home's), so Hewns sharing one share
 * its item, and one with a builder home of its own never touches another's.
 */
export const CLAUDE_KEYCHAIN_SERVICE = "hewn-claude-keychain";
export const keychainAccount = (platformHome: string) => {
  // Its real path, the same whether or not the folder is there yet (or still): the nearest one that is, resolved.
  const home = resolve(claudeSignInHome(platformHome), "..");
  const rest: string[] = [];
  for (let at = home; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest);
    } catch {
      if (dirname(at) === at) return home;
      rest.unshift(basename(at));
    }
  }
};
/** A word for `security -i`'s line parser: in double quotes, its backslashes and quotes escaped. */
const secWord = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;
export interface SecurityAnswer {
  status: number | null;
  stdout: string;
  stderr: string;
}
/**
 * `security`, run by Hewn. `keychainOf`: a call on Claude Code's keychain on that Hewn (unlock, settings, make), run in a
 * sandbox that reaches that keychain's folder and no other keychain file, so a path swapped under Hewn can't lead it to
 * yours. Calls on its password name your login keychain by its path (`yourLoginKeychain`), so no other keychain on your
 * search list is ever asked.
 */
export type SecurityRun = (args: string[], o?: { input?: string; keychainOf?: string }) => Promise<SecurityAnswer>;
/** Your login keychain, named in every call on the password of Claude Code's keychain on this Hewn. */
const yourLoginKeychain = () => join(userInfo().homedir, "Library", "Keychains", "login.keychain-db");
/** Your Keychains folders: $HOME's and your account's (they differ when HOME is set elsewhere). */
const yourKeychains = () => [...new Set([homedir(), userInfo().homedir])].map((h) => join(h, "Library", "Keychains"));
/**
 * Its sandbox for a call on Claude Code's keychain on this Hewn: of your keychains, that keychain's folder alone (the
 * system's own stay readable to it). A path a run swapped under Hewn (a link to yours) isn't followed out of it.
 */
export const claudeKeychainSandbox = (platformHome: string): BuilderSandboxOptions => ({ workspace: claudeKeychainDir(platformHome), platformRoot: platformHome, ownState: [], denyKeychain: true, claudeKeychain: claudeKeychainDir(platformHome) });
/**
 * `security`, never interactive, never blocking Hewn (a timeout ends it). Refused inside the test runner unless
 * `HEWN_TEST_KEYCHAIN=1`: a test that reached the real Keychain could put a password prompt on your screen.
 */
export const realSecurity: SecurityRun = (args, o = {}) => {
  if (process.env.NODE_TEST_CONTEXT && process.env.HEWN_TEST_KEYCHAIN !== "1") throw new Error("a test reached the real Keychain (set HEWN_TEST_KEYCHAIN=1 to allow it)");
  const { command, args: argv } = o.keychainOf ? wrapBuilder("/usr/bin/security", args, claudeKeychainSandbox(o.keychainOf)) : { command: "/usr/bin/security", args };
  const env = { PATH: "/usr/bin:/bin", HOME: o.keychainOf ? claudeUserHome(o.keychainOf) : homedir(), USER: process.env.USER ?? userInfo().username };
  return new Promise((done) => {
    const child = execFile(command, argv, { encoding: "utf8", env, timeout: 20_000 }, (e, stdout, stderr) =>
      done({ status: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : null) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }),
    );
    child.stdin?.on("error", () => {
      // It ended before reading its input: its answer says why.
    });
    child.stdin?.end(o.input ?? "");
  });
};
let security: SecurityRun = realSecurity;
/** For tests: the `security` Hewn runs (a fake keychain). Returns the one it replaced. */
export function useSecurity(run: SecurityRun): SecurityRun {
  const was = security;
  security = run;
  return was;
}
/** `security -i` ran its line: no error said (its exit status says nothing for a failed command). */
const ok = (r: SecurityAnswer) => r.status === 0 && !/error|returned|not correct|could not|canceled|UNIX\[/i.test(r.stderr);

/** The keychain's password, read once per Hewn process: your login keychain is asked as rarely as can be. */
const passwords = new Map<string, string>();
/** For tests: forget what this process kept (as a Hewn started anew). */
export const forgetKeychainPasswords = () => passwords.clear();

/** Claude Code's keychain on this Hewn couldn't be opened, or isn't intact (its link, its password): sign in again. */
export const keychainBroken = (platformHome: string) =>
  Object.assign(new Error(`The Claude Code keychain is damaged.\nRun this in a terminal on the machine that runs Hewn:\n${claudeSignInCommand(platformHome)}`), { unavailable: true, notSignedIn: true });

/** Its keychain's folder holds what Hewn didn't make (a link, another file in the keychain's place): Hewn leaves it alone. */
export const keychainForeign = (platformHome: string) =>
  Object.assign(new Error(`The Claude Code keychain folder holds files from elsewhere.\nRun this in a terminal on the machine that runs Hewn to see what to do:\n${claudeSignInCommand(platformHome)}`), {
    unavailable: true,
    notSignedIn: true,
  });

/** The Keychain didn't answer (a timeout, an error that isn't "not there" or "wrong password"): nothing Hewn can tell is wrong. */
// A passing fault, like renewalHeld: the build tries again.
export const keychainUnclear = () => Object.assign(new Error("The Keychain didn't answer when the Claude Code keychain was opened.\nTry again in a moment."), { retryAfterMs: 10_000 });

/**
 * "open": there, intact and unlocked; "missing": none yet (never signed in); "broken": Hewn's own but not intact (the
 * sign-in makes it again); "foreign": its folder holds what Hewn didn't make, which Hewn never touches; "unclear": the
 * Keychain didn't answer (nothing is made again for that).
 */
export type KeychainState = "open" | "missing" | "broken" | "foreign" | "unclear";

/**
 * The folders Claude Code's keychain is in, from its HOME on this Hewn down (claude-user, Library, Keychains): "own" when
 * each is a real folder, never a link, at its real place in builder-home; "none" when one isn't there yet; else
 * "foreign". Nothing in them is made, removed or unlocked unless they're "own".
 */
function keychainFolders(platformHome: string): "own" | "none" | "foreign" {
  let p = dirname(claudeSignInHome(platformHome));
  let real: string;
  try {
    real = realpathSync(p);
  } catch {
    return "none";
  }
  for (const name of ["claude-user", "Library", "Keychains"]) {
    p = join(p, name);
    real = join(real, name);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return "none";
    if (st.isSymbolicLink() || !st.isDirectory() || realpathSync(p) !== real) return "foreign";
  }
  return "own";
}

/**
 * Its two entries, each as Hewn makes them or not there: claude.keychain-db a file, login.keychain-db a link to it.
 * "foreign": either is anything else.
 */
function keychainEntries(platformHome: string): "both" | "none" | "partial" | "foreign" {
  const file = lstatSync(claudeKeychainFile(platformHome), { throwIfNoEntry: false });
  const link = lstatSync(claudeKeychainLink(platformHome), { throwIfNoEntry: false });
  if (file && !file.isFile()) return "foreign";
  if (link && !(link.isSymbolicLink() && readlinkSync(claudeKeychainLink(platformHome)) === CLAUDE_KEYCHAIN_NAME)) return "foreign";
  return file && link ? "both" : !file && !link ? "none" : "partial";
}

/**
 * Its keychain and link removed, only where Hewn can tell both folders and entries are its own (else false, nothing
 * removed). Each is unlinked, never followed: a link goes, not what it points at.
 */
function removeKeychainFiles(platformHome: string): boolean {
  if (keychainFolders(platformHome) !== "own" || keychainEntries(platformHome) === "foreign") return false;
  try {
    for (const p of [claudeKeychainLink(platformHome), claudeKeychainFile(platformHome)]) if (lstatSync(p, { throwIfNoEntry: false })) unlinkSync(p);
    // The keychain's lock files (`.fl…`), plain files only.
    const dir = claudeKeychainDir(platformHome);
    for (const f of readdirSync(dir)) if (/^\.fl[0-9A-Fa-f]+$/.test(f) && lstatSync(join(dir, f)).isFile()) unlinkSync(join(dir, f));
  } catch {
    // Something else there since the check (a folder can't be unlinked): not Hewn's to remove.
    return false;
  }
  return true;
}

/** `security`'s word for a wrong keychain password. */
const WRONG_PASSWORD = /passphrase you entered is not correct|-25293\b/;

/**
 * Claude Code's keychain on this Hewn (macOS), checked and unlocked before every Claude Code run on the sign-in and
 * before the sign-in, so Claude Code is never started where its save could fall through to a keychain that asks you
 * for a password: its folders and entries Hewn's own, and unlocked with its password (`-p`, from Hewn, in a sandbox of
 * that keychain's folder alone), set again never to lock by itself (a run could have changed that). Hewn opens the
 * keychain and never reads what's in it. Elsewhere: "open" (Claude Code keeps its login as a file in its home).
 */
export async function claudeKeychain(platformHome: string): Promise<KeychainState> {
  if (platform() !== "darwin") return "open";
  const folders = keychainFolders(platformHome);
  if (folders === "foreign") return "foreign";
  const entries = folders === "own" ? keychainEntries(platformHome) : "none";
  if (entries === "foreign") return "foreign";
  if (entries === "none") return "missing";
  if (entries === "partial") return "broken";
  const file = claudeKeychainFile(platformHome);
  const account = keychainAccount(platformHome);
  // The password this process kept, then the one in your login keychain: a sign-in in the terminal may have made the
  // keychain afresh since.
  for (const kept of [passwords.get(account), undefined]) {
    let pw = kept;
    if (!pw) {
      const r = await security(["find-generic-password", "-s", CLAUDE_KEYCHAIN_SERVICE, "-a", account, "-w", yourLoginKeychain()]);
      // 44: no such item. Anything else (a timeout, another error) says nothing about the keychain.
      if (r.status === 44) return "broken";
      if (r.status !== 0 || !r.stdout.trim()) return "unclear";
      pw = r.stdout.trim();
      passwords.set(account, pw);
    }
    // Through `security -i` on stdin, so the password never appears in process arguments.
    const unlocked = await security(["-i"], { input: `unlock-keychain -p ${secWord(pw)} ${secWord(file)}\n`, keychainOf: platformHome });
    if (ok(unlocked)) return ok(await security(["set-keychain-settings", file], { keychainOf: platformHome })) ? "open" : "unclear";
    passwords.delete(account);
    if (!WRONG_PASSWORD.test(unlocked.stderr)) return "unclear";
    if (!kept) return "broken";
  }
  return "broken";
}

/**
 * Claude Code's keychain on this Hewn made afresh (the sign-in, when it's missing or not intact): a random password kept
 * in your login keychain under `CLAUDE_KEYCHAIN_SERVICE`, the keychain made with it (never locking by itself), and the
 * link to it. What was there goes, and only where Hewn can tell it's its own ("foreign" otherwise, nothing touched): a
 * broken keychain held no login Claude Code could use.
 */
export async function makeClaudeKeychain(platformHome: string): Promise<KeychainState> {
  if (platform() !== "darwin") return "open";
  if (keychainFolders(platformHome) === "foreign") return "foreign";
  const dir = claudeKeychainDir(platformHome);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!removeKeychainFiles(platformHome)) return "foreign";
  const file = claudeKeychainFile(platformHome);
  const account = keychainAccount(platformHome);
  passwords.delete(account);
  const pw = randomBytes(24).toString("base64url");
  if (!ok(await security(["-i"], { input: `add-generic-password -U -s ${secWord(CLAUDE_KEYCHAIN_SERVICE)} -a ${secWord(account)} -l "Hewn: Claude Code's keychain" -w ${secWord(pw)} ${secWord(yourLoginKeychain())}\n` }))) return "unclear";
  if (!ok(await security(["-i"], { input: `create-keychain -p ${secWord(pw)} ${secWord(file)}\n`, keychainOf: platformHome }))) return "unclear";
  // No lock on sleep, none after a while: a run never meets a locked keychain.
  if (!ok(await security(["set-keychain-settings", file], { keychainOf: platformHome }))) return "unclear";
  symlinkSync(CLAUDE_KEYCHAIN_NAME, claudeKeychainLink(platformHome));
  return claudeKeychain(platformHome);
}

/** The fact when Claude Code's keychain folder holds what Hewn didn't make: one line (doctor shows its fix beside it). */
export const keychainForeignFact = (platformHome: string) => `The Claude Code keychain folder (${claudeKeychainDir(platformHome)}) holds files from elsewhere.`;

/** What Hewn tells you when Claude Code's keychain folder holds what Hewn didn't make: in the terminal only, the fact, then what to do. */
export const keychainForeignHelp = (platformHome: string) => `${keychainForeignFact(platformHome)}\nMove those files away, then run:\n${claudeSignInCommand(platformHome)}`;

/**
 * Uninstall: Claude Code's keychain on this Hewn and its link, where Hewn can tell they're its own, and its password in
 * your login keychain. Throws when the password stays (the Keychain didn't answer), or, having removed the password,
 * when its folder holds what Hewn didn't make.
 */
export async function removeClaudeKeychain(platformHome: string) {
  if (platform() !== "darwin") return;
  passwords.delete(keychainAccount(platformHome));
  const removed = keychainFolders(platformHome) === "none" || removeKeychainFiles(platformHome);
  const deleted = await security(["delete-generic-password", "-s", CLAUDE_KEYCHAIN_SERVICE, "-a", keychainAccount(platformHome), yourLoginKeychain()]);
  // 44: it wasn't there.
  if (deleted.status !== 0 && deleted.status !== 44) throw new Error(`The Keychain didn't answer when the password of the Claude Code keychain was removed.\nRemove "Hewn: Claude Code's keychain" in Keychain Access.`);
  if (!removed) throw new Error(`The Claude Code keychain folder (${claudeKeychainDir(platformHome)}) holds files from elsewhere.\nRemove those files yourself.`);
}

/** A home a run replaced with a link (or a file) is removed, never followed: Claude Code is then not signed in. */
export function unlinkReplacedHome(home: string) {
  const st = lstatSync(home, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) rmSync(home, { force: true });
}

export interface CliAnswer {
  code: number;
  stdout: string;
  stderr: string;
  /** Stopped after `ASK_MS` with no answer. */
  timedOut?: boolean;
}
export type AskCli = (command: string, args: string[], env: NodeJS.ProcessEnv, confine?: BuilderSandboxOptions) => Promise<CliAnswer>;
/**
 * Claude Code asked a question (never a synchronous wait: Hewn keeps serving meanwhile), confined like its runs where
 * the machine can (`confine`): it reads the home its runs write. Started in that sandbox's workspace: Claude Code won't
 * start in a folder it can't read, and the sandbox closes the rest.
 */
export const askCli: AskCli = (cmd, argv, env, confine) =>
  new Promise((done) => {
    const { command, args } = confine && builderSandboxAvailable().ok ? wrapBuilder(cmd, argv, confine) : { command: cmd, args: argv };
    execFile(command, args, { env, cwd: confine?.workspace ?? tmpdir(), encoding: "utf8", timeout: ASK_MS }, (e, stdout, stderr) =>
      done({
        code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        ...((e as { killed?: boolean } | null)?.killed ? { timedOut: true } : {}),
      }),
    );
  });
const ASK_MS = 20_000;

/** The sandbox Claude Code runs in for a question about its home: its runs' own, the home its only workspace. */
export const signInConfine = (platformHome: string): BuilderSandboxOptions => {
  const home = claudeSignInHome(platformHome);
  return { workspace: home, platformRoot: platformHome, ownState: [home], shared: claudeCaches(platformHome), denyKeychain: true, claudeKeychain: claudeKeychainDir(platformHome), ...builderTools("claude") };
};

/** What Claude Code said lately, by home: the Inbox and Settings › AI ask often, Claude Code takes a moment to answer. */
const said = new Map<string, { at: number; signedIn: Promise<boolean | undefined> }>();
const SAID_MS = 30_000;

/**
 * Whether Claude Code is signed in on this Hewn, as `claude auth status --json` says in its home (kept for half a minute;
 * `fresh` asks again). `undefined`: can't tell (it didn't answer).
 */
export function claudeSignedIn(platformHome: string, ask: AskCli = askCli, fresh = ask !== askCli): Promise<boolean | undefined> {
  const home = claudeSignInHome(platformHome);
  const kept = said.get(home);
  // In Hewn's Docker image the sign-in runs in another process (docker compose exec) while the web waits for it: asked again sooner.
  if (!fresh && kept && Date.now() - kept.at < (inImage() ? 4_000 : SAID_MS)) return kept.signedIn;
  // Nothing tidied here: this may be the terminal's process (`hewn doctor`, `hewn builder status`), which can't see the
  // service's live runs. What could answer for it (its settings) is Hewn's, put back before every run.
  const signedIn = askSignedIn(platformHome, ask);
  said.set(home, { at: Date.now(), signedIn });
  return signedIn;
}

/** Why Claude Code's last answer about its sign-in, by home, said neither yes nor no: in its own words where it gave any. */
const unclear = new Map<string, string>();

/** What Claude Code answered when it didn't say whether it's signed in on this Hewn (the last time it was asked). */
export const claudeSignInUnclear = (platformHome: string): string | undefined => unclear.get(claudeSignInHome(platformHome));

/** `claude auth status --json`'s answer: its JSON, even with a line of its own around it (an organisation's notice, say). */
function statusAnswer(stdout: string): { loggedIn?: unknown } | undefined {
  for (const text of [stdout, stdout.slice(stdout.indexOf("{"), stdout.lastIndexOf("}") + 1)]) {
    try {
      const j = JSON.parse(text);
      if (j && typeof j === "object") return j;
    } catch {
      // Not its JSON.
    }
  }
  return undefined;
}

/** Whether `claude auth status --json` says Claude Code is signed in, in its home on this Hewn. Undefined: it didn't say (`unclear` says why). */
async function askSignedIn(platformHome: string, ask: AskCli): Promise<boolean | undefined> {
  const home = claudeSignInHome(platformHome);
  unclear.delete(home);
  unlinkReplacedHome(home);
  if (!existsSync(home)) return false;
  // Its keychain first (macOS): never asked where it isn't there, Hewn's own, intact and unlocked.
  const keychain = await claudeKeychain(platformHome);
  if (keychain === "unclear") {
    unclear.set(home, "the Keychain didn't answer");
    return undefined;
  }
  if (keychain !== "open") return false;
  const r = await ask("claude", ["auth", "status", "--json"], claudeEnv(platformHome, { PATH: process.env.PATH, USER: process.env.USER ?? userInfo().username }), signInConfine(platformHome));
  const j = statusAnswer(r.stdout);
  if (j && typeof j.loggedIn === "boolean") return j.loggedIn;
  const said = `${r.stderr}\n${r.stdout}`.split("\n").map((l) => l.trim()).find(Boolean);
  unclear.set(home, r.timedOut ? `no answer in ${ASK_MS / 1000} s` : said ? `it said: ${said.slice(0, 200)}` : `it ended with ${r.code} and said nothing`);
  return undefined;
}


/**
 * Claude Code's homes as they were up to 0.4.13: one per build (`builder-home/claude/<build>`) and per talk
 * (`builder-home/intake-claude`), each with a copy of your login for a run; and runs' own folders a crash left (the key a
 * run on your key had). Removed when Hewn starts: no run is going then.
 */
export function removeOldClaudeHomes(platformHome: string) {
  const root = join(platformHome, "builder-home");
  rmSync(join(root, "intake-claude"), { recursive: true, force: true });
  rmSync(join(root, "claude-runs"), { recursive: true, force: true });
  const claude = join(root, "claude");
  if (!lstatSync(claude, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const b of readdirSync(claude)) if (/^b-[0-9a-f]+$/.test(b)) rmSync(join(claude, b), { recursive: true, force: true });
}

/** Anthropic's Commercial Terms, which running Claude Code in a product falls under. */
export const CLAUDE_TERMS_URL = "https://www.anthropic.com/legal/commercial-terms";
export const CLAUDE_TERMS_ASK = `Hewn runs Claude Code to build your apps. Running Claude Code in a product falls under Anthropic's Commercial Terms:\n  ${CLAUDE_TERMS_URL}\nAccept them for this Hewn? [y/N] `;

export interface SignInIO {
  print: (line: string) => void;
}
/** A program on PATH, by its full path (undefined: not there). */
const onPath = (bin: string) =>
  (process.env.PATH ?? "")
    .split(":")
    .filter(Boolean)
    .map((d) => join(d, bin))
    .find((p) => {
      try {
        accessSync(p, constants.X_OK);
        return statSync(p).isFile();
      } catch {
        return false;
      }
    });

/**
 * Claude Code's sign-in as Hewn starts it (`claude`: its full path): on macOS in a sandbox that closes your Keychains
 * folder, so a link a run's leftover process put in its keychain's place can't lead its save to yours. Everything else
 * stays open to it: your browser, the network, its home.
 */
export const signInCommand = (claude: string, args: string[]) =>
  platform() === "darwin" ? { command: "/usr/bin/sandbox-exec", args: ["-p", signInProfile(yourKeychains()), claude, ...args] } : { command: claude, args };

/** Claude Code's own sign-in (`claude`: its full path), attached to this terminal and started in its home on this Hewn (never your current folder); its exit code (127: it didn't start). */
export type RunAttached = (claude: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => Promise<number>;
export const runAttached: RunAttached = (claude, args, env, cwd) =>
  new Promise((done) => {
    const signIn = signInCommand(claude, args);
    const child = spawn(signIn.command, signIn.args, { env, cwd, stdio: "inherit" });
    child.once("error", () => done(127));
    child.once("close", (code) => done(code ?? 1));
  });

/**
 * `hewn builder sign-in claude`: Claude Code's own sign-in (`claude auth login`), run in this terminal with its home on
 * this Hewn in place of yours. The login is made by Anthropic's flow and stays there; Hewn never sees it. `extra`: Claude
 * Code's own options (`--console`, `--sso`, `--email`). Your own Claude Code stays signed in as it is.
 */
export async function claudeSignIn(platformHome: string, o: { io: SignInIO; extra?: string[]; run?: RunAttached; ask?: AskCli; find?: (bin: string) => string | undefined }): Promise<boolean> {
  // Before anything changes: without Claude Code there's nothing to sign in with, and its login on this Hewn stays.
  const claude = (o.find ?? onPath)("claude");
  if (!claude) {
    o.io.print("✖ claude isn't on PATH: install Claude Code first.");
    return false;
  }
  const home = claudeSignInHome(platformHome);
  unlinkReplacedHome(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  realFolder(home);
  o.io.print(`Claude Code signs in for this Hewn, in a home of its own (${home}); your own Claude Code stays signed in as it is.`);
  o.io.print(`Running claude auth login${o.extra?.length ? ` ${o.extra.join(" ")}` : ""}:\n`);
  // Its keychain on this Hewn (macOS), made afresh, unlocked: where its login goes. Whatever a run may have left in its
  // place goes; never one whose folder holds what Hewn didn't make.
  const keychain = await makeClaudeKeychain(platformHome);
  if (keychain !== "open") {
    o.io.print(keychain === "foreign" ? `✖ ${keychainForeignHelp(platformHome)}` : keychain === "unclear" ? `✖ The Keychain didn't answer just now.\nTry again:\n${claudeSignInCommand(platformHome)}` : "✖ The Claude Code keychain couldn't be made.\nRun hewn doctor.");
    return false;
  }
  const code = await (o.run ?? runAttached)(claude, ["auth", "login", ...(o.extra ?? [])], claudeEnv(platformHome, process.env), home);
  if (code !== 0) {
    // Its keychain was made afresh for this sign-in: whatever login was there is gone.
    o.io.print(`\n✖ The sign-in didn't finish${code === 127 ? ` because ${claude} didn't start` : ""}.\nBuilds stop until you sign Claude Code in again:\n${claudeSignInCommand(platformHome)}`);
    return false;
  }
  const ok = await claudeSignedIn(platformHome, o.ask, true);
  if (ok === undefined) {
    o.io.print(`\n✖ It isn't clear whether the sign-in took: asked, Claude Code didn't answer yes or no (${claudeSignInUnclear(platformHome)}).`);
    o.io.print(`  Ask again with hewn builder status.\n  If the answer is still unclear, run hewn doctor.\n  If hewn doctor says Claude Code is not signed in, run:\n  ${claudeSignInCommand(platformHome)}`);
    return false;
  }
  o.io.print(ok ? "\n✔ Claude Code is signed in." : `\n✖ Claude Code is not signed in.\nTry again:\n${claudeSignInCommand(platformHome)}`);
  return ok;
}

/**
 * The `claude -p` tripwire, read from `claude --help`: `--bare` (which "never reads OAuth credentials") is announced
 * as the future default for `-p`. A `--no-bare` option, or `--bare`'s own text calling itself the default, means runs
 * on the sign-in would stop. Why, or undefined when nothing says so.
 */
export function claudeBareDefault(help: string): string | undefined {
  if (/(^|\s)--no-bare\b/.test(help)) return "Claude Code has a --no-bare option, so `claude -p` runs without the sign-in unless told otherwise";
  // The option's own text: from its line to the next option's (options sit two spaces in; their text further).
  const bare = /^ {1,4}--bare\b[\s\S]*?(?=^ {1,4}-|(?![\s\S]))/m.exec(help)?.[0] ?? "";
  if (/\bdefault\b/i.test(bare)) return "Claude Code's help says --bare is the default, so `claude -p` may run without the sign-in";
  return undefined;
}

/** Claude Code retrying a request Anthropic refused as unauthenticated (401): its sign-in or key won't do. */
export const claudeAuthRefused = (e: any) => e?.type === "system" && e.subtype === "api_retry" && e.error_status === 401;

/** Where Claude Code keeps a run's sessions in its home: under projects/, its working folder with every character but letters and digits a dash. */
export const claudeSessionsDir = (home: string, cwd: string) => join(home, "projects", realFolderPath(cwd).replace(/[^a-zA-Z0-9]/g, "-"));
const realFolderPath = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** A path as one word for `sh`, which runs Claude Code's `apiKeyHelper`. */
const shWord = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;

export interface ClaudeRun {
  /** Claude Code's home on this Hewn (CLAUDE_CONFIG_DIR). */
  home: string;
  /** Its HOME on this Hewn (`claudeUserHome`): its keychain (macOS) and caches. */
  userHome: string;
  /** The run's own folder: its temp folder, Hewn's proxy socket (Linux), the key it runs on. Removed after the run. */
  own: string;
  /** Its folder of sessions in the home: the one part of the home it may write (a build's, kept between attempts). */
  sessions: string;
  /** `--settings`: hooks off; on the key, `apiKeyHelper` reads it from a file in the run's own folder. */
  settings: string;
  /** Whether it runs on the owner's Anthropic key (Settings › AI › Runs on) rather than the sign-in. */
  onKey: boolean;
  env: NodeJS.ProcessEnv;
  /** The run's failure in the owner's words, when it was about the sign-in or the key; else as it was. */
  failed: (e: unknown, said: string | undefined) => Promise<unknown>;
  done: () => void;
}

/**
 * What stays in Claude Code's home between runs on Linux, each as what it is: its account (a file), the sessions (a
 * folder), its login and a new one not yet renamed into place (files), its locks (folders) and their owner records
 * (files). Claude Code handles those itself, a lock a stopped run left included (`clearDeadLocks` aside).
 */
const claudeHomeKept = (name: string, st: Stats) =>
  name === ".claude.json" || name.startsWith(".credentials.json") ? st.isFile() : name === "projects" ? st.isDirectory() : /\.lock$/.test(name) ? st.isDirectory() || st.isFile() : /\.lock\./.test(name) && st.isFile();
/**
 * Linux, where a run on the sign-in may write in Claude Code's home: what a run left there goes, all but what Hewn keeps
 * (`claudeHomeKept`), and that too where something else is in its place (a link, a pipe, a folder at a file's name: each
 * goes as itself, never followed). What could act as settings or code is made again as Hewn makes it (`CLAUDE_HOME_MADE`),
 * so a run's read-only bind always applies. Only with none of this Hewn's Claude Code runs live (`tidyClaudeHome`).
 */
export function clearClaudeHome(home: string) {
  for (const f of readdirSync(home)) {
    if (f in CLAUDE_HOME_MADE) continue;
    const st = lstatSync(join(home, f), { throwIfNoEntry: false });
    if (st && !claudeHomeKept(f, st)) removeInside(home, join(home, f));
  }
  for (const [name, content] of Object.entries(CLAUDE_HOME_MADE)) {
    const p = join(home, name);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st && !(content === null ? st.isDirectory() : st.isFile())) removeInside(home, p);
    if (content !== null) writeFileSync(p, content, { mode: 0o600 });
    else {
      mkdirSync(p, { recursive: true, mode: 0o700 });
      for (const f of readdirSync(p)) removeInside(home, join(p, f));
    }
  }
}

/** A lock older than this is abandoned (Claude Code takes one over after a minute or so). */
const LOCK_ABANDONED_MS = 10 * 60_000;
/**
 * Claude Code's locks in its home that it can't take over itself (it does by their birth time): one born in the future
 * (a run can set a birth time) or abandoned long ago (`LOCK_ABANDONED_MS`), by the folder's birth time or the one its owner
 * record names. Removed as themselves, never followed, and said in Hewn's log; a folder with something in it is said and
 * left. Only with none of this Hewn's Claude Code runs live (`tidyClaudeHome`).
 */
export function clearDeadLocks(home: string, o: { now?: number; log?: (line: string) => void; bornAt?: (p: string, st: Stats) => number } = {}) {
  const now = o.now ?? Date.now();
  const log = o.log ?? ((l: string) => console.error(`[${new Date().toISOString()}] ${l}`));
  const bornAt = o.bornAt ?? ((_p: string, st: Stats) => st.birthtimeMs || st.mtimeMs);
  for (const name of [".oauth_refresh.lock", ".storage-write.lock"]) {
    const p = join(home, name);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) continue;
    const owner = join(home, `${name}.owner`);
    let named: number | undefined;
    try {
      if (lstatSync(owner, { throwIfNoEntry: false })?.isFile()) named = Number(JSON.parse(readFileSync(owner, "utf8")).lockBirthtimeMs) || undefined;
    } catch {
      // Not a record Hewn can read: the folder's own birth time says.
    }
    const born = bornAt(p, st);
    const future = [born, named ?? 0].some((t) => t > now + 60_000);
    if (!future && born > now - LOCK_ABANDONED_MS) continue;
    const why = future ? "born in the future" : "abandoned";
    try {
      if (st.isDirectory()) rmdirSync(p);
      else unlinkSync(p);
      if (lstatSync(owner, { throwIfNoEntry: false })) unlinkSync(owner);
      log(`Claude Code: removed its lock ${p} (${why}), which kept its runs from renewing their sign-in`);
    } catch (e) {
      log(`Claude Code: its lock ${p} is ${why} but couldn't be removed (${(e as Error).message}): its runs may not renew their sign-in until it's gone`);
    }
  }
}

/** Claude Code's runs live in this process, by their home's real path. */
const liveRuns = new Map<string, number>();
/**
 * Before a run, in the process that starts them (the server, never the terminal's, which can't see them): with none of
 * this Hewn's Claude Code runs live, its dead locks go (`clearDeadLocks`) and, on Linux, what a run left in its home
 * (`clearClaudeHome`). A bench runs several Hewn processes on one home: what Hewn keeps there (its login, its locks) is
 * all a live run needs.
 */
function tidyClaudeHome(home: string) {
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory() || liveRuns.get(realpathSync(home))) return;
  clearDeadLocks(home);
  if (platform() !== "darwin") clearClaudeHome(home);
}

/**
 * A Claude Code run on this Hewn (a build's attempt, a talk): in its home there, on its sign-in, or on the owner's
 * Anthropic key (`apiKey`, Settings › AI › Runs on). The key is never in the environment, where other programs of yours
 * can read it: it's a file only this run's sandbox can read, which Claude Code's `apiKeyHelper` prints. `base`: the rest
 * of its environment. Throws `notSignedIn` when it's to run on the sign-in and it was never signed in there.
 */
export async function claudeRunIn(platformHome: string, workspace: string, runId: string, base: NodeJS.ProcessEnv, apiKey?: string, o: { keepSessions?: boolean } = {}): Promise<ClaudeRun> {
  const home = claudeSignInHome(platformHome);
  unlinkReplacedHome(home);
  if (!apiKey) {
    if (!existsSync(home)) throw notSignedIn(platformHome);
    // Its keychain (macOS), checked and unlocked: Claude Code never starts where a save could reach a keychain that asks
    // you for a password. On your key a run never reaches a keychain (`security` is closed to it), so none is touched.
    const keychain = await claudeKeychain(platformHome);
    if (keychain === "missing") throw notSignedIn(platformHome);
    if (keychain === "broken") throw keychainBroken(platformHome);
    if (keychain === "foreign") throw keychainForeign(platformHome);
    if (keychain === "unclear") throw keychainUnclear();
  }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Live from here until `done`: on Linux, what a run left in the home goes when none is (`clearClaudeHome`).
  tidyClaudeHome(home);
  let live: string | undefined = realpathSync(home);
  const own = join(platformHome, "builder-home", "claude-runs", runId);
  rmSync(own, { recursive: true, force: true });
  mkdirSync(own, { recursive: true, mode: 0o700 });
  const sessions = claudeSessionsDir(home, workspace);
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  let settings: Record<string, unknown> = { disableAllHooks: true };
  if (apiKey) {
    const file = join(own, "anthropic-key");
    writeFileSync(file, apiKey, { mode: 0o600, flag: "wx" });
    settings = { ...settings, apiKeyHelper: `/bin/cat ${shWord(file)}` };
  }
  // Nothing awaited since the clear above: no other run started in between.
  liveRuns.set(live, (liveRuns.get(live) ?? 0) + 1);
  return {
    home,
    own,
    sessions,
    settings: JSON.stringify(settings),
    onKey: !!apiKey,
    userHome: claudeUserHome(platformHome),
    env: claudeEnv(platformHome, base),
    failed: async (e, said) => {
      if (!said) return e;
      if (apiKey && /invalid (x-)?api[ -]key|invalid_api_key|authentication_(error|failed)|\b401\b/i.test(said)) return keyRefused(said);
      if (!apiKey && /holding the refresh lock|oauth_refresh_lock_timeout/i.test(said)) return renewalHeld();
      if (apiKey || !/not logged in|please run \/login|couldn't verify your sign-in|oauth token|token (has )?(been )?(revoked|expired)|authentication_(error|failed)|\b401\b/i.test(said)) return e;
      const signed = await claudeSignedIn(platformHome, askCli, true);
      if (signed === false) return notSignedIn(platformHome);
      // Signed in, as Claude Code says, yet `-p` didn't use it: the announced `--bare` default, else an expired sign-in.
      const help = await new Promise<string | undefined>((done) => execFile("claude", ["--help"], { encoding: "utf8", timeout: 20_000 }, (err, out) => done(err ? undefined : out)));
      return help && claudeBareDefault(help) ? claudeSignInIgnored() : signInFailed(platformHome);
    },
    done: () => {
      if (live) liveRuns.set(live, liveRuns.get(live)! - 1);
      live = undefined;
      rmSync(own, { recursive: true, force: true });
      if (!o.keepSessions) rmSync(sessions, { recursive: true, force: true });
    },
  };
}
