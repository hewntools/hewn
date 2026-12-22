// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image (docker/): what the page says is what ships, and the image's paths agree with each other.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("the Docker page's compose file is docker/compose.yaml", () => {
  const page = read("docs/docker.md");
  const block = /```yaml\n([\s\S]*?)```/.exec(page)?.[1];
  assert.equal(block, read("docker/compose.yaml"));
});

test("the compose file, the image and its hewn script agree: volumes, the key's tmpfs, the user, the security options", () => {
  const compose = read("docker/compose.yaml");
  const image = read("docker/Dockerfile");
  const script = read("docker/hewn");
  for (const dir of ["/hewn/home", "/hewn/home-backups", "/hewn/builders"]) {
    assert.ok(compose.includes(`:${dir}\n`), `compose mounts ${dir}`);
    assert.ok(image.includes(`"${dir}"`), `the image declares ${dir}`);
  }
  assert.match(image, /HEWN_HOME=\/hewn\/home \\/);
  assert.match(image, /HEWN_BUILDER_HOME=\/hewn\/builders \\/);
  assert.match(image, /useradd --uid 10001 /);
  assert.match(script, /^ID=10001$/m);
  assert.match(script, /^RUN=\/run\/hewn /m);
  assert.match(compose, /- \/run\/hewn:mode=0700,uid=10001,gid=10001\n/);
  assert.match(script, /^SOURCE=\/run\/secrets\/hewn_key /m);
  assert.match(compose, /secrets:\n {6}- hewn_key\n/);
  assert.match(compose, /- seccomp=unconfined\n {6}- systempaths=unconfined\n/);
  assert.doesNotMatch(compose, /cap_add|privileged|user:/, "no capability, no root, no other user");
  // The playwright-core CI fetches its browser with (ci.yml), so the image's visual check renders as CI's does.
  const ci = /playwright-core@([\d.]+)/.exec(read(".github/workflows/ci.yml"))?.[1];
  assert.match(image, new RegExp(`ARG PLAYWRIGHT_CORE=${ci?.replaceAll(".", "\\.")}\\n`));
});

test("the image's hewn script is sh that parses", () => {
  const r = spawnSync("sh", ["-n", join(ROOT, "docker", "hewn")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("HEWN_PUBLIC_LISTEN: the public listener's address from the environment, an IPv4 address or nothing", async () => {
  const { publicListenFromEnv } = await import("@hewntools/cli/config.ts");
  assert.equal(publicListenFromEnv({}), undefined);
  assert.equal(publicListenFromEnv({ HEWN_PUBLIC_LISTEN: "0.0.0.0" }), "0.0.0.0");
  assert.throws(() => publicListenFromEnv({ HEWN_PUBLIC_LISTEN: "example.com" }), /HEWN_PUBLIC_LISTEN must be an IPv4 address .*, not example\.com/);
});
