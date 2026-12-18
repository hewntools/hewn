// SPDX-License-Identifier: AGPL-3.0-or-later
// The CLI's and the supervisor's requests with the admin or control token: only to what shows it holds that token.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { tokenProof } from "@hewntools/core/token-proof.ts";
import { connect } from "@hewntools/cli/cli-client.ts";
import { supervisorFile } from "@hewntools/cli/supervisor/index.ts";
import { holds, NotThisHewn, tokenFetch } from "@hewntools/cli/token-fetch.ts";
import { setup } from "./helpers.ts";

/** A server on a free port that shows it holds `token` when asked (without one, it can't), keeping what each request carried. */
async function answering(token?: string) {
  const seen: { path: string; admin?: string; control?: string }[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    seen.push({ path: url.pathname, admin: req.headers["x-hewn-admin"] as string | undefined, control: req.headers["x-hewn-control"] as string | undefined });
    if (url.pathname.endsWith("/proof")) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ proof: token ? await tokenProof(token, url.searchParams.get("nonce") ?? "", url.pathname === "/_admin/proof" ? "admin" : "control") : "0".repeat(64) }));
    if (url.pathname === "/health") return void res.writeHead(200).end("ok");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result: "answered" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((done) => server.close(done)) };
}

test("a request with the admin or the control token goes only to what shows it holds that token: anything else is sent neither the token nor the request", async () => {
  const other = await answering();
  const hewn = await answering("the-admin-token");
  try {
    await assert.rejects(tokenFetch(`${other.url}/_admin/call`, "x-hewn-admin", "the-admin-token", { method: "POST", body: "{}" }), NotThisHewn);
    await assert.rejects(tokenFetch(`${other.url}/control/status`, "x-hewn-control", "the-control-token"), NotThisHewn);
    assert.deepEqual(
      other.seen.map((s) => [s.path, s.admin, s.control]),
      [
        ["/_admin/proof", undefined, undefined],
        ["/control/proof", undefined, undefined],
      ],
    );
    const res = await tokenFetch(`${hewn.url}/_admin/call`, "x-hewn-admin", "the-admin-token", { method: "POST", body: "{}" });
    assert.equal(((await res.json()) as { result: string }).result, "answered");
    assert.deepEqual(
      hewn.seen.map((s) => [s.path, s.admin]),
      [
        ["/_admin/proof", undefined],
        ["/_admin/call", "the-admin-token"],
      ],
    );
    // Shown for another token, it's sent nothing for this one.
    await assert.rejects(tokenFetch(`${hewn.url}/_admin/call`, "x-hewn-admin", "another-token"), NotThisHewn);
    assert.equal(hewn.seen.length, 3);
  } finally {
    await other.close();
    await hewn.close();
  }
});

test("the CLI sends this home's Hewn its tokens only once what answers on its port shows it's that Hewn", async () => {
  const t = setup();
  const other = await answering();
  try {
    writeFileSync(supervisorFile(t.home), JSON.stringify({ url: other.url, adminToken: "the-admin-token", control: { url: other.url, token: "the-control-token" }, pid: 1 }));
    await assert.rejects(connect(t.home), /didn't show it's this home's Hewn \(pid 1\), so nothing was sent to it/);
    assert.ok(other.seen.every((s) => !s.admin && !s.control), JSON.stringify(other.seen));
  } finally {
    await other.close();
    t.cleanup();
  }
});

test("hewn doctor, with something else on supervisor.json's port: asks it to show it's this Hewn, sends no token, runs nothing it says", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-doctor-other-"));
  const ran = join(home, "ran");
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${new URL(req.url ?? "/", "http://x").pathname}${req.headers["x-hewn-admin"] || req.headers["x-hewn-control"] ? " with a token" : ""}`);
    if (req.url === "/health") return void res.end("ok");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ proof: "0".repeat(64), builder: `x;touch ${ran};:`, intake: `$(touch ${ran})` }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // pid 1 lives, and the file has no start mark: doctor takes it as maybe this Hewn's.
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const cli = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
    const out = await new Promise<string>((done) => execFile(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "doctor"], { env: { ...process.env, HEWN_HOME: home } }, (_e, stdout) => done(stdout)));
    assert.match(out, /didn't answer with its settings/);
    assert.ok(seen.length > 1, JSON.stringify(seen));
    assert.deepEqual([...new Set(seen)].sort(), ["GET /_admin/proof", "GET /control/proof", "GET /health"]);
    assert.equal(existsSync(ran), false);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(home, { recursive: true, force: true });
  }
});

test("no request in the CLI sets the admin or the control token but through tokenFetch", () => {
  const src = fileURLToPath(new URL("../packages/cli/src/", import.meta.url));
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  const setting = files(src).filter((f) => !f.endsWith("token-fetch.ts") && /["']x-hewn-(admin|control)["']\s*:/.test(readFileSync(f, "utf8")));
  assert.deepEqual(setting, []);
});

test("the proof goes nowhere else: not through a redirect, not for the other channel; an answer too slow is said so, and the caller's own signal stops it", async () => {
  const hewn = await answering("the-token");
  // Sends each request for a proof on to the Hewn that holds the token.
  const bouncer = createServer((req, res) => void res.writeHead(302, { location: `${hewn.url}${req.url}` }).end());
  // Shows the admin channel's proof for the control channel.
  const crossed = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ proof: await tokenProof("the-token", url.searchParams.get("nonce") ?? "", "admin") }));
  });
  const mute = createServer(() => {});
  for (const s of [bouncer, crossed, mute]) await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  const at = (s: typeof mute) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  try {
    await assert.rejects(tokenFetch(`${at(bouncer)}/_admin/call`, "x-hewn-admin", "the-token"), NotThisHewn);
    await assert.rejects(tokenFetch(`${at(crossed)}/control/status`, "x-hewn-control", "the-token"), NotThisHewn);
    assert.ok(hewn.seen.every((s) => !s.admin && !s.control), JSON.stringify(hewn.seen));
    await assert.rejects(tokenFetch(`${at(mute)}/_admin/call`, "x-hewn-admin", "the-token"), /didn't show in time/);
    await assert.rejects(holds(at(mute), "x-hewn-admin", "the-token", AbortSignal.timeout(100)), { name: "TimeoutError" });
  } finally {
    for (const s of [bouncer, crossed, mute]) s.closeAllConnections(), await new Promise((done) => s.close(done));
    await hewn.close();
  }
});
