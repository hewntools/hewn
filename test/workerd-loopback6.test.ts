// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's local port on IPv6's loopback too: a browser opening hewn.localhost tries [::1] first, so Hewn holds it.
import assert from "node:assert/strict";
import { request } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { STORAGE_KEYS } from "@hewntools/cli/supervisor/format.ts";
import { claimLoopback6, config, hasLoopback6 } from "@hewntools/cli/supervisor/index.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

/** Whether [::1] can be listened on here, found without Hewn's own check (which the tests below check against it). */
const v6Here = await new Promise<boolean>((done) => {
  const s = createServer();
  s.once("error", () => done(false));
  s.listen({ host: "::1", port: 0, ipv6Only: true }, () => s.close(() => done(true)));
});

test("Hewn finds IPv6's loopback where it can be listened on", () => {
  assert.equal(hasLoopback6(), v6Here);
});

test("the platform's config listens on [::1] as well as on 127.0.0.1 where there's IPv6 loopback, its public port too while that's on loopback", () => {
  const base = { dir: "/d", keys: STORAGE_KEYS, port: 7717, publicPort: 7718, supervisorPort: 1, data: "/d", assets: { web: "/w", ui: "/u", docs: "/x", spec: "/s" }, channel: { tools: "unix:/d/run/tools.sock", calls: "unix:/d/run/calls.sock" } };
  assert.match(config({ ...base, loopback6: true }), /address = "\[::1\]:7717", http = \(\), service = "main"/);
  assert.match(config({ ...base, loopback6: true }), /address = "127\.0\.0\.1:7717"/);
  assert.doesNotMatch(config({ ...base, loopback6: false }), /\[::1\]/);
  assert.match(config({ ...base, loopback6: true }), /address = "\[::1\]:7718", http = \(\), service = \(name = "main", entrypoint = "Public"\)/);
  assert.doesNotMatch(config({ ...base, loopback6: true, publicListen: "0.0.0.0" }), /\[::1\]:7718/);
});

/** Whether something can listen on [::1] at `port`. */
const freeOn6 = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen({ host: "::1", port, ipv6Only: true }, () => s.close(() => done(true)));
  });

/** What `address` at `port` answers at `path`, asked with `host`, as a browser opening hewn.localhost asks. */
const ask = (address: "::1" | "127.0.0.1", port: number, path: string, host: string) =>
  new Promise<{ status: number; body: string }>((done, fail) =>
    request({ host: address, port, path, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => done({ status: res.statusCode ?? 0, body }));
    })
      .on("error", fail)
      .end(),
  );

describe("with IPv6 loopback", { skip: !v6Here && "no IPv6 loopback here" }, () => {
  let h: TestHost;
  before(async () => (h = await startTestHost()));
  after(() => h?.stop());

  test("Hewn holds [::1] at its port: nothing else can listen there, and a visit to hewn.localhost over it reaches Hewn", async () => {
    const port = Number(new URL(h.sv.url).port);
    assert.equal(await freeOn6(port), false);
    // The same answer as on 127.0.0.1: the web client's page, from Hewn.
    const v6 = await ask("::1", port, "/", `hewn.localhost:${port}`);
    assert.deepEqual(v6, await ask("127.0.0.1", port, "/", `hewn.localhost:${port}`));
    assert.match(v6.body, /<title>Hewn<\/title>/);
  });

  test("a workerd that can't listen at a restart (something took [::1] at its port meanwhile) is said in status, then starts once it's free", async () => {
    const port = Number(new URL(h.sv.url).port);
    const status = async () => (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token, "content-type": "application/json" }, body: "{}" })).json() as Promise<{ workerdPid: number; portTaken: string | null }>;
    const until = async (ok: () => Promise<boolean>, what: string) => {
      for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await ok().catch(() => false)) return;
      assert.fail(`not ${what} within 30 s`);
    };
    // The platform's workerd killed; [::1] at its port taken in the gap before its restart.
    process.kill((await status()).workerdPid, "SIGKILL");
    const holder = createServer();
    await until(() => new Promise<boolean>((done) => (holder.once("error", () => done(false)), holder.listen({ host: "::1", port, ipv6Only: true }, () => done(true)))), "taken");
    try {
      await until(async () => /something else listens on \[::1\]:\d+ .*so workerd can't start until it's gone/.test((await status()).portTaken ?? ""), "said in status");
    } finally {
      await new Promise((done) => holder.close(done));
    }
    await until(async () => (await ask("::1", port, "/", `hewn.localhost:${port}`)).body.includes("<title>Hewn</title>") && (await status()).portTaken === null, "back");
  });

  test("Hewn doesn't start beside something already on [::1] at its local or public port", async () => {
    const taken = createServer();
    await new Promise<void>((done) => taken.listen({ host: "::1", port: 0, ipv6Only: true }, done));
    // A free one first (the local port), then the taken one (the public port).
    const free = createServer();
    await new Promise<void>((done) => free.listen({ host: "::1", port: 0, ipv6Only: true }, done));
    const freePort = (free.address() as AddressInfo).port;
    await new Promise((done) => free.close(done));
    try {
      await assert.rejects(claimLoopback6([freePort, (taken.address() as AddressInfo).port]), new RegExp(`something else listens on \\[::1\\]:${(taken.address() as AddressInfo).port} `));
    } finally {
      await new Promise((done) => taken.close(done));
    }
  });

  test("Hewn doesn't start beside something already on [::1] at its port", async () => {
    const holder = createServer();
    await new Promise<void>((done) => holder.listen({ host: "::1", port: 0, ipv6Only: true }, done));
    try {
      await assert.rejects(startTestHost({ port: (holder.address() as AddressInfo).port }), /something else listens on \[::1\]:\d+ .*so Hewn won't start beside it/);
    } finally {
      await new Promise((done) => holder.close(done));
    }
  });
});
