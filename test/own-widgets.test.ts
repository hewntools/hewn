// SPDX-License-Identifier: AGPL-3.0-or-later
// A widget the tool draws itself (ABI 2.8): the manifest's rules, the layout file and its filling, the run path, the
// check, the frame it is shown in, and what an agent gets. The frame's guards in a real browser are in the e2e.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { USER } from "@hewntools/core/auth.ts";
import { validateManifest } from "@hewntools/core/manifest.ts";
import { fillLayout, isOwnOutput, LAYOUT_MAX, OWN_MAX, ownViews, parseLayout, viewFor, viewText, widgetsBuildProblems } from "@hewntools/core/widgets.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { FIXTURES, installFrom, serve, setup, TOKENS } from "./helpers.ts";

const op = (name: string, sideEffect = "read") => ({ name, description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: { type: "object" }, sideEffect });
/** A manifest with one widget the tool draws; `layout: null` makes it a card widget. */
const manifest = (extra: Record<string, unknown> = {}, widget: Record<string, unknown> = {}) => ({
  id: "x",
  name: "X",
  purpose: "p",
  abi: "2.8",
  operations: [op("widget_today")],
  widgets: [Object.fromEntries(Object.entries({ name: "today", version: 1, title: "Today", operation: "widget_today@1", sizes: ["small"], layout: "ui/widgets/today.html", ...widget }).filter(([, v]) => v !== null))],
  ...extra,
});
const layoutOf = (...templates: [string, string][]) => templates.map(([size, html]) => `<template data-size="${size}">${html}</template>`).join("\n");
const bytes = (s: string) => new TextEncoder().encode(s);

