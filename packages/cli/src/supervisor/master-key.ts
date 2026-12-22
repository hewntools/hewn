// SPDX-License-Identifier: AGPL-3.0-or-later
// The secrets master key: generated once per Hewn home, kept outside it. The supervisor hands it
// to workerd at start; Hewn's own data dir only ever holds ciphertext.
//   macOS: the login Keychain (service "hewn-master", account = the home's real path)
//   Linux: libsecret via `secret-tool` when a keyring actually answers (a desktop session), else a
//          0600 file next to the data (<home>/master.key) — see the self-host threat model.
//   Any:   handed in at start (`given`): the file HEWN_SECRETS_KEY_FILE names (a container's secret), or
//          HEWN_SECRETS_KEY itself; read once, held in memory, never written anywhere by Hewn.
// A home keeps the place its key is in: one with a master.key file goes on using it, even if a
// keyring turns up later (a new key there couldn't decrypt the secrets the old one encrypted).
// A new key is made only for a home that holds no secrets yet: one that holds some and has no key
// doesn't start, so they are never made unreadable without the owner's word. A handed-in key is checked
// the same way: one that isn't the home's (it opens none of its secrets, or not the check value the
// home keeps of it in secrets-key.json) doesn't start until the owner says it's the home's new key.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STORAGE_KEYS } from "./format.ts";

export type KeySource = "keychain" | "libsecret" | "file" | "given";

const SERVICE = "hewn-master";
const fresh = () => randomBytes(32).toString("base64");

/** Where each source keeps the key, for the messages. */
const WHERE: Record<KeySource, string> = {
  keychain: "in the macOS Keychain",
  libsecret: "in the desktop keyring",
  file: "in master.key",
  given: "handed in",
};

interface Store {
  /** The key, or undefined when none is there. Throws when it can't tell (a locked Keychain, a keyring that won't answer). */
  read(): string | undefined;
  store(key: string): void;
}

/** How the Keychain and the keyring are asked (tests stub it). */
export type Run = (command: string, args: string[], input?: string) => Pick<SpawnSyncReturns<string>, "status" | "stdout" | "stderr" | "error">;
const spawned: Run = (command, args, input) => spawnSync(command, args, { encoding: "utf8", timeout: 30_000, ...(input === undefined ? {} : { input }) });

/** What a lookup that failed said, for the refusal: never "none there", which would make a new key over the real one. */
const failed = (what: string, r: ReturnType<Run>) => new Error(`can't read the secrets key ${what}: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}. Hewn doesn't start until it can`);

function keychain(account: string, run: Run): Store {
  return {
    read() {
      const r = run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
      // 44: no such item. Anything else (36: the Keychain is locked, or allows no prompt) is no answer.
      if (r.status === 44) return undefined;
      throw failed("from the Keychain", r);
    },
    store(key) {
      // Through `security -i` on stdin, so the key never appears in process arguments.
      const r = run("/usr/bin/security", ["-i"], `add-generic-password -U -s "${SERVICE}" -a "${account}" -l "Hewn secrets key" -w "${key}"\n`);
      if (r.status !== 0 || /error/i.test(r.stderr)) throw new Error(`can't store the secrets key in the Keychain: ${r.stderr.trim()}`);
    },
  };
}

function libsecret(account: string, run: Run): Store {
  return {
    read() {
      const r = run("secret-tool", ["lookup", "service", SERVICE, "home", account]);
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
      // Nothing found: exit 1 (or 0 and nothing) and no message. A message is the keyring not answering.
      if (!r.error && (r.status === 0 || r.status === 1) && !r.stderr.trim()) return undefined;
      throw failed("from the desktop keyring", r);
    },
    store(key) {
      const r = run("secret-tool", ["store", "--label=Hewn secrets key", "service", SERVICE, "home", account], key);
      if (r.status !== 0) {
        throw new Error(
          `can't store the secrets key with secret-tool: ${r.stderr.trim()}. If this machine has no keyring (WSL, a server), remove libsecret-tools or set HEWN_KEY_SOURCE=file, then restart Hewn.`,
        );
      }
    },
  };
}

