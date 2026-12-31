// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings on the real workerd host with the host's builder (HEWN_BUILD_URL): it is the default,
// saving another setting doesn't store the defaults, and a builder stored that way is repaired on start.
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { oauthToken, startTestHost, type TestHost } from "./workerd-helpers.ts";

describe("settings with the host's builder", () => {
  let h: TestHost;
  const settings = (change?: Record<string, unknown>) => h.sv.admin("settings", change);
  before(async () => {
    h = await startTestHost({ remote: { url: "http://127.0.0.1:9/", token: "t", label: "Test Cloud" } });
  });
  after(() => h?.stop());

  test("the host's builder and intake are the default, also after saving another setting", async () => {
    assert.equal((await settings()).builder, "remote");
    assert.equal((await settings({ timeZone: "Europe/Stockholm" })).builder, "remote");
    const s = await settings();
    assert.deepEqual([s.builder, s.intake, s.timeZone], ["remote", "remote", "Europe/Stockholm"]);
    assert.equal((await settings({ locale: "sv-SE" })).locale, "sv-SE", "Dates: the language dates are written in");
  });

  test("a builder the owner didn't choose (stored by 0.4.2) is dropped on start; a chosen one stays", async () => {
    await settings({ builder: "claude", intake: "claude" });
    await h.sv.restart();
    let s = await settings();
    assert.deepEqual([s.builder, s.intake], ["remote", "remote"]);
    await settings({ builder: "claude", intake: "claude", jobsChosen: ["builder", "intake"] });
    await h.sv.restart();
    s = await settings();
    assert.deepEqual([s.builder, s.intake], ["claude", "claude"]);
  });
});

// The backup folder is Hewn's config, not a platform setting: the web client saves and reads it through the supervisor.
describe("the backup folder from the web client, on the workerd host", () => {
  let h: TestHost;
  // The folders these tests choose, outside the home and gone after.
  const top = mkdtempSync(join(tmpdir(), "hewn-backup-folders-"));
  let api: (path: string, method?: string, body?: unknown) => Promise<{ status: number; body: any }>;
  let send: (path: string, headers: Record<string, string>, method?: string, body?: string) => Promise<{ status: number; headers: Record<string, unknown>; body: string }>;
  before(async () => {
    h = await startTestHost({});
    send = (path, headers, method = "GET", body) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
        const r = request({ host: "127.0.0.1", port: h.port, path, method, headers: { host: `hewn.localhost:${h.port}`, ...headers, ...(body ? { "content-type": "application/json" } : {}) } }, (m) => {
          let text = "";
          m.on("data", (d) => (text += d));
          m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body: text }));
        });
        r.on("error", rej);
        r.end(body);
      });
    const { ticket } = await h.sv.admin("web-ticket", {});
    const cookie = String([(await send(`/auth?ticket=${ticket}`, {})).headers["set-cookie"]].flat()[0]).split(";")[0];
    api = async (path, method, body) => {
      const r = await send(`/api${path}`, { cookie, "x-hewn-ui": "1" }, method, body === undefined ? undefined : JSON.stringify(body));
      return { status: r.status, body: JSON.parse(r.body || "null") };
    };
  });
  after(async () => {
    await h?.stop();
    rmSync(top, { recursive: true, force: true });
  });

  test("saved, it's kept and read back, and backups go there; a folder Hewn can't use is refused; null is the default again", async () => {
    assert.equal((await api("/settings")).body.backupDir, undefined, "the default: none chosen");
    const dir = join(top, "backups");
    const saved = await api("/settings", "PUT", { backupDir: dir });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.backupDir, dir);
    assert.equal((await api("/settings")).body.backupDir, dir);
    assert.equal((await api("/backups")).body.dir, dir);
    // Another setting saved alone leaves the folder as it is.
    assert.equal((await api("/settings", "PUT", { timeZone: "Europe/Stockholm" })).body.backupDir, dir);
    const bad = await api("/settings", "PUT", { backupDir: "relative/folder" });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    // In Settings' words, a whole sentence.
    assert.match(bad.body.message, /^The backup folder must be an absolute path, such as /);
    const system = await api("/settings", "PUT", { backupDir: "/usr/local" });
    assert.equal(system.status, 400);
    assert.match(system.body.message, /^The backup folder can't be a system or tool folder/);
    assert.equal((await api("/settings")).body.backupDir, dir);
    assert.equal((await api("/settings", "PUT", { backupDir: null })).body.backupDir, undefined);
    assert.equal((await api("/settings")).body.backupDir, undefined);
  });

  test("a folder typed as ~/… is in the home folder of the account Hewn runs as, as in a terminal", async () => {
    const home = process.env.HOME;
    process.env.HOME = join(top, "user-home");
    try {
      const saved = await api("/settings", "PUT", { backupDir: "~/Dropbox/hewn-backups" });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.backupDir, join(top, "user-home", "Dropbox", "hewn-backups"));
      assert.equal((await api("/backups")).body.dir, join(top, "user-home", "Dropbox", "hewn-backups"));
    } finally {
      process.env.HOME = home;
      await api("/settings", "PUT", { backupDir: null });
    }
  });

    test("only the owner's own session saves it: an agent's token, or no session at all (as a tool's fetch would be), is refused", async () => {
    const dir = join(top, "backups-owner");
    assert.equal((await api("/settings", "PUT", { backupDir: dir })).status, 200);
    const elsewhere = JSON.stringify({ backupDir: join(top, "backups-not-the-owners") });
    // An agent with every scope, through the web API (its MCP tools have no setting to write).
    const token = await oauthToken(h.sv.url, h.sv.admin, "Every Scope", ["discover", "invoke", "create", "modify", "inbox"]);
    for (const headers of [{ authorization: `Bearer ${token}`, "x-hewn-ui": "1" }, { "x-hewn-ui": "1" }, {}] as Record<string, string>[]) {
      const r = await send("/api/settings", headers, "PUT", elsewhere);
      assert.ok(r.status === 401 || r.status === 403, `${JSON.stringify(Object.keys(headers))}: ${r.status} ${r.body.slice(0, 120)}`);
    }
    assert.equal((await api("/settings")).body.backupDir, dir, "the owner's folder stays");
    assert.equal((await api("/backups")).body.dir, dir);
    await api("/settings", "PUT", { backupDir: null });
  });
});

