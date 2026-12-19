// SPDX-License-Identifier: AGPL-3.0-or-later
// The servers Hewn runs on this machine and the connections it opens. Node ends the whole process when a server's
// handler throws, when the promise of an `async` one rejects, when a callback of a request or a socket throws, and
// when a socket or a server fails with nothing listening for it. Each of those can come from the other end: an
// address that can't be read, an answer that makes no sense, a connection dropped at the wrong moment. So every
// server and every connection out is made here, where each has an answer for what goes wrong in it, and nowhere else
// in packages/*/src (test/guarded-only.test.ts fails on one that is).
//
// What goes wrong is answered where it happens, for that request or that connection alone. There is no handler for
// the whole process's uncaught errors: it would keep Hewn running after a bug nobody has looked at, in a state nobody
// has thought about.
import { createServer as nodeHttpServer, request as nodeRequest, type ClientRequest, type IncomingMessage, type RequestOptions, type Server, type ServerResponse } from "node:http";
import { connect as nodeConnect, createServer as nodeTcpServer, type NetConnectOpts, type Server as TcpServer, type Socket } from "node:net";
import type { Duplex } from "node:stream";

/** Told what went wrong, for a line in the log. What it throws itself is dropped: it is the last to hear. */
export type Failed = (e: unknown) => void;

const quietly = (f: () => void) => {
  try {
    f();
  } catch {
    // Nothing is left to tell.
  }
};
const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

/** Runs `f`. What it throws, at once or as the rejection of the promise it returns, goes to `caught`, which never throws. */
function run(f: () => unknown, caught: (e: unknown) => void) {
  try {
    const out = f() as { then?: unknown } | undefined;
    if (out && typeof out.then === "function") (out as Promise<unknown>).then(undefined, caught);
  } catch (e) {
    caught(e);
  }
}

/** The answer when a handler failed: 500, or the connection closed when an answer had begun. */
function answerFailed(res: ServerResponse) {
  try {
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end();
  } catch {
    res.destroy();
  }
}

export interface HttpHandlers {
  /** A CONNECT request (a proxy's tunnel). The socket is the handler's from here; a failure on it is already listened for. */
  connect?: (req: IncomingMessage, socket: Duplex, head: Buffer) => unknown;
  /** Each connection as it opens, before any request on it. */
  connection?: (socket: Socket) => unknown;
  /** What a handler threw, and what the server itself failed on (an accept that failed), for the log. */
  failed?: Failed;
}

/**
 * An HTTP server. Whatever `handle` throws, at once or later, is answered 500 (the connection is closed when its
 * answer had begun) and the server serves on. The same for `connect` and `connection`, which lose their connection.
 * Not listening yet: `listening`.
 */
export function httpServer(handle: (req: IncomingMessage, res: ServerResponse) => unknown, also: HttpHandlers = {}): Server {
  const failed = (e: unknown) => quietly(() => also.failed?.(e));
  const server = nodeHttpServer((req, res) => run(() => handle(req, res), (e) => (failed(e), answerFailed(res))));
  const { connect, connection } = also;
  if (connection) server.on("connection", (socket) => run(() => connection(socket), (e) => (failed(e), socket.destroy())));
  if (connect) {
    server.on("connect", (req, socket, head) => {
      // Node's server lets go of the socket here: from now on nothing else hears it fail (the client gone, a reset).
      socket.on("error", () => {});
      run(() => connect(req, socket, head), (e) => (failed(e), socket.destroy()));
    });
  }
  // An accept that failed (no file descriptor left): the port stays open.
  server.on("error", failed);
  return server;
}

/**
 * A plain listener (a port tried for being free, a probe's target). Each connection's failure is listened for before
 * `connection` sees it; what `connection` throws closes that connection.
 */
export function tcpServer(connection?: (socket: Socket) => unknown, failed?: Failed): TcpServer {
  const said = (e: unknown) => quietly(() => failed?.(e));
  const server = nodeTcpServer((socket) => {
    socket.on("error", () => {});
    if (connection) run(() => connection(socket), (e) => (said(e), socket.destroy()));
  });
  server.on("error", said);
  return server;
}

/** `server` listening on a port of `host`, or on a socket's path. Rejects when it can't (taken, not allowed, too long a path). */
export function listening(server: Server | TcpServer, ...where: [port: number, host: string] | [path: string]): Promise<void> {
  return new Promise<void>((done, fail) => {
    server.once("error", fail);
    const up = () => (server.removeListener("error", fail), done());
    if (where.length === 2) server.listen(where[0], where[1], up);
    else server.listen(where[0], up);
  });
}

/** The address a request asks for, read against `base`. Nothing when it can't be read as one (`//`): that is a 400. */
export function askedUrl(req: IncomingMessage, base = "http://x"): URL | undefined {
  try {
    return new URL(req.url ?? "/", base);
  } catch {
    return undefined;
  }
}

export interface RequestHandlers {
  /** The answer's head has come. */
  response: (res: IncomingMessage) => void;
  /**
   * It failed: no connection, a reset, or `response` or `connected` threw (the request is then dropped). Once at
   * most. A timeout is the caller's to hear (`timeout`), and to turn into a failure with `destroy`.
   */
  failed: (e: Error) => void;
  /** Its socket has connected. */
  connected?: (socket: Socket) => void;
}

/**
 * A request out, not yet sent (`end`, or a body piped in). Throws at once only on what Node refuses to send at all (a
 * header that isn't one): the caller's own code, inside its own handler.
 */
export function httpRequest(options: RequestOptions, on: RequestHandlers): ClientRequest {
  let told = false;
  const failed = (e: unknown) => {
    if (told) return;
    told = true;
    quietly(() => on.failed(asError(e)));
  };
  const req = nodeRequest(options, (res) => run(() => on.response(res), (e) => (res.destroy(), req.destroy(), failed(e))));
  req.on("error", failed);
  const { connected } = on;
  if (connected) req.on("socket", (socket) => socket.once("connect", () => run(() => connected(socket), (e) => (req.destroy(), failed(e)))));
  return req;
}

/** A connection out, to a port or a socket's path. `failed` once at most: it didn't open, it broke, or `connected` threw. */
export function connectTo(to: NetConnectOpts | string, on: { connected: () => void; failed: (e: Error) => void }): Socket {
  let told = false;
  const failed = (e: unknown) => {
    if (told) return;
    told = true;
    quietly(() => on.failed(asError(e)));
  };
  const socket = typeof to === "string" ? nodeConnect(to) : nodeConnect(to);
  socket.on("error", failed);
  socket.once("connect", () => run(() => on.connected(), (e) => (socket.destroy(), failed(e))));
  return socket;
}
