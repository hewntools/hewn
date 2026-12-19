// SPDX-License-Identifier: AGPL-3.0-or-later
// A builder's way out. Its sandbox reaches no network itself: on Linux it has one of its own (bubblewrap's
// --unshare-net: nothing but its own loopback), on macOS its profile allows only this proxy's port. So nothing on this
// machine or its network is reachable from it: not Hewn's ports, not a local socket (an X server's, a D-Bus bus), not
// the LAN, a VM or the router. The internet comes through this proxy, outside the sandbox: it resolves each name itself
// and connects only to public addresses that aren't this machine's own (and a local model server's port, when one is
// configured), to the address it checked.
import { lookup } from "node:dns/promises";
import { lstatSync, unlinkSync } from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { connectTo, httpRequest, httpServer } from "../guarded.ts";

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
  // An IPv4 address in IPv6 clothing (mapped, compatible, translated, NAT64, 6to4): judged as that IPv4 address.
  if (g.slice(0, 4).every((x) => x === 0)) {
    if (g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] <= 1) return false; // :: and ::1
    if ((g[4] === 0 && (g[5] === 0xffff || g[5] === 0)) || (g[4] === 0xffff && g[5] === 0)) return v4Public(v4(g[6], g[7]));
  }
  // NAT64's well-known /96 only: the rest of 64:ff9b::/32 (64:ff9b:1::/48 is local-use) isn't the public internet.
  if (g[0] === 0x64 && g[1] === 0xff9b) return g.slice(2, 6).every((x) => x === 0) && v4Public(v4(g[6], g[7]));
  if (g[0] === 0x2002) return v4Public(v4(g[1], g[2]));
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false; // discard
  if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return false; // unique local
  if (g[0] >= 0xfe80 && g[0] <= 0xfeff) return false; // link-local, and the old site-local (fec0::/10)
  if (g[0] >= 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x3fff && g[1] <= 0x0fff) return false; // documentation (3fff::/20)
  return true;
}

/**
 * An address in one form, to compare: an IPv4 one as itself, also when it comes in IPv6 clothing (mapped, compatible,
 * translated, NAT64, 6to4: they all lead to it); an IPv6 one with every group spelled out. Nothing for what isn't one.
 */
export function canonicalAddress(ip: string): string | undefined {
  const bare = ip.split("%")[0];
  if (isIP(bare) === 4) return bare.split(".").map(Number).join(".");
  if (isIP(bare) !== 6) return undefined;
  const g = v6Groups(bare);
  const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 4) && ((g[4] === 0 && g[5] === 0xffff) || (g[4] === 0xffff && g[5] === 0) || (g[4] === 0 && g[5] === 0 && !(g[6] === 0 && g[7] <= 1)))) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4(g[6], g[7]);
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  return g.map((x) => x.toString(16)).join(":");
}

/** This machine's own addresses (every interface's, `canonicalAddress`): public ones too, a server's or a home's global IPv6. */
const ownAddresses = () => new Set(Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((a) => canonicalAddress(a.address) ?? a.address)));
/** An address a builder may connect to: public, and not one of this machine's own in any of its forms. */
export const reachable = (ip: string, own: Set<string> = ownAddresses()) => isPublicAddress(ip) && !own.has(canonicalAddress(ip) ?? ip);

