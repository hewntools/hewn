// SPDX-License-Identifier: AGPL-3.0-or-later
// Taps in a widget its tool draws (hewn #266): what a layout may write (run, open, show), what a filled view keeps
// (a table of taps, the markup only their ids), what Hewn runs for a tap, and what the check holds a tap to. Home's
// buttons over the tap targets are in the e2e.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, test } from "node:test";
import { chromiumCheck, findBrowser } from "@hewntools/cli/visual.ts";
import { USER, WEB_USER } from "@hewntools/core/auth.ts";
import type { VisualWidget } from "@hewntools/core/ports.ts";
import { markupFromData, type OwnTap, type OwnWidgetView, ownViews, parseLayout, TAPS_MAX, tapsPast } from "@hewntools/core/widgets.ts";
import { editText, FIXTURES, installFrom, serve, setup } from "./helpers.ts";

/** How many of a PNG's pixels are magenta (8-bit RGB or RGBA, not interlaced: the browser's screenshots). */
const magenta = (png: Buffer) => {
  let at = 8;
  let [w, h, type] = [0, 0, 0];
  const data: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const kind = png.toString("ascii", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") [w, h, type] = [body.readUInt32BE(0), body.readUInt32BE(4), body[9]];
    if (kind === "IDAT") data.push(body);
    at += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3;
  const row = w * bpp;
  const raw = inflateSync(Buffer.concat(data));
  const px = Buffer.alloc(row * h);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? px[y * row + x - bpp] : 0;
      const b = y ? px[(y - 1) * row + x] : 0;
      const c = x >= bpp && y ? px[(y - 1) * row + x - bpp] : 0;
      px[y * row + x] = (raw[y * (row + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]) & 255;
    }
  }
  let n = 0;
  for (let i = 0; i < px.length; i += bpp) if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] > 200) n++;
  return n;
};

