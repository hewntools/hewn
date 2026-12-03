// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowedAddress, isPublicAddress, startEgress } from "@hewntools/cli/builders/egress.ts";

test("a builder's way out reaches public addresses only: never this machine, a private network, link-local, or IPv6 dressed as one", () => {
  for (const ip of ["1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e"]) assert.ok(isPublicAddress(ip), ip);
  for (const ip of [
    "127.0.0.1", "127.8.9.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "fc12::5", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "::127.0.0.1", "not-an-ip",
  ])
    assert.ok(!isPublicAddress(ip), ip);
});

test("names are resolved by Hewn, and one that points at this machine isn't followed (no rebinding); a local model server's port is, when given", async () => {
  assert.equal(await allowedAddress("localhost", 443), undefined);
  assert.equal(await allowedAddress("127.0.0.1", 11434), undefined);
  assert.equal(await allowedAddress("127.0.0.1", 11434, [11434]), "127.0.0.1");
  assert.equal(await allowedAddress("[::1]", 11434, [11434]), "127.0.0.1");
  assert.equal(await allowedAddress("10.0.0.1", 443), undefined);
  assert.equal(await allowedAddress("1.1.1.1", 0), undefined);
});

test("the proxy tunnels to what's allowed and refuses the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-egress-"));
  const target = createServer((_q, res) => res.end("model")).listen(0, "127.0.0.1");
  await once(target, "listening");
  const port = (target.address() as { port: number }).port;
  const sock = join(dir, "egress.sock");
  const proxy = startEgress(sock, [port]);
  const tunnel = (to: string) =>
    new Promise<string>((done) => {
      const c = connect(sock);
      let got = "";
      let open = false;
      c.on("data", (d) => {
        got += d;
        if (!open && got.startsWith("HTTP/1.1 200")) {
          open = true;
          c.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
          got = "";
        }
      });
      c.on("close", () => done(got));
      c.on("error", () => done("error"));
      c.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`);
      setTimeout(() => c.destroy(), 3000);
    });
  try {
    await new Promise((r) => setTimeout(r, 100));
    assert.match(await tunnel(`127.0.0.1:${port}`), /model$/, "the local model server's port");
    assert.match(await tunnel(`127.0.0.1:${port + 1}`), /^HTTP\/1\.1 403/, "another port on this machine");
    assert.match(await tunnel("localhost:22"), /^HTTP\/1\.1 403/);
    assert.match(await tunnel("192.168.1.1:80"), /^HTTP\/1\.1 403/);
    // Plain http through it: refused the same way.
    const status = await new Promise<number>((done) => {
      const r = request({ socketPath: sock, path: "http://127.0.0.1:22/", method: "GET" }, (res) => (res.resume(), done(res.statusCode ?? 0)));
      r.on("error", () => done(0));
      r.end();
    });
    assert.equal(status, 403);
  } finally {
    proxy.close();
    target.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