const keyFile = (root: string) => join(root, "master.key");
function file(root: string): Store {
  const path = keyFile(root);
  return {
    // A missing file, or a link to one that's gone (existsSync follows it), is no key.
    read: () => (existsSync(path) ? readFileSync(path, "utf8").trim() : undefined),
    store(key) {
      writeFileSync(path, key + "\n", { mode: 0o600 });
      chmodSync(path, 0o600);
    },
  };
}

function storeOf(root: string, source: Exclude<KeySource, "given">, run: Run): Store {
  if (source === "file") return file(root);
  const account = realpathSync(root);
  return source === "keychain" ? keychain(account, run) : libsecret(account, run);
}

/** HEWN_SECRETS_KEY as `takeHandedInKey` took it out of this process's environment. */
let taken: string | undefined;

/**
 * Takes HEWN_SECRETS_KEY out of this process's environment, first thing in `hewn serve`, before any program is started
 * that would inherit it; `masterKey` reads it from here.
 */
export function takeHandedInKey(env: NodeJS.ProcessEnv = process.env) {
  taken = env.HEWN_SECRETS_KEY || undefined;
  delete env.HEWN_SECRETS_KEY;
}
const inEnv = (env: NodeJS.ProcessEnv) => env.HEWN_SECRETS_KEY ?? (env === process.env ? taken : undefined);

/** Whether a key is handed in through the environment (HEWN_SECRETS_KEY_FILE or HEWN_SECRETS_KEY). */
export const keyHandedIn = (env: NodeJS.ProcessEnv = process.env): boolean => !!(env.HEWN_SECRETS_KEY_FILE || inEnv(env));

/** A handed-in key as Hewn uses it: 32 random bytes (AES-256) in base64. */
function checked(key: string, from: string): string {
  const k = key.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(k) || Buffer.from(k, "base64").length !== 32) {
    throw new Error(`the secrets key ${from} isn't one: it must be 32 random bytes in base64 (44 characters), as hewn secrets-key new makes`);
  }
  return k;
}

/**
 * The key handed in at start: from the file HEWN_SECRETS_KEY_FILE names when it's set (yours alone, as a container's
 * secret is), else HEWN_SECRETS_KEY. That variable is then taken out of this process's environment, so no program
 * Hewn starts inherits it.
 */
