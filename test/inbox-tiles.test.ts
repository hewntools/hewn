// SPDX-License-Identifier: AGPL-3.0-or-later
// An app no installed or deleted version can draw comes with its tile, as Official Apps' card has it (#1015): a first
// install that failed (in the Inbox, on its build's page, in the builds list and in Activity), and an Official App deleted
// for good (on its own rows, and where another app's row names it). On a hosted Hewn, a model call's row says what the
// host charged, in its unit.
import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import type { HostModels } from "@hewntools/core/models.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const SEEDS_DIR = resolve(import.meta.dirname, "../seeds");
const SEEDS = readShelf(SEEDS_DIR).tools;

let done: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const d of done.reverse()) await d();
  done = [];
});

/** A test host with Official Apps on its shelf, and a signed-in owner's GET. */
async function host(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  const server: Server = await serve(t.platform, t.home, { shelfDir: SEEDS_DIR });
  done.push(() => t.cleanup(), () => new Promise<void>((r) => server.close(() => r())));
  const port = (server.address() as AddressInfo).port;
  const raw = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ headers: Record<string, any>; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port, path, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...headers } }, (m) => {
        let body = "";
        m.on("data", (d) => (body += d));
        m.on("end", () => res({ headers: m.headers, body }));
      });
      r.on("error", rej);
      r.end();
    });
  const cookie = String((await raw(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
  const get = async (path: string) => JSON.parse((await raw(path, { cookie })).body);
  const install = async (id: string, name: string) => {
    const preview = await t.platform.hubStage(USER, SEEDS, id);
    return t.platform.settle((await t.platform.installBundle(USER, preview.token, { name, sample: true })).buildId);
  };
  /** The tile Official Apps draw `id` with. */
  const card = (id: string) => t.platform.hubCards(USER, SEEDS.filter((s) => s.id === id))[0].icon;
  return { t, get, install, card };
}

test("a failed first install comes with its tile and the name it asked for: in the Inbox, on its build, in the builds list and in Activity; discarded, from Official Apps (#1015)", async () => {
  const { t, get, install, card } = await host();
  // Daily Brief needs the Telegram connection, which isn't installed: its first install fails.
  const b = await install("daily-brief", "Daily Brief");
  assert.equal(b.status, "failed", b.log.join("\n"));
  const tile = card("daily-brief");
  assert.ok(tile.glyph?.length, "Daily Brief has a glyph on Official Apps");
  const need = (await get("/api/inbox")).needs.find((n: any) => n.buildId === b.buildId);
  assert.deepEqual([need?.title, need?.icon], ["Daily Brief", tile], "the Inbox's row");
  assert.deepEqual((await get(`/api/builds/${b.buildId}`)).icon, tile, "its build's page");
  assert.deepEqual((await get("/api/builds?brief=1")).find((x: any) => x.buildId === b.buildId)?.icon, tile, "the builds list");
  const row = (await get("/api/activity")).items.find((i: any) => i.kind === "build" && i.buildId === b.buildId);
  assert.deepEqual([row?.name, row?.icon], ["Daily Brief", tile], "Activity's row");
  // Discarded, its work is gone: the tile comes from Official Apps.
  await t.platform.discardBuild(USER, b.buildId);
  assert.deepEqual((await get(`/api/builds/${b.buildId}`)).icon, tile);
  // From a file, its id is only the one it had where it was shared: discarded, no Official App's tile comes with it.
  assert.equal((await install("telegram", "Telegram")).status, "promoted");
  assert.equal((await install("daily-brief", "Daily Brief")).status, "promoted");
  const { bundle } = await t.platform.shareBundle(USER, "daily-brief");
  for (const id of ["daily-brief", "telegram"]) {
    t.platform.archive(USER, id);
    await t.platform.purge(USER, id, id);
  }
  const staged = await t.platform.stageBundle(USER, bundle);
  const file = await t.platform.settle((await t.platform.installBundle(USER, staged.token, { name: "Daily Brief" })).buildId);
  assert.deepEqual([file.status, file.capabilityId, (file.request as any)?.source?.from], ["failed", "daily-brief", "file"], file.log.join("\n"));
  await t.platform.discardBuild(USER, file.buildId);
  assert.equal((await get(`/api/builds/${file.buildId}`)).icon, undefined);
  // An app that is installed is drawn from itself: no tile comes with its builds.
  const habits = await install("habits", "Habits");
  assert.equal(habits.status, "promoted", habits.log.join("\n"));
  assert.equal((await get(`/api/builds/${habits.buildId}`)).icon, undefined);
});

test("an Official App deleted for good: its rows come with its tile, and another app's row names it with its kept name and tile, not its id (#1015)", async () => {
  const { t, get, install, card } = await host();
  for (const [id, name] of [["habits", "Habits"], ["telegram", "Telegram"], ["daily-brief", "Daily Brief"]]) assert.equal((await install(id, name)).status, "promoted", id);
  t.platform.approveGrants(USER, "daily-brief");
  // A model call it made: kept in Hewn's own log after the app's call log goes with it.
  t.platform.registry.reserveModelSpend({ id: "m-habits", capabilityId: "habits", model: "anthropic/claude-haiku-5-5", month: new Date().toISOString().slice(0, 7), usd: 0.01, caller: "user" }, { total: Infinity });
  t.platform.registry.settleModelSpend("m-habits", { costUsd: 0.004, inputTokens: 900, outputTokens: 80 });
  t.platform.archive(USER, "habits");
  await t.platform.purge(USER, "habits", "habits");
  const tile = card("habits");
  const items = (await get("/api/activity")).items as any[];
  const own = items.filter((i) => i.capabilityId === "habits");
  assert.ok(own.some((i) => i.kind === "lifecycle" && i.outcome === "purge"), JSON.stringify(own));
  for (const i of own) assert.deepEqual([i.name, i.icon], ["Habits", tile], `${i.kind} ${i.outcome}`);
  const grants = items.filter((i) => i.kind === "grant" && String(i.grant).startsWith("capability:habits/"));
  assert.deepEqual(grants.map((i) => i.outcome).sort(), ["approve", "revoke"]);
  for (const i of grants) assert.deepEqual(i.apps, { habits: { name: "Habits", icon: tile } }, `the ${i.outcome} row`);
  // The purge line keeps the Official App it came from.
  assert.equal(t.platform.registry.lifecycleEvents(50).find((e) => e.action === "purge")?.data?.from, "habits");
  assert.ok(own.some((i) => i.kind === "model"), "its model call is among them");
  // An app that is only deleted (it can still be restored) is drawn by the web client from the deleted list.
  t.platform.archive(USER, "telegram");
  assert.equal(((await get("/api/activity")).items as any[]).find((i) => i.capabilityId === "telegram")?.icon, undefined);
});

test("an app deleted for good that didn't come from Official Apps gets no tile of theirs, even under the id of one, nor after one was deleted under it (#1015)", async () => {
  const { t, get, install } = await host();
  // Official Apps' Habits, deleted for good first: the later app under its id is the one its rows are about.
  assert.equal((await install("habits", "Habits")).status, "promoted");
  t.platform.archive(USER, "habits");
  await t.platform.purge(USER, "habits", "habits");
  // Installed from a folder under the id "habits": not Official Apps' Habits.
  await installFrom(t.platform, join(SEEDS_DIR, "habits"));
  assert.notEqual(t.platform.registry.getCapability("habits")?.source?.from, "hub");
  t.platform.archive(USER, "habits");
  await t.platform.purge(USER, "habits", "habits");
  const own = ((await get("/api/activity")).items as any[]).filter((i) => i.capabilityId === "habits");
  assert.ok(own.length);
  for (const i of own) assert.deepEqual([i.name, i.icon], ["Habits", undefined], `${i.kind} ${i.outcome}`);
});

test("on a hosted Hewn a model call's row says what the host charged, in its unit, one that failed too; one with no charge kept says it's hosted, unless it cost dollars (#1015)", async () => {
  type Asked = Parameters<HostModels>[0];
  let charge: { amount: number; unit: string } | undefined = { amount: 0.37, unit: "Credits" };
  let fails = false;
  const { t, get } = await host({
    hostModels: async (_req: Asked) => {
      // A reply the host charged for that still failed: the error carries the charge.
      if (fails) throw Object.assign(new Error("the reply wasn't valid JSON"), { charge: { amount: 0.12, unit: "Credits" } });
      return { text: JSON.stringify({ explanation: "Pleased." }), usage: { inputTokens: 900, outputTokens: 80 }, model: "claude-haiku-5-5", ...(charge ? { charge } : {}) };
    },
  });
  await installFrom(t.platform, join(FIXTURES, "word-explainer"));
  t.platform.approveGrants(USER, "word-explainer");
  await t.platform.invoke(USER, { capabilityId: "word-explainer", operation: "explain", input: { word: "gruntled" } });
  charge = undefined;
  await t.platform.invoke(USER, { capabilityId: "word-explainer", operation: "explain", input: { word: "ruth" } });
  const models = ((await get("/api/activity")).items as any[]).filter((i) => i.kind === "model");
  assert.equal(models.length, 2);
  assert.deepEqual(models.map((m) => [m.charge ?? null, m.hosted ?? false]), [
    [null, true],
    [{ amount: 0.37, unit: "Credits" }, false],
  ]);
  fails = true;
  await t.platform.invoke(USER, { capabilityId: "word-explainer", operation: "explain", input: { word: "couth" } }).catch(() => undefined);
  // A call from before the Hewn was hosted, on the owner's own provider key: its dollars stay.
  t.platform.registry.reserveModelSpend({ id: "m-own", capabilityId: "word-explainer", model: "anthropic/claude-haiku-5-5", month: new Date().toISOString().slice(0, 7), usd: 0.01, caller: "user" }, { total: Infinity });
  t.platform.registry.settleModelSpend("m-own", { costUsd: 0.004, inputTokens: 900, outputTokens: 80 });
  const rows = ((await get("/api/activity")).items as any[]).filter((i) => i.kind === "model");
  const failed = rows.find((i) => i.outcome !== "ok" && i.error);
  assert.deepEqual([failed?.charge, failed?.hosted], [{ amount: 0.12, unit: "Credits" }, undefined], JSON.stringify(rows));
  const own = rows.find((i) => i.costUsd === 0.004);
  assert.deepEqual([own?.costUsd, own?.charge, own?.hosted], [0.004, undefined, undefined], JSON.stringify(rows));
});

test("without a host's models, a model call's row keeps its dollars alone", async () => {
  const { t, get } = await host();
  await installFrom(t.platform, join(FIXTURES, "word-explainer"));
  // A call on the owner's own provider key, as the model port logs it (no provider is asked here).
  t.platform.registry.reserveModelSpend({ id: "m-1", capabilityId: "word-explainer", model: "anthropic/claude-haiku-5-5", month: new Date().toISOString().slice(0, 7), usd: 0.01, caller: "user" }, { total: Infinity });
  t.platform.registry.settleModelSpend("m-1", { costUsd: 0.004, inputTokens: 900, outputTokens: 80 });
  const models = ((await get("/api/activity")).items as any[]).filter((i) => i.kind === "model");
  assert.deepEqual(models.map((m) => [m.costUsd, m.charge, m.hosted]), [[0.004, undefined, undefined]]);
});
