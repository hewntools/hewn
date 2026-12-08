// SPDX-License-Identifier: AGPL-3.0-or-later
// After an upgrade the Inbox has one quiet notice that names the version and links to the changelog, until the owner
// opens it or puts it away; a new Hewn has none.
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { VERSION } from "@hewntools/cli/supervisor/format.ts";
import { FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const TOLD = "inbox:release-told";
type Need = { kind: string; id: string; title: string; detail: string; severity: string; action: string };

describe("the Inbox's notice after an upgrade", () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let port: number;
  let cookie = "";
  const http = (path: string, method = "GET") =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}) } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end();
    });
  const needs = async () => JSON.parse((await http("/api/inbox")).body).needs as Need[];
  const notice = async () => (await needs()).filter((n) => n.kind === "release");
  const told = () => t.platform.registry.getKv<string>(TOLD);

  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    cookie = String((await http(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a new Hewn has none: it starts told about the version it runs", async () => {
    assert.deepEqual(await notice(), []);
    assert.equal(told(), VERSION);
    // A tool later changes nothing: it was told already.
    await installSeed(t.platform);
    assert.deepEqual(await notice(), []);
  });

  test("a Hewn with a past and no version told (the upgrade to the first version that says so) gets one, quiet, last; put away, it stays away", async () => {
    await installSeed(t.platform);
    // Something that needs the owner: a connection to set up.
    await installFrom(t.platform, join(FIXTURES, "secret-echo"));
    const all = await needs();
    const n = all.filter((x) => x.kind === "release");
    assert.deepEqual(n, [{ kind: "release", id: VERSION, title: `Hewn is updated to ${VERSION}`, detail: "What's new ›", severity: "info", action: "What's new ›" }]);
    assert.ok(all.length > 1, "beside what needs the owner");
    assert.equal(all.at(-1)!.kind, "release", "after everything that needs the owner");
    assert.equal(told(), undefined, "not told until opened or put away");
    assert.equal((await http("/api/inbox/release", "POST")).status, 200);
    assert.equal(told(), VERSION);
    assert.deepEqual(await notice(), []);
  });

  test("one notice, for the version it runs now, whenever that's newer than the one told; none for the same or an older", async () => {
    await installSeed(t.platform);
    t.platform.registry.setKv(TOLD, "0.4.12");
    assert.deepEqual((await notice()).map((n) => n.id), [VERSION], "two versions on, one notice, for the newest");
    t.platform.registry.setKv(TOLD, VERSION);
    assert.deepEqual(await notice(), []);
    t.platform.registry.setKv(TOLD, "99.0.0");
    assert.deepEqual(await notice(), [], "after a downgrade, nothing");
  });

  test("only the owner puts it away", async () => {
    cookie = "";
    assert.equal((await http("/api/inbox/release", "POST")).status, 401);
  });
});
