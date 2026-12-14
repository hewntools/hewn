// SPDX-License-Identifier: AGPL-3.0-or-later
// The release check's off switch (Settings › About › Check for new versions): off, Hewn asks npm and GitHub nothing,
// and About says it didn't check. A copy whose network is off (HEWN_NETWORK=off) doesn't check either.
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, describe, test } from "node:test";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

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

const NOTES = [{ version: "9.9.9", date: "2026-12-11", items: ["**New.** Something"] }];

describe("the release check, on and off", () => {
  let h: TestHost;
  let asked = 0;
  before(async () => {
    h = await startTestHost({ latest: () => (asked++, "9.9.9"), newerLine: () => (asked++, "10.0.0"), latestNotes: () => (asked++, NOTES) });
  });
  after(() => h?.stop());

  test("on by default; off, nothing is asked and About shows no release; on again, it checks", async () => {
    const api = await owner(h);
    assert.equal((await api("/settings")).json.releaseCheck, undefined, "unset: on");
    let st = (await api("/status")).json;
    assert.equal(st.latest, "9.9.9");
    assert.equal(st.newerLine, "10.0.0", "a newer line's release is named beside the line's own");
    assert.deepEqual(st.notes, NOTES);
    assert.ok(asked > 0);

    assert.equal((await api("/settings", { releaseCheck: false })).json.releaseCheck, false);
    assert.equal((await api("/settings")).json.releaseCheck, false, "kept");
    asked = 0;
    st = (await api("/status")).json;
    assert.equal(st.latest, null);
    assert.equal(st.newerLine, null);
    assert.deepEqual(st.notes, []);
    assert.equal(asked, 0, "neither the versions, the newer line nor the notes were asked for");

    assert.equal((await api("/settings", { releaseCheck: "no" })).status, 400, "only true or false");
    // Settings › General › Home keeps updating, on this host's store too.
    assert.equal((await api("/settings", { homeIdleMinutes: 60 })).json.homeIdleMinutes, 60);
    assert.equal((await api("/settings")).json.homeIdleMinutes, 60, "kept");
    assert.equal((await api("/settings", { homeIdleMinutes: 45 })).status, 400);
    await api("/settings", { homeIdleMinutes: 0 });
    await api("/settings", { releaseCheck: true });
    assert.equal((await api("/status")).json.latest, "9.9.9");
  });
});

describe("a copy whose network is off", () => {
  let h: TestHost;
  let asked = 0;
  before(async () => {
    h = await startTestHost({ network: "off", latest: () => (asked++, "9.9.9"), newerLine: () => (asked++, "10.0.0"), latestNotes: () => (asked++, NOTES) });
  });
  after(() => h?.stop());

  test("doesn't check for a release, whatever the setting says", async () => {
    const api = await owner(h);
    const st = (await api("/status")).json;
    assert.equal(st.latest, null);
    assert.equal(st.newerLine, null);
    assert.equal(asked, 0);
  });
});