function handedIn(root: string, env: NodeJS.ProcessEnv): string {
  const path = env.HEWN_SECRETS_KEY_FILE;
  let key: string;
  if (path) {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st?.isFile()) throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) isn't a file: hand Hewn its secrets key in one (hewn secrets-key new <file> makes it)`);
    if (st.mode & 0o077) throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) can be read by other users: make it yours alone (chmod 600; a container's secret, mode 0400)`);
    if (existsSync(keyFile(root)) && realpathSync(keyFile(root)) === realpathSync(path)) {
      throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) is this home's own master.key: copy it outside the Hewn home and hand in that copy`);
    }
    const home = realpathSync(root);
    if (realpathSync(path).startsWith(`${home}/`)) throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) is in the Hewn home, where its data (and a volume, in a container) would hold the key: keep it outside`);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) can't be read${code === "EACCES" ? ` by this user (uid ${process.getuid?.()}; the file is uid ${st.uid}'s, mode ${(st.mode & 0o777).toString(8)})` : `: ${(e as Error).message}`}: make it this user's, mode 600`);
    }
    key = checked(text, `in HEWN_SECRETS_KEY_FILE (${path})`);
  } else if (inEnv(env)) {
    key = checked(inEnv(env)!, "in HEWN_SECRETS_KEY");
  } else {
    throw new Error(`no secrets key is handed in, and this Hewn takes it at start: set HEWN_SECRETS_KEY_FILE to the file that holds it (${inContainer() ? "the compose file's secret hewn_key; docs/docker.md" : "hewn secrets-key new <file> makes one"})`);
  }
  delete env.HEWN_SECRETS_KEY;
  return key;
}

/** In Hewn's Docker image (it sets HEWN_CONTAINER): commands are named as `docker compose` runs them. */
const inContainer = () => process.env.HEWN_CONTAINER === "docker";
/** The one way on when a key is lost, or a new key is to be this home's. */
const newKeyCommand = () => (inContainer() ? "docker compose run --rm hewn secrets-key new --yes" : "hewn secrets-key new --yes");

/**
 * What a home that takes its key handed in keeps of it (secrets-key.json): that it does, and a check value, the
 * constant below encrypted with the key (never the key), so a start on another key is told apart. Not in backups.
 */
const RECORD = "secrets-key.json";
const CHECK = "hewn secrets key check";
interface KeyRecord {
  source: "given";
  check: string;
}
/** The home's record, or none when there's no file. One that can't be read or isn't a record: Hewn doesn't start. */
function readRecord(root: string): KeyRecord | undefined {
  let text: string;
  try {
    text = readFileSync(join(root, RECORD), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`can't read ${join(root, RECORD)}, which says how this home takes its secrets key: ${(e as Error).message}`);
  }
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch {
    r = undefined;
  }
  const record = r as Partial<KeyRecord> | undefined;
  if (record?.source !== "given" || typeof record.check !== "string") {
    throw new Error(`${join(root, RECORD)} isn't what Hewn wrote there: move it away and start Hewn with the home's key handed in`);
  }
  return record as KeyRecord;
}
function writeRecord(root: string, key: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const sealed = Buffer.concat([iv, c.update(CHECK, "utf8"), c.final(), c.getAuthTag()]);
  // Whole or not at all: written beside it, then moved over it.
  const tmp = join(root, `${RECORD}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ source: "given", check: sealed.toString("base64") } satisfies KeyRecord, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, join(root, RECORD));
}
/** AES-256-GCM as workerd's secret store seals (the tag after the ciphertext): whether `key` opens it. */
function opens(key: string, iv: Buffer, sealed: Buffer, aad?: string): string | undefined {
  try {
    const d = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
    if (aad !== undefined) d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}
const opensCheck = (key: string, check: string) => {
  const b = Buffer.from(check, "base64");
  return b.length > 28 && opens(key, b.subarray(0, 12), b.subarray(12)) === CHECK;
};

/** Each owner database of this home (Hewn's own, where workerd keeps the secrets), open read-only. */
function ownerDatabases<T>(root: string, each: (db: DatabaseSync) => T, what: string): T[] {
  const dir = join(root, "workerd", "do", STORAGE_KEYS.owner);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sqlite"))
    .map((f) => {
      try {
        const db = new DatabaseSync(join(dir, f), { readOnly: true });
        try {
          return each(db);
        } finally {
          db.close();
        }
      } catch (e) {
        throw new Error(`can't tell ${what} (${join(dir, f)}: ${(e as Error).message})`);
      }
    });
}
const hasSecretsTable = (db: DatabaseSync) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secrets_enc'").get();

/**
 * How many of the home's stored secrets `key` can't open, every row tried (a home given a new key keeps the rows the
 * old one sealed); with `firstOpens`, only whether one opens, stopping there.
 */
function unopened(root: string, key: string): number {
  return ownerDatabases(
    root,
    (db) => {
      if (!hasSecretsTable(db)) return 0;
      let n = 0;
      for (const r of db.prepare("SELECT capability_id, name, iv, data FROM secrets_enc").iterate() as Iterable<{ capability_id: string; name: string; iv: string; data: string }>) {
        if (opens(key, Buffer.from(r.iv, "base64"), Buffer.from(r.data, "base64"), `${r.capability_id}/${r.name}`) === undefined) n++;
      }
      return n;
    },
    "which of this home's secrets the secrets key handed in opens",
  ).reduce((a, b) => a + b, 0);
}
const opensASecret = (root: string, key: string) => unopened(root, key) < secretsHeld(root);

/**
 * How many secrets this home holds (encrypted, in Hewn's own database). Read only when no key was found, before
 * workerd starts. Throws when it can't tell: a new key is made only for a home known to hold none.
 */
export function secretsHeld(root: string): number {
  return ownerDatabases(root, (db) => (hasSecretsTable(db) ? Number((db.prepare("SELECT COUNT(*) AS n FROM secrets_enc").get() as { n: number }).n) : 0), "whether this Hewn home holds secrets, so no new secrets key is made").reduce((a, b) => a + b, 0);
}

