// SPDX-License-Identifier: AGPL-3.0-or-later
// The servers Hewn runs on this machine and the connections it opens (packages/cli/src/guarded.ts): nothing that goes
// wrong in one ends the process. That none is made anywhere else: guarded-only.test.ts.
import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { askedUrl, connectTo, httpRequest, httpServer, listening, tcpServer } from "@hewntools/cli/guarded.ts";
import { ask, firstLine, sendAndDrop } from "./raw-http.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const portOf = (s: Server) => (s.address() as AddressInfo).port;
const closed = (s: Server) => new Promise((r) => (s.close(r), (s as { closeAllConnections?: () => void }).closeAllConnections?.()));

test("a server's handler that throws, at once or later, answers 500; one that had begun its answer loses the connection; the server serves on", async () => {
  const said: string[] = [];
  const server = httpServer(
    async (req, res) => {
      if (req.url === "/now") throw new Error("now");
      if (req.url === "/later") throw (await sleep(5), new Error("later"));
      if (req.url === "/begun") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("part");
        throw (await sleep(5), new Error("begun"));
      }
      res.end("ok");
    },
    { failed: (e) => void said.push((e as Error).message) },
  );
  // One that isn't `async` and throws in the call itself.
  const plain = httpServer(() => {
    throw new Error("plain");
  });
  await listening(server, 0, "127.0.0.1");
  await listening(plain, 0, "127.0.0.1");
  try {
    assert.equal(await ask(portOf(server), "/now"), "HTTP/1.1 500 Internal Server Error");
    assert.equal(await ask(portOf(server), "/later"), "HTTP/1.1 500 Internal Server Error");
    // Begun: its head and what was written, then the connection ends before the body does.
    const begun = await fetch(`http://127.0.0.1:${portOf(server)}/begun`);
    assert.equal(begun.status, 200);
    await assert.rejects(begun.text());
    assert.equal(await ask(portOf(plain), "/"), "HTTP/1.1 500 Internal Server Error");
    assert.equal(await ask(portOf(server), "/"), "HTTP/1.1 200 OK", "it serves on");
    assert.deepEqual(said, ["now", "later", "begun"]);
    // The server's own failure (an accept that failed): said, and the port stays.
    server.emit("error", new Error("accept EMFILE"));
    assert.equal(said.at(-1), "accept EMFILE");
    assert.equal(await ask(portOf(server), "/"), "HTTP/1.1 200 OK");
  } finally {
    await closed(server);
    await closed(plain);
  }
});

test("the log's own failure is dropped: what `failed` throws ends nothing", async () => {
  const server = httpServer(
    () => {
      throw new Error("first");
    },
    {
      failed: () => {
        throw new Error("the log is gone");
      },
    },
  );
  await listening(server, 0, "127.0.0.1");
  try {
    assert.equal(await ask(portOf(server), "/"), "HTTP/1.1 500 Internal Server Error");
    assert.equal(await ask(portOf(server), "/"), "HTTP/1.1 500 Internal Server Error");
  } finally {
    await closed(server);
  }
});

test("a tunnel's handler that throws loses that connection only, and a client gone before its answer is nobody's error", async () => {
  const said: string[] = [];
  const server = httpServer((_req, res) => res.end("ok"), {
    connect: async (req, socket) => {
      if (req.url === "throws:1") throw new Error("tunnel");
      await sleep(60);
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    },
    connection: (socket) => {
      if (socket.remotePort === 0) throw new Error("never");
    },
    failed: (e) => void said.push((e as Error).message),
  });
  await listening(server, 0, "127.0.0.1");
  const tunnel = (to: string) => `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`;
  try {
    assert.equal(await firstLine(portOf(server), tunnel("throws:1")), "closed");
    assert.equal(await firstLine(portOf(server), tunnel("refused:1")), "HTTP/1.1 403 Forbidden");
    // Gone at once (the answer is written to a connection that was reset), and gone while the handler waits.
    for (let i = 0; i < 5; i++) await sendAndDrop(portOf(server), tunnel("refused:1"));
    for (let i = 0; i < 5; i++) await sendAndDrop(portOf(server), tunnel("refused:1"), 10);
    await sleep(200);
    assert.equal(await ask(portOf(server), "/"), "HTTP/1.1 200 OK", "it serves on");
    assert.deepEqual(said, ["tunnel"]);
  } finally {
    await closed(server);
  }
});

