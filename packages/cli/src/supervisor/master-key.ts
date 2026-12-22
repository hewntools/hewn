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
// doesn't start, so they are never made unreadable without the owner's word.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  read(): string | undefined;
  store(key: string): void;
}

function keychain(account: string): Store {
  return {
    read() {
      const found = spawnSync("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"], { encoding: "utf8" });
      return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : undefined;
    },
    store(key) {
      // Through `security -i` on stdin, so the key never appears in process arguments.
      const r = spawnSync("/usr/bin/security", ["-i"], { input: `add-generic-password -U -s "${SERVICE}" -a "${account}" -l "Hewn secrets key" -w "${key}"\n`, encoding: "utf8" });
      if (r.status !== 0 || /error/i.test(r.stderr)) throw new Error(`can't store the secrets key in the Keychain: ${r.stderr.trim()}`);
    },
  };
}

function libsecret(account: string): Store {
  return {
    read() {
      const found = spawnSync("secret-tool", ["lookup", "service", SERVICE, "home", account], { encoding: "utf8" });
      return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : undefined;
    },
    store(key) {
      const r = spawnSync("secret-tool", ["store", "--label=Hewn secrets key", "service", SERVICE, "home", account], { input: key, encoding: "utf8" });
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

function storeOf(root: string, source: Exclude<KeySource, "given">): Store {
  if (source === "file") return file(root);
  const account = realpathSync(root);
  return source === "keychain" ? keychain(account) : libsecret(account);
}

/** Whether a key is handed in through the environment (HEWN_SECRETS_KEY_FILE or HEWN_SECRETS_KEY). */
export const keyHandedIn = (env: NodeJS.ProcessEnv = process.env): boolean => !!(env.HEWN_SECRETS_KEY_FILE || env.HEWN_SECRETS_KEY);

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
    if (st.mode & 0o077) throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) can be read by other users: make it yours alone (chmod 600)`);
    if (existsSync(keyFile(root)) && realpathSync(keyFile(root)) === realpathSync(path)) {
      throw new Error(`HEWN_SECRETS_KEY_FILE (${path}) is this home's own master.key: copy it outside the Hewn home and hand in that copy`);
    }
    key = checked(readFileSync(path, "utf8"), `in HEWN_SECRETS_KEY_FILE (${path})`);
  } else if (env.HEWN_SECRETS_KEY) {
    key = checked(env.HEWN_SECRETS_KEY, "in HEWN_SECRETS_KEY");
  } else {
    throw new Error("no secrets key is handed in (HEWN_KEY_SOURCE=given): set HEWN_SECRETS_KEY_FILE to a file that holds it (hewn secrets-key new <file> makes one)");
  }
  delete env.HEWN_SECRETS_KEY;
  return key;
}

/**
 * How many secrets this home holds (encrypted, in Hewn's own database). Read only when no key was found, before
 * workerd starts. Throws when it can't tell: a new key is made only for a home known to hold none.
 */
export function secretsHeld(root: string): number {
  const dir = join(root, "workerd", "do", STORAGE_KEYS.owner);
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sqlite"))) {
    try {
      const db = new DatabaseSync(join(dir, f), { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secrets_enc'").get()) {
          n += Number((db.prepare("SELECT COUNT(*) AS n FROM secrets_enc").get() as { n: number }).n);
        }
      } finally {
        db.close();
      }
    } catch (e) {
      throw new Error(`can't tell whether this Hewn home holds secrets (${join(dir, f)}: ${(e as Error).message}), so no new secrets key is made`);
    }
  }
  return n;
}

/**
 * Whether a keyring answers `secret-tool`. Installed isn't enough: on WSL and servers there's a
 * session bus but no Secret Service, and every call fails with "Could not connect".
 */
export function keyringAnswers(run = (args: string[]) => spawnSync("secret-tool", args, { encoding: "utf8", timeout: 5000 })): boolean {
  if (!process.env.DBUS_SESSION_BUS_ADDRESS) return false;
  // A lookup for something that isn't there: exit 1 and no message when the keyring answers.
  const r = run(["lookup", "service", SERVICE, "probe", "hewn"]);
  return !r.error && (r.status === 0 || r.status === 1) && !(r.stderr ?? "").trim();
}

export function defaultKeySource(root?: string, env: NodeJS.ProcessEnv = process.env): KeySource {
  const forced = env.HEWN_KEY_SOURCE;
  if (forced === "keychain" || forced === "libsecret" || forced === "file" || forced === "given") return forced;
  if (keyHandedIn(env)) return "given";
  if (platform() === "darwin") return "keychain";
  if (root && existsSync(join(root, "master.key"))) return "file";
  return keyringAnswers() ? "libsecret" : "file";
}

/**
 * The base64 AES-256 key for this Hewn home. Throws, so Hewn doesn't start, when the home holds secrets and its key
 * isn't where it's kept. `log` hears of a key file that the move to a handed-in key removed.
 */
export function masterKey(
  root: string,
  source: KeySource = defaultKeySource(root),
  o: { env?: NodeJS.ProcessEnv; log?: (line: string) => void } = {},
): { key: string; source: KeySource } {
  const env = o.env ?? process.env;
  if (source === "given") {
    const key = handedIn(root, env);
    // A home moving here from its key file: the same key, and the file goes. Another key would leave its secrets unread.
    const was = file(root).read();
    if (was !== undefined) {
      if (was !== key) {
        throw new Error("this Hewn home's master.key holds another secrets key than the one handed in: hand in the key from master.key (Hewn then removes the file), or move master.key away if this home's secrets don't matter");
      }
      rmSync(keyFile(root));
      o.log?.("secrets key: the one handed in is master.key's, so master.key is removed");
    }
    return { key, source };
  }
  if (keyHandedIn(env)) throw new Error(`a secrets key is handed in (HEWN_SECRETS_KEY_FILE or HEWN_SECRETS_KEY) but HEWN_KEY_SOURCE is ${source}: unset one of them`);
  const store = storeOf(root, source);
  const found = store.read();
  if (found !== undefined) return { key: found, source };
  const held = secretsHeld(root);
  if (held) {
    throw new Error(
      `this Hewn home holds ${held} stored secret${held === 1 ? "" : "s"} but its secrets key isn't ${WHERE[source]}${source === "file" ? "" : ` for ${realpathSync(root)}`}, and a new key couldn't read them. Bring the old key back (docs/data.md, "Moving to a new machine"), or start without them: hewn secrets-key new --yes`,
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
export function replaceLostKey(root: string, source: KeySource = defaultKeySource(root)): { source: KeySource; held: number } {
  if (source === "given") throw new Error("this Hewn's secrets key is handed in at start: make a new one with hewn secrets-key new <file>");
  const store = storeOf(root, source);
  if (store.read() !== undefined) throw new Error(`this Hewn home has its secrets key ${WHERE[source]} already: nothing to do`);
  const held = secretsHeld(root);
  store.store(fresh());
  return { source, held };
}

/** `hewn secrets-key new <file>`: a new key in a new file, yours alone, to hand in at start. Never over a file. */
export function newKeyFile(path: string) {
  writeFileSync(path, fresh() + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
}
