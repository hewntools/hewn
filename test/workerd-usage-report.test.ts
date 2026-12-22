// SPDX-License-Identifier: AGPL-3.0-or-later
// The usage counts on a real Hewn (workerd and its supervisor), sent to a stub, never hewn.tools: nothing from a new
// home; after the yes in Settings, the report with exactly its fields; off again, nothing. A hosted Hewn neither asks
// nor sends, and a copy with its network off sends nothing.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { REPORT_FIELDS } from "@hewntools/cli/supervisor/usage-report.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

/** A stand-in for hewn.tools' receiving end: keeps each report, answers 204. */
async function stub() {
  const got: Record<string, unknown>[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      got.push(JSON.parse(body));
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/report`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** The web client's /api, signed in as the owner. */
async function owner(h: TestHost) {
  const get = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port: h.port, path, method: body === undefined ? "GET" : "PUT", headers: { host: `hewn.localhost:${h.port}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } }, (m) => {
        let out = "";
        m.on("data", (d) => (out += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body: out }));
      });
      r.on("error", rej);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const { ticket } = await h.sv.admin("web-ticket", {});
  const cookie = String([(await get(`/auth?ticket=${ticket}`)).headers["set-cookie"]].flat()[0]).split(";")[0];
  return async (path: string, body?: unknown) => {
    const r = await get(`/api${path}`, { cookie, "x-hewn-ui": "1" }, body);
    return { status: r.status, json: JSON.parse(r.body) };
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits for `n` reports (or the time runs out). */
async function until(got: unknown[], n: number, ms = 10_000) {
  for (const end = Date.now() + ms; got.length < n && Date.now() < end; ) await wait(50);
}

describe("usage counts on a real Hewn", () => {
  let h: TestHost;
  let s: Awaited<ReturnType<typeof stub>>;
  before(async () => {
    s = await stub();
    h = await startTestHost({ usageReport: { url: s.url, firstAfterMs: 0, everyMs: 200 } });
  });
  after(async () => {
    await h?.stop();
    await s?.close();
  });

  test("a new home sends nothing; after the yes, one report with exactly its fields; off, nothing more", async () => {
    const api = await owner(h);
    assert.equal((await api("/settings")).json.usageCounts, undefined, "not answered");
    await wait(1000);
    assert.equal(s.got.length, 0, "not answered: nothing");
    assert.equal((await api("/settings", { usageCounts: false })).json.usageCounts, false);
    await wait(600);
    assert.equal(s.got.length, 0, "no: nothing");
    assert.equal((await api("/settings", { usageCounts: "yes" })).status, 400, "only true or false");

    assert.equal((await api("/settings", { usageCounts: true })).json.usageCounts, true);
    await until(s.got, 1);
    assert.equal(s.got.length, 1);
    const r = s.got[0];
    assert.deepEqual(Object.keys(r), [...REPORT_FIELDS]);
    assert.match(String(r.id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(r.runs, process.platform === "darwin" ? "macos" : "linux");
    assert.equal(r.ageWeeks, 0);
    assert.equal(typeof r.version, "string");
    await wait(600);
    assert.equal(s.got.length, 1, "one a day: the next looks send nothing more today");

    // Off: the sending stops (the day's mark is cleared so that a send would show).
    await api("/settings", { usageCounts: false });
    rmSync(`${h.root}/usage-report.json`, { force: true });
    await wait(800);
    assert.equal(s.got.length, 1, "off: nothing");
  });
});

describe("a hosted Hewn", () => {
  let h: TestHost;
  let s: Awaited<ReturnType<typeof stub>>;
  before(async () => {
    s = await stub();
    h = await startTestHost({ remote: { url: "http://127.0.0.1:9/", token: "t", label: "Test Cloud" }, hosted: {}, usageReport: { url: s.url, firstAfterMs: 0, everyMs: 200 } });
  });
  after(async () => {
    await h?.stop();
    await s?.close();
  });

  test("can't be set to send, its platform says not to send, and nothing is sent", async () => {
    const api = await owner(h);
    assert.equal((await api("/settings", { usageCounts: true })).status, 400);
    const usage = await h.sv.admin("usage", {});
    assert.deepEqual(usage, { send: false });
    await wait(1000);
    assert.equal(s.got.length, 0);
  });
});

describe("a copy whose network is off", () => {
  let h: TestHost;
  let s: Awaited<ReturnType<typeof stub>>;
  before(async () => {
    s = await stub();
    h = await startTestHost({ network: "off", usageReport: { url: s.url, firstAfterMs: 0, everyMs: 200 } });
  });
  after(async () => {
    await h?.stop();
    await s?.close();
  });

  test("sends nothing, whatever the setting says", async () => {
    const api = await owner(h);
    assert.equal((await api("/settings", { usageCounts: true })).json.usageCounts, true);
    await wait(1000);
    assert.equal(s.got.length, 0);
  });
});
