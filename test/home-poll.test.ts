// SPDX-License-Identifier: AGPL-3.0-or-later
// Home asks for the tool list again and again while it's open: an answer reads no icon and no build log, and an
// unchanged list is a 304 the browser answers from its own cache.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { cellsFromSvg, glyphSvg } from "@hewntools/core/glyph.ts";
import { editJson, FIXTURES, installSeed, type Script, SEED, serve, setup } from "./helpers.ts";

describe("Home's tool list, as an open Home polls it", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let port: number;
  let cookie = "";
  const http = (path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: `hewn.localhost:${port}`, ...(cookie ? { cookie } : {}), "x-hewn-ui": "1", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
    });
  const poll = (headers: Record<string, string> = {}) => http("/api/capabilities", { headers: { "x-hewn-refresh": "1", ...headers } });

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    // The owner's own icon (an image, kept as a blob), and a change whose build failed.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await t.platform.setIcon(USER, "running-log", { type: "image/png", data: Buffer.from(png, "base64") });
    t.queue((ws) => writeFileSync(join(ws, "tests/cases.json"), JSON.stringify([{ name: "never", operation: "get_summary", input: {}, expect: { runCount: 99 } }])));
    const failed = await t.platform.settle((await t.platform.modify(USER, { capabilityId: "running-log", request: "Break it" })).buildId);
    assert.equal(failed.status, "failed", failed.log.join("\n"));
    server = await serve(t.platform, t.home);
    port = (server.address() as AddressInfo).port;
    const r = await http(`/auth?ticket=${t.platform.createWebTicket(USER)}`);
    cookie = String(r.headers["set-cookie"]).split(";")[0];
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("a burst of polls reads no icon and parses no build log after the first", async () => {
    const first = await poll();
    assert.equal(first.status, 200);
    const rl = JSON.parse(first.body).find((c: { id: string }) => c.id === "running-log");
    assert.equal(rl.iconKind, "image");
    assert.equal(rl.lastBuild.status, "failed");
    // A new tool is being built meanwhile, its glyph drawn: the list has the glyph from the build's workspace, and
    // doesn't read the build for it (its row comes with its log, which grows as it builds). The list of what is
    // building (`activeBuilds`) reads a running build's status, kind and request, never its whole row (hewn #404).
    const drawn = Promise.withResolvers<void>();
    const goOn = Promise.withResolvers<void>();
    t.queue(async (ws) => {
      cpSync(SEED, ws, { recursive: true });
      editJson(join(ws, "capability.json"), (m) => Object.assign(m, { id: "in-flight", name: "In Flight" }));
      mkdirSync(join(ws, "ui"), { recursive: true });
      writeFileSync(join(ws, "ui/icon.svg"), '<svg viewBox="0 0 5 5"><rect x="0" y="0" width="5" height="1"/></svg>');
      drawn.resolve();
      await goOn.promise;
    });
    const inFlight = await t.platform.create(USER, { name: "In Flight", purpose: "p", requirements: "r" });
    await drawn.promise;
    const blobs: string[] = [];
    const logs: string[] = [];
    const { blobs: store, registry } = t.platform;
    const get = store.get.bind(store);
    const getBuild = registry.getBuild.bind(registry);
    store.get = (key) => (blobs.push(key), get(key));
    registry.getBuild = (id) => (logs.push(id), getBuild(id));
    try {
      for (let i = 0; i < 20; i++) {
        const r = await poll();
        assert.equal(r.status, 200);
        const building = JSON.parse(r.body).find((c: { id: string }) => c.id === "in-flight");
        assert.deepEqual([building.building.buildId, building.iconKind, building.iconUrl], [inFlight.buildId, "glyph", `/api/builds/${inFlight.buildId}/icon`]);
        // Its tile as before: its name and its step.
        assert.equal(building.name, "In Flight");
        assert.ok("step" in building.building && "progress" in building.building, JSON.stringify(building.building));
      }
    } finally {
      store.get = get;
      registry.getBuild = getBuild;
      goOn.resolve();
    }
    assert.deepEqual(blobs.filter((k) => k.startsWith("icons/")), [], "no icon read");
    assert.deepEqual(logs, [], "no build read with its log, the running one's included");
    const built = await t.platform.settle(inFlight.buildId);
    assert.equal(built.status, "promoted", built.log.join("\n"));
    // The page's own icon request still has it.
    assert.equal((await http("/api/capabilities/running-log/icon")).headers["content-type"], "image/png");
  });

  test("an unchanged list is a 304 with no body; a change is a new list", async () => {
    const a = await poll();
    const etag = String(a.headers.etag);
    assert.match(etag, /^"[0-9a-f]{32}"$/);
    assert.equal(a.headers["cache-control"], "private, no-cache");
    const same = await poll({ "if-none-match": etag });
    assert.equal(same.status, 304);
    assert.equal(same.body, "");
    // As a proxy that compresses the answer hands it on: a weak tag matches too.
    assert.equal((await poll({ "if-none-match": `W/${etag}` })).status, 304);
    assert.equal((await http("/api/capabilities/running-log/icon", { method: "PUT", body: { hue: 120 } })).status, 200);
    const changed = await poll({ "if-none-match": etag });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.etag, etag);
    assert.equal(JSON.parse(changed.body).find((c: { id: string }) => c.id === "running-log").hue, 120);
  });

  test("the icon's kind is what icon() serves: an owner's image or glyph, the builder's glyph, or none", async () => {
    const kinds = async () => [await t.platform.iconKind("running-log"), ((await t.platform.icon("running-log")) ?? null) && ((await t.platform.icon("running-log"))!.glyph ? "glyph" : "image")];
    assert.deepEqual(await kinds(), ["image", "image"]);
    const glyph = '<svg viewBox="0 0 5 5"><rect x="0" y="0" width="5" height="1"/></svg>';
    assert.equal((await http("/api/capabilities/running-log/icon", { method: "PUT", body: { glyph } })).status, 200);
    assert.deepEqual(await kinds(), ["glyph", "glyph"], "the owner's glyph");
    await t.platform.setIcon(USER, "running-log", null);
    assert.deepEqual(await kinds(), [null, null], "the seed ships no ui/icon.svg");
    t.queue((ws) => {
      mkdirSync(join(ws, "ui"), { recursive: true });
      writeFileSync(join(ws, "ui/icon.svg"), glyph);
    });
    const b = await t.platform.settle((await t.platform.modify(USER, { capabilityId: "running-log", request: "An icon" })).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(await kinds(), ["glyph", "glyph"], "the builder's glyph");
  });

  test("a new tool or connection that waits for approval keeps the glyph its build drew; one that drew none has none (hewn #387)", async () => {
    const glyph = '<svg viewBox="0 0 5 5"><rect x="0" y="0" width="5" height="1"/><rect x="2" y="1" width="1" height="4"/></svg>';
    // An agent's new tool: `from` under its own id, with or without an icon of its own.
    const made = async (name: string, id: string, from: string, icon: boolean) => {
      const draws: Script = (ws) => {
        cpSync(from, ws, { recursive: true });
        editJson(join(ws, "capability.json"), (m) => Object.assign(m, { id, name }, icon ? { hue: 200 } : {}));
        if (!icon) return;
        mkdirSync(join(ws, "ui"), { recursive: true });
        writeFileSync(join(ws, "ui/icon.svg"), glyph);
      };
      t.queue(draws);
      const b = await t.platform.settle((await t.platform.create(t.claude, { name, purpose: "p", requirements: "r" })).buildId);
      assert.equal(b.status, "review", b.log.join("\n"));
      return b;
    };
    const tool = await made("Held Tool", "held-tool", SEED, true);
    const connection = await made("Held Connection", "held-connection", join(FIXTURES, "login-connection"), true);
    const plain = await made("Held Plain", "held-plain", SEED, false);
    const entry = async (id: string) => JSON.parse((await poll()).body).find((c: { id: string }) => c.id === id);
    const icon = ({ held, kind, hasIcon, iconKind, iconUrl, hue, saturation }: Record<string, unknown>) => ({ held, kind, hasIcon, iconKind, iconUrl, hue, saturation });
    assert.deepEqual(icon(await entry("held-tool")), { held: tool.buildId, kind: undefined, hasIcon: true, iconKind: "glyph", iconUrl: `/api/builds/${tool.buildId}/icon`, hue: 200, saturation: null });
    assert.deepEqual(icon(await entry("held-connection")), { held: connection.buildId, kind: "connection", hasIcon: true, iconKind: "glyph", iconUrl: `/api/builds/${connection.buildId}/icon`, hue: 200, saturation: null });
    assert.deepEqual(icon(await entry("held-plain")), { held: plain.buildId, kind: undefined, hasIcon: false, iconKind: null, iconUrl: null, hue: null, saturation: null }, "no glyph drawn: the monogram, as before");
    // What the tile asks for is the glyph, drawn again from its cells.
    const served = await http(`/api/builds/${tool.buildId}/icon`);
    assert.deepEqual([served.status, served.headers["content-type"], served.body], [200, "image/svg+xml", glyphSvg(cellsFromSvg(glyph)!)]);
    assert.equal((await http(`/api/builds/${plain.buildId}/icon`)).status, 404);
    // The list is asked for again and again: a held build's glyph is read from storage once, and no held build is read
    // whole (its row comes with its log and its review: hewn #404).
    const reads: string[] = [];
    const whole: string[] = [];
    const get = t.platform.blobs.get.bind(t.platform.blobs);
    const { registry } = t.platform;
    const [getBuild, inReview] = [registry.getBuild.bind(registry), registry.buildsInReview.bind(registry)];
    t.platform.blobs.get = (key: string) => (reads.push(key), get(key));
    registry.getBuild = (id) => (whole.push(id), getBuild(id));
    registry.buildsInReview = () => (whole.push("in review"), inReview());
    try {
      for (let i = 0; i < 3; i++) await poll();
    } finally {
      t.platform.blobs.get = get;
      registry.getBuild = getBuild;
      registry.buildsInReview = inReview;
    }
    assert.deepEqual(reads.filter((k) => k.startsWith("versions/")), [], "no candidate read again for the list");
    assert.deepEqual(whole, [], "no build read whole for the list, a held one's included");
    // Storage that doesn't answer for a candidate: no glyph this time, and nothing is remembered, so the next ask has it.
    const late = await made("Held Late", "held-late", SEED, true);
    const key = `versions/${t.platform.registry.getBuild(late.buildId)!.review!.contentHash}.json`;
    t.platform.blobs.get = (k: string) => (k === key ? Promise.reject(new Error("storage is away")) : get(k));
    try {
      assert.deepEqual(icon(await entry("held-late")), { held: late.buildId, kind: undefined, hasIcon: false, iconKind: null, iconUrl: null, hue: null, saturation: null });
      assert.equal((await http(`/api/builds/${late.buildId}/icon`)).status, 404);
    } finally {
      t.platform.blobs.get = get;
    }
    assert.deepEqual(icon(await entry("held-late")), { held: late.buildId, kind: undefined, hasIcon: true, iconKind: "glyph", iconUrl: `/api/builds/${late.buildId}/icon`, hue: 200, saturation: null });
    // Allowed, it is a tool with the glyph as its own icon.
    await t.platform.approveBuild(USER, tool.buildId);
    const live = await entry("held-tool");
    assert.deepEqual([live.version, live.held, live.iconKind], [1, null, "glyph"]);
    for (const b of [connection, plain, late]) await t.platform.rejectBuild(USER, b.buildId);
  });
});
