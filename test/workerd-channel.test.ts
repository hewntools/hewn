// SPDX-License-Identifier: AGPL-3.0-or-later
// How the platform's and the tools' processes reach each other: Unix sockets, or loopback ports when they're asked for
// (HEWN_CHANNEL=ports).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { platform as osPlatform } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { channelFromEnv } from "@hewntools/cli/supervisor/index.ts";
import { FIXTURES } from "./helpers.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

test("HEWN_CHANNEL: ports, or unset for sockets; anything else is refused", () => {
  assert.deepEqual(channelFromEnv({}), {});
  assert.deepEqual(channelFromEnv({ HEWN_CHANNEL: "" }), {});
  assert.deepEqual(channelFromEnv({ HEWN_CHANNEL: "ports" }), { ports: true });
  for (const typo of ["port", "Ports", "sockets", "off", "1", "tcp"]) assert.throws(() => channelFromEnv({ HEWN_CHANNEL: typo }), /HEWN_CHANNEL must be ports, or unset/, typo);
});

// Both processes in their sandboxes where this machine has one, as `hewn serve` runs them.
const canSandbox = osPlatform() === "darwin" ? existsSync("/usr/bin/sandbox-exec") : spawnSync("bwrap", ["--version"]).status === 0;

describe(`the platform and the tools on loopback ports (HEWN_CHANNEL=ports)${canSandbox ? ", both processes sandboxed" : ""}`, () => {
  let h: TestHost;
  const lines: string[] = [];
  before(async () => {
    h = await startTestHost({ ports: true, sandbox: canSandbox, log: (l) => void lines.push(l) });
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
