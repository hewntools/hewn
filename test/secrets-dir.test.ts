// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { checkSecretsFolder, makeSecretsFolder, secretsFolder, secretsFolderName } from "@hewntools/cli/secrets-dir.ts";

describe("where workerd's secret files go", () => {
  let root: string;
  let homes: [string, string];
  const uid = process.getuid!();
  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "hewn-secrets-dir-")));
    homes = [join(root, "home-a"), join(root, "home-b")];
    for (const h of homes) mkdirSync(h);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test("HEWN_SECRETS_DIR: a folder of Hewn's own in it, one per home; it must be an absolute path", () => {
    const env = { HEWN_SECRETS_DIR: join(root, "chosen") };
    const [a, b] = homes.map((h) => secretsFolder(h, env, "darwin", uid)!);
    assert.equal(dirname(a), join(root, "chosen"));
    assert.match(basename(a), /^hewn-[0-9a-f]{12}$/);
    assert.notEqual(a, b);
    assert.equal(secretsFolder(homes[0], env, "linux", uid), a, "the same on Linux");
    assert.throws(() => secretsFolder(homes[0], { HEWN_SECRETS_DIR: "relative/dir" }, "linux", uid), /must be an absolute path/);
    assert.throws(() => secretsFolder(homes[0], { HEWN_SECRETS_DIR: join(root, 'a"b') }, "linux", uid), /can't hold a quote/);
    writeFileSync(join(root, "a-file"), "");
    assert.throws(() => secretsFolder(homes[0], { HEWN_SECRETS_DIR: join(root, "a-file") }, "linux", uid), /^Error: HEWN_SECRETS_DIR \(.*a-file\) isn't a folder$/);
    assert.equal(basename(a), secretsFolderName(homes[0]), "the home's own name");
  });

  test("on Linux the runtime folder, when it's there and only yours; else (or on macOS) the data dir", () => {
    const runtime = join(root, "runtime");
    mkdirSync(runtime, { mode: 0o700 });
    chmodSync(runtime, 0o700);
    assert.equal(dirname(secretsFolder(homes[0], { XDG_RUNTIME_DIR: runtime }, "linux", uid)!), runtime);
    assert.equal(secretsFolder(homes[0], { XDG_RUNTIME_DIR: runtime }, "darwin", uid), undefined, "macOS: the data dir");
    assert.equal(secretsFolder(homes[0], { XDG_RUNTIME_DIR: runtime }, "linux", uid + 1), undefined, "not yours");
    chmodSync(runtime, 0o755);
    assert.equal(secretsFolder(homes[0], { XDG_RUNTIME_DIR: runtime }, "linux", uid), undefined, "others can open it");
    assert.equal(secretsFolder(homes[0], { XDG_RUNTIME_DIR: join(root, "nowhere") }, "linux", uid), undefined, "not there");
  });

  test("Hewn's folder is made yours alone (0700); one others can open, a link, or one that isn't yours is refused", () => {
    const made = makeSecretsFolder(join(root, "made", "hewn-x"), uid);
    assert.equal(statSync(made).mode & 0o777, 0o700);
    assert.equal(makeSecretsFolder(made, uid), made, "again, as it is");
    // Folders made 0700 above it (a umask of 002 would leave them writable by the group, which is refused).
    const loose = join(root, "loose", "hewn-x");
    mkdirSync(loose, { recursive: true, mode: 0o700 });
    chmodSync(loose, 0o755);
    assert.throws(() => makeSecretsFolder(loose, uid), /can be opened by others: chmod 700 it/);
    const linked = join(root, "linked", "hewn-x");
    mkdirSync(dirname(linked), { mode: 0o700 });
    symlinkSync(made, linked);
    assert.throws(() => makeSecretsFolder(linked, uid), /isn't a folder of yours: choose a folder of your own/);
    assert.throws(() => makeSecretsFolder(made, uid + 1), /belongs to another user: choose a folder of your own/, "not yours");
    assert.ok(existsSync(made));
  });

  test("every folder above it must be yours or the system's, and none that others can write in without the sticky bit", () => {
    const open = join(root, "open");
    mkdirSync(join(open, "deeper"), { recursive: true, mode: 0o700 });
    chmodSync(open, 0o777);
    assert.throws(() => makeSecretsFolder(join(open, "hewn-x"), uid), new RegExp(`${open} \\(above Hewn's folder.*can be written by others: chmod go-w it`));
    assert.throws(() => makeSecretsFolder(join(open, "deeper", "hewn-x"), uid), /can be written by others/, "a folder further up");
    chmodSync(open, 0o770);
    assert.throws(() => makeSecretsFolder(join(open, "hewn-x"), uid), /can be written by others/, "writable by its group");
    // Nothing is made under a folder that fails: those above the first missing one are checked first.
    chmodSync(open, 0o777);
    assert.throws(() => makeSecretsFolder(join(open, "new", "deeper", "hewn-x"), uid), /can be written by others/);
    assert.ok(!existsSync(join(open, "new")), "made nothing");
    chmodSync(open, 0o1777);
    assert.equal(statSync(makeSecretsFolder(join(open, "hewn-x"), uid)).mode & 0o777, 0o700, "sticky, as /tmp");
    chmodSync(open, 0o700);
  });

  test("its real path is what's checked: a link to a folder whose name workerd's config can't hold is refused", () => {
    const odd = join(root, 'odd"name');
    mkdirSync(odd, { mode: 0o700 });
    symlinkSync(odd, join(root, "plain-link"));
    assert.throws(() => makeSecretsFolder(join(root, "plain-link", "hewn-x"), uid), /can't hold a quote/);
  });

  test("checking (hewn doctor) makes nothing; what fails is said the same way", () => {
    const missing = join(root, "not-yet", "hewn-x");
    assert.equal(checkSecretsFolder(missing, uid), undefined);
    assert.ok(!existsSync(join(root, "not-yet")));
    const made = makeSecretsFolder(join(root, "checked", "hewn-x"), uid);
    assert.equal(checkSecretsFolder(made, uid), made);
    chmodSync(made, 0o755);
    assert.throws(() => checkSecretsFolder(made, uid), /can be opened by others/);
  });
});
