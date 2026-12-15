// SPDX-License-Identifier: AGPL-3.0-or-later
// An agent's standing stream (the GET of its MCP session): its keep-alives aren't activity, so a connected agent
// that asks nothing lets Hewn go idle; and a new GET replaces the stream Hewn holds, so an agent that reconnects
// after a suspend gets a stream (not a 409) and still hears of a changed tool list.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, afterEach, before, describe, mock, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { idleStatus } from "@hewntools/cli/supervisor/idle.ts";
import { isSseComment } from "@hewntools/host-workerd/surface/index.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { installSeed, serve, setup, TOKENS } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("an agent's standing stream", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let url: string;

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    server = await serve(t.platform, t.home);
    url = serverUrl(server);
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });
  afterEach(() => mock.timers.reset());

  const headers = (sid?: string) => ({
    authorization: `Bearer ${TOKENS.codex}`,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    ...(sid ? { "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" } : {}),
  });

  /** A session, initialized, as an agent's client opens one. */
  const open = async () => {
    const init = await fetch(url, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } }),
    });
    assert.equal(init.status, 200);
    const sid = init.headers.get("mcp-session-id")!;
    await init.text();
    const ok = await fetch(url, { method: "POST", headers: headers(sid), body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
    assert.equal(ok.status, 202);
    return sid;
  };

  /** The session's standing stream: its status once known, what it has written so far, and whether it ended. Not
   *  awaited: a server may send the headers only with the first chunk (here, a keep-alive or a notification). */
  const stream = (sid: string) => {
    const s = { status: 0, text: "", ended: false };
    void fetch(url, { headers: { ...headers(sid), accept: "text/event-stream" } }).then(async (res) => {
      s.status = res.status;
      const reader = res.body!.getReader();
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return void (s.ended = true);
        s.text += new TextDecoder().decode(value);
      }
    });
    return s;
  };
  const until = async (check: () => boolean, what: string) => {
    for (let i = 0; i < 200 && !check(); i++) await sleep(10);
    assert.ok(check(), what);
  };
  /** Opens the session's standing stream and waits until Hewn has answered the GET (it counts as a request then). */
  const answered = async (sid: string) => {
    await sleep(2); // a later millisecond than the last request
    const before = t.platform.idleActivity().lastRequestAt ?? 0;
    const s = stream(sid);
    await until(() => (t.platform.idleActivity().lastRequestAt ?? 0) > before, "the GET answered");
    return s;
  };

  test("a keep-alive is no activity: with a session open and nothing asked, the clocks stay; an event still counts", async () => {
    const sid = await open();
    mock.timers.enable({ apis: ["setInterval"] });
    const s = await answered(sid);
    const at = t.platform.idleActivity();
    mock.timers.tick(15_000);
    await until(() => s.status === 200 && s.text.includes(": keepalive"), "a keep-alive written");
    mock.timers.tick(15_000);
    await until(() => (s.text.match(/: keepalive/g) ?? []).length === 2, "two keep-alives written");
    assert.deepEqual(t.platform.idleActivity(), at, "lastStreamAt and lastRequestAt unchanged");
    // So after the quiet time Hewn reports idle, the session still open.
    const later = Date.now() + 11 * 60_000;
    assert.deepEqual(idleStatus(t.platform.idleActivity(), { lastAt: Date.now(), backedUpToday: true }, { now: later }).busy, []);
    mock.timers.reset();
    // A changed tool list is something said to the agent: it counts.
    t.platform.setCapabilityAgent(USER, "running-log", "codex", false);
    await until(() => s.text.includes("notifications/tools/list_changed"), "the change reached the stream");
    assert.ok(t.platform.idleActivity().lastStreamAt! > (at.lastStreamAt ?? 0));
    t.platform.setCapabilityAgent(USER, "running-log", "codex", true);
    await fetch(url, { method: "DELETE", headers: headers(sid) });
  });

  test("a new GET replaces the stream Hewn holds (dead after a suspend): no 409, and the next change reaches the agent", async () => {
    const sid = await open();
    // The first stream: the agent's side went away during a suspend, but Hewn still holds it.
    const first = await answered(sid);
    const second = stream(sid);
    await until(() => first.ended, "the old stream ended");
    assert.equal(first.status, 200);
    t.platform.setCapabilityAgent(USER, "running-log", "codex", false);
    await until(() => second.text.includes("notifications/tools/list_changed"), "the change reached the new stream");
    assert.equal(second.status, 200, "a stream, not 409");
    assert.doesNotMatch(first.text, /list_changed/);
    t.platform.setCapabilityAgent(USER, "running-log", "codex", true);
    await fetch(url, { method: "DELETE", headers: headers(sid) });
  });

  test("a GET the transport refuses leaves the session's stream as it was", async () => {
    const sid = await open();
    const s = await answered(sid);
    const wrong = await fetch(url, { headers: { ...headers(sid), accept: "application/json" } });
    assert.equal(wrong.status, 406);
    await wrong.text();
    for (const version of ["1999-01-01", ""]) {
      const old = await fetch(url, { headers: { ...headers(sid), accept: "text/event-stream", "mcp-protocol-version": version } });
      assert.equal(old.status, 400, `version "${version}"`);
      await old.text();
    }
    t.platform.setCapabilityAgent(USER, "running-log", "codex", false);
    await until(() => s.text.includes("notifications/tools/list_changed"), "the change still reached the stream");
    assert.equal(s.ended, false);
    t.platform.setCapabilityAgent(USER, "running-log", "codex", true);
    await fetch(url, { method: "DELETE", headers: headers(sid) });
  });

  test("isSseComment: comment lines only, nothing else", () => {
    const b = (s: string) => new TextEncoder().encode(s);
    assert.equal(isSseComment(b(": keepalive\n\n")), true);
    assert.equal(isSseComment(b(":\n:x\n\n")), true);
    assert.equal(isSseComment(b("event: message\ndata: {}\n\n")), false);
    assert.equal(isSseComment(b(": keepalive\n\ndata: {}\n\n")), false);
    assert.equal(isSseComment(b("")), false);
  });
});
