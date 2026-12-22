// SPDX-License-Identifier: AGPL-3.0-or-later
// Where the secrets key lives on Linux: in a keyring only when one answers (WSL and servers have a
// session bus but no Secret Service), and a home with a master.key file keeps it. A key handed in at start
// (HEWN_SECRETS_KEY_FILE) is never written; no source makes a new key for a home that holds secrets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { STORAGE_KEYS } from "@hewntools/cli/supervisor/format.ts";
import { defaultKeySource, keyBeforeRestore, keyringAnswers, masterKey, newKeyFile, replaceLostKey, type Run, secretsHeld, takeHandedInKey } from "@hewntools/cli/supervisor/master-key.ts";

const withEnv = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};
const ran = (status: number | null, stderr = "", error?: Error) => () => ({ status, stderr, error }) as any;

test("a keyring counts only when it answers secret-tool", () => {
  withEnv({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" }, () => {
    assert.equal(keyringAnswers(ran(1)), true, "nothing found, no complaint: it answered");
    assert.equal(keyringAnswers(ran(0)), true);
    assert.equal(keyringAnswers(ran(1, "secret-tool: Could not connect: No such file or directory")), false, "WSL: a bus, no Secret Service");
    assert.equal(keyringAnswers(ran(null, "", new Error("ENOENT"))), false, "secret-tool not installed");
  });
  withEnv({ DBUS_SESSION_BUS_ADDRESS: undefined }, () => assert.equal(keyringAnswers(ran(1)), false, "no session bus"));
});