const FIXTURE = join(FIXTURES, "widget-taps");
const small = (html: string) => parseLayout(`<template data-size="small">${html}</template>`, ["small"]);
/** A copy of the fixture, changed. */
function fixtureCopy(edit: (dir: string, m: Record<string, any>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "hewn-widget-taps-"));
  cpSync(FIXTURE, dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
  edit(dir, m);
  writeFileSync(join(dir, "capability.json"), JSON.stringify(m));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
const layoutIn = (dir: string, fn: (s: string) => string) => editText(join(dir, "ui/widgets/list.html"), fn);

describe("taps in a tool's own widget: what a layout may write", () => {
  test("a tap is one of three: run an operation with an input, open the tool's screen at a place, show a part of the widget", () => {
    const read = small(`<ul>{{#items}}<li><b data-run="toggle@1" data-input='{"id": {{id}}, "note": {{name}}, "on": true}'>{{name}}</b><i data-open="ui#item-{{id}}">open</i></li>{{/items}}</ul><u data-open="ui">all</u><s data-show="more-{{left}}">more</s>`);
    assert.deepEqual(read.errors, []);
    assert.deepEqual([read.layout!.runs, read.layout!.opens], [["toggle@1"], true]);
    // No tap: neither is set.
    assert.deepEqual([small("<p>{{name}}</p>").layout!.runs, small("<p>{{name}}</p>").layout!.opens], [undefined, undefined]);
  });

  test("what a tap runs is the layout's own words: no value in data-run, no second kind, an input only with an operation, and the host's own mark never", () => {
    const refused: [string, RegExp][] = [
      [`<p data-run="{{op}}">x</p>`, /data-run is written in the layout, not filled from data \(\{\{op\}\}\)/],
      [`<p data-run="toggle">x</p>`, /data-run="toggle" names an operation as name@version/],
      [`<p data-run="toggle@1" data-open="ui">x</p>`, /<p> has data-run and data-open: a tap does one thing/],
      [`<p data-input='{"id": 1}'>x</p>`, /data-input on <p> needs data-run, the operation it is the input of/],
      [`<p data-tap="0.00000000">x</p>`, /data-tap is the host's own mark: write data-run, data-open or data-show on <p>/],
      [`<p data-open="https://outside.test/">x</p>`, /data-open="https:\/\/outside\.test\/" is "ui" or "ui#place"/],
      [`<p data-open="{{where}}">x</p>`, /data-open="\{\{where\}\}" is "ui" or "ui#place"/],
      [`<p data-show="">x</p>`, /data-show names the id of the part it shows/],
      // Kept by a section, a tap is still read.
      [`<p {{#on}}data-run="toggle"{{/on}}>x</p>`, /data-run="toggle" names an operation as name@version/],
    ];
    for (const [html, why] of refused) assert.match(small(html).errors.join("\n"), why, html);
  });

  test("a tag's attributes are read one way: no way of writing a tag lets data add a key to a tap's input, and a name with a quote or a \"<\" in it is refused", () => {
    // What would add a key of its own, were it filled into an input as text and not as one JSON value.
    const data = { id: '1, "other": true' };
    const shapes: [what: string, html: string][] = [
      ["a quote in an attribute's name", `<p data-run="toggle@1" a'data-input='{"id": {{id}}}'>x</p>`],
      ["a double quote in an attribute's name", `<p data-run="toggle@1" a"data-input='{"id": {{id}}}'>x</p>`],
      ['a "<" in an attribute\'s name', `<p data-run="toggle@1" a<data-input='{"id": {{id}}}'>x</p>`],
      ["a no-break space in an attribute's name (no space to a browser)", `<p data-run="toggle@1" a\u00a0data-input='{"id": {{id}}}'>x</p>`],
      ["a vertical tab in an attribute's name (no space to a browser)", `<p data-run="toggle@1" a\u000bdata-input='{"id": {{id}}}'>x</p>`],
      ["a quote in a tag's name", `<p"data-run="toggle@1" x'data-input='{"id": {{id}}}'>x</p>`],
      ["a tag written inside an end tag's attribute", `<p>x</p x="<b data-run='toggle@1' data-input='{&quot;id&quot;: {{id}}}'>">`],
      ["a quote that never closes", `<p data-run="toggle@1" x='a data-input="{&quot;id&quot;: {{id}}}">x</p>`],
      ["a value without quotes that holds a quote", `<p data-run="toggle@1" x=a"b data-input='{"id": {{id}}}'>x</p>`],
    ];
    for (const [what, html] of shapes) {
      const read = small(html);
      if (!read.layout) continue;
      // It may be read: then its input holds the data as one value, or the tag has no input at all.
      for (const tap of ownViews(read.layout, data, ["small"]).small!.taps ?? []) if ("run" in tap) assert.ok(JSON.stringify(tap.input) === "{}" || JSON.stringify(tap.input) === JSON.stringify(data), `${what}: the tap's input is ${JSON.stringify(tap.input)}`);
    }
    const why = (n: number) => small(shapes[n][1]).errors.join("\n");
    assert.match(why(0), /an attribute's name holds no quote and no "<" \(a'data-input\): close the quote before it, or put a space there/);
    assert.match(why(1), /an attribute's name holds no quote and no "<" \(a"data-input\)/);
    assert.match(why(2), /an attribute's name holds no quote and no "<" \(a<data-input\)/);
    assert.match(why(5), /a tag's name holds no quote and no "<" \(p"data-run="toggle@1"\)/);
    assert.match(why(7), /x='… is never closed/);
    // A name a browser reads whole is no tap's attribute: the tag runs its operation with no input.
    for (const n of [3, 4]) assert.deepEqual(ownViews(small(shapes[n][1]).layout!, data, ["small"]).small!.taps!.map(({ id, ...tap }) => tap), [{ run: "toggle@1", input: {} }], shapes[n][0]);
  });

  test("random tags, 30,000 of them: the two readers of a template read each the same, and in none that is taken does data add a key to a tap's input", () => {
    const data = { id: '1, "other": true', s: true, t: false, n: '{"other": true}' };
    const parts = [
      ..." | | |\u00a0|\u000b|\n|\t|/|=|'|\"|<|>|`|a|x|b|data-input|data-run|data-open|data-show|data-tap|style|class".split("|"),
      ...`="toggle@1"|='{"id": {{id}}}'|="{&quot;id&quot;: {{id}}}"|='{"id": {{id}}, "k": 1}'|="{{n}}"|='{{n}}'|="ui#{{id}}"|="more"`.split("|"),
      ..."{{id}}|{{#s}}|{{/s}}|{{^t}}|{{/t}}|&quot;|</p|<b|<!--|-->|--!>|<!|<svg>|<title>|x=|a'|a\"".split("|"),
    ];
    // The same tags every run: a generator with a fixed start.
    let seed = 391;
    const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0), (seed >>> 8) % n);
    const whole = [JSON.stringify({}), JSON.stringify({ id: data.id }), JSON.stringify({ id: data.id, k: 1 })];
    let taken = 0;
    for (let k = 0; k < 30_000; k++) {
      let mid = "";
      for (let j = next(9) + 1; j > 0; j--) mid += parts[next(parts.length)];
      const html = next(2) ? `<p data-run="toggle@1" ${mid}>x</p>` : `<p data-run="toggle@1"${mid}>x</p><i ${mid}>y</i>`;
      const read = small(html);
      assert.ok(!read.errors.some((e) => e.includes("can be read two ways")), `the readers differ on ${JSON.stringify(html)}: ${read.errors.join("; ")}`);
      if (!read.layout) continue;
      taken++;
      for (const tap of ownViews(read.layout, data, ["small"]).small!.taps ?? []) if ("run" in tap) assert.ok(whole.includes(JSON.stringify(tap.input)), `${JSON.stringify(html)} gives a tap the input ${JSON.stringify(tap.input)}`);
    }
    assert.ok(taken > 2_000, `only ${taken} of the tags were taken: the test tries too little`);
  });

  test("a section keeps one attribute or another: every one of them is a tap of the layout's, and each is checked", () => {
    const either = small(`<p {{#done}}data-run="untick@1"{{/done}} {{^done}}data-run="tick@1" data-input='{"id": {{id}}}'{{/done}}>x</p>`);
    assert.deepEqual([either.errors, either.layout!.runs], [[], ["untick@1", "tick@1"]]);
    assert.match(small(`<p {{#done}}data-run="untick@1"{{/done}} {{^done}}data-run="tick"{{/done}}>x</p>`).errors.join("\n"), /data-run="tick" names an operation as name@version/);
    assert.match(small(`<p {{#done}}data-open="ui"{{/done}} {{^done}}data-open="https://outside.test/"{{/done}}>x</p>`).errors.join("\n"), /data-open="https:\/\/outside\.test\/" is "ui" or "ui#place"/);
    // Filled, the tap is the one its section kept.
    const filled = (done: boolean) => ownViews(either.layout!, { done, id: 7 }, ["small"]).small!.taps!.map(({ id, ...what }) => what);
    assert.deepEqual([filled(true), filled(false)], [[{ run: "untick@1", input: {} }], [{ run: "tick@1", input: { id: 7 } }]]);
  });

  test("a tap is read where a browser reads a tag: not in a comment, however the comment ends", () => {
    const runs = (html: string) => small(html).layout?.runs;
    assert.equal(runs(`<!-- <b data-run="a@1">x</b> --><p>x</p>`), undefined);
    assert.equal(runs(`<!-- <b data-run="a@1">x</b> --!><p>x</p>`), undefined);
    // "<!-->" and "<!--->" are whole comments: what follows is markup.
    assert.deepEqual(runs(`<!--><b data-run="a@1">x</b><!-- --><p>x</p>`), ["a@1"]);
    assert.deepEqual(runs(`<!---><b data-run="a@1">x</b><!-- --><p>x</p>`), ["a@1"]);
    assert.deepEqual(runs(`<!-- --!><b data-run="a@1">x</b><!-- --><p>x</p>`), ["a@1"]);
    // Filled, the same reading: the view's taps are those tags, and a tap in a comment is none.
    const taps = (html: string) => (ownViews(small(html).layout!, {}, ["small"]).small!.taps ?? []).map(({ id, ...what }) => what);
    assert.deepEqual(taps(`<!--><b data-run="a@1">x</b><!-- <i data-run="b@1">y</i> -->`), [{ run: "a@1", input: {} }]);
  });

  test("an input is a JSON object, with each value written bare: the host fills it in as JSON", () => {
    const refused: [string, RegExp][] = [
      [`<p data-run="toggle@1" data-input='[1]'>x</p>`, /data-input of toggle@1 isn't a JSON object/],
      [`<p data-run="toggle@1" data-input='{"id": }'>x</p>`, /data-input of toggle@1 isn't a JSON object/],
      [`<p data-run="toggle@1" data-input='{"name": "{{name}}"}'>x</p>`, /data-input of toggle@1 has a \{\{value\}\} inside quotes: write it bare/],
      [`<p data-run="toggle@1" data-input='{ {{#on}}"id": 1{{/on}} }'>x</p>`, /data-input takes values only, no \{\{#on\}\}/],
    ];
    for (const [html, why] of refused) assert.match(small(html).errors.join("\n"), why, html);
    assert.deepEqual(small(`<p data-run="toggle@1" data-input="{&quot;id&quot;: {{id}}}">x</p>`).errors, [], "written with character references, it is the same input");
  });
});

describe("taps in a tool's own widget: reading a tag takes time in step with its length", () => {
  // A run of spaces or "/" inside a tag, or spaces between a bare name and the next attribute: written by the layout,
  // or made by data through a section inside a tag. Read from every place in the run, it took time in the square of
  // its length, in Hewn's own process, at the build and on every redraw.
  const OWN = 24_000;
  const runs: [name: string, template: string, data: Record<string, unknown>][] = [
    ["spaces", `<p${" ".repeat(OWN - 20)}>x</p>`, {}],
    ["slashes", `<p${"/".repeat(OWN - 20)}>x</p>`, {}],
    ["a bare name, then spaces", `<p a${" ".repeat(OWN - 30)}b>x</p>`, {}],
    ["spaces from data", `<p {{#items}}    {{/items}}>x</p>`, { items: Array.from({ length: 5000 }, () => ({})) }],
  ];
  for (const [name, template, data] of runs)
    // Before, the first two took about 900 ms to read and 500 ms to fill; the bound leaves a loaded machine room.
    test(`${name}: read at the build and filled at a redraw, each well under 200 ms`, () => {
      let from = performance.now();
      const read = small(template);
      const built = performance.now() - from;
      assert.deepEqual(read.errors, []);
      from = performance.now();
      const view = ownViews(read.layout!, data, ["small"]).small as OwnWidgetView;
      const drawn = performance.now() - from;
      assert.ok(built < 200 && drawn < 200, `read in ${Math.round(built)} ms, filled in ${Math.round(drawn)} ms`);
      assert.deepEqual(view.taps ?? [], []);
      assert.ok(view.html.length > 19_000 || name !== "spaces from data", `the data made no run: ${view.html.length}`);
    });
});

describe("taps in a tool's own widget: what a filled view keeps", () => {
  const layout = small(
    `<ul>{{#items}}<li {{#done}}class="done"{{/done}}><b class="tick" data-run="toggle@1" data-input='{"id": {{id}}, "name": {{name}}, "tags": {{tags}}, "gone": {{missing}}}' aria-label="Tick {{name}}">{{name}}</b><i data-open="ui#item-{{id}}">open</i></li>{{/items}}</ul><s data-show="about">About</s><p id="about" hidden>x</p>`,
  ).layout!;
  const hostile = `"'><b data-run="clear_done@1" data-tap="9.99999999" onclick="x()">x</b>`;
  const data = { items: [{ id: 3, name: hostile, tags: ["a", 1], done: true }, { id: 4, name: "Read" }] };
  const view = ownViews(layout, data, ["small"]).small as OwnWidgetView;
  const taps = view.taps as OwnTap[];

  test("a table of taps, each with what it does; the markup carries only their ids", () => {
    assert.deepEqual(
      taps.map(({ id, ...what }) => what),
      [{ run: "toggle@1", input: { id: 3, name: hostile, tags: ["a", 1], gone: null } }, { open: "ui#item-3" }, { run: "toggle@1", input: { id: 4, name: "Read", tags: null, gone: null } }, { open: "ui#item-4" }, { show: "about" }],
    );
    assert.deepEqual([...view.html.matchAll(/data-tap="([^"]*)"/g)].map((m) => m[1]), taps.map((t) => t.id));
    assert.doesNotMatch(view.html, /data-(run|open|show|input)="/, "what the data wrote is text, with its quotes escaped");
    assert.match(view.html, /<b class="tick" data-tap="0\.[0-9a-f]{8}"\s+aria-label="Tick /);
    assert.ok(taps.every((t, i) => new RegExp(`^${i}\\.[0-9a-f]{8}$`).test(t.id)), JSON.stringify(taps.map((t) => t.id)));
  });

  test("a value keeps its type in an input, and markup in the data adds no tap and changes none", () => {
    // The hostile name is one JSON string in the input and escaped text in the markup: five taps, as the layout wrote.
    assert.equal(taps.length, 5);
    assert.ok(!taps.some((t) => "run" in t && t.run === "clear_done@1"));
    assert.deepEqual(markupFromData(layout, data, ["small"]), []);
    assert.match(view.html, /aria-label="Tick &quot;&#39;&gt;&lt;b data-run=&quot;clear_done@1&quot;/);
  });

  test("a tap's id says which tap it is and what it does: the same data gives the same ids, other data other ones", () => {
    const again = ownViews(layout, data, ["small"]).small!.taps!;
    assert.deepEqual(again.map((t) => t.id), taps.map((t) => t.id));
    const moved = ownViews(layout, { items: [data.items[1], data.items[0]] }, ["small"]).small!.taps!;
    assert.notEqual(moved[0].id, taps[0].id, "the first row is another item now");
  });

  test("a place filled from data is held to what the host carries to the screen: a row with another one is drawn and takes no tap, the rows beside it keep theirs, and the check says so", () => {
    const at = small(`{{#rows}}<i data-open="ui#{{where}}">open</i>{{/rows}}`).layout!;
    const rows = (...where: string[]) => ({ rows: where.map((w) => ({ where: w })) });
    assert.deepEqual(ownViews(at, rows("week-12_b"), ["small"]).small!.taps!.map(({ id, ...what }) => what), [{ open: "ui#week-12_b" }]);
    for (const where of ["item/3", "a b", "", "x".repeat(41), "#top", "a&section=b"]) {
      const view = ownViews(at, rows("one", where, "three"), ["small"]).small!;
      assert.deepEqual(view.taps!.map(({ id, ...what }) => what), [{ open: "ui#one" }, { open: "ui#three" }], where);
      assert.deepEqual([view.html.match(/<i/g)!.length, view.html.match(/data-tap=/g)!.length, /data-open/.test(view.html)], [3, 2, false], where);
      assert.deepEqual(tapsPast(at, rows("one", where, "three"), ["small"]).map((line) => line.replace(/"ui#.*" once/, '"…" once')), ['at small, a tap opens "…" once filled, which is no place, so it takes no tap: a place is up to 40 letters, digits, - and _'], where);
    }
    assert.deepEqual(tapsPast(at, rows("one", "three"), ["small"]), []);
    // A part a tap shows, whose id the data left empty: drawn, no tap, and said.
    const shows = small(`{{#rows}}<i data-show="{{where}}">more</i>{{/rows}}<p id="x" hidden>x</p>`).layout!;
    const blank = ownViews(shows, rows("x", " ", "x"), ["small"]).small!;
    assert.deepEqual(blank.taps!.map(({ id, ...what }) => what), [{ show: "x" }, { show: "x" }]);
    assert.deepEqual(tapsPast(shows, rows("x", " "), ["small"]), ["at small, a tap shows a part whose id is empty once filled, so it takes no tap: give that part an id the data always fills"]);
    assert.deepEqual(tapsPast(shows, rows("x"), ["small"]), []);
    assert.match(small(`<i data-open="ui#item/{{id}}">open</i>`).errors.join("\n"), /data-open="ui#item\/\{\{id\}\}" is "ui" or "ui#place", the tool's screen or a place in it \(a place is up to 40 letters, digits, - and _\)/);
  });

  test("a filled view runs only what its layout's file names, and opens the screen only if the file does: a second guard behind the layout's check", () => {
    // A layout as Hewn would never read one: its templates hold a tap its list of operations lacks.
    const run = { css: "", templates: { small: `<b data-run="clear_done@1">x</b>` }, runs: ["toggle@1"] };
    assert.throws(() => ownViews(run, {}, ["small"]), /filled at small, a tap runs clear_done@1, which the layout doesn't name/);
    assert.throws(() => ownViews({ css: "", templates: { small: `<b data-open="ui">x</b>` } }, {}, ["small"]), /filled at small, a tap opens the tool's screen, which the layout doesn't/);
    assert.deepEqual(ownViews({ ...run, runs: ["clear_done@1"] }, {}, ["small"]).small!.taps!.map(({ id, ...what }) => what), [{ run: "clear_done@1", input: {} }]);
  });

  test(`a size holds ${TAPS_MAX} taps: a part past that is drawn and takes no tap, so a list that grew long still draws; the check says so while the tool's own data shows it`, () => {
    const rows = small(`{{#items}}<b data-run="toggle@1" data-input='{"id": {{id}}}'>x</b>{{/items}}`).layout!;
    const items = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ id: i })) });
    assert.equal(ownViews(rows, items(TAPS_MAX), ["small"]).small!.taps!.length, TAPS_MAX);
    assert.deepEqual(tapsPast(rows, items(TAPS_MAX), ["small"]), []);
    const long = ownViews(rows, items(TAPS_MAX + 2), ["small"]).small!;
    assert.deepEqual([long.taps!.length, long.html.match(/<b/g)!.length, long.html.match(/data-tap=/g)!.length], [TAPS_MAX, TAPS_MAX + 2, TAPS_MAX]);
    assert.deepEqual(long.taps!.at(-1), { id: long.taps!.at(-1)!.id, run: "toggle@1", input: { id: TAPS_MAX - 1 } }, "the first 24, in the layout's order");
    assert.doesNotMatch(long.html, /data-run|data-input/, "a part past the cap carries no tap attribute either");
    assert.deepEqual(tapsPast(rows, items(TAPS_MAX + 2), ["small"]), ["at small, it has 26 tap targets: a size takes 24, and the ones past that take no tap. Show fewer rows at this size"]);
  });
});

describe("taps in a tool's own widget: the check, without a browser", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup()));
  afterEach(() => t.cleanup());
  const failsWith = async (edit: (dir: string, m: Record<string, any>) => void, why: RegExp) => {
    const copy = fixtureCopy(edit);
    await assert.rejects(installFrom(t.platform, copy.dir), why).finally(copy.remove);
  };

  test("the fixture installs: its taps name operations it has, and it has a screen to open", async () => {
    const built = await installFrom(t.platform, FIXTURE);
    assert.match(built.log.join("\n"), /its own widgets fill with their tests' data, and text in it stays text: list/);
  });

  test("a tap on an operation the tool lacks fails", () =>
    failsWith((dir) => layoutIn(dir, (s) => s.replace('data-run="clear_done@1"', 'data-run="clear_all@1"')), /manifest invalid[\s\S]*widget list: ui\/widgets\/list\.html has a tap on clear_all@1, an operation widget-taps doesn't have/));

  test("a tap on another version than the tool has fails", () =>
    failsWith((dir) => layoutIn(dir, (s) => s.replaceAll('data-run="toggle@1"', 'data-run="toggle@2"')), /has a tap on toggle@2, an operation widget-taps doesn't have/));

  test("a tap that opens the tool's screen needs a tool with a screen", () =>
    failsWith(
      (dir, m) => {
        delete m.ui;
        delete m.widgets[0].open;
        rmSync(join(dir, "ui/index.html"));
      },
      /widget list: ui\/widgets\/list\.html has a tap that opens the tool's screen \(data-open\), and widget-taps has none/,
    ));

  test("a tap whose input its operation doesn't take fails, with the input and why", () =>
    failsWith(
      (dir) => layoutIn(dir, (s) => s.replaceAll(`data-input='{"id": {{id}}}'`, `data-input='{"id": {{name}}}'`)),
      /a widget's tap sends an input its operation doesn't take:\s+- list: at (small|large), its tap on toggle@1 sends \{"id":"Water the fern"\}, which toggle@1 doesn't take: [^\n]*\(ui\/widgets\/list\.html\)/,
    ));

  test("more tap targets than a size takes, with the tool's own data, fails with the count", () =>
    failsWith(
      (dir) => layoutIn(dir, (s) => s.replace("{{name}}</span></li>{{/items}}", `{{name}}</span>${'<i data-show="about">i</i>'.repeat(25)}</li>{{/items}}`)),
      /a widget has tap targets that take no tap:\s+- list: at large, it has 57 tap targets: a size takes 24, and the ones past that take no tap\. Show fewer rows at this size \(ui\/widgets\/list\.html\)/,
    ));

  test("a place that the tool's own data makes no place fails, with the place", () =>
    failsWith(
      (dir) => layoutIn(dir, (s) => s.replace('data-open="ui#item-{{id}}"', 'data-open="ui#{{name}}"')),
      /a widget has tap targets that take no tap:\s+- list: at large, a tap opens "ui#[^"]* [^"]*" once filled, which is no place, so it takes no tap: a place is up to 40 letters, digits, - and _ \(ui\/widgets\/list\.html\)/,
    ));

  test("a layout that breaks a tap's rules fails with the rule", () =>
    failsWith((dir) => layoutIn(dir, (s) => s.replace('data-show="about"', 'data-show="about" data-open="ui"')), /widget list: ui\/widgets\/list\.html \(large\): <span> has data-open and data-show: a tap does one thing/));
});

describe("taps in a tool's own widget: a tap on Home, in one step", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, FIXTURE);
    for (const name of ["Water the fern", "Call the plumber"]) await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "add", input: { name } });
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-taps", widget: "list", size: "large" }]);
  });
  afterEach(() => t.cleanup());
  const taps = async () => ((await t.platform.refreshHomeWidget(USER, "k1")).view as Record<string, OwnWidgetView>).large.taps!;
  const text = async () => ((await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "widget_list" })).result as { text: string }).text;
  const run = (all: OwnTap[], operation: string, n = 0) => all.filter((x) => "run" in x && x.run === operation)[n];

  test("a tap runs its operation with the input the layout wrote, as the owner, and comes back with the widget redrawn", async () => {
    const all = await taps();
    assert.deepEqual(run(all, "toggle@1", 1), { id: all[2].id, run: "toggle@1", input: { id: 2 } });
    const r = await t.platform.pressHomeWidget(USER, "k1", { tap: all[2].id });
    assert.ok(!("confirm" in r));
    const view = (r.view as Record<string, OwnWidgetView>).large;
    assert.equal(view.text, "1 of 2 left");
    assert.match(view.html, /<li class="done"><span class="tick"[^>]*aria-label="Tick Call the plumber">✓/);
    const log = t.platform.logLines("widget-taps", 5).join("\n");
    assert.match(log, /user toggle@1 ok/);
    assert.match(log, /widget:widget-taps\/list widget_list@1 ok/);
  });

  test("only a tap the widget's current view declares runs: not an id it lacks, not one that opens or shows, not an operation by name, not for an agent", async () => {
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { tap: "0.00000000" }), { code: "conflict", message: /hasn't drawn a view yet/ });
    const all = await taps();
    const refused = { code: "conflict", message: /List doesn't show that button now: its view has changed since/ };
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { tap: "0.00000000" }), refused);
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { tap: all.find((x) => "open" in x)!.id }), refused);
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { tap: all.find((x) => "show" in x)!.id }), refused);
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { operation: "toggle@1", input: { id: 1 } }), refused);
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", {}), refused);
    await assert.rejects(t.platform.pressHomeWidget(t.claude, "k1", { tap: all[0].id }), /owner/);
    assert.equal(await text(), "2 of 2 left", "nothing ran");
  });

  test("a tap from a drawing that has changed since is refused: the list moved under it", async () => {
    const before = await taps();
    await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "toggle", input: { id: 1 } });
    await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "clear_done", input: {} });
    const after = await taps();
    assert.notEqual(after[0].id, before[0].id, "the first row is the second item now");
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { tap: before[0].id }), { code: "conflict" });
    assert.equal(await text(), "1 of 1 left", "nothing ran");
  });

  test("a destructive operation asks first: nothing runs until the owner said yes", async () => {
    await t.platform.invoke(USER, { capabilityId: "widget-taps", operation: "toggle", input: { id: 1 } });
    const clear = run(await taps(), "clear_done@1");
    assert.deepEqual(await t.platform.pressHomeWidget(USER, "k1", { tap: clear.id }), { confirm: true });
    assert.equal(await text(), "1 of 2 left", "nothing ran");
    const r = await t.platform.pressHomeWidget(USER, "k1", { tap: clear.id }, true);
    assert.equal(((r as { view: Record<string, OwnWidgetView> }).view).large.text, "1 of 1 left");
  });

  test("over the web: the page sends a tap's id and nothing else decides what runs", async () => {
    const server = await serve(t.platform, t.home, {});
    try {
      const { port } = server.address() as AddressInfo;
      const web = `http://hewn.localhost:${port}`;
      // As a browser on the web client's address asks: to the loopback, with that address as Host. A browser knows
      // hewn.localhost by itself; a machine's own resolver may not (macOS in CI), so the name is never looked up here.
      const ask = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
        new Promise<{ status: number; cookies: string[]; text: string }>((ok, fail) => {
          const r = request({ host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { host: `hewn.localhost:${port}`, ...init.headers } }, (m) => {
            let text = "";
            m.setEncoding("utf8");
            m.on("data", (c) => (text += c));
            m.on("end", () => ok({ status: m.statusCode ?? 0, cookies: m.headers["set-cookie"] ?? [], text }));
          });
          r.on("error", fail);
          r.end(init.body);
        });
      const cookie = (await ask(`/auth?ticket=${t.platform.createWebTicket(WEB_USER)}`)).cookies.map((c) => c.split(";")[0]).join("; ");
      const all = await taps();
      const press = (body: unknown) => ask("/api/home/widgets/k1/press", { method: "POST", headers: { cookie, "content-type": "application/json", "x-hewn-ui": "1", origin: web }, body: JSON.stringify(body) });
      // An id with an operation and an input of the page's choosing beside it: the id's own tap runs, with its own input.
      const ok = await press({ tap: all[0].id, operation: "clear_done@1", input: { id: 2 } });
      assert.equal(ok.status, 200, ok.text);
      assert.equal((JSON.parse(ok.text) as { view: Record<string, OwnWidgetView> }).view.large.text, "1 of 2 left");
      assert.match(t.platform.logLines("widget-taps", 5).join("\n"), /web toggle@1 ok/);
      assert.equal((await press({ operation: "toggle@1", input: { id: 2 } })).status, 409);
      assert.equal((await press({ tap: "7.00000000" })).status, 409);
      assert.equal(await text(), "1 of 2 left");
    } finally {
      server.close();
    }
  });
});

