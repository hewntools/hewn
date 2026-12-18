// SPDX-License-Identifier: AGPL-3.0-or-later
// Every server Hewn runs on this machine and every connection it opens is made in packages/cli/src/guarded.ts, where
// each has an answer for what goes wrong in it (guarded.test.ts). This reads the sources: one made anywhere else, or a
// handler set on one outside that module, fails here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const GUARDED = "packages/cli/src/guarded.ts";
/** Node's modules that make servers and connections. */
const MODULES = "node:(?:http|https|http2|net|tls)";
/** What may be taken from them anywhere: a type, or a function that only reads an address. */
const HARMLESS = new Set(["isIP", "isIPv4", "isIPv6"]);
/** The events whose handlers a server or a request out runs for the other end: set through guarded.ts only. */
const EVENTS = "request|connect|upgrade|connection|secureConnection|checkContinue|checkExpectation|response|socket";

/**
 * Where the raw form stays, and why. Each is named by its file and what the search finds there; an entry that no
 * longer matches anything fails too, so the list can't outlive its reasons.
 */
const ELSEWHERE: Record<string, string> = {
  // Scripts that run as processes of their own inside a build's sandbox (`node -e`), not in `hewn serve`.
  'packages/cli/src/builders/egress.ts: require("node:net")': "FORWARDER: the forwarder inside a run's own network, a process of its own that ends with the run",
  'packages/cli/src/builders/sandbox.ts: require("node:net")': "PROXY_ASK and PROBE: the sandbox's own check, a process of its own, which says what stopped it and exits",
  'packages/cli/src/builders/sandbox.ts: .once("connect"': "PROBE, as above",
  // The check's browser: its DevTools messages are read inside a try (visual.ts), and a WebSocket's own failure is an event, never a throw.
  "packages/cli/src/visual.ts: new WebSocket(": "the check's connection to its own browser",
};
/** A host for tests, in the test process: never shipped (its package.json says so), and its handlers end in `.catch`. */
const NOT_SHIPPED = "packages/test-host/";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? sources(join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [join(dir, e.name)] : []));

/** What in a file's text makes a server or a connection without guarded.ts, or sets a handler on one. */
function rawForms(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(new RegExp(`^import\\s+(type\\s+)?([^;]*?)\\s+from\\s+"(${MODULES})"`, "gm"))) {
    if (m[1]) continue;
    const named = /^\{([\s\S]*)\}$/.exec(m[2].trim());
    // A default or a namespace import carries everything the module has.
    if (!named) found.push(`imports all of ${m[3]}`);
    else for (const name of named[1].split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type ") && !HARMLESS.has(n.split(/\s+as\s+/)[0]))) found.push(`imports ${name.split(/\s+as\s+/)[0]} from ${m[3]}`);
  }
  for (const m of text.matchAll(new RegExp(`\\b(require|import)\\(\\s*["'\`](${MODULES})["'\`]\\s*\\)`, "g"))) found.push(`${m[1]}("${m[2]}")`);
  for (const _ of text.matchAll(/\bnew\s+WebSocket\s*\(/g)) found.push("new WebSocket(");
  for (const m of text.matchAll(new RegExp(`\\.(on|once|addListener|prependListener|prependOnceListener)\\(\\s*["'\`](${EVENTS})["'\`]`, "g"))) found.push(`.${m[1]}("${m[2]}"`);
  return [...new Set(found)];
}

test("the search finds each raw form, and leaves types and address checks alone", () => {
  assert.deepEqual(rawForms(`import { createServer, type Server } from "node:http";`), ["imports createServer from node:http"]);
  assert.deepEqual(rawForms(`import { request as httpRequest } from "node:https";\nimport { connect, isIP, type Socket } from "node:net";`), ["imports request from node:https", "imports connect from node:net"]);
  assert.deepEqual(rawForms(`import http from "node:http";\nimport * as tls from "node:tls";`), ["imports all of node:http", "imports all of node:tls"]);
  assert.deepEqual(rawForms(`const net = require("node:net");\nconst h = await import("node:http2");`), ['require("node:net")', 'import("node:http2")']);
  assert.deepEqual(rawForms(`ws = new WebSocket(url);`), ["new WebSocket("]);
  assert.deepEqual(rawForms(`server.on("connect", async (req, socket) => {});\nout.once('response', (r) => {});\nserver.prependListener("request", f);`), ['.on("connect"', '.once("response"', '.prependListener("request"']);
  assert.deepEqual(rawForms(`import type { AddressInfo } from "node:net";\nimport { isIP, type Socket } from "node:net";\nimport type { IncomingMessage } from "node:http";\nimport { lookup } from "node:dns/promises";\nchild.on("exit", f);\nreq.on("timeout", f);\nres.on("close", f);`), []);
});

test("every server and connection in packages/*/src is made in guarded.ts: a new one made elsewhere fails here", () => {
  const found: string[] = [];
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    for (const file of sources(join(ROOT, "packages", pkg, "src"))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      if (rel === GUARDED || rel.startsWith(NOT_SHIPPED)) continue;
      for (const form of rawForms(readFileSync(file, "utf8"))) found.push(`${rel}: ${form}`);
    }
  }
  const allowed = Object.keys(ELSEWHERE);
  assert.deepEqual(found.filter((f) => !allowed.includes(f)).sort(), [], "make it with httpServer, tcpServer, httpRequest or connectTo (packages/cli/src/guarded.ts), which answer what goes wrong in it; a handler set on one goes in their options");
  assert.deepEqual(allowed.filter((a) => !found.includes(a)).sort(), [], "no longer there: take it out of ELSEWHERE");
  // The test host is what its package says: private, never shipped.
  const host = JSON.parse(readFileSync(join(ROOT, NOT_SHIPPED, "package.json"), "utf8"));
  assert.equal(host.private, true);
  assert.match(host.description, /never shipped/);
});