describe("hosted mode on the workerd host", () => {
  let h: TestHost;
  const SIGN_IN = "https://host.example/open";
  before(async () => {
    h = await startTestHost({ remote: { url: "http://127.0.0.1:9/", token: "t", label: "Test Cloud" }, hosted: { signInUrl: SIGN_IN } });
  });
  after(() => h?.stop());

  test("signed out: the host's sign-in link; signed in: settings say hosted, no local agents to connect", async () => {
    // As the browser asks (fetch can't set Host): the web client is on hewn.localhost.
    const get = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
        const r = request({ host: "127.0.0.1", port: h.port, path, headers: { host: `hewn.localhost:${h.port}`, ...headers } }, (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
        });
        r.on("error", rej);
        r.end();
      });
    const out = await get("/");
    assert.equal(out.status, 401);
    assert.match(out.body, new RegExp(`href="${SIGN_IN}"`));
    assert.doesNotMatch(out.body, /hewn open|terminal/);
    const { ticket } = await h.sv.admin("web-ticket", {});
    const cookie = String([(await get(`/auth?ticket=${ticket}`)).headers["set-cookie"]].flat()[0]).split(";")[0];
    const api = (path: string) => get(`/api${path}`, { cookie, "x-hewn-ui": "1" });
    const s = JSON.parse((await api("/settings")).body);
    assert.equal(s.hosted, true);
    assert.equal(s.builder, "remote");
    assert.equal((await api("/setup/agents")).status, 404);
    assert.deepEqual(JSON.parse((await api("/tools")).body).map((t: { name: string }) => t.name), ["remote"]);
    // The host builds: another builder can't be chosen, and one stored before doesn't count.
    await assert.rejects(h.sv.admin("settings", { builder: "claude", intake: "claude" }), /the host builds tools here/);
    assert.deepEqual([s.builder, s.intake], ["remote", "remote"]);
  });
});
