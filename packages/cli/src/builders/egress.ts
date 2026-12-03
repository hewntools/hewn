// SPDX-License-Identifier: AGPL-3.0-or-later
// A builder's way out on Linux. Its sandbox has a network of its own (bubblewrap's --unshare-net: nothing but its own
// loopback), so nothing on this machine is reachable from it: not Hewn's ports, not an abstract unix socket (an X server's,
// a D-Bus bus), not the LAN. The internet comes through this proxy, outside the sandbox on a unix socket bound into it:
// it resolves each name itself and connects only to public addresses (and a local model server's port, when one is
// configured), to the address it checked.
import { lookup } from "node:dns/promises";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type Socket } from "node:net";
import { rmSync } from "node:fs";

/** IPv4 ranges a builder may not reach: this machine, private networks, link-local, carrier-grade NAT, reserved. */
const V4_CLOSED: [number, number][] = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24],
  [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];
const v4Number = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
const v4Public = (ip: string) => {
  const n = v4Number(ip);
  return !V4_CLOSED.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(net / 2 ** (32 - bits)));
};
/** IPv6 groups, expanded (eight numbers). */
const v6Groups = (ip: string): number[] => {
  const [head, tail = ""] = ip.toLowerCase().split("%")[0].split("::");
  const part = (s: string) => (s ? s.split(":") : []).flatMap((g) => (g.includes(".") ? [v4Number(g) >>> 16, v4Number(g) & 0xffff] : [parseInt(g, 16)]));
  const h = part(head);
  const t = ip.includes("::") ? part(tail) : [];
  return ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill(0), ...t] : h;
};
/** Whether an address is on the public internet (not this machine, a private network, link-local or reserved). */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return v4Public(ip);
  if (isIP(ip) !== 6) return false;
  const g = v6Groups(ip);
  const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  // An IPv4 address in IPv6 clothing (mapped, compatible, NAT64): judged as that IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return g[5] === 0 && g[6] === 0 && g[7] <= 1 ? false : v4Public(v4(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4Public(v4(g[6], g[7]));
  if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return false; // unique local
  if (g[0] >= 0xfe80 && g[0] <= 0xfebf) return false; // link-local
  if (g[0] >= 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  return true;
}

/** Where a builder may connect: a public address, or this machine on a port it was given (a local model server's). */
export async function allowedAddress(host: string, port: number, loopbackPorts: number[] = []): Promise<string | undefined> {
  const name = host.replace(/^\[|\]$/g, "");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  if ((name === "localhost" || name === "127.0.0.1" || name === "::1") && loopbackPorts.includes(port)) return "127.0.0.1";
  let addresses: string[];
  try {
    addresses = isIP(name) ? [name] : (await lookup(name, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return undefined;
  }
  // Every address the name has must be public: one that points at this machine or the LAN isn't followed at all.
  return addresses.length && addresses.every(isPublicAddress) ? addresses[0] : undefined;
}

/**
 * The proxy, listening on `socket` (a unix socket a run's sandbox has bound in): CONNECT for https, absolute URLs for
 * http. Closing it removes the socket.
 */
export function startEgress(socket: string, loopbackPorts: number[] = []): { close: () => void } {
  rmSync(socket, { force: true });
  const refuse = (res: ServerResponse) => res.writeHead(403, { "content-type": "text/plain" }).end("Hewn's builder sandbox reaches public addresses only\n");
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // Plain http through the proxy: an absolute URL.
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      return void res.writeHead(400).end();
    }
    if (url.protocol !== "http:") return void res.writeHead(400).end();
    const ip = await allowedAddress(url.hostname, Number(url.port || 80), loopbackPorts);
    if (!ip) return refuse(res);
    const out = request({ host: ip, port: Number(url.port || 80), method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: url.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    out.on("error", () => res.headersSent || res.writeHead(502).end());
    req.pipe(out);
  });
  server.on("connect", async (req: IncomingMessage, client: Socket, head: Buffer) => {
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
    const ip = m ? await allowedAddress(m[1], Number(m[2]), loopbackPorts) : undefined;
    if (!m || !ip) return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = connect(Number(m[2]), ip, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const end = () => (upstream.destroy(), client.destroy());
    upstream.on("error", end);
    client.on("error", end);
  });
  server.listen(socket);
  return {
    close: () => {
      server.close();
      server.closeAllConnections?.();
      rmSync(socket, { force: true });
    },
  };
}

/** The port the forwarder listens on inside a run's own network (nothing else is there). */
export const EGRESS_PORT = 3128;

/**
 * Run inside the sandbox (Hewn's Node, `node -e`): listens on 127.0.0.1:EGRESS_PORT of the run's own network and passes
 * each connection to the proxy's socket, then runs the builder (its arguments after the socket) with the proxy in its
 * environment, ending with it.
 */
export const FORWARDER = `const net = require("node:net"), { spawn } = require("node:child_process");
const [sock, cmd, ...args] = process.argv.slice(1);
const server = net.createServer((c) => { const u = net.connect(sock); c.pipe(u); u.pipe(c); c.on("error", () => u.destroy()); u.on("error", () => c.destroy()); });
server.listen(${EGRESS_PORT}, "127.0.0.1", () => {
  const p = "http://127.0.0.1:${EGRESS_PORT}";
  const env = { ...process.env, HTTPS_PROXY: p, HTTP_PROXY: p, ALL_PROXY: p, https_proxy: p, http_proxy: p, all_proxy: p, NO_PROXY: "", no_proxy: "", NODE_USE_ENV_PROXY: "1" };
  const child = spawn(cmd, args, { stdio: "inherit", env });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => child.kill(s));
  child.on("exit", (code, signal) => { server.close(); process.exit(code ?? (signal ? 1 : 0)); });
  child.on("error", () => process.exit(127));
});`;
