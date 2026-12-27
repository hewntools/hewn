// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's own widget in an agent's chat (hewn #267): what widgets_show gives the model, what it gives the widget
// page, and the page's own policy. The page at work in a stand-in chat client is in the e2e.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { Script } from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { USER } from "@hewntools/core/auth.ts";
import { writeConfig } from "@hewntools/cli/config.ts";
import { WIDGET_META } from "@hewntools/spec/agents.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { FIXTURES, installFrom, serve, setup, TOKENS } from "./helpers.ts";

describe("a tool's own widget in an agent's chat", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let client: Client;
  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    await installFrom(t.platform, join(FIXTURES, "widget-taps"));
    for (const name of ["Water the fern", `<img src=x onerror="pwn()">`]) await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "add", input: { name } });
    client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${TOKENS.codex}` } } }));
  });
  afterEach(async () => {
    await client.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
  });
  const show = (args: Record<string, unknown> = {}) => client.callTool({ name: "widgets_show", arguments: { capabilityId: "widget-taps", widget: "list", ...args } }) as Promise<any>;
  /** What a client gives its model: the result's content and its structured content. */
  const forModel = (r: any) => JSON.stringify({ content: r.content, structuredContent: r.structuredContent });
  const MARKUP = /<(div|ul|li|span|p)\b|class=|data-tap|box-sizing/;

  test("the model's side holds the widget's plain words and no markup; an app without MCP Apps shows that text", async () => {
    const r = await show({ size: "large" });
    assert.equal(r.isError, undefined);
    assert.deepEqual(r.content, [{ type: "text", text: "List\n2 of 2 left" }]);
    assert.deepEqual(r.structuredContent.view, { template: "text", text: "2 of 2 left" });
    assert.deepEqual([r.structuredContent.own, r.structuredContent.size, r.structuredContent.capabilityId, r.structuredContent.widget], [true, "large", "widget-taps", "list"]);
    assert.doesNotMatch(forModel(r), MARKUP);
  });

  test("the drawing travels in the result's _meta, for the widget page alone: the filled layout, its CSS and its taps", async () => {
    const r = await show({ size: "large" });
    assert.deepEqual(Object.keys(r._meta), [WIDGET_META]);
    const drawn = r._meta[WIDGET_META];
    assert.deepEqual(Object.keys(drawn), ["html", "css", "taps"]);
    assert.match(drawn.html, /^<div class="tl">\s*<ul><li ><span class="tick" data-tap="0\.[0-9a-f]{8}"/);
    assert.match(drawn.css, /\.tl \.tick \{/);
    // What the tool's data wrote is text there too.
    assert.match(drawn.html, /&lt;img src=x onerror=&quot;pwn\(\)&quot;&gt;/);
    assert.doesNotMatch(drawn.html, /<img|onerror="/);
    assert.deepEqual(
      drawn.taps.map(({ id, ...what }: { id: string }) => what),
      [{ run: "toggle@1", input: { id: 1 } }, { open: "ui#item-1" }, { run: "toggle@1", input: { id: 2 } }, { open: "ui#item-2" }, { open: "ui" }, { show: "about" }, { run: "clear_done@1", input: {} }],
    );
    assert.deepEqual([...drawn.html.matchAll(/data-tap="([^"]*)"/g)].map((m: string[]) => m[1]), drawn.taps.map((x: { id: string }) => x.id));
  });

  test("a drawing with a date carries the owner's time zone, for the page to write an instant in (ABI 2.9)", async () => {
    await installFrom(t.platform, join(FIXTURES, "../../seeds/habits"));
    await t.platform.invoke(USER, { capabilityId: "habits", operation: "add_habit", input: { name: "Stretch" } });
    writeConfig(t.home, { timeZone: "Pacific/Kiritimati", locale: "en-GB" });
    const r = (await client.callTool({ name: "widgets_show", arguments: { capabilityId: "habits", widget: "today" } })) as any;
    const drawn = r._meta[WIDGET_META];
    assert.match(drawn.html, /<time datetime="\d{4}-\d{2}-\d{2}"/);
    assert.equal(drawn.timeZone, "Pacific/Kiritimati");
    assert.equal(drawn.locale, "en-GB", "the chat writes its dates in the language set under Dates, as Home does");
    // One without a date has none (the list above: html, css and taps).
    assert.equal((await show({ size: "large" }))._meta[WIDGET_META].timeZone, undefined);
  });

  test("a chat shows a widget at the largest size it offers, unless the agent names one the widget offers", async () => {
    // The list offers small and large.
    assert.equal((await show()).structuredContent.size, "large");
    assert.equal((await show({ size: "medium" })).structuredContent.size, "large");
    assert.equal((await show({ size: "small" })).structuredContent.size, "small");
    const large = await show({ size: "large" });
    assert.equal(large.structuredContent.size, "large");
    assert.notEqual(large._meta[WIDGET_META].html, (await show({ size: "small" }))._meta[WIDGET_META].html, "each size is its own template");
    // Reading List offers every size: large it is, and a strip when the agent asks for one.
    await installFrom(t.platform, join(FIXTURES, "../../seeds/reading-list"));
    t.platform.approveGrants(USER, "reading-list"); // its hosts, for covers (#689)
    const night = (size?: string) => client.callTool({ name: "widgets_show", arguments: { capabilityId: "reading-list", widget: "nightstand", ...(size ? { size } : {}) } }) as Promise<any>;
    assert.equal((await night()).structuredContent.size, "large");
    assert.equal((await night("strip")).structuredContent.size, "strip");
    assert.equal((await night("huge")).structuredContent.size, "large");
  });

  test("a card widget shows at its largest size too, unless the agent names one it offers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hewn-card-sizes-"));
    try {
      cpSync(join(FIXTURES, "widget-counter"), dir, { recursive: true });
      const file = join(dir, "capability.json");
      const m = JSON.parse(readFileSync(file, "utf8"));
      m.widgets[0].sizes = ["small", "large"];
      writeFileSync(file, JSON.stringify(m));
      await installFrom(t.platform, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const card = (size?: string) => client.callTool({ name: "widgets_show", arguments: { capabilityId: "widget-counter", widget: "count", ...(size ? { size } : {}) } }) as Promise<any>;
    assert.equal((await card()).structuredContent.size, "large");
    assert.equal((await card("small")).structuredContent.size, "small");
    assert.equal((await card("medium")).structuredContent.size, "large");
  });

  test("a card widget's result is as it was: its view for the page, and nothing in _meta", async () => {
    await installFrom(t.platform, join(FIXTURES, "own-widget"));
    const r: any = await client.callTool({ name: "widgets_show", arguments: { capabilityId: "own-widget", widget: "count" } });
    assert.equal(r.structuredContent.view.template, "stat");
    assert.deepEqual([r.structuredContent.own, r._meta], [undefined, undefined]);
  });

  test("the widget page sets a policy of its own: its one script runs by its hash, and nothing loads from another address", async () => {
    const [page] = (await client.readResource({ uri: "ui://hewn/widget" })).contents as { text: string }[];
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(page.text)?.[1];
    const scripts = [...page.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    // Its files are inlined into one script, so a name two of them declare would stop it before it draws anything.
    assert.doesNotThrow(() => new Script(scripts[0][1]), "the widget page's script doesn't compile");
    const hash = createHash("sha256").update(scripts[0][1]).digest("base64");
    assert.equal(policy, `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`);
    // The policy stands before anything it governs.
    assert.ok(page.text.indexOf("Content-Security-Policy") < page.text.indexOf("<style"));
    // Hewn's copying is in the page: what the policy can't stop (a link out, a <meta> refresh) never gets into it.
    assert.match(page.text, /function drawOwn\(root, style, view\)/);
    assert.match(page.text, /function tapBoxes\(root\)/);
    // The tool's CSS is held to its drawing there, and its style stands before Hewn's own.
    assert.match(page.text, /function scopeCss\(style, root\)/);
    assert.match(page.text, /scopeCss\(toolStyle, "\.jw-own-drawing"\)/);
    assert.ok(page.text.indexOf('<style id="tool"></style>') < page.text.indexOf("<style>"));
    assert.match(page.text, new RegExp(`result\\._meta\\[${JSON.stringify(WIDGET_META).replace("/", "\\/")}\\]`));
    // A tap goes through the chat client, as the chat's agent.
    assert.match(page.text, /"tools\/call", \{ name: "capabilities_invoke", arguments: \{ capabilityId: o\.s\.capabilityId/);
  });
});
