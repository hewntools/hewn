// SPDX-License-Identifier: AGPL-3.0-or-later
// A deleted tool (kept with its data) keeps its id, not its name: a new tool of its name takes the next free id. A new
// tool on its id (a directory's capability.json, an agent's files) is a conflict, from the core, said two ways. An agent
// is told to use another id or ask the owner; `hewn install` names the commands.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { answerProof, installSeed, SEED, serve, setup } from "./helpers.ts";

test("the core: a deleted tool's name is free, its id isn't: a new one of its name takes the next id, one on its id is refused", async () => {
  const t = setup();
  try {
    await installSeed(t.platform);
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    t.platform.archive(USER, "running-log");
    // By its name, from a shared file (the install sheet's path, Official Tools' too): the next free id.
    const staged = await t.platform.stageBundle(USER, bundle);
    assert.equal(staged.suggestedName, "Running Log");
    const file = await t.platform.settle((await t.platform.installBundle(USER, staged.token, { name: "Running Log" })).buildId);
    assert.deepEqual([file.status, file.capabilityId], ["promoted", "running-log-2"], file.log.join("\n"));
    // A live one has the name now: the sheet offers the next, and the name as it is is refused, for a new tool an agent
    // asks for by it too.
    assert.equal((await t.platform.stageBundle(USER, bundle)).suggestedName, "Running Log 2");
    await assert.rejects(t.platform.installBundle(USER, (await t.platform.stageBundle(USER, bundle)).token, { name: "Running Log" }), /already have an app called Running Log/);
    await assert.rejects(t.platform.create(t.claude, { name: "Running Log", purpose: "x", requirements: "x" }), /already have an app called Running Log/);
    // A create of a deleted tool's name that never went live keeps the id it took for the next one of that name.
    const other = await t.platform.settle((await t.platform.installBundle(USER, (await t.platform.stageBundle(USER, bundle)).token, { name: "Second Log" })).buildId);
    assert.equal(other.capabilityId, "second-log");
    t.platform.archive(USER, "second-log");
    t.queue(...[1, 2].map(() => (ws: string) => writeFileSync(join(ws, "capability.json"), "{ not json")));
    const failed = await t.platform.settle((await t.platform.create(t.claude, { name: "Second Log", purpose: "x", requirements: "x" })).buildId);
    assert.deepEqual([failed.status, failed.capabilityId], ["failed", "second-log-2"]);
    const retried = await t.platform.settle((await t.platform.create(t.claude, { name: "Second Log", purpose: "x", requirements: "x" })).buildId);
    assert.equal(retried.capabilityId, "second-log-2");
    // On its id (a directory's capability.json, or an agent's files: submit.test.ts): refused, naming it.
    const refused = (e: unknown) =>
      e instanceof PlatformError &&
      e.code === "conflict" &&
      /'running-log' was deleted by the owner and is kept with its data; use another id, or ask the owner to restore it/.test(e.message) &&
      (e.details as any)?.archived?.id === "running-log" &&
      (e.details as any)?.archived?.name === "Running Log";
    await assert.rejects(t.platform.install(USER, { name: "Running Log", purpose: "x", builder: `copy:${SEED}` }), refused);
    // Brought back, it's on its id as it was, beside the one installed since under its name (the tools that call it stay
    // with the one they were allowed for: seeds.test.ts, Notion Backlog's allow), under a free name so the two can be
    // told apart.
    t.platform.restore(USER, "running-log");
    assert.deepEqual(["running-log", "running-log-2"].map((id) => t.platform.registry.getCapability(id)?.activeVersion), [1, 1]);
    const shown = (id: string) => t.platform.registry.getCapability(id)?.displayName ?? t.platform.registry.getCapability(id)?.name;
    assert.deepEqual(["running-log", "running-log-2"].map(shown), ["Running Log 2", "Running Log"]);
    // A name no live tool is shown by is free, whatever ids its tools have: an agent's new "Running Log", once the one
    // of that name is renamed, takes the next free id.
    t.platform.rename(USER, "running-log-2", "Runs");
    const fresh = await t.platform.settle((await t.platform.create(t.claude, { name: "Running Log", purpose: "x", requirements: "x" })).buildId);
    assert.equal(fresh.capabilityId, "running-log-3");
  } finally {
    t.cleanup();
  }
});

