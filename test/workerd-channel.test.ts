// SPDX-License-Identifier: AGPL-3.0-or-later
// How the platform's and the tools' processes reach each other: Unix sockets, or loopback ports when they're asked for
// (HEWN_CHANNEL=ports).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { platform as osPlatform, tmpdir } from "node:os";
import { createConnection } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { askHealth, channelFromEnv } from "@hewntools/cli/supervisor/index.ts";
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

/**
 * Connect to a socket and hang up at once, `count` times, `at` a time: half as the connection lands, half before it
 * does. On macOS such a peer made workerd before 1.20261126 exit (its peer's credentials read after it was gone).
 */
const churn = (path: string, count: number, at: number) => {
  let started = 0;
  const one = () =>
    new Promise<void>((done) => {
      const s = createConnection(path);
      if (started % 2) s.on("connect", () => (s.destroy(), done()));
      else setImmediate(() => (s.destroy(), done()));
      s.on("error", () => done());
    });
  const worker = async () => {
    while (started < count) {
      started++;
      await one();
    }
  };
  return Promise.all(Array.from({ length: at }, worker));
};

describe("the platform and the tools on sockets: a peer that hangs up at once (#328)", () => {
  let h: TestHost;
  before(async () => {
    h = await startTestHost();
  });
  after(() => h?.stop());

  test("thousands of connections to each socket, dropped at once, stop neither process: no restart, and a call still goes through", async (t) => {
    if (h.sv.channel !== "sockets") return t.skip("this Hewn talks over ports (HEWN_CHANNEL=ports)");
    const run = join(h.root, "workerd", "run");
    await Promise.all([churn(join(run, "tools.sock"), 20_000, 100), churn(join(run, "calls.sock"), 20_000, 100)]);
    // Long enough for a process that exited to be seen as one.
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual({ platform: h.sv.restarts(), tools: h.sv.toolsRestarts() }, { platform: 0, tools: 0 });
    assert.equal((await fetch(`${h.sv.url}/health`)).status, 200);
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
    await h.invoke("runaway", "tick", { tag: "after-churn" });
    assert.equal((await h.invoke("runaway", "count")).result.rows["after-churn"], 1);
    assert.deepEqual({ platform: h.sv.restarts(), tools: h.sv.toolsRestarts() }, { platform: 0, tools: 0 });
  });
});

test("the tools' health check, too slow: it fails on time, keeps its connection until the answer comes, and hears the answer (#328)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-health-"));
  const path = join(dir, "h.sock");
  let closedEarly = false;
  let answered = false;
  const server = createServer((_req, res) => setTimeout(() => ((answered = true), res.end("ok")), 600));
  server.on("connection", (c) => c.on("close", () => void (answered || (closedEarly = true))));
  await new Promise<void>((r) => server.listen(path, r));
  try {
    const heard: number[] = [];
    const started = Date.now();
    assert.equal(await askHealth({ socketPath: path }, 150, (status) => void heard.push(status)), false, "too slow is a failed check");
    assert.ok(Date.now() - started < 500, `it failed on time (${Date.now() - started} ms)`);
    for (let i = 0; i < 40 && !heard.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(heard, [200], "the late answer still reaches the check");
    assert.equal(closedEarly, false, "the connection wasn't closed before the answer");
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
