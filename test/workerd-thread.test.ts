// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's thread (#482) on the real workerd host: kept in the Durable Object's SQL, read the same by a second request.
import assert from "node:assert/strict";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Intake } from "@hewntools/cli/intake.ts";
import { FIXTURES } from "./helpers.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

describe("a tool's thread on workerd", () => {
  let h: TestHost;
  let cookie = "";
  const intake: Intake = async (req) => ({ kind: "draft", message: `Turn ${req.messages.length}.`, draft: { request: "add notes" } }) as any;
  const call = (path: string, body?: unknown) =>
    new Promise<{ status: number; body: any }>((ok, fail) => {
      const r = request(
        { host: "127.0.0.1", port: h.port, method: body === undefined ? "GET" : "POST", path, headers: { host: `hewn.localhost:${h.port}`, "x-hewn-ui": "1", ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) } },
        (m) => {
          let text = "";
          m.on("data", (d) => (text += d));
          m.on("end", () => ok({ status: m.statusCode!, body: /json/.test(String(m.headers["content-type"])) ? JSON.parse(text) : text }));
          if (!cookie && m.headers["set-cookie"]) cookie = String([m.headers["set-cookie"]].flat()[0]).split(";")[0];
        },
      );
      r.on("error", fail);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  before(async () => {
    h = await startTestHost({ intake });
    const r = await h.sv.admin("install", { name: "UI Counter", purpose: "counts", dir: join(FIXTURES, "ui-counter"), wait: true });
    assert.equal(r.status, "promoted", JSON.stringify(r));
    const { ticket } = await h.sv.admin("web-ticket", {});
    await call(`/auth?ticket=${ticket}`);
  });
  after(() => h?.stop());

  test("turns and replies are kept; the intake reads the thread's conversation", async () => {
    const say = (content: string) => call("/api/intake", { mode: "modify", capabilityId: "ui-counter", thread: true, turn: { content }, messages: [] });
    assert.equal((await say("Add notes")).status, 200);
    const second = await say("And a mood");
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.message, "Turn 3.", "the intake read the first turn, its reply and the new one");
    const t = (await call("/api/capabilities/ui-counter/thread")).body;
    assert.deepEqual(
      t.entries.map((e: any) => `${e.kind}:${e.turn.content.split("\n")[0]}`),
      ["user:Add notes", "intake:Turn 1.", "user:And a mood", "intake:Turn 3."],
    );
    assert.equal(t.pending, null);
  });
});
