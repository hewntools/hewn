// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn grants deny` and `hewn config` as typed: the real CLI against a stand-in for the running Hewn's admin channel.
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

test("hewn grants deny: says no to a host, never to a secret", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-grants-"));
  const calls: { method: string; args: unknown[] }[] = [];
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method, args } = JSON.parse(body);
      calls.push({ method, args });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: method === "list" ? [{ id: "weather" }] : null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const hewn = (...a: string[]) =>
      new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...a], { env: { ...process.env, HEWN_HOME: home } }, (e, out, err) =>
          e ? reject(new Error(`hewn ${a.join(" ")}: ${err || out}`)) : resolve(out),
        ),
      );

    assert.match(await hewn("grants", "deny", "weather", "host:api.met.no"), /said no to host:api\.met\.no/);
    assert.deepEqual(calls.at(-1), { method: "declineGrant", args: ["weather", "host:api.met.no"] });

    // Allowed, in words: what it can now do, not the grant's id.
    const allowed = await hewn("grants", "approve", "weather", "host:api.met.no");
    assert.match(allowed, /✔ weather can now reach api\.met\.no/);
    assert.doesNotMatch(allowed, /host:/);
    assert.ok(calls.some((c) => c.method === "approveGrant" && c.args[1] === "host:api.met.no"));

    await assert.rejects(hewn("grants", "deny", "weather", "secret:API_KEY"), /a secret can't be denied/);
    assert.ok(!calls.some((c) => c.method === "declineGrant" && c.args[1] === "secret:API_KEY"), "never sent");
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn config: a suggested value is shown, and Enter at the prompt takes it; nothing is stored before", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-config-"));
  const calls: { method: string; args: unknown[] }[] = [];
  const results: Record<string, unknown> = {
    list: [{ id: "reviews" }],
    get: { name: "Reviews", status: { ready: false, missingSecrets: [], missingDependencies: [] } },
    authorization: { items: [], config: [{ name: "REPO", description: "The repository", value: null, suggested: "hewntools/hewn" }, { name: "REVIEWER", description: "Who reviews", value: null }] },
  };
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method, args } = JSON.parse(body);
      calls.push({ method, args });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: results[method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const hewn = (input: string, ...a: string[]) =>
      new Promise<string>((resolve, reject) => {
        const p = execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...a], { env: { ...process.env, HEWN_HOME: home } }, (e, out, err) => (e ? reject(new Error(`hewn ${a.join(" ")}: ${err || out}`)) : resolve(out)));
        // Answered once it asks (an early end of input would close the prompt before it's shown); a prompt that never
        // comes fails the test in seconds, not at the suite's timeout.
        if (!input) return void p.stdin!.end();
        let out = "";
        const kill = setTimeout(() => p.kill(), 10_000);
        p.on("exit", () => clearTimeout(kill));
        p.stdout!.on("data", (d) => / for reviews[^\n]*: $/.test((out += String(d))) && p.stdin!.end(input));
      });
    const sets = () => calls.filter((c) => c.method === "setConfig");

    assert.match(await hewn("", "config", "reviews"), /config REPO: \(not set; suggested: hewntools\/hewn\)/);
    assert.match(await hewn("\n", "config", "reviews", "REPO"), /REPO for reviews \[hewntools\/hewn\]: ✔ REPO set/);
    assert.deepEqual(sets().at(-1)!.args, ["reviews", "REPO", "hewntools/hewn"], "Enter takes the suggestion");
    await hewn("hewntools/other\n", "config", "reviews", "REPO");
    assert.deepEqual(sets().at(-1)!.args, ["reviews", "REPO", "hewntools/other"], "typing replaces it");
    // Once set, the prompt offers nothing: Enter doesn't swap the owner's value for the suggestion.
    (results.authorization as any).config[0].value = "hewntools/other";
    const n = sets().length;
    await assert.rejects(hewn("\n", "config", "reviews", "REPO"), /empty value, nothing stored/);
    assert.equal(sets().length, n);
    (results.authorization as any).config[0].value = null;
    const before = sets().length;
    await assert.rejects(hewn("\n", "config", "reviews", "REVIEWER"), /empty value, nothing stored/);
    assert.equal(sets().length, before, "no suggestion, nothing typed: nothing stored");
    // Another site than the one allowed: the core took the Allow off, and the owner is told what to type next.
    results.setConfig = { revoked: ["host:config:REPO"], waits: ["host:config:REPO"], host: "other.example.net" };
    assert.match(await hewn("", "config", "reviews", "REPO", "https://other.example.net"), /✔ REPO set\n  reviews can't reach other\.example\.net until you allow it: hewn grants approve reviews host:config:REPO\n/);
    results.setConfig = { revoked: [], waits: [], host: "other.example.net" };
    assert.doesNotMatch(await hewn("", "config", "reviews", "REPO", "https://other.example.net/blog"), /can't reach/, "same site: nothing to allow");
    // Inside hewn connect, its own approve step follows: no line says to allow the site.
    results.readiness = { missingConfig: ["REPO"], missingSecrets: [], pendingGrants: [] };
    results.setConfig = { revoked: ["host:config:REPO"], waits: ["host:config:REPO"], host: "other.example.net" };
    const connected = await hewn("https://other.example.net\n", "connect", "reviews");
    assert.match(connected, /✔ REPO set/);
    assert.doesNotMatch(connected, /until you allow it/);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn grants <id>: an optional tool's ask says [optional]; one it needs, [not allowed yet]; a no, [not allowed]", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-grants-"));
  const results: Record<string, unknown> = {
    list: [{ id: "habits" }],
    get: { name: "Habits", status: { ready: false, missingSecrets: [], missingDependencies: [], declinedGrants: ["capability:gift-ideas/list@1"] } },
    authorization: {
      items: [
        { grant: "capability:reading-list/list_books@1", kind: "capability", approved: false, label: "read Reading List: list_books@1", optional: true },
        { grant: "capability:running-log/list_runs@1", kind: "capability", approved: false, label: "read Running Log: list_runs@1" },
        { grant: "capability:gift-ideas/list@1", kind: "capability", approved: false, label: "read Gift Ideas: list@1", optional: true },
      ],
      config: [],
    },
  };
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: results[JSON.parse(body).method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const out = await new Promise<string>((resolve, reject) =>
      execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "grants", "habits"], { env: { ...process.env, HEWN_HOME: home } }, (e, o, err) => (e ? reject(new Error(err || o)) : resolve(o))),
    );
    assert.match(out, /· read Reading List: list_books@1 {2}\[optional\]\n/);
    assert.match(out, /· read Running Log: list_runs@1 {2}\[not allowed yet\]\n/);
    assert.match(out, /· read Gift Ideas: list@1 {2}\[not allowed\]\n/, "a no says so, optional or not");
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn grants approve <id>: a site from a setting with no address isn't listed or allowed, and the line says to set it first", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-grants-"));
  const calls: string[] = [];
  const results: Record<string, unknown> = {
    readiness: { pendingGrants: ["host:config:SITE_URL", "host:api.example.org"] },
    authorization: {
      items: [
        { grant: "host:config:SITE_URL", kind: "host", approved: false, host: null },
        { grant: "host:api.example.org", kind: "host", approved: false, host: "api.example.org" },
      ],
      config: [],
    },
    approveGrants: ["host:api.example.org"],
  };
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method } = JSON.parse(body);
      calls.push(method);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: results[method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const hewn = (...a: string[]) =>
      new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...a], { env: { ...process.env, HEWN_HOME: home } }, (e, o, err) => (e ? reject(new Error(err || o)) : resolve(o))),
      );
    const out = await hewn("grants", "approve", "site", "--yes");
    assert.match(out, /^SITE_URL names no site yet, so that site waits until it's set: hewn config site SITE_URL <address>\n/);
    assert.match(out, /Allowing site lets it:\n {2}- reach api\.example\.org\n✔ approved/);
    assert.doesNotMatch(out.split("Allowing")[1], /SITE_URL/, "the list is what Approve allows");
    // Only the site waits: nothing to approve, and nothing sent.
    results.readiness = { pendingGrants: ["host:config:SITE_URL"] };
    const n = calls.filter((m) => m === "approveGrants").length;
    assert.match(await hewn("grants", "approve", "site", "--yes"), /waits until it's set.*\nNo other grants to approve\.\n$/);
    assert.equal(calls.filter((m) => m === "approveGrants").length, n);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn grants approve: an ask to an app that isn't installed is said apart, with what to do, and only the rest is allowed", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-waiting-"));
  const calls: { method: string; args: unknown[] }[] = [];
  const answers: Record<string, unknown> = {
    readiness: { pendingGrants: ["host:api.example.com"], waitingGrants: ["capability:running-log/record_run@1"] },
    authorization: { items: [] },
  };
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method, args } = JSON.parse(body);
      calls.push({ method, args });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result: answers[method] ?? null }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const hewn = (...a: string[]) =>
      new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...a], { env: { ...process.env, HEWN_HOME: home } }, (e, out, err) =>
          e ? reject(new Error(`hewn ${a.join(" ")}: ${err || out}`)) : resolve(out),
        ),
      );
    const out = await hewn("grants", "approve", "run-feeder", "--yes");
    assert.match(out, /Allowing run-feeder lets it:\n {2}- reach api\.example\.com/);
    assert.match(out, /Not allowed yet, since running-log isn't installed:\n {2}- .*record_run@1/);
    assert.match(out, /Install it, then run hewn grants approve run-feeder again\./);
    assert.ok(calls.some((c) => c.method === "approveGrants"));

    // Nothing else to allow: said, and nothing is sent.
    answers.readiness = { pendingGrants: [], waitingGrants: ["capability:running-log/record_run@1"] };
    const before = calls.filter((c) => c.method === "approveGrants").length;
    const only = await hewn("grants", "approve", "run-feeder", "--yes");
    assert.match(only, /Not allowed yet, since running-log isn't installed/);
    assert.doesNotMatch(only, /No pending grants/);
    assert.equal(calls.filter((c) => c.method === "approveGrants").length, before);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("hewn grants and hewn review: an ask to an app that isn't installed is said apart, and approve allows only what it printed", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-shown-"));
  const RECORD = "capability:running-log/record_run@1";
  const calls: { method: string; args: unknown[] }[] = [];
  let readiness: unknown = { pendingGrants: ["host:api.example.com"], waitingGrants: [RECORD], missingSecrets: [], missingConfig: [] };
  const answers: Record<string, () => unknown> = {
    list: () => [{ id: "run-feeder" }],
    readiness: () => readiness,
    get: () => ({ name: "Run Feeder", status: { ready: false, missingSecrets: [], missingDependencies: [], waitingGrants: [RECORD] } }),
    authorization: () => ({ items: [{ grant: RECORD, kind: "capability", label: "call running-log record_run@1", approved: false }], config: [] }),
    // Running Log installed while the prompt was open: it asks for it now, and nothing it didn't print is allowed.
    approveGrants: () => ((readiness = { pendingGrants: [RECORD], waitingGrants: [], missingSecrets: [], missingConfig: [] }), []),
    approveBuild: () => ({ buildId: "b-1", kind: "modify", capabilityId: "ui-counter", status: "promoted", resultVersion: 2 }),
    buildsInReview: () => [
      { buildId: "b-1", kind: "modify", capabilityId: "ui-counter", requestedBy: "claude", request: { request: "feed runs" }, review: { newOperations: [], allow: { grants: ["host:api.example.com", RECORD], waiting: [RECORD], settings: [], keys: [] } } },
    ],
  };
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { method, args } = JSON.parse(body);
      calls.push({ method, args });
      res.setHeader("content-type", "application/json");
      if (method === "approveBuild" && refuse) return void ((res.statusCode = 409), res.end(JSON.stringify({ error: "conflict", message: "What it asks for changed." })));
      res.end(JSON.stringify({ result: answers[method]?.() ?? null }));
    });
  }).listen(0, "127.0.0.1");
  let refuse = false;
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const hewn = (...a: string[]) =>
      new Promise<string>((resolve, reject) =>
        execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...a], { env: { ...process.env, HEWN_HOME: home } }, (e, out, err) =>
          e ? reject(new Error(`hewn ${a.join(" ")}: ${err || out}`)) : resolve(out),
        ),
      );
    // hewn review approve: what it allows is printed, and what it printed as waiting goes with the Allow, as the card's does.
    const approved = await hewn("review", "approve", "b-1", "--yes");
    assert.match(approved, /^Allowing it also lets it: reach api\.example\.com\nNot allowed with it, since the app isn't installed: .*record_run@1\n✔ ui-counter: v2 is live/);
    assert.deepEqual(calls.find((c) => c.method === "approveBuild")?.args, ["b-1", { waiting: [RECORD] }]);
    // Changed since it was printed: refused, and said, to run again.
    refuse = true;
    await assert.rejects(hewn("review", "approve", "b-1", "--yes"), /✖ What it asks for changed\. Run hewn review approve b-1 again to look at it\./);
    refuse = false;
    // Its rows: the ask to the app that isn't installed is tagged so.
    assert.match(await hewn("grants", "run-feeder"), /· call running-log record_run@1 {2}\[not installed\]/);
    // An update's line: what it allows with it, and apart, what it doesn't since the app isn't installed.
    const review = await hewn("review");
    assert.match(review, /allowing it also lets it: reach api\.example\.com\n/);
    assert.match(review, /not allowed with it, since the app isn't installed: .*record_run@1/);
    // Approve: what it printed goes with it, and what came since is said, to look at again.
    const out = await hewn("grants", "approve", "run-feeder", "--yes");
    assert.deepEqual(calls.find((c) => c.method === "approveGrants")?.args, ["run-feeder", ["host:api.example.com"]]);
    assert.match(out, /run-feeder asks for more since this was shown:\n {2}- .*record_run@1\nRun hewn grants approve run-feeder again to look at it\./);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
