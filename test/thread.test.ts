// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's thread (#482): kept in Hewn, the same from any tab and after a restart; builds start from it; it goes when the
// tool is deleted for good, and a shared file of the tool holds none of it.
import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readZip } from "@hewntools/core/bundle.ts";
import { text } from "@hewntools/core/files.ts";
import { Registry } from "@hewntools/core/registry.ts";
import type { IntakeReply, IntakeRequest } from "@hewntools/host-workerd/surface/intake-types.ts";
import { intakeTurnText } from "@hewntools/host-workerd/surface/web.ts";
import { MemorySecretStore } from "@hewntools/test-host/secrets.ts";
import { nodePlatform } from "@hewntools/test-host/index.ts";
import { installSeed, serve, setup } from "./helpers.ts";

const draft = (request: string): IntakeReply => ({ kind: "draft", message: "Here's the change.", draft: { request } }) as IntakeReply;

describe("a tool's thread", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let port: number;
  let cookie = "";
  /** What the intake does next: answer, fail, or wait to be let go. */
  let answer: (req: IntakeRequest) => Promise<IntakeReply> = async () => draft("add notes");
  const asked: IntakeRequest[] = [];
  const http = (path: string, o: { method?: string; body?: unknown } = {}) =>
    new Promise<{ status: number; body: any }>((res, rej) => {
      const r = request(
        { host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: { host: `hewn.localhost:${port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}) } },
        (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => res({ status: m.statusCode!, body: body && /json/.test(String(m.headers["content-type"])) ? JSON.parse(body) : body }));
        },
      );
      r.on("error", rej);
      r.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
    });
  const api = (path: string, o: { method?: string; body?: unknown } = {}) => http(`/api${path}`, o);
  const say = (content: string) => api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", thread: true, turn: { content }, messages: [] } });
  const thread = async () => (await api("/capabilities/running-log/thread")).body;
  const kinds = (th: any) => th.entries.map((e: any) => (e.kind === "build" ? "build" : e.kind === "note" ? `note:${e.text}` : `${e.kind}:${e.turn.content.split("\n")[0]}`));

  beforeEach(async () => {
    t = setup();
    asked.length = 0;
    answer = async () => draft("add notes");
    await installSeed(t.platform);
    server = await serve(t.platform, t.home, { intake: async (req) => (asked.push(req), answer(req)) });
    port = (server.address() as AddressInfo).port;
    const r = await new Promise<string>((res, rej) => {
      const q = request({ host: "127.0.0.1", port, path: `/auth?ticket=${t.platform.createWebTicket(USER)}`, headers: { host: `hewn.localhost:${port}` } }, (m) => (m.resume(), res(String([m.headers["set-cookie"]].flat()[0]).split(";")[0])));
      q.on("error", rej);
      q.end();
    });
    cookie = r;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("the owner's turns and the replies are kept in Hewn: the same from a second tab; the intake reads the thread, not the client", async () => {
    assert.deepEqual((await thread()).entries, [], "a tool installed from a file starts with an empty thread");
    const r = await say("Add a notes field");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.kind, "draft");
    answer = async () => ({ kind: "questions", message: "", questions: ["Free text?"] }) as IntakeReply;
    await say("and a mood");
    // Another tab (another request, nothing of the first's) reads the same thread.
    const th = await thread();
    assert.deepEqual(kinds(th), ["user:Add a notes field", "intake:Here's the change.", "user:and a mood", "intake:Free text?"]);
    assert.equal(th.entries[1].turn.reply.kind, "draft", "a reply keeps its card");
    assert.equal(th.pending, null);
    // The second turn's intake read the whole conversation from the thread, the client sent none of it.
    assert.deepEqual(
      asked[1].messages.map((m) => m.content.split("\n")[0]),
      ["Add a notes field", "Here's the change.", "and a mood"],
    );
    assert.equal(asked[1].messages[1].content, intakeTurnText(draft("add notes")));
  });

  test("a reply that fails or stops takes the owner's turn back out; one reply at a time per tool", async () => {
    answer = async () => {
      throw new Error("the intake fell over");
    };
    const r = await say("Add a notes field");
    assert.equal(r.status, 500, JSON.stringify(r.body));
    assert.deepEqual((await thread()).entries, [], "the turn went, for the owner to send again");

    let release: (r: IntakeReply) => void = () => {};
    answer = () => new Promise((res) => (release = res));
    const first = say("Add a notes field");
    while (!(await thread()).pending) await new Promise((r) => setTimeout(r, 5));
    try {
      const th = await thread();
      assert.equal(th.entries.length, 1, "the owner's turn shows in another tab while its reply is on its way");
      assert.equal(th.pending.seq, th.entries[0].seq);
      const second = await say("and another");
      assert.equal(second.status, 409);
      assert.match(second.body.message, /A reply in this thread is on its way/, JSON.stringify(second.body));
    } finally {
      release(draft("add notes"));
    }
    assert.equal((await first).status, 200);
    assert.deepEqual(kinds(await thread()), ["user:Add a notes field", "intake:Here's the change."]);
  });

  test("a build from the thread carries the conversation going on there, joins it, and ends it", async () => {
    await say("Add a notes field");
    t.queue(() => {});
    const b = await api("/capabilities/running-log/modify", { method: "POST", body: { request: "add notes", thread: true, conversation: [{ role: "user", content: "the client's own copy" }] } });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    await t.platform.settle(b.body.buildId);
    assert.deepEqual(
      t.platform.buildContext(USER, b.body.buildId).conversation?.map((x) => x.content.split("\n")[0]),
      ["Add a notes field", "Here's the change."],
      "the thread's conversation, not the client's copy",
    );
    const th = await thread();
    assert.deepEqual(kinds(th), ["user:Add a notes field", "intake:Here's the change.", "build"]);
    assert.equal(th.builds[b.body.buildId].resultVersion, 2);
    assert.equal(th.live, 2);
    // The next message starts a new conversation; what led to the last version goes along as the earlier one.
    await say("Now a chart");
    assert.deepEqual(asked.at(-1)!.messages.map((m) => m.content), ["Now a chart"]);
    assert.equal(asked.at(-1)!.earlier?.buildId, b.body.buildId);
    assert.equal(asked.at(-1)!.earlier?.version, 2);
    // Schedules set from the thread end its conversation too.
    assert.equal((await api("/capabilities/running-log/thread", { method: "POST", body: { note: "Schedule set." } })).status, 200);
    await say("Something else");
    assert.deepEqual(asked.at(-1)!.messages.map((m) => m.content), ["Something else"]);
  });

  test("a new tool's thread starts with the conversation that made it", async () => {
    t.queue((ws) => void ws);
    const turns = [
      { role: "user", content: "track my plants" },
      { role: "intake", content: "DRAFT\nPlant Log" },
    ];
    const b = await api("/capabilities", { method: "POST", body: { name: "Plant Log", purpose: "plants", requirements: "r", conversation: turns } });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    await t.platform.settle(b.body.buildId);
    const th = (await api("/capabilities/plant-log/thread")).body;
    assert.deepEqual(kinds(th), ["user:track my plants", "intake:DRAFT", "build"]);
  });

  test("it survives a restart of Hewn; it goes when the tool is deleted for good; a shared file holds none of it", async () => {
    await say("Add a notes field with a marker-7f3a");
    // A restart: a new platform on the same store.
    const again = nodePlatform(t.home, { secrets: new MemorySecretStore(), builders: {}, builder: () => undefined });
    assert.deepEqual(kinds(again.thread(USER, "running-log")), ["user:Add a notes field with a marker-7f3a", "intake:Here's the change."]);
    assert.throws(() => again.thread(t.claude, "running-log"), /owner actions/, "the thread is the owner's");
    again.close();

    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    for (const [name, data] of Object.entries(readZip(bundle))) assert.doesNotMatch(text(data), /marker-7f3a/, `${name} holds a turn of the thread`);

    t.platform.archive(USER, "running-log");
    assert.equal(t.platform.thread(USER, "running-log").entries.length, 2, "a deleted tool keeps its thread until it's gone for good (Restore brings it back)");
    await t.platform.purge(USER, "running-log", "running-log");
    assert.deepEqual(t.platform.registry.threadEntries("running-log"), []);
  });

  test("a Hewn updated from a version before threads starts each tool's thread with what its builds kept", async () => {
    t.queue(() => {});
    const m = await t.build(() => t.platform.modify(USER, { capabilityId: "running-log", request: "add notes", conversation: [{ role: "user", content: "notes please" }, { role: "intake", content: "DRAFT\nadd notes" }] }), () => {});
    t.platform.registry.db.exec("DROP TABLE thread_entries");
    const r = new Registry(t.platform.registry.db);
    const entries = r.threadEntries("running-log");
    assert.deepEqual(
      entries.map((e) => (e.kind === "build" ? e.buildId : e.kind)),
      ["user", "intake", m.buildId],
    );
  });
});