/**
 * Whether a keyring answers `secret-tool`. Installed isn't enough: on WSL and servers there's a
 * session bus but no Secret Service, and every call fails with "Could not connect".
 */
export function keyringAnswers(run = (args: string[]): ReturnType<Run> => spawnSync("secret-tool", args, { encoding: "utf8", timeout: 5000 })): boolean {
  if (!process.env.DBUS_SESSION_BUS_ADDRESS) return false;
  // A lookup for something that isn't there: exit 1 and no message when the keyring answers.
  const r = run(["lookup", "service", SERVICE, "probe", "hewn"]);
  return !r.error && (r.status === 0 || r.status === 1) && !(r.stderr ?? "").trim();
}

export function defaultKeySource(root?: string, env: NodeJS.ProcessEnv = process.env): KeySource {
  const forced = env.HEWN_KEY_SOURCE;
  if (forced === "keychain" || forced === "libsecret" || forced === "file" || forced === "given") return forced;
  if (keyHandedIn(env)) return "given";
  // A home that takes its key handed in says so, also to a command run without it.
  if (root && readRecord(root)) return "given";
  if (platform() === "darwin") return "keychain";
  if (root && existsSync(join(root, "master.key"))) return "file";
  return keyringAnswers() ? "libsecret" : "file";
}

/**
 * The base64 AES-256 key for this Hewn home. Throws, so Hewn doesn't start, when the home holds secrets and its key
 * isn't where it's kept, or a key handed in isn't the home's. A handed-in key comes with `settle`, to be called once the
 * start has passed its checks: it notes the key in the home (secrets-key.json) and removes a master.key it moved from
 * (`log` hears of that).
 */
export function masterKey(
  root: string,
  source: KeySource = defaultKeySource(root),
  o: { env?: NodeJS.ProcessEnv; log?: (line: string) => void; run?: Run; os?: NodeJS.Platform } = {},
): { key: string; source: KeySource; settle?: () => void } {
  const env = o.env ?? process.env;
  const os = o.os ?? platform();
  if (source === "given") {
    const key = handedIn(root, env);
    // A home moving here from its key file: the same key, and the file goes. Another key would leave its secrets unread.
    const was = file(root).read();
    if (was !== undefined && was !== key) {
      throw new Error("this Hewn home's master.key holds another secrets key than the one handed in: hand in the key from master.key (Hewn then removes the file), or move master.key away if this home's secrets don't matter");
    }
    // Another key than the home's: refused until the owner says it's the home's new one.
    const record = readRecord(root);
    const known = record ? opensCheck(key, record.check) : was !== undefined;
    if (!known) {
      const held = secretsHeld(root);
      const opensNone = held > 0 && !opensASecret(root, key);
      if (record || opensNone) {
        const why = opensNone ? `it opens none of the ${held} secret${held === 1 ? "" : "s"} the home holds` : "the home was started with another";
        throw new Error(
          `the secrets key handed in isn't this home's: ${why}. Hand in the home's key, or, to make this key the home's new one (the secrets it can't open then count as not set, and their tools ask for their keys again): ${newKeyCommand()}`,
        );
      }
    }
    const settle = () => {
      if (!record || !known) writeRecord(root, key);
      if (was !== undefined) {
        rmSync(keyFile(root), { force: true });
        o.log?.("secrets key: the one handed in is master.key's, so master.key is removed");
      }
    };
    return { key, source, settle };
  }
  if (keyHandedIn(env)) throw new Error(`a secrets key is handed in (HEWN_SECRETS_KEY_FILE or HEWN_SECRETS_KEY) but HEWN_KEY_SOURCE is ${source}: unset one of them`);
  const store = storeOf(root, source, o.run ?? spawned);
  const found = store.read();
  if (found !== undefined) return { key: found, source };
  const held = secretsHeld(root);
  if (held) {
    // On Linux a home that keeps its key in the keyring falls to the file when the keyring isn't up yet.
    const keyring = os === "linux" && source === "file" && !env.HEWN_KEY_SOURCE ? " (or a desktop keyring that hasn't started yet: start Hewn again once it has)" : "";
    throw new Error(
      `this Hewn home holds ${held} stored secret${held === 1 ? "" : "s"} but its secrets key isn't ${WHERE[source]}${source === "file" ? "" : ` for ${realpathSync(root)}`}${keyring}, and a new key couldn't read them. Bring the old key back (docs/data.md, "Moving to a new machine"), or start without them: ${newKeyCommand()}`,
    );
  }
  const key = fresh();
  store.store(key);
  return { key, source };
}