// On every machine with a browser: the frame measures in the fit's own fonts, so what it finds is the same everywhere.
describe("taps in a tool's own widget: the check's sheet, in a real browser", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup({ attempts: 1, visualCheck: chromiumCheck(browser) })));
  afterEach(() => t.cleanup());
  const own = (name: string, css: string, html: string): VisualWidget => {
    const read = parseLayout(`<style>${css}</style><template data-size="small">${html}</template>`, ["small"]);
    assert.deepEqual(read.errors, [], name);
    return { name, title: name, sizes: ["small"], view: ownViews(read.layout!, { name: "Water the fern", id: 1 }, ["small"]), layout: `ui/widgets/${name}.html` };
  };
  const about = (errors: string[], name: string) => errors.filter((e) => e.includes(`widget ${name} · `)).map((e) => e.replace(/^console\.error: widget /, ""));

  test("a tap target under 36 px either way fails, with its words and its size; one with no words fails; one of 36 px with words passes", { skip }, async () => {
    const box = ".t { padding: 50px 10px 0; } .t * { display: block; box-sizing: border-box; }";
    const cases: [name: string, css: string, html: string, found: string[]][] = [
      ["fine", `${box} b { width: 36px; height: 36px; }`, `<div class="t"><b data-run="toggle@1" data-input='{"id": {{id}}}' aria-label="Tick {{name}}">○</b></div>`, []],
      ["low", `${box} b { width: 120px; height: 20px; }`, `<div class="t"><b data-run="toggle@1" data-input='{"id": {{id}}}'>Tick {{name}} now</b></div>`, [`low · small: the tap target "Tick Water the fern now" is 120 × 20 px. Make it at least 36 × 36 px.`]],
      ["narrow", `${box} i { width: 24px; height: 40px; }`, `<div class="t"><i data-open="ui#item-{{id}}" title="Open">›</i></div>`, [`narrow · small: the tap target "›" is 24 × 40 px. Make it at least 36 × 36 px.`]],
      ["mute", `${box} s { width: 40px; height: 40px; }`, `<div class="t"><s data-show="more"></s><p id="more" hidden>x</p></div>`, ["mute · small: a tap target has no words. Give it text, an aria-label or a title: Home names its button by them."]],
      // A label of spaces is no words, as Home reads it (it puts no button there): written so, or left so by the data.
      ["blank", `${box} s { width: 40px; height: 40px; }`, `<div class="t"><s data-show="more" aria-label=" "></s><p id="more" hidden>x</p></div>`, ["blank · small: a tap target has no words. Give it text, an aria-label or a title: Home names its button by them."]],
      ["unfilled", `${box} s { width: 40px; height: 40px; }`, `<div class="t"><s data-show="more" aria-label=" {{nothing}} " title="  "></s><p id="more" hidden>x</p></div>`, ["unfilled · small: a tap target has no words. Give it text, an aria-label or a title: Home names its button by them."]],
      // Past a blank label the target's text names it.
      ["texted", `${box} b { width: 120px; height: 20px; }`, `<div class="t"><b data-show="more" aria-label=" ">More  of it</b><p id="more" hidden>x</p></div>`, [`texted · small: the tap target "More of it" is 120 × 20 px. Make it at least 36 × 36 px.`]],
      // One that doesn't show takes no tap, so its size is nobody's trouble.
      ["hidden", `${box} b { width: 10px; height: 10px; }`, `<div class="t"><p hidden><b data-run="toggle@1">x</b></p></div>`, []],
    ];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: cases.map(([name, css, html]) => own(name, css, html)) } as any);
    assert.equal(r.notes, undefined, "the fit's fonts are here: it's measured");
    for (const [name, , , found] of cases) assert.deepEqual(about(r.errors, name), found, name);
  });

  test("the walk over a widget's shown parts ends at a frame that doesn't answer, and within its time however slowly the frame answers: no part after that is judged, and the picture is of a drawing with none shown", { skip }, async () => {
    // Hewn's frame, changed for this test only: it never answers a show of "stuck" or the hide of "nohide", and
    // answers each show and hide of a "slow-" part 1.4 s late (each walk has 6 s).
    const source = readFileSync(join(import.meta.dirname, "../packages/ui/src/widget-frame.js"), "utf8");
    const at = `  if (e.data?.type === "show") {\n`;
    assert.equal(source.split(at).length, 2, "the frame's show handler moved: change this test with it");
    const patched = source.replace(at, `  if (e.data?.type === "show" && e.data.id === "stuck") return;
  if (e.data?.type === "show" && e.data.id === "nohide" && !document.getElementById("nohide")?.hidden) return;
  if (e.data?.type === "show" && String(e.data.id).startsWith("slow-")) {
    toggle(e.data.id);
    const n = e.data.n;
    return void setTimeout(() => said({ n }), 1400);
  }
${at}`);
    const css = ".t { padding: 40px 0 0; font-size: 10px; } .t s { display: inline-block; width: 36px; height: 36px; } .t b { display: block; width: 10px; height: 10px; }";
    const parts = (ids: string[]) => `<div class="t">${ids.map((id) => `<s data-show="${id}" aria-label="Show ${id}">+</s>`).join("")}${ids.map((id) => `<p id="${id}" hidden><b data-run="toggle@1" aria-label="In ${id}">x</b></p>`).join("")}</div>`;
    const widgets = [
      own("showless", css, parts(["first", "stuck", "after"])),
      // The part the frame never hides is magenta, to find in the sheet's picture.
      own("hideless", `${css} #nohide { background: #f0f; height: 24px; }`, parts(["nohide", "after"])),
      own("slow", css, parts(["slow-1", "slow-2", "slow-3", "slow-4"])),
    ];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets, platformAssets: { "widget-frame.js": patched } } as any);
    const judged = (name: string, id: string) => about(r.errors, name).some((l) => l.includes(`"In ${id}"`));
    // Each part before the walk ended is judged (its button is too small); none after.
    assert.deepEqual(["first", "stuck", "after"].map((id) => judged("showless", id)), [true, false, false], about(r.errors, "showless").join("\n"));
    assert.deepEqual(["nohide", "after"].map((id) => judged("hideless", id)), [true, false], about(r.errors, "hideless").join("\n"));
    // The walk ended with "nohide" shown: the drawing was made again with no part shown, and the picture is of that.
    assert.equal(magenta(r.screenshot!), 0, "the sheet's light picture has the part a cut walk left shown");
    // 1.4 s for each show and hide: two parts fit in 6 s, the third's show is cut off by the end of the walk.
    assert.deepEqual(["slow-1", "slow-2", "slow-3", "slow-4"].map((id) => judged("slow", id)), [true, true, false, false], about(r.errors, "slow").join("\n"));
  });

  test("a tap target is what shows of it: one a part cuts to under 36 px fails with what shows; one cut out of sight takes no tap, so it has nothing to fail on", { skip }, async () => {
    // Rows of 44 px in a part that clips them, from 40 px down a widget whose box is 156 px tall inside its border:
    // the third shows 28 px, the fourth nothing.
    const css = ".t { box-sizing: border-box; height: 100%; padding: 40px 10px 0; overflow: hidden; } .t b { display: block; width: 120px; height: 44px; }";
    const rows = (fourth: string) => `<div class="t"><b data-run="toggle@1" aria-label="One">1</b><b data-run="toggle@1" aria-label="Two">2</b><b data-run="toggle@1" aria-label="Three">3</b>${fourth}</div>`;
    const widgets = [own("peeks", css, rows(`<b data-run="toggle@1" aria-label="Four">4</b>`)), own("sunk", css, rows(`<b data-run="toggle@1"></b>`))];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets } as any);
    const third = `the tap target "Three" shows only 120 × 28 px of itself: the rest is cut off. Let at least 36 × 36 px of it show.`;
    assert.deepEqual(about(r.errors, "peeks"), [`peeks · small: ${third}`]);
    // The fourth has no words, which would fail a target that shows.
    assert.deepEqual(about(r.errors, "sunk"), [`sunk · small: ${third}`]);
  });

  test("a tap target in the corner Hewn keeps for the tool's icon fails, though it paints nothing: Home's button over it would cover the icon", { skip }, async () => {
    const keep = "Keep the top right 36 × 36 px free at this size: Hewn puts the tool's icon there.";
    const cases: [name: string, css: string, html: string, found: string[]][] = [
      ["bare", ".t { height: 100%; position: relative; } s { position: absolute; top: 0; right: 0; width: 40px; height: 40px; }", `<div class="t"><s data-show="more" aria-label="More"></s><p id="more" hidden>x</p></div>`, [`bare · small: a tap target (<s>) is under the tool's icon. ${keep}`]],
      ["clear", ".t { height: 100%; position: relative; } s { position: absolute; top: 50px; left: 10px; width: 40px; height: 40px; }", `<div class="t"><s data-show="more" aria-label="More"></s><p id="more" hidden>x</p></div>`, []],
    ];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: cases.map(([name, css, html]) => own(name, css, html)) } as any);
    for (const [name, , , found] of cases) assert.deepEqual(about(r.errors, name), found, name);
  });

  test("a part a tap shows is looked at with it shown: a small target in it, content that no longer fits, and a tap that shows a part the widget lacks each fail, named", { skip }, async () => {
    const css = ".t { padding: 50px 10px 0; } .t s { display: block; width: 40px; height: 40px; } .t p { margin: 0; } .t b { display: block; width: 10px; height: 10px; } #tall { height: 200px; }";
    const more = (part: string, id = "more") => `<div class="t"><s data-show="${id}" aria-label="More">+</s>${part}</div>`;
    const cases: [name: string, html: string, found: string[]][] = [
      ["inside", more(`<p id="more" hidden><b data-run="toggle@1">x</b></p>`), [`inside · small, with "more" shown: the tap target "x" is 10 × 10 px. Make it at least 36 × 36 px.`]],
      ["spills", more(`<p id="tall" hidden>More about it</p>`, "tall"), [`spills · small, with "tall" shown: the content doesn't fit. Show less at this size, or don't offer it.`]],
      ["lost", more("", "nope"), [`lost · small: a tap shows "nope", and no part of the widget has that id at this size. Give the part id="nope".`]],
      ["fits", more(`<p id="more" hidden>More about it</p>`), []],
      // The same line from two places is said for each: a part that spills doesn't hide that the dark drawing does too.
      // Said of the drawing as it first shows, it isn't said again of that drawing with a part shown.
      [
        "twice",
        more(`<p id="tall" hidden>More about it</p><p class="night">after dark</p>`, "tall"),
        [`twice · small, with "tall" shown: the content doesn't fit. Show less at this size, or don't offer it.`, "twice · small, in dark: the content doesn't fit. Show less at this size, or don't offer it."],
      ],
    ];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets: cases.map(([name, html]) => own(name, `${css} .night { display: none; height: 200px; } [data-theme=dark] .night { display: block; }`, html)) } as any);
    for (const [name, , found] of cases) assert.deepEqual(about(r.errors, name), found, name);
    // The sheet's picture is the widget as it first shows: each part is hidden again once it was looked at.
    assert.ok(r.screenshot && r.screenshotDark);
  });

  test("a widget has no field and doesn't scroll: a field fails by name, and so does a part that holds more than it shows", { skip }, async () => {
    assert.match(parseLayout(`<template data-size="small"><textarea>x</textarea></template>`, ["small"]).errors.join("\n"), /a template has no <textarea>/);
    const rows = "<p>a</p><p>b</p><p>c</p><p>d</p><p>e</p>";
    const css = ".t { box-sizing: border-box; height: 100%; padding: 40px 10px 0; } .t p { margin: 0; height: 40px; }";
    const widgets = [
      own("field", "", `<div><input value="x"><select><option>a</option></select><p contenteditable="true">{{name}}</p></div>`),
      own("scroller", `${css} .t { overflow-y: auto; }`, `<div class="t">${rows}</div>`),
      // Cut short by the widget itself (no scrolling, like a name with an ellipsis) is the tool's design.
      own("clipped", `${css} .t { overflow: hidden; }`, `<div class="t">${rows}</div>`),
      // A part that could scroll and holds no more than it shows is fine.
      own("roomy", `${css} .t { overflow-y: auto; }`, `<div class="t"><p>a</p></div>`),
    ];
    const r = await chromiumCheck(browser)({ uiDir: t.home.root, manifest: {}, invoke: async () => null, widgets } as any);
    assert.deepEqual(about(r.errors, "field"), ["field · small: a widget runs no script, takes no link, form or frame, and loads nothing from outside. Take out of ui/widgets/field.html: <input>, <select>, contenteditable on <p>"]);
    assert.deepEqual(about(r.errors, "scroller"), [`scroller · small: <div class="t"> holds more than it shows, and a widget doesn't scroll. Show less at this size.`]);
    assert.deepEqual([about(r.errors, "clipped"), about(r.errors, "roomy")], [[], []]);
  });

  test("a real build: the fixture goes live; with a tick of 24 px it fails, naming the tick and its size", { skip }, async () => {
    const built = await installFrom(t.platform, FIXTURE);
    assert.match(built.log.join("\n"), /widgets render in every size/);
    const copy = fixtureCopy((dir, m) => {
      m.id = "widget-taps-two";
      m.name = "Widget Taps Two";
      layoutIn(dir, (s) => s.replace(".tl .tick { flex: none; width: 36px; height: 36px;", ".tl .tick { flex: none; width: 24px; height: 24px;"));
    });
    await assert.rejects(installFrom(t.platform, copy.dir), /widgets didn't render cleanly:[\s\S]*widget list · small: the tap target "Tick Water the fern" is 24 × 24 px\. Make it at least 36 × 36 px\./).finally(copy.remove);
  });
});
