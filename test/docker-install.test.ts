// SPDX-License-Identifier: AGPL-3.0-or-later
// scripts/docker-install.sh, served as https://hewn.tools/docker.sh: run as `curl … | sh` would, with a docker and a
// curl that answer as the real ones do, and only the tools it needs on PATH. It makes Hewn's folder with the compose
// file of the image's release, its seccomp profile and a secrets key only its owner reads. Run again in that folder, it
// keeps the key, replaces a compose file no one changed and keeps one changed there. It refuses a folder others can
// write to, and the image compose.yaml names is the one it reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const script = readFileSync(join(ROOT, "scripts", "docker-install.sh"), "utf8");
const TOOLS = ["awk", "base64", "cat", "cmp", "cp", "head", "ls", "mkdir", "mktemp", "mv", "rm", "sed", "tr"];

describe("docker.sh", () => {
  let tmp = "";
  let bin = "";
  let noDocker = "";
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "hewn-docker-sh-"));
    bin = join(tmp, "bin");
    noDocker = join(tmp, "bin-no-docker");
    for (const d of [bin, noDocker]) {
      mkdirSync(d);
      for (const t of TOOLS) {
        const real = spawnSync("/bin/sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim();
        assert.ok(real, `${t} on this machine`);
        symlinkSync(real, join(d, t));
      }
    }
    // docker: Compose v2, a daemon, and images whose version is their tag (0.5.0 for latest), with both profiles.
    // Each call is logged, so a test can see which image was read.
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh
echo "$*" >> "$HOME/docker.log"
case "$1 $2" in
  "compose version"|"info "*|"pull -q") exit 0 ;;