/**
 * `hewn secrets-key new --yes`: a new key for this home's own place, when there is none there: the way on when the old
 * key is lost. The secrets the home holds stay unreadable, and each tool asks for its keys again. Refused where a key
 * is kept already, and for a handed-in key (`newKeyFile` makes that one).
 */
export function replaceLostKey(
  root: string,
  source: KeySource = defaultKeySource(root),
  o: { run?: Run; os?: NodeJS.Platform; keyring?: () => boolean; env?: NodeJS.ProcessEnv } = {},
): { source: KeySource; held: number } {
  if (source === "given") {
    // The handed-in key becomes the home's: its stored secrets count as not set from then on.
    if (!keyHandedIn(o.env ?? process.env)) throw new Error(`this Hewn takes its secrets key handed in: hand in the new key (HEWN_SECRETS_KEY_FILE) and run this again${inContainer() ? "" : "; hewn secrets-key new <file> makes one"}`);
    const key = handedIn(root, o.env ?? process.env);
    const was = file(root).read();
    if (was !== undefined && was !== key) throw new Error("this Hewn home's master.key holds another secrets key: move master.key away first if this home's secrets don't matter");
    const held = secretsHeld(root);
    const record = readRecord(root);
    if ((record && opensCheck(key, record.check)) || (!record && held && opensASecret(root, key))) {
      throw new Error("the secrets key handed in is this home's already: nothing to do. Start Hewn");
    }
    writeRecord(root, key);
    // What counts as not set from now on: the secrets this key can't open (an old key handed back opens them all).
    return { source, held: held ? unopened(root, key) : 0 };
  }
  const run = o.run ?? spawned;
  const store = storeOf(root, source, run);
  if (store.read() !== undefined) throw new Error(`this Hewn home has its secrets key ${WHERE[source]} already: nothing to do`);
  notElsewhere(root, source, { ...o, run }, "start Hewn");
  const held = secretsHeld(root);
  store.store(fresh());
  return { source, held };
}

/**
 * Refuses when this home's key is in the other place this machine keeps one (a keyring that doesn't answer in this
 * shell picks the file, say): a new key is never made beside it.
 */
function notElsewhere(root: string, source: Exclude<KeySource, "given">, o: { run: Run; os?: NodeJS.Platform; keyring?: () => boolean }, then: string) {
  const os = o.os ?? platform();
  const other: Exclude<KeySource, "given" | "file"> | undefined = os === "darwin" && source !== "keychain" ? "keychain" : os === "linux" && source !== "libsecret" && (o.keyring ?? keyringAnswers)() ? "libsecret" : undefined;
  if (other && storeOf(root, other, o.run).read() !== undefined) {
    throw new Error(`this Hewn home's secrets key is ${WHERE[other]}: ${then} with HEWN_KEY_SOURCE=${other}, not a new key`);
  }
}

/**
 * `hewn backup restore` with Hewn not running: the home's key found, or made while it holds no secrets yet, before the
 * backup's come in (so Hewn starts after, those stored with another key counting as not set). Never a new key while
 * this home's is in the other place this machine keeps one. Whether a key was made.
 */
export function keyBeforeRestore(root: string, source: KeySource = defaultKeySource(root), o: { run?: Run; os?: NodeJS.Platform; keyring?: () => boolean; env?: NodeJS.ProcessEnv } = {}): { made: boolean } {
  const run = o.run ?? spawned;
  if (source === "given") return (masterKey(root, source, { env: o.env, run }), { made: false });
  if (storeOf(root, source, run).read() !== undefined) return { made: false };
  notElsewhere(root, source, { ...o, run }, "restore");
  masterKey(root, source, { env: o.env, run, os: o.os });
  return { made: true };
}

/** `hewn secrets-key new <file>`: a new key in a new file, yours alone, to hand in at start. Never over a file. */
export function newKeyFile(path: string) {
  writeFileSync(path, fresh() + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
}
