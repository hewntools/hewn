// SPDX-License-Identifier: AGPL-3.0-or-later
// A widget the tool draws itself (ABI 2.8): the manifest's rules, the layout file and its filling, the run path, the
// check (with its sheet in a real browser), the frame it is shown in, and what an agent gets. The frame's guards on
// Home in a real browser are in the e2e.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chromiumCheck, findBrowser } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { validateManifest } from "@hewntools/core/manifest.ts";
import { layoutsReadOf } from "@hewntools/core/platform/widgets.ts";
import type { VisualWidget } from "@hewntools/core/ports.ts";
import { escapeHtml, FILL_STEPS, fillLayout, isOwnOutput, LAYOUT_MAX, markupFromData, OWN_IMAGES_MAX, OWN_MAX, ownViews, parseLayout, SECTIONS_DEEP, viewFor, viewText, widgetsBuildProblems } from "@hewntools/core/widgets.ts";
import { platformAsset } from "@hewntools/host-workerd/surface/ui.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { editText, FIXTURES, installFrom, serve, setup, TOKENS } from "./helpers.ts";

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

  const errors = (html: string, css = "") => parseLayout(`<style>${css}</style>${layoutOf(["small", html])}`, ["small"], "the layout").errors.join("\n");

  test("the file is read in one pass, whatever it holds: thousands of starts that never end cost one look each", () => {
    const good = '<style>.a { color: red; }</style><template data-size="small"><p class="a">{{n}}</p></template>';
    for (const junk of ["<template ", "<template>", "<style ", "<style>", '<template data-size="small"><p>']) {
      const file = good + junk.repeat(Math.floor((LAYOUT_MAX - good.length) / junk.length));
      const from = performance.now();
      const read = parseLayout(file, ["small"]);
      // Looked at from every start, a file this size took a few hundred milliseconds; in one pass it takes about one.
      assert.ok(performance.now() - from < 100, `${junk}: ${Math.round(performance.now() - from)} ms`);
      assert.deepEqual([read.errors, read.layout?.css, Object.keys(read.layout?.templates ?? {})], [[], ".a { color: red; }", ["small"]], junk);
    }
    // As before: CSS between two templates is the widget's, and a tag is one in any case.
    const two = parseLayout('<template data-size="small"><p>a</p></template><style>.b { color: blue; }</style><TEMPLATE data-size="medium"><p>b</p></TEMPLATE>', ["small", "medium"]);
    assert.deepEqual([two.errors, two.layout?.css, Object.keys(two.layout?.templates ?? {})], [[], ".b { color: blue; }", ["small", "medium"]]);
  });

  test("data can stand only where it stays text: in the text or inside a quoted attribute value", () => {
    for (const html of [
      '<p class="{{cls}}" title="{{t}}">{{text}}</p>',
      "<p title='{{t}}'>a < b, {{text}}</p>",
      "<td colspan=2>{{n}}</td>",
      "<!-- a note --><p>{{text}}</p>",
      '<svg viewBox="0 0 1 1"><title>{{name}}</title><circle r="1"/></svg>',
    ])
      assert.equal(errors(html), "", html);
    const refused: [string, RegExp][] = [
      ["<p>x</p>|.a { color: {{color}}; }", /the CSS takes no data/],
      ["<p {{attr}}>x</p>", /\{\{attr\}\} stands inside a tag: put it in a quoted attribute value or in the text/],
      ["<p class={{cls}}>x</p>", /class= takes its value right after it, in quotes: class="…"[\s\S]*\{\{cls\}\} stands inside a tag/],
      ['<p class= "{{cls}}">x</p>', /class= takes its value right after it, in quotes/],
      ['<p class ="{{cls}}">x</p>', /"=" follows its attribute's name directly: name="value"/],
      // A tag's name is the layout's own: a value there would be read as markup.
      ["<{{tag}}>x</{{tag}}>", /\{\{tag\}\} can't follow "<": a tag's name is the layout's own[\s\S]*\{\{tag\}\} can't follow "<\/"/],
      ["<di{{x}}v>x</div>", /\{\{x\}\} stands inside a tag/],
      ["<!-- {{text}} -->", /a comment takes no \{\{…\}\}/],
      ['<button data-run="{{op}}">x</button>', /data-run is written in the layout, not filled from data/],
      ['<span data-open="{{place}}">x</span>', /data-open="\{\{place\}\}" is "ui" or "ui#place"/],
    ];
    for (const [layout, why] of refused) assert.match(errors(...(layout.split("|") as [string, string?])), why, layout);
  });

  test("a section keeps or drops the layout's own text, and closes where it opened: whatever the data, a value stands where it is read to stand", () => {
    for (const html of [
      '<li {{#open}}class="open"{{/open}}>{{name}}</li>',
      "<p {{^more}}hidden{{/more}}>x</p>",
      '<li class="row {{#done}}done{{/done}}">x</li>',
      '<li {{#a}}{{#b}}class="x"{{/b}}{{/a}} {{^a}}title="{{t}}"{{/a}}>x</li>',
      "{{#items}}<li>{{.}}</li>{{/items}}{{^items}}<p>None</p>{{/items}}",
    ])
      assert.equal(errors(html), "", html);
    const elsewhere = /closes \{\{#\w+\}\} in another place than it opened: a section holds whole tags in the text, whole attributes inside one tag, or text inside one quoted value/;
    const refused: [string, RegExp][] = [
      // With `a` empty this would read class=VALUE, a value without quotes.
      ['<p {{#a}}title="{{/a}} class={{x}} {{#a}}"{{/a}}>', elsewhere],
      ['{{#a}}<p title="{{/a}}x">', elsewhere],
      ['<p title="a {{#x}}" lang="{{/x}} c">', elsewhere],
      ['<p {{#a}}title="x"></p><p {{/a}}>', elsewhere],
      // What stands before a section must not join what stands after it into one name.
      ['<p da{{#a}}ta-run="{{v}}"{{/a}}>', /inside a tag, \{\{#a\}\} needs a space before it: a section there keeps or drops whole attributes/],
      ['<p da{{#a}} {{/a}}ta-run="x@1">', /\{\{#a\}\} needs a space before it[\s\S]*\{\{\/a\}\} needs a space after it \(or the tag's end\)/],
      ['<li{{#done}} class="done"{{/done}}>', /\{\{#done\}\} needs a space before it/],
      ["<p {{#a}}x{{/a}}{{#b}}y{{/b}}>", /\{\{\/a\}\} needs a space after it/],
      ['<p {{#a}}x{{/a}} ="{{v}}">', /"=" follows its attribute's name directly/],
      ['<p {{#a}}x={{/a}} title="{{v}}">', /x= takes its value right after it, in quotes/],
      ["<p title={{#a}}x{{/a}}>", /\{\{#a\}\} can't stand in a value without quotes: write title="…"/],
      ["<ul>{{#items}}<li>{{.}}</li></ul>", /\{\{#items\}\} is never closed/],
      ["<ul>{{#items}}<li>{{.}}</li>{{/rows}}</ul>", /\{\{\/rows\}\} closes \{\{#items\}\}/],
      [`${"{{#a}}".repeat(9)}x${"{{/a}}".repeat(9)}`, /sections nest at most 8 deep/],
    ];
    for (const [layout, why] of refused) assert.match(errors(layout), why, layout);
    assert.equal(errors(`${"{{#a}}".repeat(8)}x${"{{/a}}".repeat(8)}`), "");
  });

  test("nothing in a template is read differently from place to place: no raw-text element, no <!…> but a comment, a <title> with text only", () => {
    const refused: [string, RegExp][] = [
      ["<style>.a { width: {{w}}px; }</style>", /a template has no <style>: the CSS is the file's <style>, outside the templates, and takes no data/],
      ["<script>let a = 1;</script>", /a template has no <script>/],
      ["<textarea>{{text}}</textarea>", /a template has no <textarea>/],
      ['<iframe src="x"></iframe>', /a template has no <iframe>/],
      ["<xmp>x</xmp><noscript>y</noscript><plaintext>", /no <xmp>[\s\S]*no <noscript>[\s\S]*no <plaintext>/],
      // Inside an <svg> a browser reads this as markup, outside one as text: either way the value isn't where it seems.
      ['<svg><title><p title="</title>" {{v}}></svg>', /a <title> holds text only/],
      ['<title><p x="</title><b {{v}}>">', /a <title> holds text only/],
      ['<svg><![CDATA[ > <i title="]]><p {{v}}>"></svg>', /a template has no "<!" but in a comment/],
      ["<?xml version='1.0'?><p>{{v}}</p>", /a template has no "<\?"/],
      ["</ {{v}}>", /a template has no "<\/" but in a comment \(<!-- … -->\) or before a tag's name/],
      // A browser ends these comments at once, so what follows is markup.
      ["<!--><p {{v}}>-->", /\{\{v\}\} stands inside a tag/],
      ["<!---><p {{v}}>-->", /\{\{v\}\} stands inside a tag/],
      ["<!-- a --!><p {{v}}>-->", /\{\{v\}\} stands inside a tag/],
    ];
    for (const [layout, why] of refused) assert.match(errors(layout), why, layout);
    assert.match(parseLayout(layoutOf(["small", "<p>\uE001</p>"]), ["small"]).errors.join("\n"), /has a character Hewn keeps for itself/);
  });
});


/** A PNG of `w` × `h` in a data URL, its pixels varied so it stays big once packed: a book cover's size, about 39 000 characters. */
const pngData = (w = 180, h = 270, seed = 7) => {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  let x = seed;
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w * 3 }, (_, i) => ((x = (x * 1103515245 + 12345) & 0x7fffffff), (i % 3 === 0 ? y : i % 2 === 0 ? (x >> 16) & 0x03 : 40) & 0xff))])));
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]).toString("base64")}`;
};
describe("a tool's own widget: filling the layout", () => {
  test("an image in a data URL in an <img>'s src has room of its own beside the markup (a book cover, 2.9); what 2.8 filled there still fills the same", () => {
    const read = parseLayout(`<template data-size="small"><div class="c">{{#image}}<img src="{{image}}" alt="">{{/image}}<b>{{title}}</b></div></template>`, ["small"]);
    assert.deepEqual(read.errors, []);
    const cover = pngData();
    assert.ok(cover.length > OWN_MAX && cover.length < OWN_IMAGES_MAX, `${cover.length}: more than the markup may hold`);
    const html = ownViews(read.layout!, { title: "Dungeon Crawler Carl", image: cover }, ["small"], undefined, true).small!.html;
    assert.ok(html.includes(`<img src="${cover}" alt="">`));
    // Every image the frame shows counts apart: SVG, not base64, upper case. Each fills in escaped, as in 2.8.
    const svg = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E${"%20".repeat(9000)}`;
    for (const image of [svg, `data:image/PNG;base64,${cover.slice(22)}`, `data:image/svg+xml;utf8,<svg fill="red"/>${" ".repeat(OWN_MAX)}`])
      assert.ok(ownViews(read.layout!, { title: "t", image }, ["small"], undefined, true).small!.html.includes(`<img src="${escapeHtml(image)}" alt="">`), image.slice(0, 30));
    // Anything else fills in as any value, escaped, as markup: the frame shows no outside address or script.
    for (const other of ["https://covers.example/x.jpg", "javascript:alert(1)", "data:text/html;base64,PGI+"])
      assert.ok(ownViews(read.layout!, { title: "t", image: other }, ["small"], undefined, true).small!.html.includes(`<img src="${other}" alt="">`), other);
    assert.ok(ownViews(read.layout!, { title: "t", image: 'data:image/png;base64,AAAA" onerror="x()' }, ["small"], undefined, true).small!.html.includes('src="data:image/png;base64,AAAA&quot; onerror=&quot;x()"'));
    assert.throws(() => ownViews(read.layout!, { title: "t", image: `https://x.example/${"a".repeat(OWN_MAX)}` }, ["small"], undefined, true), /markup is over 24 KB/);
    // A value inside a URL the template writes still fills in, as markup.
    const drawn = parseLayout(`<template data-size="small"><div><img src="data:image/svg+xml;utf8,&lt;svg fill='{{c}}'/&gt;" alt=""></div></template>`, ["small"]);
    assert.deepEqual(drawn.errors, []);
    assert.ok(ownViews(drawn.layout!, { c: "red" }, ["small"], undefined, true).small!.html.includes("fill='red'"));
    // Text elsewhere still counts as markup, and the pictures have a cap of their own.
    assert.throws(() => ownViews(read.layout!, { title: "x".repeat(OWN_MAX), image: cover }, ["small"], undefined, true), /markup is over 24 KB/);
    // However the src is written: single quotes, upper case, a section inside it.
    for (const tpl of [`<img src='{{image}}' alt="">`, `<IMG SRC="{{image}}" alt="">`, `<img src="{{#image}}{{image}}{{/image}}" alt="">`]) {
      const r = parseLayout(`<template data-size="small"><div>${tpl}<b>{{title}}</b></div></template>`, ["small"]);
      assert.deepEqual(r.errors, [], tpl);
      assert.ok(ownViews(r.layout!, { title: "t", image: cover }, ["small"], undefined, true).small!.html.includes(cover), tpl);
    }
    // A picture inside a <time> is gone once the date is written out: it isn't taken off the markup.
    const timed = parseLayout(`<template data-size="small"><div><time datetime="2026-12-28" data-format="date"><img src="{{image}}" alt="">{{pad}}</time><time datetime="2026-12-28T09:30:00Z" data-format="date-time"></time><b>{{title}}</b></div></template>`, ["small"]);
    assert.deepEqual(timed.errors, []);
    // Markup that fills to exactly 24 KB, then grows by the dates written out: over, though a picture was filled.
    const room = OWN_MAX - fillLayout(timed.layout!.templates.small!, { title: "", pad: "" }).length;
    assert.throws(() => ownViews(timed.layout!, { title: "x".repeat(room), pad: "", image: cover }, ["small"], undefined, true), /markup is over 24 KB/);
    // A tool on ABI 2.8 counts its images as markup, as a 2.8 host does (follow-up to #834).
    assert.throws(() => ownViews(read.layout!, { title: "t", image: cover }, ["small"]), /markup is over 24 KB/);
    const big = `data:image/png;base64,${"A".repeat(OWN_IMAGES_MAX)}`;
    assert.throws(() => ownViews(read.layout!, { title: "t", image: big }, ["small"], undefined, true), /images are over 96 KB/);
  });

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
    assert.deepEqual(widgetsBuildProblems(base, next({ "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("new") })), []);
    // Only a file a widget names: the tool's screen is served everything else in that folder, as the rest of ui/.
    assert.deepEqual(widgetsBuildProblems(base, next({ "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("new"), "ui/widgets/week.html": bytes("more"), "ui/widgets/run.js": bytes("js") })), [
      "ui/widgets/run.js added (a widgets build leaves data and UI alone)",
      "ui/widgets/week.html added (a widgets build leaves data and UI alone)",
    ]);
    // A widget the build adds brings its layout; one it drops takes its layout with it.
    const two = { ...manifest(), widgets: [...manifest().widgets, { name: "week", version: 1, title: "Week", operation: "widget_today@1", sizes: ["small"], layout: "ui/widgets/week.html" }] };
    assert.deepEqual(widgetsBuildProblems(base, { manifest: two as any, files: { "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("old"), "ui/widgets/week.html": bytes("more") } }), []);
    assert.deepEqual(widgetsBuildProblems({ manifest: two as any, files: { "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("old"), "ui/widgets/week.html": bytes("more") } }, next({ "ui/index.html": bytes("a"), "ui/widgets/today.html": bytes("old") })), []);
    assert.match(widgetsBuildProblems(base, next({ "ui/index.html": bytes("b"), "ui/widgets/today.html": bytes("old") })).join("\n"), /ui\/index\.html changed \(a widgets build leaves data and UI alone\)/);
  });

  test("a size that isn't one is read as medium, as the UI reads it: that view, else the next larger, else the next smaller", () => {
    const view = (html: string) => ({ template: "own" as const, html, css: "" });
    const html = (per: Record<string, unknown>, size: string) => (viewFor(per as any, size) as { html: string }).html;
    assert.equal(html({ strip: view("s"), medium: view("m"), large: view("l") }, "huge"), "m");
    assert.equal(html({ strip: view("s"), large: view("l") }, "huge"), "l");
    assert.equal(html({ strip: view("s"), small: view("xs") }, ""), "xs");
    assert.equal(html({ strip: view("s"), medium: view("m") }, "strip"), "s");
  });

  test("in a style attribute a value is filled only when it is a number: the CSS takes no other data", () => {
    const { layout, errors } = parseLayout(layoutOf(["small", `<i style="width:{{p}}%; color:{{c}}" title="{{c}}">{{c}}</i>`]), ["small"]);
    assert.deepEqual(errors, []);
    const html = (data: unknown) => ownViews(layout!, data, ["small"]).small!.html;
    assert.equal(html({ p: 79, c: "red; position: fixed" }), `<i style="width:79%; color:" title="red; position: fixed">red; position: fixed</i>`);
    assert.equal(html({ p: "12.5", c: -3 }), `<i style="width:12.5%; color:-3" title="-3">-3</i>`);
    for (const p of ["1e9", "0x10", "12px", " 1", "1;top:0", Number.NaN, Number.POSITIVE_INFINITY, true, null, ["1"]]) assert.equal(html({ p, c: 1 }).startsWith('<i style="width:%;'), true, String(p));
  });

  test("the fill is bounded whatever the data: its size, its steps and how deep sections nest", () => {
    assert.throws(() => fillLayout("{{#rows}}<li>{{.}}</li>{{/rows}}", { rows: Array(5000).fill("0123456789") }), /its markup is over 24 KB/);
    // A list of a million rows that draws nothing, and sections that double the work at each level: stopped, quickly.
    const started = Date.now();
    assert.throws(() => fillLayout("{{#rows}}{{/rows}}", { rows: Array(1_000_000).fill(1) }), new RegExp(`its sections repeat too much: over ${FILL_STEPS} steps to fill it`));
    assert.throws(() => fillLayout(`${"{{#a}}".repeat(SECTIONS_DEEP)}x${"{{/a}}".repeat(SECTIONS_DEEP)}`, { a: Array(50).fill(1) }), /its sections repeat too much/);
    assert.throws(() => fillLayout(`${"{{#a}}".repeat(30)}x${"{{/a}}".repeat(30)}`, { a: [1, 1] }), /sections nest at most 8 deep/);
    assert.ok(Date.now() - started < 2000, "none of them ran on");
    const { layout } = parseLayout(layoutOf(["small", "{{#rows}}<li>{{.}}</li>{{/rows}}"]), ["small"]);
    assert.throws(() => ownViews(layout!, { rows: Array(5000).fill("0123456789") }, ["small"]), /filled at small, its markup is over 24 KB/);
    // An everyday list is far inside them.
    assert.equal(fillLayout("{{#rows}}<li>{{name}}</li>{{/rows}}", { rows: Array(100).fill({ name: "a" }) }).length, 1000);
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

  test("a picture's own room beside the markup is ABI 2.9's: on 2.8 the picture counts as markup, as a 2.8 host counts it (follow-up to #834)", async () => {
    const picture = (abi: string) => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-own-picture-"));
      cpSync(join(FIXTURES, "own-widget"), dir, { recursive: true });
      const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
      writeFileSync(join(dir, "capability.json"), JSON.stringify({ ...m, id: `own-picture-${abi.replace(".", "")}`, name: `Own picture ${abi.replace(".", "")}`, abi }));
      // The note is the picture: only the small size shows it, and the plain words (2000 characters at most) leave it out.
      const src = join(dir, "src/index.ts");
      writeFileSync(src, readFileSync(src, "utf8").replace("`${all.length} notes, the latest: ${all[0]}`", "`${all.length} notes`").replace('latest: all[0] ?? "", notes: all.slice(0, 3).map((text) => ({ text }))', 'latest: "", image: all[0] ?? "", notes: []'));
      const cases = join(dir, "tests/cases.json");
      writeFileSync(cases, readFileSync(cases, "utf8").replace('"expect": { "count": 1, "latest": "Water the fern", "notes": [{ "text": "Water the fern" }] }', '"expect": { "count": 1, "image": "Water the fern" }'));
      const file = join(dir, "ui/widgets/notes.html");
      writeFileSync(file, readFileSync(file, "utf8").replace('<span class="latest">{{latest}}</span>{{^count}}', '<img src="{{image}}" alt="">{{^count}}'));
      return dir;
    };
    const cover = pngData();
    for (const [abi, draws] of [["2.8", false], ["2.9", true]] as const) {
      const dir = picture(abi);
      try {
        await installFrom(t.platform, dir);
        const id = `own-picture-${abi.replace(".", "")}`;
        await t.platform.invoke(USER, { capabilityId: id, operation: "add", input: { text: cover } });
        const drawn = t.platform.widget(USER, id, "notes");
        if (draws) assert.ok(((await drawn).view as Record<string, { html: string }>).small.html.includes(cover), abi);
        else await assert.rejects(drawn, /markup is over 24 KB/, abi);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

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

  test("the live version's layout is read once: a redraw fills what the first drawing read", async () => {
    const { files } = await t.platform.loadVersion("own-widget", 1);
    assert.equal(layoutsReadOf(files), undefined);
    await t.platform.widget(USER, "own-widget", "notes");
    const read = layoutsReadOf(files)!;
    const [first] = [...read.values()];
    assert.deepEqual([read.size, Object.keys(first.layout!.templates)], [1, ["strip", "small", "medium", "large"]]);
    await add("Water the fern");
    assert.match(((await t.platform.widget(USER, "own-widget", "notes")).view as Record<string, { html: string }>).small.html, /<b>1<\/b>/);
    assert.deepEqual([layoutsReadOf(files) === read, read.size, [...read.values()][0] === first], [true, 1, true]);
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

  test("two widgets on one operation: a test case's data must fill the layout of each", () =>
    failsWith(
      // Hostile shares widget_notes@1 with Notes. With the case's data, its layout alone grows past what a size may hold.
      (dir) => writeFileSync(join(dir, "ui/widgets/hostile.html"), `<template data-size="small">{{#text}}<p>${"x".repeat(OWN_MAX)}</p>{{/text}}</template>`),
      /test 'no notes': widget hostile: filled at small, its markup is over 24 KB/,
    ));

  test("sample data a layout can't be filled with fails the build; a widget whose call on the sample data fails is filled with its test's data, and the log says so", async () => {
    const withSample = (text: string) => (dir: string) => (mkdirSync(join(dir, "sample")), writeFileSync(join(dir, "sample/calls.json"), JSON.stringify([{ operation: "add", input: { text } }])));
    // On the sample data the widget's words come out longer than a widget's text may be.
    await failsWith(withSample("x".repeat(2100)), /a widget's layout couldn't be filled with the sample data[\s\S]*notes: "text" is a string of at most 2000 characters/);
    // On the sample data the widget's operation throws (the fixture's "!fail" note).
    const copy = fixtureCopy(withSample("!fail"));
    try {
      const log = (await installFrom(t.platform, copy.dir)).log.join("\n");
      assert.match(log, /widget notes's call on the sample data failed, so its test's data fills it: /);
      assert.match(log, /widget hostile's call on the sample data failed, so its test's data fills it: /);
      assert.match(log, /its own widgets fill with their tests' data, and text in it stays text: notes, hostile/);
    } finally {
      copy.remove();
    }
  });

  test("a build that changes only the operation's code is held to the sample data too: what it returns there must fill the layout", async () => {
    const copy = fixtureCopy((dir) => (mkdirSync(join(dir, "sample")), writeFileSync(join(dir, "sample/calls.json"), JSON.stringify([{ operation: "add", input: { text: "x".repeat(1200) } }]))));
    try {
      await installFrom(t.platform, copy.dir);
    } finally {
      copy.remove();
    }
    // The widget's words now hold the latest note twice: short in the tests, over a widget's text on the sample data.
    t.queue((ws) => editText(join(ws, "src/index.ts"), (x) => x.replace("the latest: ${all[0]}`", "the latest: ${all[0]} ${all[0]}`")));
    const built = await t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "own-widget", request: "say the latest note twice" })).buildId);
    assert.equal(built.status, "failed", built.log.join("\n"));
    assert.match(built.log.join("\n"), /a widget's layout couldn't be filled with the sample data[\s\S]*notes: "text" is a string of at most 2000 characters/);
  });

  test("a card widget beside it is still held to its template", () =>
    failsWith(
      (dir) => writeFileSync(join(dir, "src/index.ts"), readFileSync(join(dir, "src/index.ts"), "utf8").replace('template: "stat", value: notes(db).length', 'template: "gauge", value: notes(db).length')),
      /widget count returned something no template can draw/,
    ));

  test("text in the data adds no markup and no tap target: each size is filled again with markup in every text, and must come out with the same tags", async () => {
    const data = { text: "1 note", count: 1, latest: "Water the fern", notes: [{ text: "Water the fern" }, { text: "" }] };
    const fine = parseLayout(layoutOf(["small", `<p title="{{latest}}" class="a {{latest}}">{{latest}}</p>{{#notes}}<li>{{text}}</li>{{/notes}}{{^notes}}<i>none</i>{{/notes}}`]), ["small"]);
    assert.deepEqual([fine.errors, markupFromData(fine.layout!, data, ["small"])], [[], []]);
    // What the layout's own rules refuse, put past them: the comparison holds it too, per size.
    for (const html of ["<p class={{latest}}>x</p>", "<p {{latest}}>x</p>", "<{{latest}}>x"]) {
      assert.deepEqual(markupFromData({ css: "", templates: { small: html, large: "<p>{{latest}}</p>" } }, data, ["small", "large"]), ["at small, text in the data became markup: a value may stand only in the layout's text or inside a quoted attribute value"], html);
    }
    // A long list of short texts: its own markup is far under a widget's size, the marked copy far over it. The
    // marked copy is only read for its tags, so the size isn't held against it, and where data would become markup
    // the line is still about that.
    const rows = { text: "400 rows", rows: Array.from({ length: 400 }, (_, i) => ({ a: `${i}`, b: "x", c: "y" })) };
    const long = parseLayout(layoutOf(["small", `{{#rows}}<p title="{{b}}">{{a}} {{c}}</p>{{/rows}}`]), ["small"]);
    assert.ok(ownViews(long.layout!, rows, ["small"]).small!.html.length < OWN_MAX / 2);
    assert.deepEqual([long.errors, markupFromData(long.layout!, rows, ["small"])], [[], []]);
    assert.deepEqual(markupFromData({ css: "", templates: { small: "{{#rows}}<p class={{b}}>{{a}}</p>{{/rows}}" } }, rows, ["small"]), ["at small, text in the data became markup: a value may stand only in the layout's text or inside a quoted attribute value"]);
    // A build says it has looked: both of the fixture's own widgets, on their tests' data.
    const built = await installFrom(t.platform, join(FIXTURES, "own-widget"));
    assert.match(built.log.join("\n"), /its own widgets fill with their tests' data, and text in it stays text: notes, hostile/);
  });
});

describe("a tool's own widget: the check's sheet", () => {
  let t: ReturnType<typeof setup>;
  afterEach(() => t.cleanup());
  const png = Buffer.from("png");

  test("the sheet gets each widget its tool draws, filled for every size it offers, beside the cards; what it finds fails the build", async () => {
    const seen: VisualWidget[][] = [];
    let found: string[] = [];
    t = setup({ attempts: 1, visualCheck: async (req) => (req.widgets && seen.push(req.widgets), { errors: req.widgets ? found : [], screenshot: png, screenshotDark: png }) });
    const built = await installFrom(t.platform, join(FIXTURES, "own-widget"));
    assert.match(built.log.join("\n"), /widgets render in every size/);
    const [sheet] = seen;
    assert.deepEqual(sheet.map((w) => [w.name, w.layout ?? null, w.sizes.join()]), [["notes", "ui/widgets/notes.html", "strip,small,medium,large"], ["hostile", "ui/widgets/hostile.html", "small"], ["count", null, "small"]]);
    const notes = sheet[0].view as Record<string, { template: string; html: string; css: string }>;
    assert.deepEqual(Object.keys(notes), ["strip", "small", "medium", "large"]);
    assert.ok(Object.values(notes).every((v) => v.template === "own" && /class="n/.test(v.html) && /\.n \{/.test(v.css)), JSON.stringify(notes).slice(0, 300));
    assert.equal((sheet[2].view as { template: string }).template, "stat");
    // What the sheet says is the build's failure, in the sheet's words.
    found = ["widget Notes, strip: the text \"2\" is under the tool's icon. Keep the top right 36 × 36 px free at this size: Hewn puts the tool's icon there."];
    const copy = fixtureCopy((_dir, m) => ((m.id = "own-widget-two"), (m.name = "Own Widget Two")));
    await assert.rejects(installFrom(t.platform, copy.dir), /widgets didn't render cleanly:\s+- widget Notes, strip: the text "2" is under the tool's icon\. Keep the top right 36 × 36 px free at this size/).finally(copy.remove);
  });

  // Garmin Trend's and Todoist Today's pages read their service as they open; the check refuses the call, and the app
  // keeps that it couldn't be read. A new install's widgets never show that line, so the check's sheet doesn't either.
  for (const [app, connection, widget] of [["garmin-trend", "garmin", "trend"], ["todoist-today", "todoist", "today"]])
    test(`${app}: the widgets are filled from the sample data as it was before the page was drawn on it, whatever the page writes as it opens (#979)`, async () => {
      const seen: VisualWidget[][] = [];
      let opened = 0;
      t = setup({
        attempts: 1,
        visualCheck: async (req) => {
          if (req.widgets) seen.push(req.widgets);
          else {
            opened++;
            await req.invoke({ operation: "refresh", operationVersion: 1, input: {} });
          }
          return { errors: [], screenshot: png, screenshotDark: png };
        },
      });
      const seeds = join(import.meta.dirname, "..", "seeds");
      await installFrom(t.platform, join(seeds, connection));
      const built = await installFrom(t.platform, join(seeds, app));
      assert.equal(opened, 2, "drawn empty and with its sample data");
      assert.match(built.log.join("\n"), /its own widgets fill with the sample data/);
      const drawn = seen[0].find((w) => w.name === widget)!.view as Record<string, { html: string }>;
      assert.deepEqual(Object.keys(drawn), ["small", "medium", "large"]);
      for (const [size, v] of Object.entries(drawn)) assert.doesNotMatch(v.html, /couldn.t be read/, size);
    });

  test("a changed layout file alone is a changed widget: the sheet is drawn again; in Auto Mode it goes live without waiting, on Checking required it waits", async () => {
    let sheets = 0;
    t = setup({ attempts: 1, visualCheck: async (req) => (req.widgets && sheets++, { errors: [], screenshot: png, screenshotDark: png }) });
    await installFrom(t.platform, join(FIXTURES, "own-widget"));
    assert.equal(sheets, 1);
    const change = async (edit: (ws: string) => void) => {
      t.queue(edit);
      return t.platform.settle((await t.platform.modify(t.claude, { capabilityId: "own-widget", request: "change" })).buildId);
    };
    const restyle = (to: string) => (ws: string) => editText(join(ws, "ui/widgets/notes.html"), (x) => x.replace(/\.n b \{ font-size: \d+px;/, `.n b { font-size: ${to};`));
    t.platform.updateAgent(USER, t.claude.id, { approvalMode: "live" });
    const live = await change(restyle("24px"));
    assert.equal(live.status, "promoted", live.log.join("\n"));
    assert.equal(sheets, 2, "its layout changed: drawn again");
    assert.match(live.log.join("\n"), /its own widgets fill with their tests' data, and text in it stays text: notes, hostile/);
    const liveLayout = (await t.platform.pack(t.claude, { kind: "modify", capabilityId: "own-widget" })).files.find((f) => f.path === "ui/widgets/notes.html");
    assert.match(liveLayout!.content, /\.n b \{ font-size: 24px;/);
    // A change that touches no widget and no layout draws no sheet.
    const reworded = await change((ws) => editText(join(ws, "capability.json"), (x) => x.replace('"purpose": "', '"purpose": "Reworded. ')));
    assert.equal(reworded.status, "promoted", reworded.log.join("\n"));
    assert.equal(sheets, 2);
    assert.match(reworded.log.join("\n"), /its own widgets fill with their tests' data, and text in it stays text: notes, hostile/, "filled on every build");
    t.platform.updateAgent(USER, t.claude.id, { approvalMode: "wait" });
    const held = await change(restyle("26px"));
    assert.equal(held.status, "review", held.log.join("\n"));
    assert.equal(sheets, 3);
  });
});

// On every machine with a browser: the frame measures in the fit's own fonts (Arial, or Liberation Sans on Linux,
// where CI runs), so what it finds is the same everywhere.
describe("a tool's own widget: the check's sheet, in a real browser", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup({ attempts: 1, visualCheck: chromiumCheck(browser) })));
  afterEach(() => t.cleanup());
  const ALL = ["strip", "small", "medium", "large"];
  const data = { text: "2 notes", count: 2, latest: "Water the fern", notes: [{ text: "Call the plumber about the kitchen tap before Friday, and ask about the boiler" }, { text: "Water the fern" }] };
  const fixtureLayout = (name: string, sizes: string[]) => parseLayout(readFileSync(join(FIXTURES, "own-widget/ui/widgets", `${name}.html`), "utf8"), sizes).layout!;
  /** A widget on the sheet: a layout of one template, used at every size asked for. */
  const own = (name: string, css: string, html: string, sizes = ["small"]): VisualWidget => {
    const read = parseLayout(`<style>${css}</style>${sizes.map((s) => `<template data-size="${s}">${html}</template>`).join("")}`, sizes);
    assert.deepEqual(read.errors, [], name);
    return { name, title: name, sizes, view: ownViews(read.layout!, data, sizes), layout: `ui/widgets/${name}.html` };
  };
  const sheet = async (widgets: VisualWidget[]) => {
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets } as any);
    assert.equal(r.skipped, undefined);
    assert.equal(r.notes, undefined, "the fit's fonts are here: it's measured");
    return r;
  };
  /** The sheet's findings about one widget, without the console's prefix. */
  const about = (errors: string[], name: string) => errors.filter((e) => e.includes(`widget ${name}, `)).map((e) => e.replace(/^console\.error: widget /, ""));

  test("it is drawn at every size it offers, light and dark, beside a card, and passes", { skip }, async () => {
    const r = await sheet([
      { name: "notes", title: "Notes", sizes: ALL, view: ownViews(fixtureLayout("notes", ALL), data, ALL), layout: "ui/widgets/notes.html" },
      { name: "count", title: "Count", sizes: ["small"], view: { template: "stat", value: 2, caption: "notes" } },
    ]);
    assert.deepEqual(r.errors, []);
    assert.deepEqual([r.screenshot!.subarray(1, 4).toString(), r.screenshotDark!.subarray(1, 4).toString()], ["PNG", "PNG"]);
    assert.ok(!r.screenshot!.equals(r.screenshotDark!), "the dark picture is another picture");
  });

  test("what Hewn leaves out of a layout fails it, named for the builder with the file: a handler, a link, a form, an outside address; and a script or a frame, should one ever get as far as the frame", { skip }, async () => {
    // The layout check lets no <script> or <iframe> into a template; this view is handed to the sheet as it is.
    const raw = { small: { template: "own" as const, html: `<div><script>window.pwned = 1</script><iframe src="http://outside.test/f"></iframe><button>b</button><p>kept</p></div>`, css: "" } };
    const r = await sheet([
      { name: "hostile", title: "Hostile", sizes: ["small"], view: ownViews(fixtureLayout("hostile", ["small"]), data, ["small"]), layout: "ui/widgets/hostile.html" },
      { name: "raw", title: "Raw", sizes: ["small"], view: raw, layout: "ui/widgets/raw.html" },
    ]);
    assert.equal(r.errors.length, 2, r.errors.join("\n"));
    const [said] = about(r.errors, "Hostile");
    assert.match(said, /^Hostile, small: a widget runs no script, takes no link, form or frame, and loads nothing from outside\. Take out of ui\/widgets\/hostile\.html: /);
    for (const part of ["the CSS: it names an outside address", "onclick on <div>", "src on <img>", "onerror on <img>", "<a>", "<link>", "<meta>", "<form>", "<image>"]) assert.ok(said.includes(part), `${part}: ${said}`);
    assert.deepEqual(about(r.errors, "Raw"), ["Raw, small: a widget runs no script, takes no link, form or frame, and loads nothing from outside. Take out of ui/widgets/raw.html: <script>, <iframe>, <button>"]);
  });

  test("a cover in a data URL, bigger than the markup may be, is drawn in the frame: the sheet passes, and the picture is there", { skip }, async () => {
    const css = `.c { box-sizing: border-box; height: 100%; padding: 40px 12px 12px; display: flex; gap: 8px; } .c img { width: 60px; height: 90px; object-fit: cover; }`;
    const html = `<div class="c">{{#image}}<img src="{{image}}" alt="">{{/image}}<p>{{title}}</p></div>`;
    const draw = (image: string) => {
      const read = parseLayout(`<style>${css}</style><template data-size="small">${html}</template>`, ["small"]);
      return { name: "cover", title: "Cover", sizes: ["small"], view: ownViews(read.layout!, { title: "A book", image }, ["small"], undefined, true), layout: "ui/widgets/cover.html" } as VisualWidget;
    };
    const withCover = await sheet([draw(pngData())]);
    assert.deepEqual(withCover.errors, []);
    const without = await sheet([draw("")]);
    assert.ok(!withCover.screenshot!.equals(without.screenshot!), "the cover is drawn: the picture differs from one without it");
    // An SVG in a data URL, not base64, draws as it did in 2.8.
    const svg = await sheet([draw(`data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="60" height="90" fill="#c03"/></svg>`)}`)]);
    assert.deepEqual(svg.errors, []);
    assert.ok(!svg.screenshot!.equals(without.screenshot!), "the SVG is drawn");
  });

  test("CSS that names the page around the layout (html, body, :root) fails, named, whether it styles it or starts from it; a rule that names nothing of it passes", { skip }, async () => {
    const box = `.c { box-sizing: border-box; height: 100%; padding: 40px 12px 12px; } .c p { margin: 0; }`;
    const html = `<div class="c"><p>{{count}} notes</p></div>`;
    const r = await sheet([
      own("root", `:root { --ink: #333; } html, body { margin: 4px; } @media (min-width: 1px) { body .c { color: var(--ink); } body { padding: 0; } } ${box}`, html),
      own("from", `html[data-theme="dark"] .c { color: #eee; } :root .c p { font-weight: 600; } ${box}`, html),
      own("fine", `* { box-sizing: border-box; } .c { color: light-dark(#333, #eee); } .body, #html { margin: 0; } ${box}`, html),
    ]);
    assert.deepEqual(about(r.errors, "root"), [`root, small: a widget's CSS styles the layout's own elements, not html, body or :root. Take out of ui/widgets/root.html: the CSS's rule for ":root", the CSS's rule for "html, body", the CSS's rule for "body .c", the CSS's rule for "body"`], r.errors.join("\n"));
    assert.deepEqual(about(r.errors, "from"), [`from, small: a widget's CSS styles the layout's own elements, not html, body or :root. Take out of ui/widgets/from.html: the CSS's rule for "html[data-theme=\"dark\"] .c", the CSS's rule for ":root .c p"`], r.errors.join("\n"));
    assert.deepEqual(about(r.errors, "fine"), [], r.errors.join("\n"));
  });

  test("content cut off at an offered size fails that size; where it fits, it passes", { skip }, async () => {
    const r = await sheet([own("tall", ".t { padding: 10px 40px 10px 12px; font-size: 15px; } .t p { margin: 0 0 8px; }", `<div class="t">{{#notes}}<p>{{text}}</p>{{/notes}}</div>`, ["small", "large"])]);
    assert.deepEqual(about(r.errors, "tall"), ["tall, small: the content doesn't fit. Show less at this size, or don't offer it."], r.errors.join("\n"));
  });

  test("the fit is measured in the fit's own fonts, whatever the CSS says of fonts and however it says it", { skip }, async () => {
    // In a font as wide as this machine's monospace the line would be cut off; in the fit's it isn't.
    const line = "i".repeat(30);
    const box = "#w .t { padding: 10px; } #w .t p { margin: 0; white-space: nowrap; font-size: 12px; }";
    const cases: [name: string, css: string, html: string][] = [
      ["wide", "#w .t { padding: 10px; } #w .t p { margin: 0; white-space: nowrap; font: 12px monospace !important; }", `<div class="t"><p>${line}</p></div>`],
      // In the layout's own style attribute, which no rule in a stylesheet wins over.
      ["attribute", box, `<div class="t"><p style="font: 12px monospace !important">${line}</p></div>`],
      // In a cascade layer the tool's CSS opens or joins: one of the fit's name, and the design system's.
      ["layer", `@layer fit { #w .t p.x { font-family: monospace !important; } } ${box}`, `<div class="t"><p class="x">${line}</p></div>`],
      ["hewn", `@layer hewn { #w .t p.x { font-family: monospace !important; } } ${box}`, `<div class="t"><p class="x">${line}</p></div>`],
      // On text the CSS writes itself.
      ["before", `${box} #w .t p::before { content: "${line}"; font-family: monospace !important; }`, `<div class="t"><p></p></div>`],
    ];
    const r = await sheet(cases.map(([name, css, html]) => own(name, css, html)));
    for (const [name] of cases) assert.deepEqual(about(r.errors, name), [], `${name}: ${r.errors.join("\n")}`);
  });

  test("the corner Hewn keeps for the tool's icon: text, a picture, a drawing or a box there fails, each named; what fills the widget, is cut off before it or stands below it passes; dark is held to it too", { skip }, async () => {
    const keep = "Keep the top right 36 × 36 px free at this size: Hewn puts the tool's icon there.";
    const cases: [name: string, css: string, html: string, found: string | null, where?: string][] = [
      ["text", ".t { padding: 10px; text-align: right; } .t p { margin: 0; }", `<div class="t"><p>{{count}} notes</p></div>`, `the text "2 notes" is`],
      ["picture", ".t { padding: 10px; text-align: right; }", `<div class="t"><img alt="" width="24" height="24" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div>`, "a picture (<img>) is"],
      ["drawing", ".t { height: 100%; } svg { display: block; }", `<div class="t"><svg viewBox="0 0 150 150" width="150" height="150"><circle cx="135" cy="18" r="10" fill="currentColor"/></svg></div>`, "a drawing (<svg>) is"],
      ["band", ".band { height: 30px; background: var(--accent); }", `<div class="band"></div>`, `a box (<div class="band">) is`],
      ["rule", ".row { height: 20px; border-bottom: 1px solid var(--border); }", `<div class="row"></div>`, `a box (<div class="row">) is`],
      ["both", ".t { padding: 10px; text-align: right; background: var(--accent); height: 20px; } .t p { margin: 0; }", `<div class="t"><p>{{count}}</p></div>`, `the text "2", a box (<div class="t">) are`],
      ["dark-only", ".t { padding: 10px; } .d { display: none; margin: 0; text-align: right; } [data-theme=dark] .d { display: block; }", `<div class="t"><p class="d">after dark</p></div>`, `the text "after dark" is`, ", in dark"],
      // A background and a border that fill the widget, a long title cut short before the corner, a drawing and a rule below it.
      ["free", ".t { box-sizing: border-box; height: 100%; padding: 12px; background: var(--accent-soft, #234); border: 1px solid var(--border); } .t p { margin: 0 0 12px; padding-right: 26px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .t hr { margin: 0 0 8px; border: 0; border-top: 1px solid var(--border); } svg { display: block; margin-left: auto; }", `<div class="t"><p>{{#notes}}{{text}} {{/notes}}</p><hr><svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg></div>`, null],
      // Hidden things draw nothing.
      ["unseen", ".t { padding: 10px; text-align: right; } .t p { margin: 0; visibility: hidden; } .t i { opacity: 0; }", `<div class="t"><p>{{latest}}</p><i>{{count}}</i></div>`, null],
      // So does what stands in a see-through box: its own opacity is 1, the box around it hides it.
      ["see-through", ".t { padding: 10px; text-align: right; opacity: 0; } .t span { background: var(--accent); }", `<div class="t"><span>{{count}} notes</span></div>`, null],
    ];
    const r = await sheet(cases.map(([name, css, html]) => own(name, css, html)));
    // What light and dark both show is said once, as light said it; what only dark shows says where.
    for (const [name, , , found, where = ""] of cases) assert.deepEqual(about(r.errors, name), found ? [`${name}, small${where}: ${found} under the tool's icon. ${keep}`] : [], name);
  });

  test("Habits' own widget keeps the icon corner free on every day: the longest weekday with the widest dates, and long names", { skip }, async () => {
    // Hewn's check runs on the day a tool is installed: a date that's wider than the corner allows fails the install.
    const layout = parseLayout(readFileSync(join(FIXTURES, "../../seeds/habits/ui/widgets/today.html"), "utf8"), ALL).layout!;
    // Version 2 takes plain dates and writes them in the owner's language (ABI 2.9): a week of September 2027 (each
    // weekday, in the widest month), and days in May, November and January, in US and British English.
    const dates = ["2027-09-20", "2027-09-21", "2027-09-22", "2027-09-23", "2027-09-24", "2027-09-25", "2027-09-26", "2026-05-28", "2026-11-30", "2027-01-01"];
    const week = (date: string) => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${date}T00:00:00Z`) - (6 - i) * 86_400_000).toISOString().slice(0, 10));
    const habit = (id: number, name: string, done: boolean, streak: number) => ({ id, name, done, streak, days: Array.from({ length: 7 }, (_, i) => ({ c: i === 6 ? (done ? "on live" : "now") : "on" })) });
    const habits = [habit(1, "Stretch for ten minutes before breakfast every day", true, 120), habit(2, "Read to the kids", false, 0), habit(3, "No phone after 22:00", true, 9)];
    const links = (n: number) => Array.from({ length: n }, (_, i) => ({ on: i < 2 }));
    const widgets: VisualWidget[] = [];
    for (const locale of ["en-US", "en-GB"])
      for (const date of dates) {
        const data = { text: "", date, count: 2, total: 3, all: false, chain: true, links4: links(3), links6: links(3), links10: links(3), links16: links(3), next: { id: 2, name: habits[1].name }, four: habits, five: habits, more: 0, axis: week(date).map((day) => ({ day, today: day === date })) };
        const view = ownViews(layout, data, ALL, { timeZone: "UTC", locale });
        assert.doesNotMatch(JSON.stringify(view), /<time [^>]*><\/time>/, "every date is written");
        widgets.push({ name: `habits ${locale} ${date}`, title: "Habits", sizes: ALL, view, layout: "ui/widgets/today.html" });
      }
    const r = await sheet(widgets);
    assert.deepEqual(r.errors, []);
  });

  test("the other Official Tools' own widgets keep the icon corner free with their widest heads: big counts, Today, a long page number, a week's km", { skip }, async () => {
    const layoutOf = (id: string, file: string, sizes: string[]) => parseLayout(readFileSync(join(FIXTURES, `../../seeds/${id}/ui/widgets/${file}.html`), "utf8"), sizes).layout!;
    const SM = ["small", "medium"];
    const widgets: VisualWidget[] = [];
    const add = (id: string, file: string, sizes: string[], label: string, data: Record<string, unknown>) =>
      widgets.push({ name: `${id} ${label}`, title: id, sizes, view: ownViews(layoutOf(id, file, sizes), data, sizes), layout: `ui/widgets/${file}.html` });
    for (const count of [1, 12, 128]) add("plant-log", "due", SM, `${count} due`, { any: true, count, needs: count === 1 ? "needs water" : "need water", three: [], five: [], allgood: "" });
    add("plant-log", "due", SM, "all watered", { any: true, count: 0, three: [], five: [], allgood: "Next: the Monstera on Wednesday 30 September" });
    for (const days of [0, 1, 88, 364]) {
      const next = { days, unit: days === 1 ? "day" : "days", who: "Grandma Margaretha", what: "Turns 100 on Wednesday", status: "Nothing yet", cls: "g-none", when: "" };
      add("gift-ideas", "upcoming", ["small"], `in ${days}`, { any: true, empty: "", next, ribbon: [], three: [next], four: [next] });
    }
    for (const count of [1, 128, 1234]) add("issue-tracker", "attention", SM, `${count} need you`, { count, word: count === 1 ? "needs you" : "need you", mMore: `+${count} more`, top: null, m: [] });
    for (const [percent, page] of [[100, 0], [0, 880], [0, 1234], [0, 9999], [0, 99999]]) {
      const first = { title: "The Left Hand of Darkness", author: "Ursula K. Le Guin", cloth: 1, counted: percent > 0, percent, page, left: "" };
      add("reading-list", "nightstand", ["small"], `${percent}% page ${page}`, { count: 1, first, others: [], also: "", more: 0 });
    }
    // Running Log's week: the widest km it writes (one decimal under 100 km, whole from there), many runs, and a long last run.
    const days = (today: number) => [4, 0, 10.2, 0, 7.3, 21.1, 5].map((km, i) => ({ letter: "MTWTFSS"[i], run: km > 0, h: km > 0 ? Math.max(6, Math.round((km / 21.1) * 100)) : 0, today: i === today }));
    for (const [km, runs] of [["99.9", "1 run"], ["188", "14 runs"], ["1234", "128 runs"]]) add("running-log", "week", SM, `${km} km`, { text: "", count: 2, km, runs, days: days(6), last: { km: "42.2", pace: "10:59" } });
    add("running-log", "week", SM, "no runs this week", { text: "", count: 0, km: "0.0", runs: "0 runs", days: days(0).map((d) => ({ ...d, run: false, h: 0 })), last: { km: "123", pace: "12:34" } });
    const r = await sheet(widgets);
    assert.deepEqual(r.errors.filter((e) => e.includes("under the tool's icon")), []);
  });

  test("Garmin Trend's and Todoist Today's widgets fit in every size when the service couldn't be read and the sample data is kept, as Home shows them (#979)", { skip }, async () => {
    const seeds = join(import.meta.dirname, "..", "seeds");
    const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
    for (const app of ["garmin-trend", "todoist-today"]) {
      const m = json(join(seeds, app, "capability.json"));
      const connection = m.requires.capabilities[0].id as string;
      await installFrom(t.platform, join(seeds, connection));
      await installFrom(t.platform, join(seeds, app));
      for (const s of json(join(seeds, connection, "capability.json")).requires.secrets) t.platform.setSecret(USER, connection, s.name, "test0secret0only");
      t.platform.approveGrants(USER, connection);
      t.platform.approveGrants(USER, app);
      for (const c of json(join(seeds, app, "sample", "calls.json"))) await t.platform.invoke(USER, { capabilityId: app, operation: c.operation, input: c.input ?? {} });
      // The service answers nothing: the app keeps its data and that it couldn't be read.
      const real = globalThis.fetch;
      globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
      try {
        await t.platform.invoke(USER, { capabilityId: app, operation: "refresh", input: {} });
      } finally {
        globalThis.fetch = real;
      }
      const w = m.widgets[0];
      const [operation, version] = w.operation.split("@");
      const data = (await t.platform.invoke(USER, { capabilityId: app, operation, operationVersion: Number(version), input: {} })).result as { failed: boolean };
      assert.equal(data.failed, true, app);
      const read = parseLayout(readFileSync(join(seeds, app, w.layout), "utf8"), w.sizes);
      const r = await sheet([{ name: w.name, title: w.title, sizes: w.sizes, view: ownViews(read.layout!, data, w.sizes), layout: w.layout }]);
      assert.deepEqual(r.errors, [], app);
    }
  });

  test("a real build: the fixture's hostile widget fails it; without it the tool goes live with its sheet kept; Reading List's own widget passes", { skip }, async () => {
    await assert.rejects(installFrom(t.platform, join(FIXTURES, "own-widget")), /widgets didn't render cleanly:\s+- console\.error: widget Hostile, small: a widget runs no script[^\n]*Take out of ui\/widgets\/hostile\.html/);
    const copy = fixtureCopy((dir, m) => {
      m.widgets = m.widgets.filter((w: { name: string }) => w.name !== "hostile");
      rmSync(join(dir, "ui/widgets/hostile.html"));
    });
    try {
      const built = await installFrom(t.platform, copy.dir);
      assert.match(built.log.join("\n"), /widgets render in every size \(screenshot attached\)/);
      assert.equal(readFileSync(join(t.home.root, "blobs", "screenshots", `${built.buildId}.png`)).subarray(1, 4).toString(), "PNG");
    } finally {
      copy.remove();
    }
    const shelf = await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "reading-list"));
    assert.match(shelf.log.join("\n"), /its own widgets fill with the sample data, and text in it stays text: nightstand[\s\S]*widgets render in every size \(widget sheet attached, with the sample data\)/);
  });
});

describe("a tool's own widget: what its CSS may name", () => {
  test("an outside address is seen however it is written; one inside the widget, or an image it carries, is fine", async () => {
    const { pointsOut } = (await import(new URL("../packages/ui/src/widget-own.js", import.meta.url).href)) as { pointsOut: (css: string) => boolean };
    for (const css of [
      ".a { background: url(http://outside.test/a.png); }",
      '.a { background: URL( "//outside.test/a.png" ); }',
      "@import 'http://outside.test/a.css';",
      // CSS reads an escape as the character it stands for.
      ".a { background: \\75 rl(http://outside.test/a.png); }",
      ".a { background: u\\72l(http://outside.test/a.png); }",
      ".a { background: \\000075\\000072\\00006c(http://outside.test/a.png); }",
      "@\\69mport 'http://outside.test/a.css';",
      "@im\\port 'http://outside.test/a.css';",
      '.a { background: image-set("http://outside.test/a.png" 1x); }',
    ])
      assert.equal(pointsOut(css), true, css);
    for (const css of [".a { fill: url(#shade); color: red; }", ".a { background: url(data:image/png;base64,AAAA); }", ".a::before { content: \"\\2014\"; }", ".curl { width: 10px; }"]) assert.equal(pointsOut(css), false, css);
  });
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
  // As a browser on the web client's address asks: to the loopback, with that address as Host. A browser knows
  // hewn.localhost by itself; a machine's own resolver may not (macOS in CI), so the name is never looked up here.
  const get = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    new Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>((ok, fail) => {
      const { port, host } = new URL(web);
      const r = request({ host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { host, ...init.headers } }, (m) => {
        let body = "";
        m.setEncoding("utf8");
        m.on("data", (c) => (body += c));
        m.on("end", () => ok({ status: m.statusCode ?? 0, headers: { get: (name) => [m.headers[name]].flat()[0] ?? null }, text: async () => body }));
      });
      r.on("error", fail);
      r.end();
    });

  test("one page with no data, for anyone: only Hewn's two scripts run in it, nothing loads from outside, and only the web client frames it", async () => {
    const r = await get("/widget-frame");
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
    assert.notEqual((await get("/widget-frame", { method: "POST" })).status, 200);
  });

  test("its scripts are Hewn's files, served to the frame's own origin", async () => {
    for (const name of ["widget-frame.js", "widget-own.js"]) {
      const r = await get(`/_platform/${name}`, { headers: { origin: "null" } });
      assert.equal(r.status, 200, name);
      assert.match(r.headers.get("content-type") ?? "", /javascript/);
      assert.equal(r.headers.get("access-control-allow-origin"), "*");
    }
    assert.match(await (await get("/_platform/widget-frame.js")).text(), /import \{ drawOwn, inCorner, measure, reveal, tapBoxes \} from "\.\/widget-own\.js";/);
  });

  test("the page and its three files are cheap to ask for again: each has an ETag, a second request that names it is a 304 with no body and the same headers, and the browser still asks every time (#381)", async () => {
    for (const path of ["/widget-frame", "/_platform/ui.css", "/_platform/widget-frame.js", "/_platform/widget-own.js"]) {
      const first = await get(path);
      const etag = first.headers.get("etag")!;
      assert.equal(first.status, 200, path);
      assert.match(etag, /^"[0-9a-f]{32}"$/, path);
      // The browser may keep it, and asks whether it changed before each use: a new Hewn's file shows on the next load.
      assert.equal(first.headers.get("cache-control"), "no-cache", path);
      assert.ok((await first.text()).length > 100, path);
      for (const named of [etag, `W/${etag}`, `"other", ${etag}`]) {
        const again = await get(path, { headers: { "if-none-match": named } });
        assert.equal(again.status, 304, `${path} asked with ${named}`);
        assert.equal(await again.text(), "", path);
        // What the frame is held to goes with a 304 as with the page: the browser keeps the headers of the answer it has.
        for (const name of ["etag", "cache-control", "content-security-policy", "access-control-allow-origin", "x-content-type-options", "referrer-policy"]) assert.equal(again.headers.get(name), first.headers.get(name), `${path}: ${name}`);
      }
      // Another file's ETag, or one from before an upgrade, gets the file.
      const other = await get(path, { headers: { "if-none-match": '"0123456789abcdef0123456789abcdef"' } });
      assert.deepEqual([other.status, other.headers.get("etag"), (await other.text()).length > 100], [200, etag, true], path);
    }
  });

  test("the web client's own files are cheap to ask for again too, and the ones past the session check are the browser's alone; the page itself, which carries the session's cookie, is never kept (#381)", async () => {
    const signed = await get(`/auth?ticket=${t.platform.createWebTicket(USER)}`);
    // The session's cookie (the first the sign-in sets): the files past the public few are for a signed-in browser.
    const cookie = String(signed.headers.get("set-cookie") ?? "").split(";")[0];
    assert.ok(cookie.includes("="), `the sign-in set no cookie: ${cookie}`);
    for (const path of ["/app.css", "/kit.js", "/app.js", "/boot.js", "/app/home.js"]) {
      const first = await get(path, { headers: { cookie } });
      const etag = first.headers.get("etag")!;
      assert.equal(first.status, 200, path);
      assert.match(etag ?? "", /^"[0-9a-f]{32}"$/, path);
      // app.css is one of the few files served before the sign-in; the rest only to a signed-in browser.
      assert.equal(first.headers.get("cache-control"), path === "/app.css" ? "no-cache" : "private, no-cache", path);
      const again = await get(path, { headers: { cookie, "if-none-match": etag } });
      assert.deepEqual([again.status, await again.text()], [304, ""], path);
      for (const name of ["content-security-policy", "x-content-type-options", "cache-control"]) assert.equal(again.headers.get(name), first.headers.get(name), `${path}: ${name}`);
    }
    for (const path of ["/", "/index.html"]) {
      const page = await get(path, { headers: { cookie } });
      assert.deepEqual([page.status, page.headers.get("cache-control"), page.headers.get("etag")], [200, "no-store", null], path);
    }
  });

  test("an upgrade shows at once: a file whose bytes changed has another ETag, and the ETag a browser holds from before gets the new file", async () => {
    let bytes = new TextEncoder().encode(".a { color: red }");
    const host = { asset: async () => bytes } as unknown as Parameters<typeof platformAsset>[0];
    const ask = (etag?: string) => platformAsset(host, "/_platform/ui.css", new Request("http://hewn.localhost/_platform/ui.css", { headers: etag ? { "if-none-match": etag } : {} }));
    const before = (await ask())!.headers.get("etag")!;
    assert.equal((await ask(before))!.status, 304);
    bytes = new TextEncoder().encode(".a { color: blue }");
    const after = (await ask(before))!;
    assert.deepEqual([after.status, await after.text()], [200, ".a { color: blue }"]);
    assert.notEqual(after.headers.get("etag"), before);
  });

  test("the web client may frame that page and nothing else new", async () => {
    const csp = (await get("/")).headers.get("content-security-policy") ?? "";
    assert.match(csp, new RegExp(`frame-src ${web}/apps/ ${web}/tools/ ${web}/try/ ${web}/widget-frame;`));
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

  test("widgets_show gives the model its plain words, and a text card for a page that gets no drawing: no markup in either", async () => {
    await t.platform.invoke(USER, { capabilityId: "own-widget", operation: "add", input: { text: "Water the fern" } });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl(server)), { requestInit: { headers: { Authorization: `Bearer ${TOKENS.codex}` } } }));
    const r: any = await client.callTool({ name: "widgets_show", arguments: { capabilityId: "own-widget", widget: "notes" } });
    assert.equal(r.isError, undefined);
    assert.equal(r.content[0].text, "Notes\n1 notes, the latest: Water the fern");
    assert.deepEqual(r.structuredContent.view, { template: "text", text: "1 notes, the latest: Water the fern" });
    assert.doesNotMatch(JSON.stringify({ content: r.content, structuredContent: r.structuredContent }), /<div|class=|box-sizing/);
    // Long words: the model reads all of them, the card holds what a text card may.
    const long = `A note that goes on. ${"More of it. ".repeat(60)}The end.`;
    await t.platform.invoke(USER, { capabilityId: "own-widget", operation: "add", input: { text: long } });
    const more: any = await client.callTool({ name: "widgets_show", arguments: { capabilityId: "own-widget", widget: "notes" } });
    assert.equal(more.content[0].text, `Notes\n2 notes, the latest: ${long}`);
    assert.equal(more.structuredContent.view.text.length, 280);
    assert.match(more.structuredContent.view.text, /^2 notes, the latest: A note that goes on\. .*…$/);
  });
});
