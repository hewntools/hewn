// SPDX-License-Identifier: AGPL-3.0-or-later
// scripts/docker-install.sh, served as https://hewn.tools/docker.sh: run as `curl … | sh` would, with a docker and a
// curl that answer as the real ones do. It makes Hewn's folder with the image's own compose file, its seccomp profile
// and a secrets key only its owner reads; run again in that folder, it keeps the key and a compose file changed there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const script = readFileSync(join(ROOT, "scripts", "docker-install.sh"), "utf8");

describe("docker.sh", () => {
  let tmp = "";
  let bin = "";
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "hewn-docker-sh-"));
    bin = join(tmp, "bin");
    mkdirSync(bin);
    // docker: Compose v2, a daemon, the image at 0.5.0 with its seccomp and AppArmor profiles.
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh
case "$1 $2" in
  "compose version"|"info "*) exit 0 ;;
  "pull -q") exit 0 ;;
esac
case "$*" in
  *"--entrypoint hewn"*" version") echo 0.5.0 ;;
  *"--entrypoint cat"*"/seccomp.json") echo '{"defaultAction":"SCMP_ACT_ERRNO"}' ;;
  *"--entrypoint cat"*"/apparmor") echo 'profile hewn {}' ;;
  *) echo "unexpected: docker $*" >&2; exit 2 ;;
esac
`,
    );
    // curl: writes the URL it was asked for into the file after -o.
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/sh
url=; out=
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -*) ;; *) url=$1 ;; esac; shift; done
printf '# compose file from %s\\n' "$url" > "$out"
`,
    );
    chmodSync(join(bin, "docker"), 0o755);
    chmodSync(join(bin, "curl"), 0o755);
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  const run = (cwd: string, path = `${bin}:/usr/bin:/bin`) =>
    spawnSync("sh", [], { input: script, cwd, encoding: "utf8", env: { PATH: path, HOME: tmp, HEWN_NO_SUDO: "1" } });

  test("a first run makes hewn/ with the release's compose file, the seccomp profile and a key only its owner reads", () => {
    const here = join(tmp, "first");
    mkdirSync(here);
    const r = run(here);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const dir = join(here, "hewn");
    assert.equal(readFileSync(join(dir, "compose.yaml"), "utf8"), "# compose file from https://raw.githubusercontent.com/hewntools/hewn/v0.5.0/docker/compose.yaml\n");
    assert.match(readFileSync(join(dir, "seccomp.json"), "utf8"), /SCMP_ACT_ERRNO/);
    const key = readFileSync(join(dir, "hewn.key"), "utf8").trim();
    assert.equal(Buffer.from(key, "base64").length, 32, "32 random bytes, base64");
    assert.equal(statSync(join(dir, "hewn.key")).mode & 0o777, 0o600);
    assert.match(r.stdout, /✔ Hewn 0\.5\.0/);
    assert.match(r.stdout, /Keep a copy of hewn\.key somewhere else/);
    assert.match(r.stdout, /Start it:\n {2}cd hewn && docker compose up -d\n/);
    assert.ok(!existsSync(join(dir, "compose.yaml.new")) && !existsSync(join(dir, "seccomp.json.new")), "no leftovers");
  });

  test("run again in the folder, it keeps the key, and a compose file changed there stays with the release's beside it", () => {
    const dir = join(tmp, "first", "hewn");
    const key = readFileSync(join(dir, "hewn.key"), "utf8");
    const again = run(dir);
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.equal(readFileSync(join(dir, "hewn.key"), "utf8"), key);
    assert.doesNotMatch(again.stdout, /Keep a copy of hewn\.key/, "said once, when the key is made");
    assert.match(again.stdout, /Start it:\n {2}docker compose up -d\n/);
    assert.ok(!existsSync(join(dir, "hewn")), "no folder inside the folder");

    appendFileSync(join(dir, "compose.yaml"), "# mine\n");
    const changed = run(dir);
    assert.equal(changed.status, 0, changed.stderr + changed.stdout);
    assert.match(readFileSync(join(dir, "compose.yaml"), "utf8"), /# mine/);
    assert.ok(existsSync(join(dir, "compose.yaml.new")));
    assert.match(changed.stdout, /! compose\.yaml was changed here, so it stays\. Hewn 0\.5\.0's is compose\.yaml\.new beside it/);
  });

  const dockerInUsrBin = spawnSync("sh", ["-c", "command -v docker"], { env: { PATH: "/usr/bin:/bin" } }).status === 0;
  test("without Docker it says where to get it, and makes nothing", { skip: dockerInUsrBin && "Docker is in /usr/bin here, so it can't be left off PATH" }, () => {
    const here = join(tmp, "none");
    mkdirSync(here);
    const r = run(here, "/usr/bin:/bin");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /✖ Hewn in Docker needs Docker: https:\/\/docs\.docker\.com\/engine\/install\//);
    assert.ok(!existsSync(join(here, "hewn")));
  });
});
