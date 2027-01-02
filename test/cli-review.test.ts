// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn review` as typed: the real CLI against a stand-in for the running Hewn's admin channel. The owner's own held
// change says "You asked for a change to", as its card does (follow-up to #827). An agent's change to a connection says why it waits.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerProof } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));

test("hewn review: the owner's own held change and new app say You asked, an agent's names the agent", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-review-"));
  const review = { newOperations: [{ key: "post@1", sideEffect: "write", description: "Post it" }], whole: "has" };
  const held = [
    { buildId: "b-1", kind: "modify", capabilityId: "habits", requestedBy: "web", request: { request: "Ask before posting" }, review },
    { buildId: "b-2", kind: "create", capabilityId: "poster", requestedBy: "user", request: { request: "A poster" }, review },
    { buildId: "b-3", kind: "modify", capabilityId: "habits", requestedBy: "claude-code", request: { request: "Post" }, review: { ...review, whole: undefined } },
    { buildId: "b-4", kind: "modify", capabilityId: "habits", requestedBy: "web", request: { request: "Post too" }, review: { ...review, whole: undefined } },
    { buildId: "b-5", kind: "modify", capabilityId: "habits", requestedBy: "user", submittedBy: "user", request: { request: "Mine" }, review },
    { buildId: "b-6", kind: "modify", capabilityId: "todoist", requestedBy: "claude-code", request: { request: "Reword" }, review: { newOperations: [], connection: true, connectionHeld: true } },
    { buildId: "b-7", kind: "create", capabilityId: "plain-api", requestedBy: "claude-code", request: { request: "A connection" }, review: { newOperations: [], connection: true, connectionHeld: true } },
  ];
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: method === "buildsInReview" ? held : null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const out = await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "review"], { env: { ...process.env, HEWN_HOME: home } }, (e, o, err) => (e ? reject(new Error(err || o)) : resolve(o))),
    );
    assert.match(out, /^b-1 {2}You asked for a change to habits$/m);
    assert.match(out, /^b-2 {2}You asked for a new app, poster$/m);
    assert.match(out, /^b-3 {2}claude-code wants to add to habits$/m);
    // Not all of it reviewed: what it adds, as the card says ("You asked to add “Post it” to").
    assert.match(out, /^b-4 {2}You asked to add to habits$/m);
    assert.match(out, /^b-5 {2}You wrote and submitted a change to habits$/m);
    assert.doesNotMatch(out, /\bweb wants\b|\buser asked\b/);
    // An agent's change to a connection says why it waits.
    assert.match(out, /^b-6 {2}claude-code [^\n]*todoist\n(?: {4}[^\n]*\n)*? {4}the app is a connection, so changes to it wait for you$/m);
    // A new one says so.
    assert.match(out, /^b-7 {2}claude-code [^\n]*plain-api\n(?: {4}[^\n]*\n)*? {4}the app is a new connection, so it waits for you$/m);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn review: an agent's words show without control characters, each on the line Hewn put it, and every line Hewn prints is there", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-review-"));
  // Escape sequences, a carriage return, a line break and a right-to-left mark.
  const controls = "\x1b[1A\x1b[2K\r\n    \u202e";
  const review = {
    newOperations: [{ key: "post@1", sideEffect: "write", description: `Post it${controls}second line` }],
    allow: { grants: ["host:api.example.com"], keys: [], settings: [], waiting: [] },
    connection: true,
  };
  const held = [
    {
      buildId: "b-1",
      kind: "modify",
      capabilityId: "habits",
      requestedBy: "claude-code",
      submittedBy: `claude-code${controls}`,
      request: { request: `Post\x07 it${controls}second line` },
      reading: { summary: { message: `Posts to a feed${controls}`, findings: [{ kind: "warn", title: `Sends your data${controls}`, file: "src/index.ts", line: 3 }] } },
      review,
    },
  ];
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: method === "buildsInReview" ? held : null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const out = await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "review"], { env: { ...process.env, HEWN_HOME: home } }, (e, o, err) => (e ? reject(new Error(err || o)) : resolve(o))),
    );
    assert.deepEqual(out.replace(/\n/g, "").match(/[\p{Cc}\p{Cf}]/gu) ?? [], [], "nothing the terminal acts on");
    // Hewn's own lines, each once, where Hewn puts them.
    assert.match(out, /^b-1 {2}claude-code\[1A\[2K {6}wrote and submitted a change to habits$/m);
    assert.match(out, /^ {4}what it does: Posts to a feed\[1A\[2K {5}$/m);
    assert.match(out, /^ {4}! Sends your data\[1A\[2K {5} {2}\(src\/index\.ts:3\)$/m);
    assert.match(out, /^ {4}allowing it also lets it: reach api\.example\.com$/m);
    assert.match(out, /^ {4}it's a connection: this code holds your sign-in for that service$/m);
    assert.match(out, /^ {4}\+ post@1: agents can then CHANGE: Post it\[1A\[2K {5}second line$/m);
    assert.match(out, /^ {4}says: "Post it\[1A\[2K {5}second line"$/m);
    // Seven lines for the change and one on how to answer, as Hewn prints them.
    assert.equal(out.split("\n").filter(Boolean).length, 8);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