test("a home with a master.key file keeps using it; HEWN_KEY_SOURCE wins", { skip: process.platform === "darwin" && "macOS always uses the Keychain" }, () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-key-"));
  try {
    writeFileSync(join(root, "master.key"), "x\n");
    withEnv({ HEWN_KEY_SOURCE: undefined }, () => assert.equal(defaultKeySource(root), "file"));
    withEnv({ HEWN_KEY_SOURCE: "libsecret" }, () => assert.equal(defaultKeySource(root), "libsecret"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const home = () => mkdtempSync(join(tmpdir(), "hewn-key-"));
/** A key's result without its `settle`. */
const ks = (r: { key: string; source: string }) => ({ key: r.key, source: r.source });
const aKey = () => randomBytes(32).toString("base64");
/** A home whose own database holds `n` encrypted secrets, as workerd's secret store keeps them. */
function withSecrets(root: string, n: number) {
  const dir = join(root, "workerd", "do", STORAGE_KEYS.owner);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "owner.sqlite"));
  db.exec("CREATE TABLE secrets_enc (capability_id TEXT NOT NULL, name TEXT NOT NULL, iv TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (capability_id, name))");
  for (let i = 0; i < n; i++) db.prepare("INSERT INTO secrets_enc VALUES (?, ?, 'iv', 'data')").run("tool", `S${i}`);
  db.close();
}

test("a key handed in by file is read, never written, and wins over the other sources", () => {
  const root = home();
  const outside = home();
  try {
    const key = aKey();
    const env = { HEWN_SECRETS_KEY_FILE: join(outside, "hewn.key") };
    writeFileSync(env.HEWN_SECRETS_KEY_FILE, key + "\n", { mode: 0o600 });
    assert.equal(defaultKeySource(root, env), "given");
    const first = masterKey(root, "given", { env });
    assert.deepEqual(ks(first), { key, source: "given" });
    first.settle!();
    withSecrets(root, 2);
    assert.deepEqual(ks(masterKey(root, "given", { env })), { key, source: "given" }, "a home that holds secrets starts on its own key (noted at the first start)");
    assert.ok(!existsSync(join(root, "master.key")), "no key file");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a key handed in through the environment is taken out of it once read", () => {
  const root = home();
  try {
    const key = aKey();
    const env: NodeJS.ProcessEnv = { HEWN_SECRETS_KEY: key };
    assert.deepEqual(ks(masterKey(root, defaultKeySource(root, env), { env })), { key, source: "given" });
    assert.equal(env.HEWN_SECRETS_KEY, undefined, "gone from the environment, so no program Hewn starts inherits it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a handed-in key that isn't there, isn't yours alone or isn't a key: Hewn doesn't start", () => {
  const root = home();
  const outside = home();
  try {
    const f = join(outside, "hewn.key");
    assert.throws(() => masterKey(root, "given", { env: {} }), /no secrets key is handed in/);
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f } }), /isn't a file.*hewn secrets-key new <file>/);
    symlinkSync(join(outside, "gone"), f);
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f } }), /isn't a file/, "a dangling link");
    rmSync(f);
    writeFileSync(f, aKey(), { mode: 0o644 });
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f } }), /can be read by other users/);
    writeFileSync(f, "not a key\n");
    chmodSync(f, 0o600);
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f } }), /isn't one: it must be 32 random bytes/);
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY: randomBytes(16).toString("base64") } }), /isn't one/);
    assert.throws(() => masterKey(root, "file", { env: { HEWN_SECRETS_KEY: aKey() } }), /HEWN_KEY_SOURCE is file: unset one/);
    assert.ok(!existsSync(join(root, "master.key")));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a home moving from its key file to a handed-in key: the same key removes the file, another is refused", () => {
  const root = home();
  const outside = home();
  try {
    const { key } = masterKey(root, "file", { env: {} });
    const f = join(outside, "hewn.key");
    writeFileSync(f, aKey() + "\n", { mode: 0o600 });
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f } }), /master\.key holds another secrets key/);
    assert.ok(existsSync(join(root, "master.key")), "kept when refused");
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: join(root, "master.key") } }), /this home's own master\.key/);
    writeFileSync(f, key + "\n", { mode: 0o600 });
    const said: string[] = [];
    const moved = masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: f }, log: (l) => said.push(l) });
    assert.deepEqual([moved.key, moved.source], [key, "given"]);
    assert.ok(existsSync(join(root, "master.key")), "kept until the start has passed its checks");
    moved.settle!();
    assert.ok(!existsSync(join(root, "master.key")), "the move removes the file");
    assert.match(said.join("\n"), /master\.key is removed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("only a home that holds no secrets gets a new key; one that holds some and has no key doesn't start", () => {
  const root = home();
  try {
    assert.equal(secretsHeld(root), 0);
    withSecrets(root, 0);
    const first = masterKey(root, "file", { env: {} });
    assert.equal(first.source, "file", "an empty home: a new key");
    assert.equal(statSync(join(root, "master.key")).mode & 0o777, 0o600);
    assert.deepEqual(masterKey(root, "file", { env: {} }), first, "kept");
    rmSync(join(root, "workerd"), { recursive: true });
    withSecrets(root, 3);
    assert.equal(secretsHeld(root), 3);
    rmSync(join(root, "master.key"));
    assert.throws(() => masterKey(root, "file", { env: {} }), /holds 3 stored secrets but its secrets key isn't in master\.key.*Moving to a new machine.*hewn secrets-key new --yes/);
    symlinkSync(join(root, "gone.key"), join(root, "master.key"));
    assert.throws(() => masterKey(root, "file", { env: {} }), /holds 3 stored secrets/, "a link to a key that's gone");
    assert.ok(!existsSync(join(root, "gone.key")), "nothing written through the link");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hewn secrets-key new: a key file to hand in, or a new key for a home whose key is lost", () => {
  const root = home();
  try {
    const f = join(root, "out.key");
    newKeyFile(f);
    assert.equal(statSync(f).mode & 0o777, 0o600);
    assert.equal(Buffer.from(readFileSync(f, "utf8").trim(), "base64").length, 32);
    assert.throws(() => newKeyFile(f), /EEXIST/, "never over a file");
    withSecrets(root, 2);
    assert.deepEqual(replaceLostKey(root, "file"), { source: "file", held: 2 });
    assert.ok(masterKey(root, "file", { env: {} }).key, "Hewn starts on it");
    assert.throws(() => replaceLostKey(root, "file"), /has its secrets key in master\.key already/);
    assert.throws(() => replaceLostKey(root, "given", { env: {} }), /takes its secrets key handed in: hand in the new key \(HEWN_SECRETS_KEY_FILE\) and run this again/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The Keychain's or the keyring's answers, by the place asked: what `security` or `secret-tool` would say. */
const answers = (lookup: { status: number | null; stdout?: string; stderr?: string }) => {
  const stored: string[] = [];
  const run: Run = (command, args, input) => {
    if (args[0] === "-i" || args[0] === "store") {
      stored.push(command);
      return { status: 0, stdout: "", stderr: "", error: undefined };
    }
    return { stdout: "", stderr: "", error: undefined, ...lookup };
  };
  return { run, stored };
};

test("the Keychain or the keyring: a lookup that fails is no answer, never no key; nothing is made over it", () => {
  const root = home();
  try {
    withSecrets(root, 1);
    const k = aKey();
    for (const [source, found, none, fails] of [
      ["keychain", { status: 0, stdout: k + "\n" }, { status: 44, stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." }, { status: 36, stderr: "security: SecKeychainSearchCopyNext: User interaction is not allowed." }],
      ["libsecret", { status: 0, stdout: k }, { status: 1 }, { status: 1, stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY" }],
    ] as const) {
      assert.equal(masterKey(root, source, { env: {}, run: answers(found).run }).key, k, source);
      const failing = answers(fails);
      assert.throws(() => masterKey(root, source, { env: {}, run: failing.run }), /can't read the secrets key from the (Keychain|desktop keyring): .*Hewn doesn't start until it can/, source);
      assert.throws(() => replaceLostKey(root, source, { run: failing.run }), /can't read the secrets key/, `${source}: no new key while it can't tell`);
      const missing = answers(none);
      assert.throws(() => masterKey(root, source, { env: {}, run: missing.run }), /holds 1 stored secret but its secrets key isn't in the (macOS Keychain|desktop keyring) for /, `${source}: none there, and the home holds secrets`);
      assert.deepEqual(failing.stored.concat(missing.stored), [], `${source}: nothing stored`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hewn secrets-key new --yes makes no key file while the keyring or the Keychain still has this home's key", () => {
  const root = home();
  try {
    withSecrets(root, 1);
    const there = answers({ status: 0, stdout: aKey() });
    assert.throws(() => replaceLostKey(root, "file", { run: there.run, os: "linux", keyring: () => true }), /secrets key is in the desktop keyring: start Hewn with HEWN_KEY_SOURCE=libsecret/);
    assert.throws(() => replaceLostKey(root, "file", { run: there.run, os: "darwin" }), /in the macOS Keychain: start Hewn with HEWN_KEY_SOURCE=keychain/);
    assert.ok(!existsSync(join(root, "master.key")));
    assert.throws(() => masterKey(root, "file", { env: {}, os: "linux" }), /isn't in master\.key \(or a desktop keyring that hasn't started yet/);
    assert.deepEqual(replaceLostKey(root, "file", { run: answers({ status: 1 }).run, os: "linux", keyring: () => true }), { source: "file", held: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("HEWN_SECRETS_KEY is taken out of the environment before Hewn starts anything, and still read", () => {
  const root = home();
  const key = aKey();
  process.env.HEWN_SECRETS_KEY = key;
  try {
    takeHandedInKey();
    assert.equal(process.env.HEWN_SECRETS_KEY, undefined);
    assert.equal(defaultKeySource(root), "given");
    assert.deepEqual(ks(masterKey(root)), { key, source: "given" });
  } finally {
    delete process.env.HEWN_SECRETS_KEY;
    takeHandedInKey();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command: hewn secrets-key new <file>, and --yes for a home whose key is lost", () => {
  const root = home();
  const cli = (...a: string[]) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", resolve(import.meta.dirname, "../packages/cli/src/cli.ts"), "secrets-key", ...a], { encoding: "utf8", env: { ...process.env, HEWN_HOME: join(root, "home"), HEWN_KEY_SOURCE: "file" } });
  try {
    const made = cli("new", join(root, "hewn.key"));
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /a new secrets key in .*hewn\.key \(yours alone\)\. Hand it to Hewn with HEWN_SECRETS_KEY_FILE/);
    assert.equal(statSync(join(root, "hewn.key")).mode & 0o777, 0o600);
    assert.match(cli("new").stderr, /usage: hewn secrets-key new <file> \| hewn secrets-key new --yes/);
    withSecrets(join(root, "home"), 2);
    const lost = cli("new", "--yes");
    assert.equal(lost.status, 0, lost.stderr);
    assert.match(lost.stdout, /a new secrets key for this home \(file\)\. 2 of the secrets it holds can't be read with it: their tools ask for their keys again/);
    assert.match(cli("new", "--yes").stderr, /has its secrets key in master\.key already/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a restore with Hewn stopped: the home's key first, never a new one beside this home's key elsewhere", () => {
  const root = home();
  try {
    const there = answers({ status: 0, stdout: aKey() });
    assert.throws(() => keyBeforeRestore(root, "file", { run: there.run, os: "linux", keyring: () => true, env: {} }), /secrets key is in the desktop keyring: restore with HEWN_KEY_SOURCE=libsecret/);
    assert.ok(!existsSync(join(root, "master.key")), "no key made");
    const none = answers({ status: 1 });
    assert.deepEqual(keyBeforeRestore(root, "file", { run: none.run, os: "linux", keyring: () => true, env: {} }), { made: true });
    assert.ok(existsSync(join(root, "master.key")));
    assert.deepEqual(keyBeforeRestore(root, "file", { run: none.run, os: "linux", keyring: () => true, env: {} }), { made: false }, "found");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A secret sealed as workerd's store seals it (AES-256-GCM, the tag after the ciphertext, `capability/name` as AAD). */
function sealedSecret(root: string, key: string, capability: string, name: string) {
  const dir = join(root, "workerd", "do", STORAGE_KEYS.owner);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "owner.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS secrets_enc (capability_id TEXT NOT NULL, name TEXT NOT NULL, iv TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (capability_id, name))");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  c.setAAD(Buffer.from(`${capability}/${name}`));
  const data = Buffer.concat([c.update("value", "utf8"), c.final(), c.getAuthTag()]);
  db.prepare("INSERT INTO secrets_enc VALUES (?, ?, ?, ?)").run(capability, name, iv.toString("base64"), data.toString("base64"));
  db.close();
}

test("a handed-in key that isn't the home's doesn't start; secrets-key new --yes makes it the home's new one", () => {
  const root = home();
  const outside = home();
  try {
    const old = aKey();
    const fresh = aKey();
    sealedSecret(root, old, "tool", "TOKEN");
    sealedSecret(root, old, "tool", "OTHER");
    const env = (key: string) => (writeFileSync(join(outside, "hewn.key"), key + "\n", { mode: 0o600 }), { HEWN_SECRETS_KEY_FILE: join(outside, "hewn.key") });
    // A backup tried in a new container: its secrets were stored with another key.
    assert.throws(() => masterKey(root, "given", { env: env(fresh) }), /the secrets key handed in isn't this home's: it opens none of the 2 secrets the home holds\. Hand in the home's key, or, to make this key the home's new one .*: hewn secrets-key new --yes/);
    const ok = masterKey(root, "given", { env: env(old) });
    assert.equal(ok.key, old, "the key they were stored with starts");
    // The way on: this key is the home's new one.
    assert.throws(() => replaceLostKey(root, "given", { env: env(old) }), /is this home's already: nothing to do/, "the home's own key isn't made new");
    assert.deepEqual(replaceLostKey(root, "given", { env: env(fresh) }), { source: "given", held: 2 });
    assert.throws(() => replaceLostKey(root, "given", { env: env(fresh) }), /is this home's already: nothing to do/, "nor, once it is, the new one");
    assert.equal(masterKey(root, "given", { env: env(fresh) }).key, fresh, "it starts now; the old secrets count as not set");
    // The old key handed back: it opens the secrets, but the home started on the new one since. Said as that, and made
    // the home's again, nothing counts as not set.
    assert.throws(() => masterKey(root, "given", { env: env(old) }), /isn't this home's: the home was started with another\. Hand in the home's key, or, to make this key the home's new one \(the secrets it can't open then count/);
    assert.throws(() => masterKey(root, "given", { env: env(aKey()) }), /isn't this home's: it opens none of the 2 secrets the home holds/, "a key that opens nothing: said so");
    // Its record says so to a command run without the key, and in a container the way on is named as compose runs it.
    assert.equal(defaultKeySource(root, {}), "given");
    assert.throws(() => masterKey(root, defaultKeySource(root, {}), { env: {} }), /no secrets key is handed in, and this Hewn takes it at start: set HEWN_SECRETS_KEY_FILE/);
    process.env.HEWN_CONTAINER = "docker";
    try {
      assert.throws(() => masterKey(root, "given", { env: env(aKey()) }), /: docker compose run --rm hewn secrets-key new --yes$/);
    } finally {
      delete process.env.HEWN_CONTAINER;
    }
    const record = readFileSync(join(root, "secrets-key.json"), "utf8");
    assert.ok(!record.includes(fresh) && !record.includes(old), "the record holds a check value, never the key");
    assert.deepEqual(replaceLostKey(root, "given", { env: env(old) }), { source: "given", held: 0 }, "the old key back: it opens all it sealed");
    assert.equal(masterKey(root, "given", { env: env(old) }).key, old);
    // A record that isn't one (cut short, or edited): not taken as no record, where any key would do.
    writeFileSync(join(root, "secrets-key.json"), '{"source": "giv');
    assert.throws(() => masterKey(root, "given", { env: env(old) }), /secrets-key\.json isn't what Hewn wrote there: move it away/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a key file in the Hewn home, or one Hewn's user can't read, is refused by name", () => {
  const root = home();
  const outside = home();
  try {
    writeFileSync(join(root, "hewn.key"), aKey() + "\n", { mode: 0o600 });
    assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: join(root, "hewn.key") } }), /is in the Hewn home, where its data \(and a volume, in a container\) would hold the key: keep it outside/);
    // Mode 000 passes the "only yours" check, and reading it fails: said with whose it is (root reads anything).
    if (process.getuid?.() !== 0) {
      writeFileSync(join(outside, "hewn.key"), aKey() + "\n", { mode: 0o600 });
      chmodSync(join(outside, "hewn.key"), 0o000);
      assert.throws(() => masterKey(root, "given", { env: { HEWN_SECRETS_KEY_FILE: join(outside, "hewn.key") } }), new RegExp(`can't be read by this user \\(uid ${process.getuid!()}; the file is uid ${process.getuid!()}'s, mode 0\\): make it this user's, mode 600`));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
