// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image (docker/): what the page says is what ships, and the image's paths agree with each other.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { hewnProfile, madeFrom, profileText, SANDBOX_CALLS } from "../scripts/seccomp-profile.ts";

const ROOT = resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("the Docker page's compose file is docker/compose.yaml", () => {
  const page = read("docs/docker.md");
  const block = /```yaml\n([\s\S]*?)```/.exec(page)?.[1];
  assert.equal(block, read("docker/compose.yaml"));
});

test("the compose file's tunnel is off until turned on: its own profile, its token from a file, a pinned image, no capabilities and no port", () => {
  const compose = read("docker/compose.yaml");
  const tunnel = /\n {2}tunnel:\n((?: {4}.*\n| {6}.*\n)+)/.exec(compose)?.[1] ?? "";
  assert.match(tunnel, /^ {4}image: cloudflare\/cloudflared:\d{4}\.\d+\.\d+\n/);
  assert.match(tunnel, /\n {4}profiles:\n {6}- tunnel\n/);
  assert.match(tunnel, /\n {4}command: tunnel --no-autoupdate run --token-file \/run\/secrets\/tunnel_token\n/);
  assert.match(tunnel, /\n {4}secrets:\n {6}- tunnel_token\n/);
  assert.match(tunnel, /\n {4}read_only: true\n {4}cap_drop:\n {6}- ALL\n {4}security_opt:\n {6}- no-new-privileges:true\n/);
  assert.doesNotMatch(tunnel, /ports:|environment:|TUNNEL_TOKEN=/);
  assert.match(compose, /\n {2}tunnel_token:\n {4}file: \.\/tunnel\.token\n/);
  // The docs turn it on, and say what Linux needs: the image's own user reads the token.
  const page = read("docs/docker.md");
  for (const s of ["echo COMPOSE_PROFILES=tunnel >> .env", "(umask 077; cat > tunnel.token)", "sudo chown 65532 tunnel.token", "`http://hewn:7718`", "docker compose rm -sf tunnel"]) assert.ok(page.includes(s), s);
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
  assert.match(compose, /- seccomp=\.\/seccomp\.json\n {6}- systempaths=unconfined\n {6}- apparmor=hewn\n/);
  // Nothing stays root: the script starts tini as the hewn user, and the health check asks as that user.
  assert.match(image, /^ENTRYPOINT \["\/usr\/local\/sbin\/hewn"\]$/m);
  assert.match(image, /^HEALTHCHECK .*CMD \["\/usr\/local\/sbin\/hewn-health"\]$/m);
  assert.match(script, /\[ "\$\$" != 1 \] \|\| init="\/usr\/bin\/tini --"/);
  assert.match(script, /--bounding-set=-all --no-new-privs -- \$init "\$SELF" "\$@"/);
  assert.match(read("docker/hewn-health"), /--bounding-set=-all --no-new-privs -- node /);
  assert.doesNotMatch(compose, /cap_add|privileged|user:/, "no capability, no root, no other user");
  // The playwright-core CI fetches its browser with (ci.yml), so the image's visual check renders as CI's does.
  const ci = /PLAYWRIGHT_VERSION: ([\d.]+)/.exec(read(".github/workflows/ci.yml"))?.[1];
  assert.ok(ci, "ci.yml names playwright-core's version as PLAYWRIGHT_VERSION");
  assert.match(image, new RegExp(`ARG PLAYWRIGHT_CORE=${ci.replaceAll(".", "\\.")}\\n`));
  // macOS runs the same E2E with the same browser (macos.yml).
  assert.match(read(".github/workflows/macos.yml"), new RegExp(`playwright-core@${ci.replaceAll(".", "\\.")}\\b`));
});

test("doctor reads who the running Hewn is from its process: a pid that isn't there gives nothing", async () => {
  const { processUser } = await import("@hewntools/cli/doctor.ts");
  assert.equal(processUser(2 ** 22 + 12345), undefined);
  if (process.platform === "linux") assert.deepEqual(processUser(process.pid)?.uid, process.getuid!());
});