/** A copy of the fixture, changed. */
function fixtureCopy(edit: (dir: string, m: Record<string, any>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "hewn-own-widget-"));
  cpSync(join(FIXTURES, "own-widget"), dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
  edit(dir, m);
  writeFileSync(join(dir, "capability.json"), JSON.stringify(m));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("a tool's own widget: the manifest", () => {
  test("a layout and the strip size need ABI 2.8; a strip is for a widget with a layout", () => {
    assert.deepEqual(validateManifest(manifest({}, { sizes: ["strip", "small", "medium", "large"] }), "x"), []);
    assert.match(validateManifest(manifest({ abi: "2.7" }), "x").join("\n"), /a widget's "layout" needs ABI 2\.8, but the manifest declares 2\.7: set "abi": "2\.8"/);
    assert.match(validateManifest(manifest({ abi: "2.7" }, { layout: null, sizes: ["strip"] }), "x").join("\n"), /the widget size "strip" needs ABI 2\.8/);
    assert.match(validateManifest(manifest({}, { layout: null, sizes: ["strip", "small"] }), "x").join("\n"), /widget today: the size "strip" is for a widget with a "layout"; a card widget comes in small, medium and large/);
  });

  test("the layout is a file in ui/widgets/, named in lower case", () => {
    for (const layout of ["ui/index.html", "ui/widgets/../index.html", "widgets/today.html", "ui/widgets/Today.html", "ui/widgets/today.htm", "/ui/widgets/today.html", "ui/widgets/a/b.html"]) {
      assert.notDeepEqual(validateManifest(manifest({}, { layout }), "x"), [], layout);
    }
    assert.deepEqual(validateManifest(manifest({}, { layout: "ui/widgets/to-day_2.html" }), "x"), []);
  });

  test("a tool on ABI 2.7 with a card widget is valid as it was", () => {
    assert.deepEqual(validateManifest(manifest({ abi: "2.7" }, { layout: null, sizes: ["small", "medium", "large"] }), "x"), []);
  });
});

describe("a tool's own widget: the layout file", () => {
  test("it holds a template for every size the widget offers, and its CSS", () => {
    const { layout, errors } = parseLayout(`<style>.a { color: red; }</style>\n<style>.b { color: blue; }</style>\n${layoutOf(["small", "<b>{{n}}</b>"], ["large", "<i>{{n}}</i>"])}`, ["small", "large"]);
    assert.deepEqual(errors, []);
    assert.deepEqual(layout, { css: ".a { color: red; }\n.b { color: blue; }", templates: { small: "<b>{{n}}</b>", large: "<i>{{n}}</i>" } });
    assert.match(parseLayout(layoutOf(["small", "x"]), ["small", "medium"], "ui/widgets/a.html").errors.join("\n"), /ui\/widgets\/a\.html has no <template data-size="medium">, a size the widget offers/);
    assert.match(parseLayout(layoutOf(["tiny", "x"]), []).errors.join("\n"), /a <template> needs data-size="strip\|small\|medium\|large"/);
    assert.match(parseLayout(layoutOf(["small", "x"], ["small", "y"]), ["small"]).errors.join("\n"), /two templates for small/);
    assert.match(parseLayout("x".repeat(LAYOUT_MAX + 1), []).errors.join("\n"), /is over 64 KB/);
  });

  test("data can stand only where it stays text: never in the CSS, as a tag or an attribute's name, or in a tap", () => {
    const errors = (html: string, css = "") => parseLayout(`<style>${css}</style>${layoutOf(["small", html])}`, ["small"], "the layout").errors.join("\n");
    assert.equal(errors('<p class="{{cls}}" title="{{t}}">{{text}}</p>'), "");
    assert.equal(errors('<li {{#open}}class="open"{{/open}}>{{name}}</li>'), "", "a section may keep or drop the layout's own attribute");
    assert.match(errors("<p>x</p>", ".a { color: {{color}}; }"), /the CSS takes no data/);
    assert.match(errors("<p {{attr}}>x</p>"), /\{\{attr\}\} stands inside a tag: put it in a quoted attribute value or in the text/);
    assert.match(errors("<{{tag}}>x</{{tag}}>"), /^$|stands inside a tag/, "a tag's name from data is text, or refused");
    assert.match(errors("<p class={{cls}}>x</p>"), /\{\{cls\}\} stands inside a tag/, "an unquoted value could end early");
    assert.match(errors('<button data-run="{{op}}">x</button>'), /data-run is written in the layout, not filled from data/);
    assert.match(errors('<button data-open="{{place}}">x</button>'), /data-open is written in the layout/);
    assert.match(errors("<style>.a { width: {{w}}px; }</style>"), /is in a <style>: the CSS takes no data/);
    assert.match(errors("<ul>{{#items}}<li>{{.}}</li></ul>"), /\{\{#items\}\} is never closed/);
    assert.match(errors("<ul>{{#items}}<li>{{.}}</li>{{/rows}}</ul>"), /\{\{\/rows\}\} closes \{\{#items\}\}/);
  });
});

describe("a tool's own widget: filling the layout", () => {
  test("a value is text, a section repeats or shows, an inverted one shows for nothing", () => {
    assert.equal(fillLayout("<b>{{count}}</b>/{{total}}", { count: 2, total: 4 }), "<b>2</b>/4");
    assert.equal(fillLayout("{{#items}}<li>{{name}}: {{n}}</li>{{/items}}", { items: [{ name: "a", n: 1 }, { name: "b", n: 0 }] }), "<li>a: 1</li><li>b: 0</li>");
    assert.equal(fillLayout("{{#tags}}[{{.}}]{{/tags}}", { tags: ["x", "y"] }), "[x][y]");
    assert.equal(fillLayout("{{#next}}<p>{{name}}</p>{{/next}}{{^next}}<p>All done</p>{{/next}}", { next: { name: "Stretch" } }), "<p>Stretch</p>");
    assert.equal(fillLayout("{{#next}}<p>{{name}}</p>{{/next}}{{^next}}<p>All done</p>{{/next}}", {}), "<p>All done</p>");
    assert.equal(fillLayout("{{^items}}none{{/items}}", { items: [] }), "none");
    assert.equal(fillLayout("{{#done}}yes{{/done}}{{^done}}no{{/done}}", { done: false }), "no");
    assert.equal(fillLayout("{{book.title}} by {{book.author.name}}{{book.missing.deeper}}", { book: { title: "Emma", author: { name: "Austen" } } }), "Emma by Austen");
    // Inside a section a name is looked for in the item first, then in what's around it.
    assert.equal(fillLayout("{{#rows}}{{unit}}{{n}} {{/rows}}", { unit: "$", rows: [{ n: 1 }, { n: 2, unit: "€" }] }), "$1 €2 ");
    assert.equal(fillLayout("[{{obj}}{{list}}{{nothing}}{{no}}]", { obj: { a: 1 }, list: [1, 2], nothing: null, no: undefined }), "[]", "an object or a list where text belongs leaves nothing");
  });

  test("data never becomes markup: every value is escaped, and what it holds isn't read as a template", () => {
    const hostile = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
    assert.equal(fillLayout("<p>{{text}}</p>", { text: hostile }), "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt;</p>");
    assert.equal(fillLayout(`<p title="{{t}}" class='{{c}}'>x</p>`, { t: `" onclick="alert(1)`, c: `' onclick='alert(1)` }), `<p title="&quot; onclick=&quot;alert(1)" class='&#39; onclick=&#39;alert(1)'>x</p>`);
    assert.equal(fillLayout("<p>{{text}}</p>", { text: "{{secret}} {{#rows}}x{{/rows}}", secret: "s", rows: [1] }), "<p>{{secret}} {{#rows}}x{{/rows}}</p>");
    assert.equal(fillLayout("{{&text}}{{{text}}}", { text: "<b>" }), "{{&text}}{&lt;b&gt;}", "there is no unescaped form: Mustache's two are text, or escaped all the same");
  });

  test("a view for each offered size, with the plain words; what can't be filled says why", () => {
    const { layout } = parseLayout(`<style>.a{}</style>${layoutOf(["strip", "<b>{{n}}</b>"], ["small", "<i>{{n}}</i>"], ["large", "<u>{{n}}</u>"])}`, ["strip", "small"]);
    const out = ownViews(layout!, { n: 3, text: "Three" }, ["strip", "small"]);
    assert.deepEqual(out, { strip: { template: "own", html: "<b>3</b>", css: ".a{}", text: "Three" }, small: { template: "own", html: "<i>3</i>", css: ".a{}", text: "Three" } });
    assert.ok(isOwnOutput(out));
    assert.ok(!isOwnOutput({ template: "stat", value: 1 }));
    assert.ok(!isOwnOutput({ small: { template: "stat", value: 1 } }));
    assert.throws(() => ownViews(layout!, [1], ["small"]), /a widget with a layout returns an object: the data its layout is filled with/);
    assert.throws(() => ownViews(layout!, "x", ["small"]), /returns an object/);
    assert.throws(() => ownViews(layout!, { text: 5 }, ["small"]), /"text" is a string of at most 2000 characters/);
    assert.throws(() => ownViews(layout!, { n: "x".repeat(OWN_MAX) }, ["small"]), /filled at small, its markup is over 24 KB/);
  });

  test("the view for a size is that one, else the nearest; its plain words are the tool's, else the markup's", () => {
    const view = (html: string, text?: string) => ({ template: "own" as const, html, css: "", ...(text ? { text } : {}) });
    const out = { strip: view("<b>s</b>"), large: view("<b>l</b>", "The large one") };
    assert.equal(viewFor(out, "strip"), out.strip);
    assert.equal(viewFor(out, "small"), out.large, "each larger one first");
    assert.equal(viewFor(out, "large"), out.large);
    assert.equal(viewFor({ strip: out.strip }, "large"), out.strip, "then each smaller one");
    assert.equal(viewText("Notes", out, "large"), "Notes\nThe large one");
    assert.equal(viewText("Notes", { small: view("<style>.a{}</style><p>2 &amp; 3 &lt;notes&gt;</p>\n<i>new</i>") }, "small"), "Notes\n2 & 3 <notes> new");
  });

  test("a widgets build may change the tool's layouts, and nothing else of its screen", () => {
    const base = { manifest: manifest() as any, files: { "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("old") } };
    const next = (files: Record<string, Uint8Array>) => ({ manifest: manifest() as any, files });
    assert.deepEqual(widgetsBuildProblems(base, next({ "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("new"), "ui/widgets/week.html": bytes("more") })), []);
    assert.match(widgetsBuildProblems(base, next({ "ui/index.html": bytes("b"), "ui/widgets/today.html": bytes("old") })).join("\n"), /ui\/index\.html changed \(a widgets build leaves data and UI alone\)/);
  });
});

describe("a tool's own widget: running", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "own-widget"));
  });
  afterEach(() => t.cleanup());
  const add = (text: string) => t.platform.invoke(USER, { capabilityId: "own-widget", operation: "add", input: { text } });

  test("its operation's data fills the layout for every size it offers, and that is what's kept", async () => {
    await add("Water the fern");
    const r = await t.platform.widget(USER, "own-widget", "notes");
    assert.deepEqual(Object.keys(r.view), ["strip", "small", "medium", "large"]);
    const views = r.view as Record<string, { template: string; html: string; css: string; text: string }>;
    assert.equal(views.strip.html, '<div class="n x"><b>1</b><span class="latest">Water the fern</span></div>');
    assert.equal(views.medium.html, '<div class="n"><b>1</b><ul><li>Water the fern</li></ul></div>');
    for (const v of Object.values(views)) {
      assert.equal(v.template, "own");
      assert.match(v.css, /\.n \{ box-sizing: border-box;/);
      assert.equal(v.text, "1 notes, the latest: Water the fern");
    }
    assert.deepEqual(t.platform.cachedWidget(USER, "own-widget", "notes")?.view, r.view);
    assert.match(t.platform.logLines("own-widget", 5).join("\n"), /widget:own-widget\/notes widget_notes@1 ok/);
  });

  test("a redraw that fails keeps the last drawing, with why", async () => {
    await add("Water the fern");
    const drawn = await t.platform.widget(USER, "own-widget", "notes");
    await add("!fail");
    await assert.rejects(t.platform.widget(USER, "own-widget", "notes"), /the notes can't be read/);
    const kept = t.platform.cachedWidget(USER, "own-widget", "notes");
    assert.deepEqual(kept?.view, drawn.view);
    assert.match(kept?.error ?? "", /the notes can't be read/);
  });

  test("markup in the data comes out as text", async () => {
    await add(`<img src=x onerror="pwn()"><b data-run="add@1">tap</b>`);
    const views = (await t.platform.widget(USER, "own-widget", "notes")).view as Record<string, { html: string }>;
    assert.equal(views.small.html, `<div class="n"><b>1</b><span class="latest">&lt;img src=x onerror=&quot;pwn()&quot;&gt;&lt;b data-run=&quot;add@1&quot;&gt;tap&lt;/b&gt;</span></div>`);
    assert.match(views.large.html, /<li title="&lt;img src=x onerror=&quot;pwn\(\)&quot;&gt;&lt;b data-run=&quot;add@1&quot;&gt;tap&lt;\/b&gt;">&lt;img/);
  });

  test("Home says which widgets a tool draws, places a strip, and a card widget of the same tool is as before", async () => {
    await assert.rejects(async () => t.platform.placeWidget(USER, { id: "own-widget", widget: "count", size: "strip" }), /comes in small/);
    t.platform.placeWidget(USER, { id: "own-widget", widget: "notes", size: "strip" });
    t.platform.placeWidget(USER, { id: "own-widget", widget: "count", size: "small" });
    const [strip, card] = t.platform.homeLayout(USER).filter((e) => e.type === "widget") as any[];
    assert.deepEqual([strip.widget, strip.size, strip.own, strip.sizes], ["notes", "strip", true, ["strip", "small", "medium", "large"]]);
    assert.deepEqual([card.widget, card.size, card.own], ["count", "small", undefined]);
    const drawn = await t.platform.refreshHomeWidget(USER, strip.key);
    assert.equal(drawn.error, null);
    assert.ok(isOwnOutput(drawn.view));
    assert.deepEqual((await t.platform.refreshHomeWidget(USER, card.key)).view, { template: "stat", value: 0, caption: "notes" });
    // A tool's own widget has no card buttons: nothing to press.
    await assert.rejects(t.platform.pressHomeWidget(USER, strip.key, { operation: "add@1", input: { text: "x" } }), /Notes doesn't show that button now/);
  });

  test("the gallery names the layout, so a page knows the widget is the tool's own", () => {
    const widgets = t.platform.widgetGallery(USER)[0].widgets;
    assert.deepEqual(widgets.map((w) => [w.name, w.layout, w.sizes]), [
      ["notes", "ui/widgets/notes.html", ["strip", "small", "medium", "large"]],
      ["hostile", "ui/widgets/hostile.html", ["small"]],
      ["count", undefined, ["small"]],
    ]);
  });
});

describe("a tool's own widget: the check", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup()));
  afterEach(() => t.cleanup());
  const failsWith = async (edit: (dir: string, m: Record<string, any>) => void, why: RegExp) => {
    const copy = fixtureCopy(edit);
    try {
      await assert.rejects(installFrom(t.platform, copy.dir), why);
    } finally {
      copy.remove();
    }
  };

  test("the layout file must be there", () => failsWith((dir) => rmSync(join(dir, "ui/widgets/notes.html")), /manifest invalid[\s\S]*widget notes: its layout ui\/widgets\/notes\.html is missing/));

  test("it needs a template for every offered size", () =>
    failsWith((_dir, m) => (m.widgets[1].sizes = ["small", "medium"]), /widget hostile: ui\/widgets\/hostile\.html has no <template data-size="medium">, a size the widget offers/));

  test("data in a tap, in the CSS or as a tag fails it", () =>
    failsWith(
      (dir) => writeFileSync(join(dir, "ui/widgets/notes.html"), `<style>.n { width: {{count}}px; }</style>${["strip", "small", "medium", "large"].map((s) => `<template data-size="${s}"><p {{latest}} data-run="{{latest}}">x</p></template>`).join("")}`),
      /widget notes: ui\/widgets\/notes\.html: the CSS takes no data[\s\S]*\{\{latest\}\} stands inside a tag[\s\S]*data-run is written in the layout, not filled from data/,
    ));

  test("its operation's test case must return data that fills the layout", () =>
    failsWith(
      (dir) => writeFileSync(join(dir, "src/index.ts"), readFileSync(join(dir, "src/index.ts"), "utf8").replace(/return \{ text: all\.length[^\n]*/, "return { text: 5 } as any;")),
      /test 'no notes': widget (notes|hostile): "text" is a string of at most 2000 characters/,
    ));

  test("a card widget beside it is still held to its template", () =>
    failsWith(
      (dir) => writeFileSync(join(dir, "src/index.ts"), readFileSync(join(dir, "src/index.ts"), "utf8").replace('template: "stat", value: notes(db).length', 'template: "gauge", value: notes(db).length')),
      /widget count returned something no template can draw/,
    ));
});

describe("a tool's own widget: the frame it is shown in", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let web: string;
  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("one page with no data, for anyone: only Hewn's two scripts run in it, nothing loads from outside, and only the web client frames it", async () => {
    const r = await fetch(`${web}/widget-frame`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(
      r.headers.get("content-security-policy"),
      `sandbox allow-scripts; default-src 'none'; script-src ${web}/_platform/widget-frame.js ${web}/_platform/widget-own.js; style-src ${web}/_platform/ui.css 'unsafe-inline'; img-src data:; frame-ancestors ${web}; form-action 'none'; base-uri 'none'`,
    );
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    const page = await r.text();
    assert.match(page, /<meta name="color-scheme" content="light dark">/);
    assert.match(page, new RegExp(`<script type="module" src="${web}/_platform/widget-frame\\.js"></script>`));
    assert.equal(page.match(/<script/g)?.length, 1);
    assert.doesNotMatch(page, /\son[a-z]+=/, "no inline handler");
    assert.notEqual((await fetch(`${web}/widget-frame`, { method: "POST" })).status, 200);
  });

  test("its scripts are Hewn's files, served to the frame's own origin", async () => {
    for (const name of ["widget-frame.js", "widget-own.js"]) {
      const r = await fetch(`${web}/_platform/${name}`, { headers: { origin: "null" } });
      assert.equal(r.status, 200, name);
      assert.match(r.headers.get("content-type") ?? "", /javascript/);
      assert.equal(r.headers.get("access-control-allow-origin"), "*");
    }
    assert.match(await (await fetch(`${web}/_platform/widget-frame.js`)).text(), /import \{ drawOwn, measure \} from "\.\/widget-own\.js";/);
  });

  test("the web client may frame that page and nothing else new", async () => {
    const csp = (await fetch(`${web}/`)).headers.get("content-security-policy") ?? "";
    assert.match(csp, new RegExp(`frame-src ${web}/tools/ ${web}/try/ ${web}/widget-frame;`));
    assert.match(csp, /script-src 'self';/);
  });
});

describe("a tool's own widget: what an agent gets", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    await installFrom(t.platform, join(FIXTURES, "own-widget"));
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("widgets_show gives its plain words as a text card, and none of its markup", async () => {
    await t.platform.invoke(USER, { capabilityId: "own-widget", operation: "add", input: { text: "Water the fern" } });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${TOKENS.codex}` } } }));
    const r: any = await client.callTool({ name: "widgets_show", arguments: { capabilityId: "own-widget", widget: "notes" } });
    assert.equal(r.isError, undefined);
    assert.equal(r.content[0].text, "Notes\n1 notes, the latest: Water the fern");
    assert.deepEqual(r.structuredContent.view, { template: "text", text: "1 notes, the latest: Water the fern" });
    assert.doesNotMatch(JSON.stringify(r), /<div|class=|box-sizing/);
  });
});
