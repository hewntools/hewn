// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn with its OS sandbox on (Seatbelt on macOS, bubblewrap on Linux): the platform may write only its own parts of
// the data folder, so what the tools' sandbox binds stays what the supervisor made; the tools never start through a
// link; and a sandboxed Hewn works end to end. On Linux, run with bubblewrap: see "Linux, in Docker" below.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { builderSandboxAvailable } from "@hewntools/cli/builders/sandbox.ts";
import { backupNow } from "@hewntools/cli/backup.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { blobFile, buildIdOf, noLinks, platformSandbox, sandboxed, toolsSandbox } from "@hewntools/cli/supervisor/index.ts";
import { readZip } from "@hewntools/cli/zip.ts";
import { STORAGE_KEYS } from "@hewntools/cli/supervisor/format.ts";
import { FIXTURES } from "./helpers.ts";
import { withSystemPath } from "./system-path.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

// Linux, in Docker (from a clean copy of the branch, so the Linux packages are its own):
//   git archive HEAD | (mkdir -p /tmp/hewn-linux && tar -x -C /tmp/hewn-linux)
//   docker run --rm --privileged -v /tmp/hewn-linux:/w -w /w node:24-bookworm sh -c \
//     'apt-get update -qq && apt-get install -y -qq bubblewrap >/dev/null && npm ci --ignore-scripts -s && npm rebuild workerd -s \
//      && node --test --test-force-exit test/workerd-sandboxed.test.ts'
const sandbox = builderSandboxAvailable().ok;

/**
 * A data folder as the supervisor makes it: its storage, the tools', the blobs, the sockets' folder, the tools' config.
 * Outside the temp folders, as a home's is: the OS sandbox lets anything write there on macOS.
 */
const outsideTemp = (prefix: string) => realpathSync(mkdtempSync(join(homedir(), prefix)));
function dataFolder() {
  const data = outsideTemp(".hewn-sb-data-");
  for (const d of [join("do", STORAGE_KEYS.owner), join("do", STORAGE_KEYS.capability), "blobs", "run"]) mkdirSync(join(data, d), { recursive: true });
  writeFileSync(join(data, "tools.capnp"), "# the tools' config\n");
  return data;
}