test("a plain listener: a connection reset by its client, or one its handler throws on, ends nothing", async () => {
  const said: string[] = [];
  const quiet = tcpServer();
  const throws = tcpServer(
    () => {
      throw new Error("handler");
    },
    (e) => void said.push((e as Error).message),
  );
  await listening(quiet, 0, "127.0.0.1");
  await listening(throws, 0, "127.0.0.1");
  try {
    for (let i = 0; i < 5; i++) await sendAndDrop(portOf(quiet), "x", 5);
    assert.equal(await firstLine(portOf(throws), "x"), "closed");
    await sleep(100);
    assert.deepEqual(said, ["handler"]);
    // A port that is taken: `listening` rejects, nothing is thrown.
    const second = tcpServer();
    await assert.rejects(listening(second, portOf(quiet), "127.0.0.1"), /EADDRINUSE/);
  } finally {
    await closed(quiet);
    await closed(throws);
  }
});

test("an address that can't be read as one is nothing (a 400), never a throw", () => {
  const req = (url: string | undefined) => ({ url }) as IncomingMessage;
  assert.equal(askedUrl(req("/a?b=1"))?.pathname, "/a");
  assert.equal(askedUrl(req("/a?b=1"))?.searchParams.get("b"), "1");
  assert.equal(askedUrl(req(undefined))?.pathname, "/");
  for (const bad of ["//", "http://[", "//[/x"]) assert.equal(askedUrl(req(bad)), undefined, bad);
});

test("a request out: what the answer's handler throws, a refused connection and a reset each reach `failed`, once", async () => {
  // Answers with the status line it is asked for, as written; /reset drops the connection without an answer.
  const upstream = tcpServer((s) => {
    s.once("data", (d) => (String(d).includes("/reset") ? s.resetAndDestroy() : s.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")));
  });
  await listening(upstream, 0, "127.0.0.1");
  const port = portOf(upstream);
  const out = (path: string, response: (res: IncomingMessage) => void, connected?: () => void) =>
    new Promise<string[]>((done) => {
      const heard: string[] = [];
      const req = httpRequest({ host: "127.0.0.1", port, path }, { response, failed: (e) => (heard.push(e.message), setTimeout(() => done(heard), 100)), ...(connected ? { connected } : {}) });
      req.end();
    });
  try {
    assert.deepEqual(await out("/", () => {
      throw new Error("the answer made no sense");
    }), ["the answer made no sense"]);
    assert.deepEqual(await out("/", () => {}, () => {
      throw new Error("not where it was sent");
    }), ["not where it was sent"]);
    const reset = await out("/reset", () => {});
    assert.equal(reset.length, 1);
    assert.match(reset[0], /ECONNRESET|socket hang up/);
    // Nothing listens there.
    const free = tcpServer();
    await listening(free, 0, "127.0.0.1");
    const gone = portOf(free);
    await closed(free);
    const refused = await new Promise<string>((done) => httpRequest({ host: "127.0.0.1", port: gone, path: "/" }, { response: () => done("answered"), failed: (e) => done(e.message) }).end());
    assert.match(refused, /ECONNREFUSED/);
  } finally {
    await closed(upstream);
  }
});

test("a connection out: one that doesn't open, and what its handler throws once it has, each reach `failed`, once", async () => {
  const target = tcpServer();
  await listening(target, 0, "127.0.0.1");
  const port = portOf(target);
  try {
    const heard: string[] = [];
    const socket = connectTo({ host: "127.0.0.1", port }, {
      connected: () => {
        throw new Error("handler");
      },
      failed: (e) => void heard.push(e.message),
    });
    await once(socket, "close");
    assert.deepEqual(heard, ["handler"]);
    await closed(target);
    const refused = await new Promise<string>((done) => connectTo({ host: "127.0.0.1", port }, { connected: () => done("connected"), failed: (e) => done(e.message) }));
    assert.match(refused, /ECONNREFUSED/);
    const noSocket = await new Promise<string>((done) => connectTo(join(import.meta.dirname, "no-such.sock"), { connected: () => done("connected"), failed: (e) => done(e.message) }));
    assert.match(noSocket, /ENOENT/);
  } finally {
    if (target.listening) await closed(target);
  }
});
