// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { makeSecretsFolder, secretsFolder } from "@hewntools/cli/secrets-dir.ts";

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

  test("Hewn's folder is made yours alone (0700); one others can open, a link or a file there is refused", () => {
    const made = makeSecretsFolder(join(root, "made", "hewn-x"), uid);
    assert.equal(statSync(made).mode & 0o777, 0o700);
    assert.equal(makeSecretsFolder(made, uid), made, "again, as it is");
    const loose = join(root, "loose", "hewn-x");
    mkdirSync(loose, { recursive: true });
    chmodSync(loose, 0o755);
    assert.throws(() => makeSecretsFolder(loose, uid), /only you can open/);
    const linked = join(root, "linked", "hewn-x");
    mkdirSync(dirname(linked));
    symlinkSync(made, linked);
    assert.throws(() => makeSecretsFolder(linked, uid), /only you can open/);
    assert.throws(() => makeSecretsFolder(made, uid + 1), /can be changed by another user|only you can open/, "not yours");
    assert.ok(existsSync(made));
  });
});