esac
for a; do image=$a; case "$a" in */*) break ;; esac; done
case "$*" in
  *"--entrypoint hewn"*" version") case "$image" in *:latest) echo 0.5.0 ;; *) echo "\${image##*:}" ;; esac ;;
  *"--entrypoint cat"*"/seccomp.json") echo '{"defaultAction":"SCMP_ACT_ERRNO"}' ;;
  *"--entrypoint cat"*"/apparmor") echo 'profile hewn {}' ;;
  *) echo "unexpected: docker $*" >&2; exit 2 ;;
esac
`,
    );
    // curl: the compose file of the asked release, docker/compose.yaml itself, so a change to its layout reaches these
    // tests. RELEASE_REV stands for what changes in it between releases (the tunnel's image), and BROKEN_COMPOSE for a
    // release whose hewn service has no image line.
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/sh
url=; out=
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -*) ;; *) url=$1 ;; esac; shift; done
sed -e "s|cloudflare/cloudflared:.*|cloudflare/cloudflared:\${RELEASE_REV:-1}|" \${BROKEN_COMPOSE:+-e "/^    image: ghcr/d"} "${join(ROOT, "docker", "compose.yaml")}" > "$out"
echo "# from $url" >> "$out"
`,
    );
    for (const f of ["docker", "curl"]) chmodSync(join(bin, f), 0o755);
    symlinkSync(join(bin, "curl"), join(noDocker, "curl"));
    writeFileSync(join(tmp, "apparmor-off"), "N\n");
    writeFileSync(join(tmp, "apparmor-on"), "Y\n");
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  const run = (cwd: string, env: Record<string, string> = {}) => {
    rmSync(join(tmp, "docker.log"), { force: true });
    return spawnSync("/bin/sh", [], {
      input: script,
      cwd,
      encoding: "utf8",
      env: { PATH: bin, HOME: tmp, HEWN_NO_SUDO: "1", _HEWN_APPARMOR: join(tmp, "apparmor-off"), ...env },
    });
  };
  const dockerLog = () => readFileSync(join(tmp, "docker.log"), "utf8");
  const mkdir = (name: string) => {
    const d = join(tmp, name);
    mkdirSync(d);
    chmodSync(d, 0o755);
    return d;
  };

  test("a first run makes hewn/ with the release's compose file, the seccomp profile and a key only its owner reads", () => {
    const here = mkdir("first");
    const r = run(here);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const dir = join(here, "hewn");
    const compose = readFileSync(join(dir, "compose.yaml"), "utf8");
    assert.match(compose, /# from https:\/\/raw\.githubusercontent\.com\/hewntools\/hewn\/v0\.5\.0\/docker\/compose\.yaml\n/);
    assert.equal(readFileSync(join(dir, ".compose.release.yaml"), "utf8"), compose, "what it wrote, to tell an unchanged file later");
    assert.match(readFileSync(join(dir, "seccomp.json"), "utf8"), /SCMP_ACT_ERRNO/);
    const key = readFileSync(join(dir, "hewn.key"), "utf8").trim();
    assert.equal(Buffer.from(key, "base64").length, 32, "32 random bytes, base64");
    assert.equal(statSync(join(dir, "hewn.key")).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o022, 0, "no one else may write to the folder");
    assert.match(r.stdout, /✔ Hewn 0\.5\.0/);
    assert.match(r.stdout, /Keep a copy of hewn\.key somewhere else/);
    assert.match(r.stdout, /Start it:\n {2}cd hewn && docker compose up -d\n/);
    assert.deepEqual(readdirSync(dir).sort(), [".compose.release.yaml", "compose.yaml", "hewn.key", "seccomp.json"]);
  });

  test("run again in the folder, it keeps the key and replaces a compose file no one changed with the new release's", () => {
    const dir = join(tmp, "first", "hewn");
    const key = readFileSync(join(dir, "hewn.key"), "utf8");
    const again = run(dir, { RELEASE_REV: "2" });
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.equal(readFileSync(join(dir, "hewn.key"), "utf8"), key);
    assert.match(readFileSync(join(dir, "compose.yaml"), "utf8"), /cloudflared:2\n/);
    assert.doesNotMatch(again.stdout, /was changed here/);
    assert.doesNotMatch(again.stdout, /Keep a copy of hewn\.key/, "said once, when the key is made");
    assert.match(again.stdout, /Start it:\n {2}docker compose up -d\n/);
    assert.ok(!existsSync(join(dir, "hewn")) && !existsSync(join(dir, "compose.yaml.new")));
  });

  test("a compose file changed there stays, with the release's beside it", () => {
    const dir = join(tmp, "first", "hewn");
    appendFileSync(join(dir, "compose.yaml"), "# mine\n");
    const r = run(dir, { RELEASE_REV: "3" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(readFileSync(join(dir, "compose.yaml"), "utf8"), /# mine/);
    assert.match(readFileSync(join(dir, "compose.yaml.new"), "utf8"), /cloudflared:3\n/);
    assert.match(r.stdout, /! compose\.yaml was changed here, so it stays\. Hewn 0\.5\.0's is compose\.yaml\.new beside it/);
  });

  test("the image compose.yaml names is the one it reads, and HEWN_IMAGE is written into a new compose file", () => {
    const dir = join(tmp, "first", "hewn");
    writeFileSync(join(dir, "compose.yaml"), readFileSync(join(dir, "compose.yaml"), "utf8").replace("hewn:latest", "hewn:0.4.17"));
    const pinned = run(dir);
    assert.equal(pinned.status, 0, pinned.stderr + pinned.stdout);
    assert.match(pinned.stdout, /Hewn 0\.4\.17 is ready/);
    assert.doesNotMatch(dockerLog(), /hewn:latest/);

    const here = mkdir("image");
    const r = run(here, { HEWN_IMAGE: "mirror.example/hewn:0.5.0" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const compose = readFileSync(join(here, "hewn", "compose.yaml"), "utf8");
    assert.match(compose, /^ {2}hewn:\n {4}image: mirror\.example\/hewn:0\.5\.0\n/m);
    assert.match(compose, /^ {2}tunnel:\n {4}image: cloudflare\/cloudflared:1\n/m);
    assert.doesNotMatch(dockerLog(), /ghcr\.io/);
  });

  test("a version pinned in compose.yaml and moved to the next one is an unchanged file: the release's replaces it", () => {
    const here = mkdir("pinned");
    assert.equal(run(here).status, 0);
    const dir = join(here, "hewn");
    const pin = (from: string, to: string) => writeFileSync(join(dir, "compose.yaml"), readFileSync(join(dir, "compose.yaml"), "utf8").replace(`hewn:${from}\n`, `hewn:${to}\n`));
    // As docs/docker.md says: the version in place of latest, then the next version at an update.
    pin("latest", "0.5.0");
    const pinned = run(dir);
    assert.equal(pinned.status, 0, pinned.stderr + pinned.stdout);
    pin("0.5.0", "0.5.1");
    const moved = run(dir, { RELEASE_REV: "2" });
    assert.equal(moved.status, 0, moved.stderr + moved.stdout);
    const compose = readFileSync(join(dir, "compose.yaml"), "utf8");
    assert.match(compose, /^ {4}image: ghcr\.io\/hewntools\/hewn:0\.5\.1\n/m);
    assert.match(compose, /cloudflared:2\n/, "the new release's compose file");
    assert.doesNotMatch(moved.stdout, /was changed here/);
    assert.ok(!existsSync(join(dir, "compose.yaml.new")));
  });

  test("HEWN_IMAGE at an update, in a folder whose compose file no one changed, replaces it with that image", () => {
    const here = mkdir("image-update");
    assert.equal(run(here).status, 0);
    const dir = join(here, "hewn");
    const r = run(dir, { HEWN_IMAGE: "mirror.example/hewn:0.5.1", RELEASE_REV: "2" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const compose = readFileSync(join(dir, "compose.yaml"), "utf8");
    assert.match(compose, /^ {4}image: mirror\.example\/hewn:0\.5\.1\n/m);
    assert.match(compose, /cloudflared:2\n/, "the new release's compose file");
    assert.doesNotMatch(r.stdout, /was changed here/);
    assert.ok(!existsSync(join(dir, "compose.yaml.new")));
    assert.match(r.stdout, /Hewn 0\.5\.1 is ready/);
  });

  test("a release whose compose file has no image line for hewn is refused, and nothing is changed", () => {
    const here = mkdir("broken");
    const r = run(here, { BROKEN_COMPOSE: "1" });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /✖ The compose file of Hewn 0\.5\.0 has no image line for hewn\./);
    assert.ok(!existsSync(join(here, "hewn", "compose.yaml")));
  });

  test("a folder others can write to is refused, and nothing in it is read or changed", () => {
    const shared = mkdir("shared");
    chmodSync(shared, 0o777);
    writeFileSync(join(shared, "compose.yaml"), "planted\n");
    writeFileSync(join(shared, "hewn.key"), "planted\n");
    const r = run(shared);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /✖ \. isn't a folder of this user, or others may write to it: chmod go-w \./);
    assert.equal(readFileSync(join(shared, "compose.yaml"), "utf8"), "planted\n");

    const parent = mkdir("parent");
    mkdirSync(join(parent, "hewn"));
    chmodSync(join(parent, "hewn"), 0o777);
    const planted = run(parent);
    assert.equal(planted.status, 1);
    assert.match(planted.stderr, /✖ hewn isn't a folder of this user, or others may write to it: chmod go-w hewn/);
    assert.deepEqual(readdirSync(join(parent, "hewn")), []);
    assert.ok(!existsSync(join(tmp, "docker.log")) || !/pull/.test(dockerLog()), "nothing pulled");
  });

  test("under umask 002 the files it writes aren't open to the group, so a second run takes them", () => {
    const here = mkdir("umask");
    const loose = (cwd: string) => spawnSync("/bin/sh", [], { input: `umask 002\n${script}`, cwd, encoding: "utf8", env: { PATH: bin, HOME: tmp, HEWN_NO_SUDO: "1", _HEWN_APPARMOR: join(tmp, "apparmor-off") } });
    const first = loose(here);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const dir = join(here, "hewn");
    for (const f of [".", "compose.yaml", ".compose.release.yaml", "seccomp.json"]) assert.equal(statSync(join(dir, f)).mode & 0o022, 0, f);
    const again = loose(dir);
    assert.equal(again.status, 0, again.stderr + again.stdout);
  });

  test("with AppArmor and no sudo, it says the two commands and leaves nothing of the profile in the folder", () => {
    const here = mkdir("apparmor");
    const r = run(here, { _HEWN_APPARMOR: join(tmp, "apparmor-on") });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /! This machine has AppArmor\. Load Hewn's profile for its container once, before you start it:\n {4}docker run --rm --entrypoint cat ghcr\.io\/hewntools\/hewn:latest \/usr\/local\/share\/hewn\/apparmor \| sudo tee \/etc\/apparmor\.d\/hewn >\/dev\/null\n {4}sudo apparmor_parser -r -W \/etc\/apparmor\.d\/hewn\n/);
    assert.deepEqual(readdirSync(join(here, "hewn")).sort(), [".compose.release.yaml", "compose.yaml", "hewn.key", "seccomp.json"]);
  });

  test("without Docker it says where to get it, and makes nothing", () => {
    const here = mkdir("none");
    const r = run(here, { PATH: noDocker });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /✖ Hewn in Docker needs Docker: https:\/\/docs\.docker\.com\/engine\/install\//);
    assert.deepEqual(readdirSync(here), []);
  });
});