test("the image's hewn and hewn-health scripts are sh that parses", () => {
  for (const f of ["hewn", "hewn-health"]) {
    const r = spawnSync("sh", ["-n", join(ROOT, "docker", f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test("Hewn's AppArmor profile: the image carries it where the docs and the script load it from; /proc/sys out of reach", () => {
  const profile = read("docker/apparmor/hewn");
  assert.match(profile, /^profile hewn flags=/m);
  // ABI 3.0, as Docker's own template: AppArmor 3 (Ubuntu 22.04, Debian 12) can't load 4.0. runc and crun send docker stop's signal; its processes read each other's /proc entries under the stacked label too.
  assert.match(profile, /\nabi <abi\/3\.0>,\n/);
  assert.doesNotMatch(profile, /userns/);
  for (const rule of ["signal (receive) peer=runc,", "signal (receive) peer=crun,", 'signal (send,receive) peer="unconfined//&hewn",', 'ptrace (trace,read,tracedby,readby) peer="unconfined//&hewn",', "mount,", "pivot_root,", "deny @{PROC}/sys/** wklx,", "deny @{PROC}/sysrq-trigger rwklx,", "deny @{PROC}/* w,"]) assert.ok(profile.includes(`  ${rule}\n`), rule);
  const where = "/usr/local/share/hewn/apparmor";
  assert.ok(read("docker/Dockerfile").includes(`COPY --chmod=644 docker/apparmor/hewn ${where}\n`));
  const load = `docker run --rm --entrypoint cat ghcr.io/hewntools/hewn ${where} | sudo tee /etc/apparmor.d/hewn >/dev/null`;
  assert.ok(read("docs/docker.md").includes(`${load}\nsudo apparmor_parser -r -W /etc/apparmor.d/hewn\n`), "the page loads it");
  assert.ok(read("docker/hewn").includes("docker run --rm --entrypoint cat $IMAGE /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null && sudo apparmor_parser -r -W /etc/apparmor.d/hewn"), "the refusal names it");
});

test("HEWN_PUBLIC_LISTEN: the public listener's address from the environment, an IPv4 address or nothing", async () => {
  const { publicListenFromEnv } = await import("@hewntools/cli/config.ts");
  assert.equal(publicListenFromEnv({}), undefined);
  assert.equal(publicListenFromEnv({ HEWN_PUBLIC_LISTEN: "0.0.0.0" }), "0.0.0.0");
  assert.equal(publicListenFromEnv({ HEWN_PUBLIC_LISTEN: "127.0.0.1" }), undefined, "where it always answers: a second listener there would clash");
  assert.throws(() => publicListenFromEnv({ HEWN_PUBLIC_LISTEN: "example.com" }), /HEWN_PUBLIC_LISTEN must be an IPv4 address .*, not example\.com/);
});

test("hewn url's proxy steps: a Caddy block to copy as it is; in Docker the published port and docker compose exec", async () => {
  const { proxySteps } = await import("@hewntools/cli/url-steps.ts");
  const docker = proxySteps("https://hewn.example.com", 7717, { docker: true, network: "0.0.0.0" });
  assert.match(docker, /hewn\.example\.com \{\n {7}reverse_proxy 127\.0\.0\.1:7718\n {5}\}/, "nothing after the address in the block");
  assert.match(docker, /forwarding to 127\.0\.0\.1:7718 \(the port the compose file publishes on this machine\)/);
  assert.match(docker, /docker compose exec hewn hewn open --print \(on this machine\)/);
  assert.doesNotMatch(docker, /hewn url --listen/);
  const lan = proxySteps("https://hewn.example.com", 7717, { docker: false, network: "192.168.1.50" });
  assert.match(lan, /reverse_proxy 192\.168\.1\.50:7718\n/);
  assert.match(proxySteps("https://hewn.example.com", 7717, { docker: false }), /Caddy on another machine\? hewn url --listen/);
});

test("the seccomp profile is Docker's default with the sandbox's calls allowed: its licence and source in its comment, the image carries it, the docs fetch it", () => {
  const profile = JSON.parse(read("docker/seccomp.json"));
  assert.equal(profile.comment[0], "SPDX-License-Identifier: Apache-2.0");
  assert.match(profile.comment[1], /moby\/profiles\) at [0-9a-f]{40}, licensed under the Apache License 2\.0/);
  assert.equal(profile.defaultAction, "SCMP_ACT_ERRNO");
  assert.deepEqual(profile.syscalls.at(-1), { names: SANDBOX_CALLS, action: "SCMP_ACT_ALLOW", comment: "Hewn's sandbox (bubblewrap): its namespaces and mounts, without CAP_SYS_ADMIN" });
  // Docker's clone rules for a container without CAP_SYS_ADMIN are gone; clone3 still answers ENOSYS.
  assert.ok(!profile.syscalls.some((r: { names: string[]; args?: unknown[] }) => r.names.includes("clone") && r.args?.length));
  assert.ok(profile.syscalls.some((r: { names: string[]; errnoRet?: number }) => r.names.length === 1 && r.names[0] === "clone3" && r.errnoRet === 38));
  // Made again from what it was made from (the two rules put back), it comes out the same.
  const clone = (index: number, s390: boolean) => ({ names: ["clone"], action: "SCMP_ACT_ALLOW", args: [{ index, value: 2114060288, op: "SCMP_CMP_MASKED_EQ" }], excludes: { caps: ["CAP_SYS_ADMIN"], ...(s390 ? {} : { arches: ["s390", "s390x"] }) } });
  const { comment, ...made } = profile;
  const base = { ...made, syscalls: [clone(0, false), clone(1, true), ...made.syscalls.slice(0, -1)] };
  assert.deepEqual(hewnProfile(base, madeFrom(profile)), profile);
  // The commit it names is the one --check makes it again from, and the file is the script's own text of it.
  assert.equal(madeFrom(profile), /at ([0-9a-f]{40})/.exec(comment[1])![1]);
  assert.equal(profileText(hewnProfile(base, madeFrom(profile))), read("docker/seccomp.json"));
  assert.throws(() => madeFrom({ defaultAction: "SCMP_ACT_ERRNO", syscalls: [] }), /names no moby\/profiles commit/);
  assert.throws(() => hewnProfile({ defaultAction: "SCMP_ACT_ERRNO", syscalls: [] }, "x"), /two clone rules/);
  assert.match(read("docker/Dockerfile"), /COPY --chmod=644 docker\/seccomp\.json \/usr\/local\/share\/hewn\/seccomp\.json/);
  const fetch = "docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json";
  for (const f of ["docs/docker.md", "docker/compose.yaml", "docker/hewn"]) assert.ok(read(f).includes(f === "docker/hewn" ? fetch.replace("ghcr.io/hewntools/hewn", "$IMAGE") : fetch), f);
});

test("the sandbox's refusal: each step on lines of its own, its command alone; a kernel without user namespaces gets the host's commands, each setting in its own file, whenever it applies", (t) => {
  const script = read("docker/hewn");
  // The script's own step functions, run with the kernel's two settings in files of the test's.
  const defs = [/^NL='\n'$/m, /^cmdstep\(\) \{.*\}$/m, /^userns_step\(\) \{\n[\s\S]*?\n\}$/m].map((re) => re.exec(script)?.[0] ?? assert.fail(String(re))).join("\n");
  const dir = mkdtempSync(join(tmpdir(), "hewn-userns-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "0"), "0\n");
  writeFileSync(join(dir, "1"), "1\n");
  const run = (body: string) => execFileSync("sh", ["-c", `${defs}\n${body}`], { encoding: "utf8" });
  const step = (max: string, clone: string) => run(`userns_step ${join(dir, max)} ${join(dir, clone)}`);
  const allowMax = "  sudo sysctl -w user.max_user_namespaces=15000 && echo user.max_user_namespaces=15000 | sudo tee /etc/sysctl.d/60-hewn-userns-max.conf >/dev/null";
  const allowClone = "sudo sysctl -w kernel.unprivileged_userns_clone=1 && echo kernel.unprivileged_userns_clone=1 | sudo tee /etc/sysctl.d/60-hewn-userns-clone.conf >/dev/null";
  const lead = "and the sandbox needs them; docs/docker.md says what this changes for the whole machine. Allow them on the host, now and after each restart:";
  assert.equal(step("0", "1"), `\nThis machine's kernel allows no user namespaces (user.max_user_namespaces is 0), ${lead}\n${allowMax}`);
  assert.equal(step("1", "0"), `\nThis machine's kernel keeps user namespaces to root (kernel.unprivileged_userns_clone is 0), ${lead}\n  ${allowClone}`);
  // Both: one sentence names both, and each setting keeps a file of its own, so neither step undoes the other.
  assert.equal(step("0", "0"), `\nThis machine's kernel allows no user namespaces (user.max_user_namespaces is 0) and keeps user namespaces to root (kernel.unprivileged_userns_clone is 0), ${lead}\n${allowMax} && ${allowClone}`);
  assert.equal(step("1", "1"), "");
  assert.equal(step("missing", "missing"), "");
  // Every command ends its line: nothing (a full stop, the next sentence) after it.
  const steps = run(`printf 'first.%s%s' "$(cmdstep "One" "do one")" "$(userns_step ${join(dir, "0")} ${join(dir, "1")})"`);
  assert.deepEqual(steps.split("\n").filter((l) => l.startsWith("  ")).map((l) => l.trim()), ["do one", allowMax.trim()]);
  assert.match(steps, /^first\.\nOne:\n {2}do one\nThis machine's kernel/);
  // Each step of the refusal is one: its sentence, then its command.
  for (const s of ["Hewn's seccomp profile goes beside the compose file", "If the image was upgraded, fetch seccomp.json again beside the compose file", "Hewn's AppArmor profile is loaded on the host once"]) assert.ok(script.includes(`cmdstep "${s}" "`), s);
  assert.doesNotMatch(script, /step="\$step\. |step="\. |stale="\. /);
  // With an option missing too, it's named after the option's steps; otherwise it comes before a stale profile's.
  assert.ok(script.includes('if [ -n "$missing" ]; then step="$step$userns"; else step="${userns:-$stale}"; fi'));
  const page = read("docs/docker.md");
  assert.match(page, /The setting is the whole machine's: every program on it can then make user namespaces, not just Hewn's container\./);
  assert.ok(page.includes("grep -rsE 'user_namespaces|userns_clone' /etc/sysctl.conf /etc/sysctl.d /run/sysctl.d /usr/local/lib/sysctl.d /usr/lib/sysctl.d /lib/sysctl.d"));
});

test("the builder Hewn downloads lives in the builders' volume: on the hewn user's PATH only, never root's, and the hewn user's home (its logins) is there too", () => {
  const image = read("docker/Dockerfile");
  const script = read("docker/hewn");
  // Root runs both scripts: its PATH holds the system's folders only, set before anything runs by name.
  assert.doesNotMatch(image, /ENV PATH/);
  for (const f of ["docker/hewn", "docker/hewn-health"]) assert.match(read(f), /\nset -eu\n(#[^\n]*\n)*PATH=\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin\nexport PATH\n/, f);
  assert.match(script, /exec env PATH="\$HEWN_BUILDER_HOME\/cli\/bin:\$PATH" "\$HEWN" "\$@"\n$/);
  assert.match(image, /useradd --uid 10001 [^\n]*--home-dir \/hewn\/builders\/home /);
  assert.match(script, /exec env HOME="\$HEWN_BUILDER_HOME\/home" /);
  assert.doesNotMatch(image + script + read("docker/hewn-health"), /\/home\/hewn\b/);
});

test("the image's own npm installs run no package's install script but esbuild's and workerd's, by name", () => {
  const image = read("docker/Dockerfile");
  for (const line of image.split("\n").filter((l) => /\bnpm (i|install)\b/.test(l))) assert.match(line, /--ignore-scripts/, line);
  assert.match(image, /npm rebuild -g --allow-scripts=esbuild,workerd esbuild workerd/);
});
