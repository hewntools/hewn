// SPDX-License-Identifier: AGPL-3.0-or-later
// How the platform's and the tools' processes reach each other: Unix sockets, or loopback ports when they're asked for
// (HEWN_CHANNEL=ports), when the socket's path is too long, or when the machine makes no socket.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { platform as osPlatform, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { channelFromEnv, chooseChannel, socketRefused } from "@hewntools/cli/supervisor/index.ts";
import { FIXTURES } from "./helpers.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

describe("which channel a start uses", () => {
  test("HEWN_CHANNEL: ports, or sockets (the same as unset); a typo is refused", () => {
    assert.equal(channelFromEnv({}), undefined);
    assert.equal(channelFromEnv({ HEWN_CHANNEL: "" }), undefined);
    assert.equal(channelFromEnv({ HEWN_CHANNEL: "sockets" }), "sockets");
    assert.equal(channelFromEnv({ HEWN_CHANNEL: "ports" }), "ports");
    for (const typo of ["port", "Ports", "off", "1", "tcp"]) assert.throws(() => channelFromEnv({ HEWN_CHANNEL: typo }), /HEWN_CHANNEL must be ports/, typo);
  });

  test("sockets where one can be made; ports when asked for, when the path is too long, or when the machine makes none", async () => {
    let tries = 0;
    const can = async () => (tries++, undefined);
    const short = "/home/me/.hewn/workerd/run/tools.sock";
    assert.deepEqual(await chooseChannel({ socketPath: short, refused: can }), { kind: "sockets" });
    assert.deepEqual(await chooseChannel({ asked: "sockets", socketPath: short, refused: can }), { kind: "sockets" });
    assert.equal(tries, 2);

    // Asked for: no socket is tried at all.
    assert.deepEqual(await chooseChannel({ asked: "ports", socketPath: short, refused: can }), { kind: "ports", why: "HEWN_CHANNEL=ports" });
    assert.equal(tries, 2);

    // A socket's path: at most 103 bytes on macOS, 107 on Linux (bytes, not characters).
    const of = (bytes: number) => "/" + "a".repeat(bytes - 1);
    for (const [platform, most] of [["darwin", 103], ["linux", 107]] as const) {
      assert.equal((await chooseChannel({ socketPath: of(most), platform, refused: can })).kind, "sockets", `${platform}: ${most} bytes fit`);
      assert.deepEqual(await chooseChannel({ socketPath: of(most + 1), platform, refused: can }), { kind: "ports", why: "the data dir's path is too long for a socket" });
    }
    assert.equal((await chooseChannel({ socketPath: "/" + "é".repeat(52), platform: "darwin", refused: can })).kind, "ports", "105 bytes in 53 characters");
    assert.equal(tries, 4, "a path that's too long isn't tried either");

    // The machine refuses (a sandbox that allows no Unix sockets): ports, and the log line says why.
    assert.deepEqual(await chooseChannel({ socketPath: short, refused: async () => "EPERM" }), { kind: "ports", why: "no Unix socket could be made in the data dir (EPERM)" });
    // Asked for sockets on such a machine: still ports. `sockets` is the default, not a demand that would stop Hewn.
    assert.equal((await chooseChannel({ asked: "sockets", socketPath: short, refused: async () => "EPERM" })).kind, "ports");
  });

  test("the try: a socket made and removed again; why not, where none can be made", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-ch-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.equal(await socketRefused(join(dir, "probe.sock")), undefined);
    assert.deepEqual(readdirSync(dir), [], "nothing is left there");
    // One a start that died left behind is no obstacle.
    assert.equal(await socketRefused(join(dir, "probe.sock")), undefined);
    // No such folder: the error's code (ENOENT on Linux, EACCES on macOS).
    assert.match((await socketRefused(join(dir, "gone", "probe.sock")))!, /^E[A-Z]+$/);
    // Something in the way that isn't a socket: said, not thrown.
    mkdirSync(join(dir, "probe.sock"));
    assert.match((await socketRefused(join(dir, "probe.sock")))!, /^E[A-Z_]+$/);
  });
});

// Both processes in their sandboxes where this machine has one, as `hewn serve` runs them.
const canSandbox = osPlatform() === "darwin" ? existsSync("/usr/bin/sandbox-exec") : spawnSync("bwrap", ["--version"]).status === 0;

describe(`the platform and the tools on loopback ports (HEWN_CHANNEL=ports)${canSandbox ? ", both processes sandboxed" : ""}`, () => {
  let h: TestHost;
  const lines: string[] = [];
  before(async () => {
    h = await startTestHost({ channel: "ports", sandbox: canSandbox, log: (l) => void lines.push(l) });
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(() => h?.stop());

  test("a tool's call goes through, and no socket is made", async () => {
    assert.equal(h.sv.channel, "ports");
    await h.invoke("runaway", "tick", { tag: "over-ports" });
    assert.equal((await h.invoke("runaway", "count")).result.rows["over-ports"], 1);
    assert.deepEqual(readdirSync(join(h.root, "workerd", "run")), []);
    assert.ok(lines.includes("HEWN_CHANNEL=ports: the platform and the tools talk over loopback ports"), lines.join("\n"));
    const status = await (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token } })).json();
    assert.equal(status.channel, "ports");
  });

  test("the tools' port is on loopback only, and takes the platform's calls only with the tools' token", async () => {
    const config = readFileSync(join(h.root, "workerd", "tools.capnp"), "utf8");
    const address = /\(name = "tools", address = "(127\.0\.0\.1:\d+)"/.exec(config)?.[1];
    assert.ok(address, "the tools listen on a loopback port");
    assert.ok(!config.includes("unix:"), "and on no socket");
    assert.equal((await fetch(`http://${address}/health`)).status, 200);
    const r = await fetch(`http://${address}/hasState`, { method: "POST", headers: { "x-hewn-tools": "x".repeat(48), "content-type": "application/json" }, body: JSON.stringify({ capabilityId: "runaway", scratch: null }) });
    assert.equal(r.status, 401);
  });

  test("a restart of both processes keeps them on ports", async () => {
    await h.sv.restart();
    await h.invoke("runaway", "tick", { tag: "over-ports" });
    assert.equal((await h.invoke("runaway", "count")).result.rows["over-ports"], 2);
    assert.ok(!existsSync(join(h.root, "workerd", "run", "tools.sock")));
  });
});