test("the platform's sandbox writes its storage, the blobs and the sockets' folder, and nothing else of the data folder: not what the tools' sandbox binds", { skip: !sandbox && "no OS sandbox here" }, () => {
  const data = dataFolder();
  const elsewhere = outsideTemp(".hewn-sb-elsewhere-");
  try {
    const rules = platformSandbox(data, []);
    const run = (script: string) => {
      const cmd = sandboxed(["/bin/sh", "-c", script], rules);
      return spawnSync(cmd[0], cmd.slice(1), { cwd: data, env: withSystemPath() }).status === 0;
    };
    assert.ok(run(`echo x > ${join(data, "do", STORAGE_KEYS.owner, "own.sqlite")}`), "its storage");
    assert.ok(run(`echo x > ${join(data, "blobs", "b")}`), "the blobs");
    assert.ok(run(`echo x > ${join(data, "run", "s")}`), "the sockets' folder");
    assert.ok(run(`cat ${join(data, "tools.capnp")}`), "it reads the data folder");
    // What the tools' sandbox binds, turned into links to elsewhere, or changed.
    const attempts = [`mv ${join(data, "run")} ${join(data, "run.old")}`, `echo '(evil)' > ${join(data, "tools.capnp")}`, `ln -s ${elsewhere} ${join(data, "tools-secrets")}`, `rm -rf ${join(data, "do", STORAGE_KEYS.capability)} && ln -s ${elsewhere} ${join(data, "do", STORAGE_KEYS.capability)}`];
    // The sockets' folder itself, emptied and made a link: on Linux it's bound in a data folder bound read-only. On macOS
    // Seatbelt lets the folder go, but matches real paths, so a link there leads the tools nowhere; noLinks (below)
    // refuses it before they start either way.
    if (platform() !== "darwin") attempts.push(`rm -rf ${join(data, "run")} && ln -s ${elsewhere} ${join(data, "run")}`);
    for (const attempt of attempts) assert.equal(run(attempt), false, attempt);
    assert.deepEqual([realpathSync(join(data, "run")), realpathSync(join(data, "do", STORAGE_KEYS.capability)), existsSync(join(data, "tools-secrets"))], [join(data, "run"), join(data, "do", STORAGE_KEYS.capability), false]);
  } finally {
    rmSync(data, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("the tools' sandbox never reads the file a secrets key is handed in by, even in a folder it may read", { skip: !sandbox && "no OS sandbox here" }, () => {
  const data = dataFolder();
  const bin = outsideTemp(".hewn-sb-bin-");
  try {
    writeFileSync(join(bin, "readable"), "TOOL");
    writeFileSync(join(bin, "hewn.key"), "HANDED-IN-KEY", { mode: 0o600 });
    const read = (rules: ReturnType<typeof toolsSandbox>, file: string) => {
      const cmd = sandboxed(["/bin/cat", file], rules);
      return spawnSync(cmd[0], cmd.slice(1), { cwd: data, env: withSystemPath(), encoding: "utf8" }).stdout;
    };
    assert.equal(read(toolsSandbox(data, data, bin), join(bin, "hewn.key")), "HANDED-IN-KEY", "readable without it: the test reaches it");
    const rules = toolsSandbox(data, data, bin, undefined, join(bin, "hewn.key"));
    assert.equal(read(rules, join(bin, "readable")), "TOOL", "the folder stays readable");
    assert.ok(!read(rules, join(bin, "hewn.key")).includes("HANDED-IN-KEY"), "the key file isn't");
  } finally {
    rmSync(data, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("the tools aren't started in their sandbox through a link in the data folder", () => {
  const data = dataFolder();
  const elsewhere = outsideTemp(".hewn-sb-elsewhere-");
  try {
    const rules = toolsSandbox(data, data, "/bin");
    const paths = [...rules.readable, ...(rules.listable ?? []), ...rules.writable];
    noLinks(paths, data);
    rmSync(join(data, "run"), { recursive: true });
    symlinkSync(elsewhere, join(data, "run"));
    assert.throws(() => noLinks(paths, data), /run is a link to .*, and Hewn doesn't start the tools' workerd in its sandbox through a link: make it a folder \(or file\) of its own again; to keep Hewn's data somewhere else, link the whole workerd folder instead/);
    rmSync(join(data, "run"));
    mkdirSync(join(data, "run"));
    rmSync(join(data, "tools.capnp"));
    symlinkSync(join(elsewhere, "x"), join(data, "tools.capnp"));
    writeFileSync(join(elsewhere, "x"), "");
    assert.throws(() => noLinks(paths, data), /tools\.capnp is a link to/);
  } finally {
    rmSync(data, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("hewn serve with its OS sandbox on doesn't start through a link in the data folder, nor change what it leads to", { skip: !sandbox && "no OS sandbox here" }, async () => {
  const elsewhere = outsideTemp(".hewn-sb-elsewhere-");
  chmodSync(elsewhere, 0o755);
  try {
    await assert.rejects(
      startTestHost({ sandbox: true, parent: homedir(), prepare: (root) => (mkdirSync(join(root, "workerd"), { recursive: true }), symlinkSync(elsewhere, join(root, "workerd", "run"))) }),
      /run is a link to .*, and Hewn doesn't start its workerds in its sandbox through a link/,
    );
    assert.equal(statSync(elsewhere).mode & 0o777, 0o755, "its folder's mode not set through the link");
  } finally {
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("what workerd names to the supervisor stays inside: a build's id the core makes, a blob's key with no link on the way", () => {
  const dir = outsideTemp(".hewn-sb-names-");
  try {
    const builds = join(dir, "builds");
    mkdirSync(builds);
    for (const id of ["b-0123abcd", "b-0123abcd-validate", "b-0123abcd-check", "chk-89abcdef"]) assert.equal(buildIdOf(id, builds), id);
    for (const id of ["../..", "..", "b-0123abcd/../../x", "b-0123abc", "b-0123ABCD", "chk-zzzzzzzz", "b-0123abcd-other", "", 7, null]) assert.throws(() => buildIdOf(id, builds), /not a build's id/, String(id));
    symlinkSync(dir, join(builds, "b-11111111"));
    assert.throws(() => buildIdOf("b-11111111", builds), /is a link, not a build's workspace/);
    const blobs = join(dir, "blobs");
    mkdirSync(join(blobs, "attachments"), { recursive: true });
    mkdirSync(join(blobs, "screenshots", "b-0123abcd"), { recursive: true });
    assert.equal(blobFile("attachments/abc-1.png", blobs), join(blobs, "attachments", "abc-1.png"));
    assert.equal(blobFile("screenshots/b-0123abcd/home.png", blobs), join(blobs, "screenshots", "b-0123abcd", "home.png"));
    for (const key of ["../x", "attachments/../../x", "attachments/.bashrc", "attachments", "a/b/c/d", "/etc/passwd", "Attachments/x", 3]) assert.equal(blobFile(key, blobs), undefined, String(key));
    // A folder on the way made a link, then the blobs folder itself.
    mkdirSync(join(dir, "home"));
    symlinkSync(join(dir, "home"), join(blobs, "versions"));
    assert.equal(blobFile("versions/x.json", blobs), undefined);
    rmSync(blobs, { recursive: true });
    symlinkSync(join(dir, "home"), blobs);
    assert.equal(blobFile("attachments/x", blobs), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every workbench route takes the build's id through buildIdOf", () => {
  const src = readFileSync(new URL("../packages/cli/src/supervisor/index.ts", import.meta.url), "utf8");
  const routes = src.slice(src.indexOf('"/workbench/open"'), src.indexOf('"/workbench/check-result"'));
  assert.ok(routes.includes("buildIdOf(b.buildId, o.home.builds)"));
  assert.deepEqual(routes.replace(/buildIdOf\(b\.(buildId|to|from), o\.home\.builds\)/g, "").match(/\bb\.(buildId|to|from)\b/g), null);
  const visual = src.slice(src.indexOf('"/workbench/visual"'), src.indexOf('"/tools/stalled"'));
  assert.ok(visual.includes("buildIdOf(b.buildId, o.home.builds)"));
});

test("a backup doesn't walk into a data folder that's a link: what's there is never Hewn's", () => {
  const dir = outsideTemp(".hewn-sb-backup-");
  try {
    const home = openHome(join(dir, "home"));
    mkdirSync(join(home.root, "workerd", "do"), { recursive: true });
    mkdirSync(join(dir, "elsewhere"));
    writeFileSync(join(dir, "elsewhere", "private.txt"), "not Hewn's");
    symlinkSync(join(dir, "elsewhere"), join(home.root, "workerd", "blobs"));
    const made = backupNow(home, join(dir, "backups"));
    assert.deepEqual(readZip(readFileSync(made.file)).filter((e) => e.path.startsWith("workerd/blobs/")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("a Hewn with its OS sandbox on", { skip: !sandbox && "no OS sandbox here" }, () => {
  let h: TestHost;
  before(async () => {
    // Its home outside the temp folders, as a real one is, so the sandbox holds it to its own parts.
    // And the sandbox profiles an earlier version kept in the data folder, gone at start.
    h = await startTestHost({ sandbox: true, parent: homedir(), prepare: (root) => (mkdirSync(join(root, "workerd"), { recursive: true }), ["workerd.sb", "workerd-tools.sb"].forEach((f) => writeFileSync(join(root, "workerd", f), "(version 1)(allow default)"))) });
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(() => h?.stop());

  test("installs a tool, which writes its data and reads it back; Hewn's own data and blobs are written", async () => {
    await h.invoke("runaway", "tick", { tag: "sandboxed" });
    assert.equal((await h.invoke("runaway", "count")).result.rows.sandboxed, 1);
    assert.ok(existsSync(join(h.root, "workerd", "do", STORAGE_KEYS.owner)));
    assert.ok(existsSync(join(h.root, "workerd", "blobs")));
    assert.deepEqual(["workerd.sb", "workerd-tools.sb"].filter((f) => existsSync(join(h.root, "workerd", f))), []);
  });
});