test("hewn install on a deleted tool's id names the commands: restore or purge, or another id in its capability.json", async () => {
  const CLI = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
  const home = mkdtempSync(join(tmpdir(), "hewn-cli-archived-"));
  const server = createServer((req, res) => {
    if (answerProof(req, res)) return;
    if (req.url === "/health") return void res.end("ok");
    req.resume();
    req.on("end", () => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "conflict", message: "'running-log' was deleted by the owner", details: { archived: { id: "running-log", name: "Running Log" } } }));
    });
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid: 1 }));
    const err = await new Promise<string>((resolve) =>
      execFile(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "install", SEED], { env: { ...process.env, HEWN_HOME: home } }, (_e, out, stderr) => resolve(stderr + out)),
    );
    assert.match(err, /Running Log \(running-log\) was deleted and is kept with its data: hewn restore running-log brings it back, hewn purge running-log deletes it for good, or install this one under another name \(another id in its capability\.json\)/);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a tool deleted for good leaves Home: installed again under its id, it starts with nothing on Home", async () => {
  const t = setup();
  try {
    await installSeed(t.platform);
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    // On Home: its icon, a widget of it, and a place in a folder (as stored; the fixture has no widgets to place).
    const stored = () => t.platform.registry.getKv<any[]>("home:layout") ?? [];
    t.platform.registry.setKv("home:layout", [
      { type: "icon", id: "running-log" },
      { type: "widget", key: "w1", id: "running-log", widget: "week", size: "small" },
      { type: "folder", key: "f1", name: "Sport", ids: ["running-log", "other"] },
      { type: "icon", id: "other" },
    ]);
    // Deleted, it keeps its place for a restore; deleted for good, it's gone from Home, and nothing else is.
    t.platform.archive(USER, "running-log");
    assert.equal(stored().length, 4);
    await t.platform.purge(USER, "running-log", "running-log");
    assert.deepEqual(stored(), [{ type: "folder", key: "f1", name: "Sport", ids: ["other"] }, { type: "icon", id: "other" }]);
    // Each line keeps the name it had, for Recent and Activity to name it by once it's gone (#822).
    const kept = t.platform.registry.lifecycleEvents().filter((e) => e.capabilityId === "running-log" && (e.action === "delete" || e.action === "purge"));
    assert.deepEqual(kept.map((e) => [e.action, e.data?.name]).sort(), [["delete", "Running Log"], ["purge", "Running Log"]]);
    const again = await t.platform.settle((await t.platform.installBundle(USER, (await t.platform.stageBundle(USER, bundle)).token, { name: "Running Log" })).buildId);
    assert.equal(again.capabilityId, "running-log");
    assert.deepEqual(t.platform.homeLayout(USER).filter((e) => e.type === "widget"), []);
  } finally {
    t.cleanup();
  }
});

test("Activity names a deleted app as it was, on every row about it, and a delete line keeps its own name once the id is used again (#822)", async () => {
  const t = setup();
  let server: Server | undefined;
  try {
    await installSeed(t.platform);
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    t.platform.rename(USER, "running-log", "My runs");
    t.platform.registry.insertBuild({ id: "b-old", capabilityId: "running-log", kind: "modify", request: { request: "x" }, requestedBy: "user", baseVersion: 1, builder: "script" });
    t.platform.registry.updateBuild("b-old", { status: "failed", log: ["FAILED: x"] });
    server = await serve(t.platform, t.home);
    const port = (server.address() as AddressInfo).port;
    const get = (path: string, cookie = "") =>
      new Promise<{ headers: Record<string, any>; body: string }>((res, rej) => {
        const r = request({ host: "127.0.0.1", port, path, headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", cookie } }, (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => res({ headers: m.headers, body }));
        });
        r.on("error", rej);
        r.end();
      });
    const cookie = String((await get(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["set-cookie"]).split(";")[0];
    const items = async (q = "") => JSON.parse((await get(`/api/activity?limit=100${q}`, cookie)).body).items as { kind: string; outcome: string; capabilityId: string; name?: string }[];
    const was = t.platform.registry.getCapability("running-log")!;
    const name = was.displayName ?? was.name;
    t.platform.archive(USER, "running-log");
    // Deleted: its other rows are named from its delete line, in the Builds view too, where no delete line is listed.
    assert.equal((await items("&kinds=build")).find((i) => i.kind === "build" && i.capabilityId === "running-log")?.name, name);
    await t.platform.purge(USER, "running-log", "running-log");
    // Installed again under its id: the new one is named by its own name (no name on its rows), the purge line by the old one.
    await t.platform.settle((await t.platform.installBundle(USER, (await t.platform.stageBundle(USER, bundle)).token, { name: "Running Log" })).buildId);
    const now = await items();
    assert.equal(now.find((i) => i.kind === "lifecycle" && i.outcome === "purge")?.name, name);
    assert.ok(now.some((i) => i.kind === "build" && i.capabilityId === "running-log"));
    assert.ok(now.filter((i) => i.kind === "build" && i.capabilityId === "running-log").every((i) => i.name === undefined), "the live one is named by its own name");
  } finally {
    if (server) await new Promise((r) => server!.close(r));
    t.cleanup();
  }
});
