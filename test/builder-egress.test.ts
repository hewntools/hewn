// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowedAddress, canonicalAddress, isPublicAddress, reachable, startEgress } from "@hewntools/cli/builders/egress.ts";
import { mkdirSync, existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import type { lookup } from "node:dns/promises";
import { type At, firstLine, sendAndDrop } from "./raw-http.ts";

test("a builder's way out reaches public addresses only: never this machine, a private network, link-local, or IPv6 dressed as one", () => {
  for (const ip of ["1.1.1.1", "93.184.215.14", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e"]) assert.ok(isPublicAddress(ip), ip);
  for (const ip of [
    "127.0.0.1", "127.8.9.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "fc12::5", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "::127.0.0.1", "not-an-ip",
    // Translated, 6to4, site-local, Teredo, NAT64's local use, documentation.
    "::ffff:0:127.0.0.1", "::ffff:0:a00:1", "2002:7f00:1::", "2002:c0a8:101::1", "fec0::1", "2001:0:4136:e378::1", "64:ff9b:1::a00:1", "3fff::1", "64:ff9b:0:1::102:304",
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
  const proxy = await startEgress(sock, [port]);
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

test("this machine's own addresses are refused, public ones too (a server's IPv4, a home's global IPv6)", async () => {
  const own = Object.values(networkInterfaces()).flatMap((l) => l ?? []).map((a) => a.address).filter((a) => !a.includes("%"));
  for (const a of own) assert.equal(await allowedAddress(a, 443), undefined, a);
});

test("the proxy never crashes Hewn: a socket path it can't listen on, or a folder a run put in the socket's place", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-egress-"));
  try {
    const long = await startEgress(join(dir, "x".repeat(200), "egress.sock"));
    assert.equal(long.at, undefined, "no way out, no crash");
    long.close();
    const sock = join(dir, "egress.sock");
    const proxy = await startEgress(sock);
    assert.equal(proxy.at, sock);
    rmSync(sock);
    mkdirSync(sock);
    proxy.close();
    assert.ok(existsSync(sock), "what the run put there is left alone, and closing doesn't throw");
    // On this machine's loopback (macOS): an address with its port.
    const tcp = await startEgress(undefined);
    assert.match(tcp.at ?? "", /^127\.0\.0\.1:\d+$/);
    tcp.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the proxy never crashes Hewn: an answer whose status isn't one, and a client gone before its own answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-egress-"));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // A server that answers with the status line it is asked for, as written.
  const odd = createTcpServer((s) => {
    s.on("error", () => {});
    s.once("data", (d) => s.end(`HTTP/1.1 ${/\/status\/(\d+)/.exec(String(d))?.[1]} Odd\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
  }).listen(0, "127.0.0.1");
  await once(odd, "listening");
  const port = (odd.address() as { port: number }).port;
  // A name that takes a moment to look up, and isn't followed (a private address).
  const slowly = (async () => (await sleep(150), [{ address: "10.0.0.1", family: 4 }])) as unknown as typeof lookup;
  try {
    // On a unix socket (a Linux run's) and on a loopback port (a macOS run's).
    for (const socket of [join(dir, "egress.sock"), undefined]) {
      const proxy = await startEgress(socket, [port], slowly);
      const at: At = socket ?? Number(proxy.at!.split(":")[1]);
      const get = (status: string) => firstLine(at, `GET http://127.0.0.1:${port}/status/${status} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
      try {
        assert.equal(await get("200"), "HTTP/1.1 200 OK");
        assert.equal(await get("099"), "HTTP/1.1 502 Bad Gateway");
        assert.equal(await get("000"), "HTTP/1.1 502 Bad Gateway");
        // A tunnel that is refused, its client gone before the refusal is written; and gone while the name is looked up.
        for (let i = 0; i < 10; i++) await sendAndDrop(at, "CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: x\r\n\r\n");
        for (let i = 0; i < 3; i++) await sendAndDrop(at, "CONNECT slow.example:443 HTTP/1.1\r\nHost: x\r\n\r\n", 20);
        await sleep(400);
        assert.equal(await get("200"), "HTTP/1.1 200 OK", "the proxy still serves");
      } finally {
        proxy.close();
      }
    }
  } finally {
    odd.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("this machine's own public address is refused in every form it can be written in, and through a name", async () => {
  // A server's own public IPv4 and global IPv6 (as networkInterfaces would list them).
  const own = new Set(["1.2.3.4", "2a00:1450:4001:80b::200e"].map((a) => canonicalAddress(a)!));
  for (const a of ["1.2.3.4", "::ffff:1.2.3.4", "::FFFF:102:304", "::ffff:0:1.2.3.4", "64:ff9b::1.2.3.4", "2002:102:304::1", "2a00:1450:4001:080b:0000:0000:0000:200e", "2A00:1450:4001:80B::200E"])
    assert.equal(reachable(a, own), false, a);
  assert.equal(reachable("1.2.3.5", own), true);
  assert.equal(reachable("::ffff:1.2.3.5", own), true);
  const resolvesTo = (address: string) => (async () => [{ address, family: 6 }]) as never;
  assert.equal(await allowedAddress("mine.example", 443, [], own, resolvesTo("::ffff:1.2.3.4")), undefined, "a name for it");
  assert.equal(await allowedAddress("[::ffff:1.2.3.4]", 443, [], own), undefined, "a literal");
  assert.equal(await allowedAddress("other.example", 443, [], own, resolvesTo("::ffff:1.2.3.5")), "::ffff:1.2.3.5");
});