/** Where a builder may connect: a public address, or this machine on a port it was given (a local model server's). */
export async function allowedAddress(host: string, port: number, loopbackPorts: number[] = [], own: Set<string> = ownAddresses(), resolve = lookup): Promise<string | undefined> {
  const name = host.replace(/^\[|\]$/g, "");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  if ((name === "localhost" || name === "127.0.0.1" || name === "::1") && loopbackPorts.includes(port)) return "127.0.0.1";
  let addresses: string[];
  try {
    addresses = isIP(name) ? [name] : (await resolve(name, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return undefined;
  }
  // Every address the name has must be reachable: one that points at this machine or the LAN isn't followed at all.
  return addresses.length && addresses.every((a) => reachable(a, own)) ? addresses[0] : undefined;
}

/** How long a connection out may take to open, and how many a run may have open at once. */
const CONNECT_MS = 15_000;
const MAX_OPEN = 64;

/**
 * The proxy: CONNECT for https, absolute URLs for http. On a unix socket a run's sandbox has bound in (`socket`, Linux),
 * or on a port of this machine's loopback (no `socket`, macOS: the run's profile allows that port only). `at` is the
 * socket's path or `127.0.0.1:<port>`; nothing when it couldn't listen (the run then has no way out). Closing it
 * removes the socket. Both ends are somebody else's: the run inside the sandbox, and whatever server it asks for.
 * Nothing either of them sends, or stops sending, ends more than its own connection (an answer that can't be passed
 * on is a 502).
 */
export async function startEgress(socket: string | undefined, loopbackPorts: number[] = [], resolve = lookup): Promise<{ at?: string; close: () => void }> {
  const removeSocket = () => {
    // Only a socket: the run may have put something else there, which Hewn neither follows nor removes.
    try {
      if (socket && lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socket);
    } catch {
      // Gone already, or not Hewn's to remove.
    }
  };
  removeSocket();
  const refuse = (res: ServerResponse) => res.writeHead(403, { "content-type": "text/plain" }).end("Hewn's builder sandbox reaches public addresses only\n");
  let open = 0;
  const counted = (s: Socket) => {
    open++;
    s.once("close", () => open--);
  };
  const server: Server = httpServer(
    async (req, res) => {
      // Plain http through the proxy: an absolute URL.
      let url: URL;
      try {
        url = new URL(req.url ?? "");
      } catch {
        return void res.writeHead(400).end();
      }
      if (url.protocol !== "http:") return void res.writeHead(400).end();
      const port = Number(url.port || 80);
      const ip = await allowedAddress(url.hostname, port, loopbackPorts, undefined, resolve);
      if (!ip) return refuse(res);
      const out = httpRequest(
        { host: ip, port, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: url.host }, timeout: CONNECT_MS },
        {
          // An answer Node won't pass on as it came (a status that isn't one) throws here: `failed` answers for it.
          response: (r) => {
            res.writeHead(r.statusCode ?? 502, r.headers);
            r.pipe(res);
          },
          failed: () => {
            try {
              if (res.headersSent) res.destroy();
              else res.writeHead(502).end();
            } catch {
              res.destroy();
            }
          },
          connected: (s) => void (ip === "127.0.0.1" || reachable(s.remoteAddress ?? "") || out.destroy()),
        },
      );
      out.on("timeout", () => out.destroy());
      // The run gave up: so does the request out.
      res.on("close", () => out.destroy());
      req.pipe(out);
    },
    {
      connection: (s) => (open >= MAX_OPEN ? s.destroy() : counted(s)),
      connect: async (req, client, head) => {
        const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
        const ip = m ? await allowedAddress(m[1], Number(m[2]), loopbackPorts, undefined, resolve) : undefined;
        // The run may be gone by now (the name took a moment to look up): written to nobody, and nobody's error.
        if (!m || !ip) return void client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        if (client.destroyed) return;
        let upstream: Socket | undefined;
        const end = () => (upstream?.destroy(), client.destroy());
        const there = (upstream = connectTo(
          { port: Number(m[2]), host: ip, timeout: CONNECT_MS },
          {
            connected: () => {
              there.setTimeout(0);
              // What it connected to is what was checked (never this machine's own, but a model server's allowed port).
              if (ip !== "127.0.0.1" && !reachable(there.remoteAddress ?? "")) return void end();
              client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
              if (head.length) there.write(head);
              there.pipe(client);
              client.pipe(there);
            },
            failed: end,
          },
        ));
        there.on("timeout", end);
        there.on("close", end);
        client.on("error", end);
        client.on("close", end);
      },
    },
  );
  // A path too long for a socket, or nothing left to listen on: no way out, never a crash.
  const listening = await new Promise<boolean>((done) => {
    server.once("error", () => done(false));
    if (socket) server.listen(socket, () => done(true));
    else server.listen(0, "127.0.0.1", () => done(true));
  });
  server.on("error", () => server.close());
  const address = server.address();
  const at = !listening ? undefined : socket ?? (address && typeof address === "object" ? `127.0.0.1:${address.port}` : undefined);
  return {
    at,
    close: () => {
      server.close();
      server.closeAllConnections?.();
      removeSocket();
    },
  };
}

/** The environment that sends a builder's traffic through the proxy at `url`: every variable a CLI may read, none bypassed. */
export const proxyEnv = (url: string): Record<string, string> => ({
  HTTPS_PROXY: url, HTTP_PROXY: url, ALL_PROXY: url, https_proxy: url, http_proxy: url, all_proxy: url, NO_PROXY: "", no_proxy: "", NODE_USE_ENV_PROXY: "1",
});

/** The port the forwarder listens on inside a run's own network (Linux; nothing else is there). */
export const EGRESS_PORT = 3128;

/**
 * Run inside the sandbox on Linux (Hewn's Node, `node -e`): listens on 127.0.0.1:EGRESS_PORT of the run's own network
 * and passes each connection to the proxy's socket, then runs the builder (its arguments after the socket) with the
 * proxy in its environment, ending with it.
 */
export const FORWARDER = `const net = require("node:net"), { spawn } = require("node:child_process");
const [sock, cmd, ...args] = process.argv.slice(1);
const server = net.createServer((c) => { const u = net.connect(sock); c.pipe(u); u.pipe(c); c.on("error", () => u.destroy()); u.on("error", () => c.destroy()); c.on("close", () => u.destroy()); u.on("close", () => c.destroy()); });
server.listen(${EGRESS_PORT}, "127.0.0.1", () => {
  const env = { ...process.env, ...${JSON.stringify(proxyEnv(`http://127.0.0.1:${EGRESS_PORT}`))} };
  const child = spawn(cmd, args, { stdio: "inherit", env });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => child.kill(s));
  child.on("exit", (code, signal) => { server.close(); process.exit(code ?? (signal ? 1 : 0)); });
  child.on("error", () => process.exit(127));
});`;
