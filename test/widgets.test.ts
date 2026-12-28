// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { isReadOnlySql } from "@hewntools/core/abi.ts";
import { validateManifest } from "@hewntools/core/manifest.ts";
import { viewErrors, viewText } from "@hewntools/core/widgets.ts";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { editJson, editText, FIXTURES, installFrom, platformWith, serve, settled, setup, TOKENS, type Script } from "./helpers.ts";

const op = (name: string, sideEffect = "read") => ({ name, description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: { type: "object" }, sideEffect });
const manifest = (extra: Record<string, unknown> = {}, widget: Record<string, unknown> = {}) => ({
  id: "x",
  name: "X",
  purpose: "p",
  abi: "2.3",
  operations: [op("widget_today"), op("add", "write")],
  widgets: [{ name: "today", version: 1, title: "Today", operation: "widget_today@1", sizes: ["small"], ...widget }],
  ...extra,
});

function fixtureCopy(edit: (m: Record<string, any>, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "hewn-widget-"));
  cpSync(join(FIXTURES, "widget-counter"), dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8"));
  edit(m, dir);
  writeFileSync(join(dir, "capability.json"), JSON.stringify(m));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("widgets: pure parts", () => {
  test("a widget names a declared read operation, needs ABI 2.3, and isn't on a connection", () => {
    assert.deepEqual(validateManifest(manifest(), "x"), []);
    assert.match(validateManifest(manifest({ abi: "2.2" }), "x").join(), /"widgets" needs ABI 2.3/);
    assert.match(validateManifest(manifest({}, { operation: "add@1" }), "x").join(), /add@1 must be a read operation/);
    assert.match(validateManifest(manifest({}, { operation: "nope@1" }), "x").join(), /nope@1 is not declared/);
    assert.match(validateManifest(manifest({}, { sizes: ["huge"] }), "x").join(), /sizes/);
    assert.match(validateManifest(manifest({}, { refresh: { every: "1m" } }), "x").join(), /between 5m and 24h/);
    assert.match(validateManifest(manifest({}, { open: "ui#today" }), "x").join(), /needs a UI/);
    assert.deepEqual(validateManifest(manifest({ ui: { available: true } }, { open: "ui#today" }), "x"), []);
    assert.match(validateManifest(manifest({}, { refresh: { every: "30m", on: ["x/y@1"] } }), "x").join(), /unexpected property "on"/);
    const conn = manifest({ kind: "connection", operations: [op("widget_today"), { ...op("health"), outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "expired", "broken"] } } } }] });
    assert.match(validateManifest(conn, "x").join(), /a connection has no widgets/);
  });

  test("view models: one of five templates, bounded", () => {
    assert.deepEqual(viewErrors({ template: "stat", value: 7, caption: "due" }), []);
    assert.deepEqual(viewErrors({ template: "list", items: [{ title: "a", value: 2 }] }), []);
    assert.deepEqual(viewErrors({ template: "chart", labels: ["Mon", "Tue"], series: [{ name: "Sleep", values: [7, 8] }] }), []);
    assert.deepEqual(viewErrors({ template: "progress", value: 3, max: 10 }), []);
    assert.deepEqual(viewErrors({ template: "text", text: "hi", reveal: "answer", buttons: [{ label: "Go", operation: "go@1" }, { label: "No", operation: "no@1" }] }), []);
    assert.match(viewErrors({ template: "text", text: "hi", buttons: Array(4).fill({ label: "Go", operation: "go@1" }) }).join(), /buttons/);
    assert.match(viewErrors({ template: "text", text: "hi", button: { label: "Go", operation: "go@1" } }).join(), /unexpected property "button"/);
    assert.deepEqual(viewErrors({ medium: { template: "text", text: "short" }, large: { template: "list", items: [{ title: "a" }] } }), []);
    assert.match(viewErrors({ medium: { template: "text" }, huge: {} }).join(), /views per size/);
    assert.match(viewErrors({ large: { template: "list" } }).join(), /large: list:/);
    assert.match(viewErrors({ template: "html", html: "<b>" }).join(), /must be one of/);
    assert.match(viewErrors([1]).join(), /object/);
    assert.match(viewErrors({ template: "stat" }).join(), /value/);
    assert.match(viewErrors({ template: "list", items: Array(6).fill({ title: "a" }) }).join(), /list:/);
    assert.match(viewErrors({ template: "chart", labels: ["a"], series: [{ name: "s", values: [1, 2] }] }).join(), /one value per label/);
    assert.match(viewErrors({ template: "stat", value: 1, script: "x" }).join(), /unexpected property "script"/);
    assert.equal(viewText("Due", { template: "stat", value: 7, caption: "words" }), "Due: 7\nwords");
    assert.equal(viewText("Top", { template: "list", items: [{ title: "a", value: 1 }], empty: "none" }), "Top\n- a: 1");
  });

  test("bar charts: the y axis ends on a round step just above the tallest bar", async () => {
    // A browser module (no types): imported by URL.
    const { barAxis } = (await import(new URL("../packages/ui/src/chart.js", import.meta.url).href)) as { barAxis: (v: number) => { max: number; step: number } };
    assert.deepEqual(barAxis(10.1), { max: 12.5, step: 2.5 }, "not 20");
    assert.deepEqual(barAxis(12.4), { max: 12.5, step: 2.5 });
    assert.deepEqual(barAxis(10), { max: 10, step: 2 });
    assert.deepEqual(barAxis(3), { max: 3, step: 1 });
    assert.deepEqual(barAxis(0.3), { max: 0.3, step: 0.1 });
    assert.deepEqual(barAxis(0), { max: 1, step: 0.25 });
    for (let v = 0.07; v < 5000; v *= 1.37) {
      const { max, step } = barAxis(v);
      assert.ok(max >= v && max - v < step + 1e-9 && max / step <= 5 + 1e-9, `${v} → ${max} by ${step}`);
    }
  });

  test("read-only SQL: reads pass, anything that writes is refused", () => {
    for (const ok of ["SELECT * FROM t", " select count(*) from t where name = 'delete me'", "WITH x AS (SELECT 1) SELECT * FROM x", 'SELECT "update" FROM t', "SELECT replace(a, 'x', 'y') FROM t", "PRAGMA table_info(t)", "select updated_at from t -- insert"]) {
      assert.equal(isReadOnlySql(ok), true, ok);
    }
    for (const bad of ["INSERT INTO t VALUES (1)", "UPDATE t SET a = 1", "DELETE FROM t", "WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x", "REPLACE INTO t VALUES (1)", "SELECT 1; DROP TABLE t", "PRAGMA user_version = 3", "PRAGMA journal_mode", "CREATE TABLE y (a)", "ATTACH 'x.db' AS x", "BEGIN"]) {
      assert.equal(isReadOnlySql(bad), false, bad);
    }
  });
});

describe("widget proposals (intake)", () => {
  test("a change may propose widgets: one prompt, all operations, existing widgets; replies are cleaned up", async () => {
    const { intakePrompt, parseIntake } = await import("@hewntools/cli/intake.ts");
    const current = manifest() as any;
    // A long manifest is summarised, not cut off: the last operation is still there.
    current.operations.push(...Array.from({ length: 40 }, (_, i) => ({ name: `op_${i}`, version: 1, description: "x".repeat(200), sideEffect: "write", inputSchema: { type: "object" }, outputSchema: { type: "object", properties: { big: { type: "string", description: "y".repeat(400) } } } })));
    const prompt = intakePrompt({ mode: "modify", capabilityId: "x", current, messages: [{ role: "user", content: "the streak" }] });
    assert.match(prompt, /reply kind "widgets"/);
    assert.match(prompt, /Never refuse a widget/);
    assert.match(prompt, /propose exactly that one widget/);
    assert.match(prompt, /writes included/);
    assert.match(prompt, /USER: the streak/);
    assert.match(prompt, /already has widgets \(each title a JSON string its maker wrote\): today \("Today", small\)/);
    assert.match(prompt, /"widget_today@1"/);
    assert.match(prompt, /"op_39@1"/);
    assert.doesNotMatch(prompt, /yyyy/);
    // Creating knows about widgets too, but never answers with proposals.
    assert.doesNotMatch(intakePrompt({ mode: "create", messages: [{ role: "user", content: "x" }] }), /reply kind "widgets"/);
    const raw = (o: object) => JSON.stringify({ kind: "widgets", message: "m", ...o });
    const reply = parseIntake(
      raw({
        proposals: [
          { title: "Streak", shows: "Days in a row.", template: "stat", sizes: ["small", "small", "huge"] },
          { title: "Bad", shows: "x", template: "html", sizes: [] },
          { title: "Week", shows: "This week.", template: "chart", sizes: [] },
        ],
      }),
      "modify",
    );
    assert.deepEqual(reply, {
      kind: "widgets",
      message: "m",
      proposals: [
        { title: "Streak", shows: "Days in a row.", template: "stat", sizes: ["small"] },
        { title: "Week", shows: "This week.", template: "chart", sizes: ["medium"] },
      ],
    });
    // The tool draws a widget in its own look unless the owner asked for a plain card (#268): "own" leaves the template
    // out, and a strip is a drawn widget's size only. The intake proposes it that way, and says what a tap does.
    assert.match(prompt, /"template" \("own": the tool draws it in its own look, always, unless the owner asked for a plain card/);
    assert.match(prompt, /what a tap on it does/);
    assert.doesNotMatch(prompt, /what its buttons do/);
    const own = parseIntake(raw({ proposals: [{ title: "Glass", shows: "Today's water.", template: "own", sizes: ["strip", "small"] }, { title: "Count", shows: "x", template: "stat", sizes: ["strip", "small"] }] }), "modify") as any;
    assert.deepEqual(own.proposals, [
      { title: "Glass", shows: "Today's water.", sizes: ["strip", "small"] },
      { title: "Count", shows: "x", template: "stat", sizes: ["small"] },
    ]);
    // Opened from a widget's Change…: about that widget; a proposal may replace it (only an existing one).
    // Changes on their way: the new one lands after them, so the intake builds on them.
    assert.doesNotMatch(prompt, /Changes to it not live yet/);
    const coming = intakePrompt({ mode: "modify", capabilityId: "x", current, coming: ["add a pace column", "y".repeat(2000)], messages: [{ role: "user", content: "and a chart" }] });
    assert.match(coming, /Changes to it not live yet, oldest first[^\n]*\n- add a pace column\n- y{1500}…\n/);
    const focused = intakePrompt({ mode: "modify", capabilityId: "x", widget: "today", current, messages: [{ role: "user", content: "large only" }] });
    assert.match(focused, /opened this from its widget "Today" \(its title a JSON string its maker wrote; name today, operation widget_today@1, sizes small\)/);
    assert.match(focused, /"replaces": "today"/);
    const replaced = parseIntake(raw({ proposals: [{ title: "Today", shows: "Bigger.", template: "text", sizes: ["large"], replaces: "today" }, { title: "New", shows: "x", template: "stat", sizes: ["small"], replaces: "nope" }] }), "modify", current) as any;
    assert.equal(replaced.proposals[0].replaces, "today");
    assert.equal(replaced.proposals[1].replaces, undefined);
    // A widget the capability can't make yet comes as a change that includes it.
    const draft = parseIntake(raw({ kind: "draft", request: "Add fetch_awad (host wordsmith.org) and a widget showing today's word.", operations: [{ name: "fetch_awad", sideEffect: "write" }], widgets: ["Today's AWAD word"], hosts: ["wordsmith.org"] }), "modify") as any;
    assert.equal(draft.kind, "draft");
    assert.deepEqual(draft.draft.spec.widgets, ["Today's AWAD word"]);
    // Capabilities can have Hewn run a model (ABI 2.2): the intake knows, and the spec card shows the tier.
    assert.match(intakePrompt({ mode: "create", messages: [{ role: "user", content: "a naming brainstorm" }] }), /Hewn runs a language model for any capability/);
    assert.equal((parseIntake(JSON.stringify({ kind: "draft", message: "", name: "Namer", purpose: "p", requirements: "r", operations: [{ name: "suggest", sideEffect: "write" }], model: "strong" }), "create") as any).draft.spec.model, "strong");
  });
});

describe("widgets: running", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
  });
  afterEach(() => t.cleanup());

  test("the owner's widget runs as its own identity, read-only, and is cached", async () => {
    await t.platform.invoke(USER, { capabilityId: "widget-counter", operation: "increment" });
    const r = await t.platform.widget(USER, "widget-counter", "count");
    assert.deepEqual(r.view, { template: "stat", value: 1, caption: "taps", buttons: [{ label: "Add one", operation: "increment@1" }] });
    assert.equal(r.title, "Count");
    assert.match(t.platform.logLines("widget-counter", 5).join("\n"), /widget:widget-counter\/count widget_count@1 ok/);
    assert.deepEqual(t.platform.cachedWidget(USER, "widget-counter", "count")?.view, r.view);
    // Per input: another caption is another cache entry.
    assert.equal(t.platform.cachedWidget(USER, "widget-counter", "count", { caption: "x" }), undefined);
  });

  test("a widget that tries to write is refused, and its last view survives", async () => {
    await t.platform.widget(USER, "widget-counter", "count", { sneak: false });
    await assert.rejects(t.platform.widget(USER, "widget-counter", "count", { sneak: true }), /widgets are read-only/);
    const { result } = await t.platform.invoke(USER, { capabilityId: "widget-counter", operation: "widget_count" });
    assert.equal((result as { value: number }).value, 0, "nothing was written");
    const c = t.platform.cachedWidget(USER, "widget-counter", "count", { sneak: true });
    assert.match(c?.error ?? "", /read-only/);
  });

  test("agents run widgets under their own grants; others can't see them", async () => {
    const r = await t.platform.widget(t.codex, "widget-counter", "count");
    assert.equal((r.view as any).template, "stat");
    assert.match(t.platform.logLines("widget-counter", 5).join("\n"), /codex.* widget_count@1 ok/);
    await assert.rejects(t.platform.widget(t.outsider, "widget-counter", "count"), /not_found|not found|no capability/i);
    await assert.rejects(t.platform.widget(USER, "widget-counter", "nope"), /no widget nope/);
    assert.deepEqual(
      t.platform.widgetGallery(t.codex).map((c) => [c.capabilityId, c.widgets.map((w) => w.name)]),
      [["widget-counter", ["count"]]],
    );
  });

  test("Show on Home on a Home never saved: every tool named in Home's order, the one switched keeping its place", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    await installFrom(t.platform, join(FIXTURES, "running-log"));
    t.platform.registry.setHomeOrder(["ui-counter", "widget-counter", "running-log"]);
    const icons = () => t.platform.homeLayout(USER).map((e) => (e.type === "icon" ? `${e.id}${e.hidden ? " (hidden)" : ""}` : e.type));
    const order = () => ["ui-counter", "widget-counter", "running-log"].map((id) => t.platform.registry.getCapability(id)!.homeOrder);
    assert.deepEqual(t.platform.homeLayout(USER), [], "no layout stored yet");
    t.platform.showOnHome(USER, "widget-counter", false);
    assert.deepEqual(icons(), ["ui-counter", "widget-counter (hidden)", "running-log"]);
    assert.deepEqual(order(), [0, 1, 2], "search's and agents' order as it was");
    t.platform.showOnHome(USER, "widget-counter", true);
    assert.deepEqual(icons(), ["ui-counter", "widget-counter", "running-log"], "back in the place it had");
    // A tool the stored layout doesn't name (new since Home saved) is named after what's stored, where Home draws it.
    t.platform.setHomeLayout(USER, [{ type: "icon", id: "running-log" }, { type: "icon", id: "ui-counter" }]);
    t.platform.showOnHome(USER, "ui-counter", false);
    assert.deepEqual(icons(), ["running-log", "ui-counter (hidden)", "widget-counter"]);
    t.platform.setHomeLayout(USER, [{ type: "folder", key: "f1", name: "Logs", ids: ["running-log"] }]);
    assert.throws(() => t.platform.showOnHome(USER, "running-log", false), /in a folder stays on Home/);
    assert.throws(() => t.platform.showOnHome(USER, "not-installed", false), /no app not-installed/);
    assert.throws(() => t.platform.showOnHome(t.claude, "ui-counter", true), /owner/);
  });

  test("Show on Home and Add widget on a Home with a widget at a size its tool no longer offers: saved at its biggest", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    // Placed at large before a change made it small and medium only (the count widget offers those two).
    t.platform.registry.setKv("home:layout", [{ type: "icon", id: "ui-counter" }, { type: "widget", key: "w1", id: "widget-counter", widget: "count", size: "large" }]);
    assert.throws(() => t.platform.setHomeLayout(USER, t.platform.registry.getKv("home:layout")), /comes in small, medium, not large/, "saved as stored, it's refused");
    t.platform.showOnHome(USER, "ui-counter", false);
    const sizes = () => t.platform.homeLayout(USER).flatMap((e) => (e.type === "widget" ? [e.size] : []));
    assert.deepEqual(sizes(), ["medium"]);
    assert.deepEqual(t.platform.homeHidden(USER), ["ui-counter"]);
    t.platform.registry.setKv("home:layout", [{ type: "widget", key: "w1", id: "widget-counter", widget: "count", size: "large" }]);
    t.platform.placeWidget(USER, { id: "widget-counter", widget: "count", size: "small" });
    assert.deepEqual(sizes(), ["medium", "small"]);
  });

  test("Home layout: icons and widgets in order, validated, with the cached view", async () => {
    assert.deepEqual(t.platform.homeLayout(USER), []);
    await assert.rejects(async () => t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "large" }]), /comes in small, medium/);
    await assert.rejects(async () => t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small", input: { nope: 1 } }]), /input doesn't match/);
    await assert.rejects(async () => t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "gone", size: "small" }]), /has no widget gone/);
    await assert.rejects(async () => t.platform.setHomeLayout(t.claude, []), /owner/);
    const layout = t.platform.setHomeLayout(USER, [
      { type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "medium" },
      { type: "icon", id: "widget-counter" },
      { type: "icon", id: "not-installed" },
    ]);
    assert.deepEqual(
      layout.map((e) => e.type),
      ["widget", "icon"],
    );
    assert.deepEqual(layout[0], { type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "medium", title: "Count", sizes: ["small", "medium"], refreshMs: 15 * 60_000, view: null, at: null, error: null });
    const r = await t.platform.refreshHomeWidget(USER, "k1");
    assert.equal((r.view as { value: number }).value, 0);
    assert.equal(r.error, null);
    assert.equal((t.platform.homeLayout(USER)[0] as { view: { value: number } }).view.value, 0);
    await assert.rejects(t.platform.refreshHomeWidget(USER, "nope"), /no such widget/);
  });

  test("a placed widget whose options a later version no longer takes doesn't block saving Home", () => {
    // As stored before the tool changed: an input its operation doesn't take now.
    const stale = { type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small", input: { nope: 1 } };
    (t.platform as any).registry.setKv("home:layout", [stale]);
    // Moving things around (the same widget, the same input) saves.
    const layout = t.platform.setHomeLayout(USER, [{ type: "icon", id: "widget-counter" }, stale]);
    assert.deepEqual(layout.map((e) => e.type), ["icon", "widget"]);
    // New options are checked: still wrong is refused, right is saved.
    assert.throws(() => t.platform.setHomeLayout(USER, [{ ...stale, input: { nope: 2 } }]), /input doesn't match/);
    assert.equal((t.platform.setHomeLayout(USER, [{ ...stale, input: { caption: "x" } }])[0] as any).input.caption, "x");
    // A new key with the stale input is a new placement: checked.
    assert.throws(() => t.platform.setHomeLayout(USER, [{ ...stale, key: "k2" }]), /input doesn't match/);
  });

  test("Home's A–Z order is saved with the layout: off in a Hewn that never chose, left as it is when not sent, nothing saved when it's wrong (#270)", () => {
    const stored = [{ type: "icon", id: "widget-counter" }];
    // A layout stored before 0.4.17: it loads as it is, in the owner's own order.
    (t.platform as any).registry.setKv("home:layout", stored);
    assert.equal(t.platform.homeSort(USER), null);
    assert.deepEqual(t.platform.homeLayout(USER), stored);
    t.platform.setHomeLayout(USER, stored, "az");
    assert.equal(t.platform.homeSort(USER), "az");
    // A save that doesn't name the order (a drag, a widget added) leaves it.
    t.platform.setHomeLayout(USER, stored);
    assert.equal(t.platform.homeSort(USER), "az");
    // Neither the order nor the layout is saved when the order is wrong.
    assert.throws(() => t.platform.setHomeLayout(USER, [], "za"), /sort is "az" or null/);
    assert.equal(t.platform.homeSort(USER), "az");
    assert.deepEqual(t.platform.homeLayout(USER), stored);
    t.platform.setHomeLayout(USER, stored, null);
    assert.equal(t.platform.homeSort(USER), null);
    assert.equal((t.platform as any).registry.getKv("home:sort"), undefined);
    assert.throws(() => t.platform.homeSort(t.claude), /owner/);
  });

  test("Home's spacing is saved with the layout: between in a Hewn that never chose, left as it is when not sent, nothing saved when it's wrong", () => {
    const stored = [{ type: "icon", id: "widget-counter" }];
    (t.platform as any).registry.setKv("home:layout", stored);
    assert.equal(t.platform.homeDensity(USER), "between");
    t.platform.setHomeLayout(USER, stored, undefined, "spacious");
    assert.equal(t.platform.homeDensity(USER), "spacious");
    // A save that doesn't name it (a drag, a widget added) leaves it.
    t.platform.setHomeLayout(USER, stored, "az");
    assert.equal(t.platform.homeDensity(USER), "spacious");
    // Neither the spacing, the order nor the layout is saved when the spacing is wrong.
    assert.throws(() => t.platform.setHomeLayout(USER, [], null, "roomy"), /density is "spacious", "between", "compact"/);
    assert.equal(t.platform.homeDensity(USER), "spacious");
    assert.equal(t.platform.homeSort(USER), "az");
    assert.deepEqual(t.platform.homeLayout(USER), stored);
    t.platform.setHomeLayout(USER, stored, null, "compact");
    assert.equal(t.platform.homeDensity(USER), "compact");
    // The default isn't stored: a later default would reach a Hewn that never chose.
    t.platform.setHomeLayout(USER, stored, null, "between");
    assert.equal(t.platform.homeDensity(USER), "between");
    assert.equal((t.platform as any).registry.getKv("home:density"), undefined);
    assert.throws(() => t.platform.homeDensity(t.claude), /owner/);
  });

  test("with A–Z on, Home's layout is stored in the owner's own order, so My order brings it back; search and agents' lists have the tools by name, those off Home last (smoke 0.4.17 #9)", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    await installFrom(t.platform, join(FIXTURES, "running-log"));
    // The owner's order: Widget Counter, UI Counter, then Running Log off Home.
    const own = [{ type: "icon", id: "widget-counter" }, { type: "icon", id: "ui-counter" }, { type: "icon", id: "running-log", hidden: true }];
    const order = () => ["running-log", "ui-counter", "widget-counter"].map((id) => t.platform.registry.getCapability(id)!.homeOrder);
    t.platform.setHomeLayout(USER, own, "az");
    assert.deepEqual(t.platform.homeLayout(USER), own, "stored as the owner had it");
    assert.deepEqual(order(), [2, 0, 1], "by name: UI Counter, Widget Counter, then Running Log (hidden)");
    // A save that doesn't name the order keeps A–Z's.
    t.platform.setHomeLayout(USER, own.map((e) => ({ ...e, hidden: undefined })));
    assert.deepEqual(order(), [0, 1, 2], "Running Log, UI Counter, Widget Counter");
    t.platform.setHomeLayout(USER, own, null);
    assert.deepEqual(order(), [2, 1, 0], "the owner's own order again");
  });

  test("a folder on Home holds tools only, each tool in one place; a folder left without a tool is gone; a layout without folders loads as it was (#271)", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    // A layout stored before 0.4.17 has no folder: it loads unchanged.
    const stored = [{ type: "icon", id: "widget-counter" }, { type: "icon", id: "ui-counter" }];
    (t.platform as any).registry.setKv("home:layout", stored);
    assert.deepEqual(t.platform.homeLayout(USER), stored);
    const layout = t.platform.setHomeLayout(USER, [
      { type: "folder", key: "f1", name: "  Counters ", ids: ["ui-counter", "ui-counter", "not-installed"] },
      { type: "icon", id: "ui-counter" }, // in the folder already: not a second place
      { type: "icon", id: "widget-counter" },
      { type: "folder", key: "f2", name: "Left empty", ids: ["widget-counter"] }, // its one tool has its place: no folder
    ]);
    assert.deepEqual(layout, [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] }, { type: "icon", id: "widget-counter" }]);
    assert.deepEqual(t.platform.homeLayout(USER), layout);
    // The tools' own order follows: a folder's tools where the folder is.
    assert.deepEqual(t.platform.list(USER).map((c) => c.id), ["ui-counter", "widget-counter"]);
    const folder = { type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] };
    for (const [bad, why] of [
      [{ ...folder, key: "" }, /own key/],
      [{ ...folder, name: " " }, /1 to 60 characters/],
      [{ ...folder, name: "x".repeat(61) }, /1 to 60 characters/],
      [{ ...folder, ids: "ui-counter" }, /type: "folder", key, name, ids/],
      [{ ...folder, ids: [1] }, /type: "folder", key, name, ids/],
    ] as const) assert.throws(() => t.platform.setHomeLayout(USER, [bad]), why);
    assert.throws(() => t.platform.setHomeLayout(USER, [folder, { ...folder, ids: ["widget-counter"] }]), /own key/);
    // Nothing of a refused save is kept.
    assert.deepEqual(t.platform.homeLayout(USER), layout);
    // A widget's tool may sit in a folder; the widget stays on Home.
    const withWidget = t.platform.setHomeLayout(USER, [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter", "widget-counter"] }, { type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    assert.deepEqual(withWidget.map((e) => e.type), ["folder", "widget"]);
    // Its tools gone, the folder shows the ones it still has, then isn't there.
    (t.platform as any).registry.setKv("home:layout", [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter", "gone"] }, { type: "folder", key: "f2", name: "Gone", ids: ["gone"] }]);
    assert.deepEqual(t.platform.homeLayout(USER), [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] }]);
    // The folders alone, for search: the same, and the owner's only.
    assert.deepEqual(t.platform.homeFolders(USER), [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] }]);
    assert.throws(() => t.platform.homeFolders(t.claude), /owner/);
  });

  test("a folder never holds a connection, and its key is its own among the widgets' keys too (#271)", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    await installFrom(t.platform, join(FIXTURES, "login-connection"));
    // A connection named in a folder is left out of it; with no tool left, the folder isn't kept either.
    const saved = t.platform.setHomeLayout(USER, [
      { type: "folder", key: "f1", name: "Counters", ids: ["login-connection", "ui-counter"] },
      { type: "folder", key: "f2", name: "Only a connection", ids: ["login-connection"] },
    ]);
    assert.deepEqual(saved, [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] }]);
    // Folders and widgets share one set of keys: a folder can't take a placed widget's, nor a widget a folder's.
    const widget = { type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" };
    const before = t.platform.homeLayout(USER);
    assert.throws(() => t.platform.setHomeLayout(USER, [widget, { type: "folder", key: "k1", name: "Counters", ids: ["ui-counter"] }]), /own key/);
    assert.throws(() => t.platform.setHomeLayout(USER, [{ type: "folder", key: "k1", name: "Counters", ids: ["ui-counter"] }, widget]), /its own key/);
    assert.deepEqual(t.platform.homeLayout(USER), before, "nothing is saved");
  });

  test("a placed size the widget no longer offers shows at its biggest", () => {
    (t.platform as any).registry.setKv("home:layout", [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "large" }]);
    assert.equal((t.platform.homeLayout(USER)[0] as { size: string }).size, "medium");
  });

  test("placing a widget puts it at the end of Home, after the icons already there", async () => {
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    const first = t.platform.placeWidget(USER, { id: "widget-counter", widget: "count", size: "small" });
    assert.deepEqual(first.map((e) => (e.type === "icon" ? e.id : e.type === "widget" ? `widget:${e.widget}` : e.key)), ["widget-counter", "ui-counter", "widget:count"]);
    const second = t.platform.placeWidget(USER, { id: "widget-counter", widget: "count", size: "medium", input: { caption: "x" } });
    assert.equal(second.length, 4);
    assert.notEqual((second[2] as any).key, (second[3] as any).key);
    assert.throws(() => t.platform.placeWidget(USER, { id: "widget-counter", widget: "count", size: "large" }), /comes in small, medium/);
    assert.throws(() => t.platform.placeWidget(t.claude, { id: "widget-counter", widget: "count", size: "small" }), /owner/);
  });

  test("deleting a widget: a manifest-only version without it, and it leaves Home", async () => {
    t.platform.placeWidget(USER, { id: "widget-counter", widget: "count", size: "small" });
    await assert.rejects(t.platform.removeWidget(USER, "widget-counter", "nope"), /no widget nope/);
    await assert.rejects(t.platform.removeWidget(t.claude, "widget-counter", "count"), /owner/);
    // A version made now would fail a change on its way at its end: it waits for that one.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.queue(async () => void (await gate));
    const change = await t.platform.modify(USER, { capabilityId: "widget-counter", request: "x" });
    await assert.rejects(t.platform.removeWidget(USER, "widget-counter", "count"), /a change to widget-counter is on its way/);
    release();
    await settled(t.platform, change.buildId);
    // So would a paused change's Continue (it carries on from work kept before this version): it waits until that one is stopped.
    t.queue(() => {
      throw Object.assign(new Error("used its allowance"), { paused: true });
    });
    const paused = await settled(t.platform, (await t.platform.modify(USER, { capabilityId: "widget-counter", request: "y" })).buildId);
    await assert.rejects(t.platform.removeWidget(USER, "widget-counter", "count"), {
      message: `a change to widget-counter is paused (build ${paused.buildId}); delete the widget once it's continued and done, or stopped`,
    });
    t.platform.cancelBuild(USER, paused.buildId);
    const b = await settled(t.platform, (await t.platform.removeWidget(USER, "widget-counter", "count")).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.builder, "keep");
    assert.equal(t.platform.activeManifest("widget-counter").widgets, undefined);
    assert.ok(t.platform.activeManifest("widget-counter").operations.some((o) => o.name === "widget_count"), "its operation stays");
    assert.ok(!t.platform.homeLayout(USER).some((e) => e.type === "widget"));
  });

  test("a refresh that fails comes back as a value with the last view", async () => {
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small", input: { sneak: true } }]);
    const r = await t.platform.refreshHomeWidget(USER, "k1");
    assert.match(r.error ?? "", /read-only/);
    assert.equal(r.view, null);
  });

  test("a widget removed by a later version stays on Home as missing", async () => {
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "widget-counter", request: "drop the widget" }),
      (ws) => editJson(join(ws, "capability.json"), (m) => delete m.widgets),
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.activeManifest("widget-counter").widgets, undefined);
    const [entry] = t.platform.homeLayout(USER);
    assert.equal((entry as { missing?: true }).missing, true);
    // It may stay where it is, but can't be placed anew.
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    await assert.rejects(async () => t.platform.setHomeLayout(USER, [{ type: "widget", key: "k2", id: "widget-counter", widget: "count", size: "small" }]), /has no widget/);
  });
});

describe("widgets: redrawn when their tool's data changes", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
  });
  afterEach(() => t.cleanup());
  const changed = (since: string) => t.platform.homeChanges(USER, since);
  const increment = { capabilityId: "widget-counter", operation: "increment" };

  test("a write by an agent, the tool's screen, a schedule or a widget's button names that tool, and no other", async () => {
    // ui-counter has the screen (its own UI session); widget-counter the rest.
    const screen = t.platform.uiAgent(t.platform.redeemUiTicket(t.platform.createUiTicket("ui-counter"), "ui-counter"), "ui-counter")!;
    const schedule = t.platform.createSchedule(USER, { capabilityId: "widget-counter", operation: "increment", input: {}, cadence: "hourly" });
    const writes: [string, string, () => Promise<unknown>][] = [
      ["an agent", "widget-counter", () => t.platform.invoke(t.codex, increment)],
      ["the tool's screen", "ui-counter", () => t.platform.invoke(screen, { capabilityId: "ui-counter", operation: "increment" })],
      ["a schedule", "widget-counter", () => t.platform.runDueSchedules(schedule.nextRunAt!)],
      // A widget's button on Home: the owner's call.
      ["a widget's button", "widget-counter", () => t.platform.invoke(USER, increment)],
    ];
    for (const [who, tool, write] of writes) {
      const { at } = changed("");
      await write();
      const c = changed(at);
      assert.deepEqual(Object.keys(c.tools ?? {}), [tool], who);
      assert.ok(c.tools![tool] > Number(at.split(".")[1]), who);
      assert.deepEqual(changed(c.at).tools, {}, `${who}: told once`);
    }
  });

  test("a read, and a widget's own run, change nothing", async () => {
    const { at } = changed("");
    await t.platform.invoke(t.codex, { capabilityId: "widget-counter", operation: "widget_count" });
    await t.platform.widget(USER, "widget-counter", "count");
    assert.deepEqual(changed(at), { at, list: false, tools: {} });
  });

  test("a refresh says which change it shows, so Home doesn't run it again for that one", async () => {
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    const { at } = changed("");
    await t.platform.invoke(USER, increment);
    const r = await t.platform.refreshHomeWidget(USER, "k1");
    assert.equal((r.view as { value: number }).value, 1);
    assert.ok(r.seen >= changed(at).tools!["widget-counter"], "shows the press");
    await t.platform.invoke(t.codex, increment);
    assert.ok(changed(at).tools!["widget-counter"] > r.seen, "a later write is newer than what it shows");
  });

  test("Home loaded after a write its widget's view doesn't show marks that widget stale, however recent the view", async () => {
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    const entry = () => t.platform.homeLayout(USER)[0] as { stale?: true; view: { value: number } };
    await t.platform.refreshHomeWidget(USER, "k1");
    assert.equal(entry().stale, undefined);
    // The owner opens the tool from Home, changes something on its screen and comes back, within the minute.
    await t.platform.invoke(USER, increment);
    assert.equal(entry().stale, true);
    assert.equal(entry().view.value, 0, "the cached view, drawn before the write");
    await t.platform.invoke(t.codex, { capabilityId: "ui-counter", operation: "increment" });
    await t.platform.refreshHomeWidget(USER, "k1");
    assert.equal(entry().stale, undefined, "redrawn; another tool's write doesn't touch it");
  });

  test("Start over with sample data: the replay's writes are a change too, after the emptying Home may have asked about", async () => {
    const f = fixtureCopy((_m, dir) => {
      mkdirSync(join(dir, "sample"), { recursive: true });
      writeFileSync(join(dir, "sample", "calls.json"), JSON.stringify([{ operation: "increment" }, { operation: "increment" }]));
    });
    try {
      const s = setup();
      try {
        await installFrom(s.platform, f.dir);
        // Home asks between the emptying and the replay (the start-over's own line comes between them).
        let between = "";
        const add = s.platform.registry.addLifecycleEvent.bind(s.platform.registry);
        s.platform.registry.addLifecycleEvent = (id, action, ...rest) => (action === "start-over" && (between = s.platform.homeChanges(USER, "").at), add(id, action, ...rest));
        const r = await s.platform.startOver(USER, "widget-counter", { confirm: "widget-counter", sample: true });
        assert.equal(r.sample?.calls, 2);
        assert.ok(between);
        assert.deepEqual(Object.keys(s.platform.homeChanges(USER, between).tools ?? {}), ["widget-counter"], "the replay came after Home's question");
      } finally {
        s.cleanup();
      }
    } finally {
      f.remove();
    }
  });

  test("sample data that stops part way on Start over leaves none of its rows, and Home hears of it", async () => {
    const f = fixtureCopy((_m, dir) => {
      mkdirSync(join(dir, "sample"), { recursive: true });
      writeFileSync(join(dir, "sample", "calls.json"), JSON.stringify([{ operation: "increment" }, { operation: "increment" }]));
    });
    const s = setup();
    try {
      await installFrom(s.platform, f.dir);
      // The second call fails this time: the first one's write is emptied again.
      const validation = (s.platform as any).d.validation;
      const replay = validation.replayCall.bind(validation);
      let n = 0;
      validation.replayCall = (...a: unknown[]) => (++n === 2 ? Promise.reject(new Error("it broke")) : replay(...a));
      let between = "";
      const add = s.platform.registry.addLifecycleEvent.bind(s.platform.registry);
      s.platform.registry.addLifecycleEvent = (id, action, ...rest) => (action === "start-over" && !between && (between = s.platform.homeChanges(USER, "").at), add(id, action, ...rest));
      const r = await s.platform.startOver(USER, "widget-counter", { confirm: "widget-counter", sample: true });
      assert.equal(r.sample?.calls, 1);
      assert.ok(r.sample?.failed);
      const { result } = await s.platform.invoke(USER, { capabilityId: "widget-counter", operation: "widget_count" });
      assert.equal((result as { value: number }).value, 0, "started over without the sample data");
      assert.deepEqual(Object.keys(s.platform.homeChanges(USER, between).tools ?? {}), ["widget-counter"]);
    } finally {
      s.cleanup();
      f.remove();
    }
  });

  test("a rollback is a change too: Home hears of it, and a widget drawn before it is stale", async () => {
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    const stale = () => (t.platform.homeLayout(USER)[0] as { stale?: true }).stale;
    const b = await t.build(() => t.platform.modify(USER, { capabilityId: "widget-counter", request: "x" }), () => {});
    assert.equal(b.status, "promoted", b.log.join("\n"));
    await t.platform.refreshHomeWidget(USER, "k1");
    const { at } = changed("");
    await t.platform.rollback(USER, "widget-counter", 1);
    assert.deepEqual(Object.keys(changed(at).tools ?? {}), ["widget-counter"]);
    assert.equal(stale(), true);
  });

  test("a write that fails is a change too (what it wrote stays), and so is a start over", async () => {
    let { at } = changed("");
    await assert.rejects(t.platform.invoke(t.codex, { ...increment, input: { nope: 1 } }));
    assert.deepEqual(Object.keys(changed(at).tools ?? {}), ["widget-counter"], "a write that failed");
    ({ at } = changed(""));
    await t.platform.startOver(USER, "widget-counter", { confirm: "widget-counter" });
    assert.deepEqual(Object.keys(changed(at).tools ?? {}), ["widget-counter"], "a start over");
  });

  test("an update undone after its migrations ran is a change too", async () => {
    const { at } = changed("");
    const registry = (t.platform as any).registry;
    const promote = registry.promote.bind(registry);
    // Hewn's own database fails inside the activation, after the migrations ran: once.
    registry.promote = () => {
      registry.promote = promote;
      throw new Error("the database is gone");
    };
    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "widget-counter", request: "a note" }),
      (ws) => writeFileSync(join(ws, "migrations", "002_note.sql"), "ALTER TABLE counter ADD COLUMN note TEXT;"),
    );
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.ok(b.log.some((l) => /may have been undone/.test(l)), b.log.join("\n"));
    assert.deepEqual(Object.keys(changed(at).tools ?? {}), ["widget-counter"]);
  });

  test("what a placed widget's view shows is forgotten with its cached views, and when it leaves Home", async () => {
    const seen = () => [...((t.platform as any).d.widgets.seen as Map<string, number>).keys()];
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    await t.platform.refreshHomeWidget(USER, "k1");
    assert.equal(seen().length, 1);
    await t.platform.widget(USER, "widget-counter", "count", { caption: "a preview" });
    assert.equal(seen().length, 1, "a preview's run adds nothing");
    await t.platform.startOver(USER, "widget-counter", { confirm: "widget-counter" });
    assert.deepEqual(seen(), [], "a start over");
    await t.platform.refreshHomeWidget(USER, "k1");
    t.platform.setHomeLayout(USER, []);
    assert.deepEqual(seen(), [], "off Home");
  });

  test("an import is a change too", async () => {
    // A counter whose table starts empty (an import needs empty tables), and a widget that reads it empty.
    const f = fixtureCopy((_m, dir) => {
      writeFileSync(join(dir, "migrations", readdirSync(join(dir, "migrations"))[0]), "CREATE TABLE counter (id INTEGER PRIMARY KEY, n INTEGER NOT NULL);");
      editText(join(dir, "src", "index.ts"), (src) => src.replace(".get() as { n: number }).n", ".get() as { n: number } | undefined)?.n ?? 0").replace('"UPDATE counter SET n = n + 1 WHERE id = 1"', '"INSERT INTO counter VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET n = n + 1"'));
    });
    const s = setup();
    try {
      await installFrom(s.platform, f.dir);
      s.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
      assert.equal(((await s.platform.refreshHomeWidget(USER, "k1")).view as { value: number }).value, 0);
      const { at } = s.platform.homeChanges(USER, "");
      assert.deepEqual(await s.platform.importData(USER, "widget-counter", { counter: [{ id: 1, n: 5 }] }), { rows: 1 });
      assert.deepEqual(Object.keys(s.platform.homeChanges(USER, at).tools ?? {}), ["widget-counter"]);
      assert.equal((s.platform.homeLayout(USER)[0] as { stale?: true }).stale, true);
    } finally {
      s.cleanup();
      f.remove();
    }
  });

  test("the tool list: a change worth a log line, a build's steps", async () => {
    const { at } = changed("");
    t.platform.rename(USER, "ui-counter", "Tally");
    const c = changed(at);
    assert.equal(c.list, true);
    assert.deepEqual(c.tools, {}, "no tool's data");
    assert.equal(changed(c.at).list, false);
    const b = await t.build(() => t.platform.modify(USER, { capabilityId: "ui-counter", request: "x" }), () => {});
    assert.equal(b.status, "promoted", b.log.join("\n"));
    const after = changed(c.at);
    assert.equal(after.list, true);
    // A new version's migrations may change its data, and its widgets draw with its code.
    assert.deepEqual(Object.keys(after.tools ?? {}), ["ui-counter"]);
  });

  test("asking reads no rows and starts no isolate; an answer from before a restart, or none, is everything", async () => {
    const { at } = changed("");
    const { registry, runtime } = t.platform as unknown as { registry: { db: { prepare: (s: string) => unknown; exec: (s: string) => void } }; runtime: { invoke: (...a: unknown[]) => unknown } };
    const prepare = registry.db.prepare.bind(registry.db);
    const invoke = runtime.invoke.bind(runtime);
    const touched: string[] = [];
    registry.db.prepare = (s) => (touched.push(s), prepare(s));
    runtime.invoke = (...a) => (touched.push("isolate"), invoke(...a));
    try {
      for (let i = 0; i < 20; i++) changed(at);
    } finally {
      registry.db.prepare = prepare;
      runtime.invoke = invoke;
    }
    assert.deepEqual(touched, []);
    assert.deepEqual(changed(""), { at, list: true, tools: null });
    assert.deepEqual(changed(`another.${at.split(".")[1]}`), { at, list: true, tools: null });
    assert.deepEqual(changed(`${at.split(".")[0]}.999`), { at, list: true, tools: null }, "a number it never gave");
    assert.throws(() => t.platform.homeChanges(t.codex, at), /owner/);
  });
});

describe("widgets: a button's press on Home, in one step", () => {
  let t: ReturnType<typeof setup>;
  let remove = () => {};
  beforeEach(() => (t = setup()));
  afterEach(() => (t.cleanup(), remove()));
  const place = async (dir = join(FIXTURES, "widget-counter")) => {
    await installFrom(t.platform, dir);
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    await t.platform.refreshHomeWidget(USER, "k1");
  };
  const add = { operation: "increment@1", input: {} };

  test("a press runs the button's operation as the owner and comes back with the widget redrawn", async () => {
    await place();
    const r = await t.platform.pressHomeWidget(USER, "k1", add);
    assert.ok(!("confirm" in r));
    assert.equal((r.view as { value: number }).value, 1);
    assert.equal(r.error, null);
    const log = t.platform.logLines("widget-counter", 5).join("\n");
    assert.match(log, /user increment@1 ok/);
    assert.match(log, /widget:widget-counter\/count widget_count@1 ok/);
    assert.deepEqual(t.platform.homeChanges(USER, `${t.platform.homeChanges(USER, "").at.split(".")[0]}.${r.seen}`).tools, {}, "the redraw shows the press");
  });

  test("only a button the widget's current view declares runs, with its own input", async () => {
    await assert.rejects(t.platform.pressHomeWidget(USER, "nope", add), /no such widget/);
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    t.platform.setHomeLayout(USER, [{ type: "widget", key: "k1", id: "widget-counter", widget: "count", size: "small" }]);
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", add), { code: "conflict", message: /hasn't drawn a view yet/ });
    await t.platform.refreshHomeWidget(USER, "k1");
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { operation: "increment@1", input: { by: 5 } }), { code: "conflict", message: /doesn't show that button now/ });
    await assert.rejects(t.platform.pressHomeWidget(USER, "k1", { operation: "widget_count@1", input: {} }), /doesn't show that button/);
    await assert.rejects(t.platform.pressHomeWidget(t.claude, "k1", add), /owner/);
    const { result } = await t.platform.invoke(USER, { capabilityId: "widget-counter", operation: "widget_count" });
    assert.equal((result as { value: number }).value, 0, "nothing ran");
  });

  test("a destructive operation asks first: nothing runs until the owner said yes", async () => {
    const f = fixtureCopy((m) => (m.operations.find((o: { name: string }) => o.name === "increment").sideEffect = "destructive"));
    remove = f.remove;
    await place(f.dir);
    assert.deepEqual(await t.platform.pressHomeWidget(USER, "k1", add), { confirm: true });
    const { result } = await t.platform.invoke(USER, { capabilityId: "widget-counter", operation: "widget_count" });
    assert.equal((result as { value: number }).value, 0, "nothing ran");
    const r = await t.platform.pressHomeWidget(USER, "k1", add, true);
    assert.equal(((r as { view: { value: number } }).view).value, 1);
  });

  test("a hitl operation (ABI 2.9) never runs from a widget, said yes to or not: the owner opens the app to run it", async () => {
    const f = fixtureCopy((m) => ((m.abi = "2.9"), (m.operations.find((o: { name: string }) => o.name === "increment").hitl = true)));
    remove = f.remove;
    await place(f.dir);
    for (const confirmed of [false, true]) await assert.rejects(t.platform.pressHomeWidget(USER, "k1", add, confirmed), { code: "forbidden", message: /increment@1 acts in the owner's name \(hitl\): open .+ to run it/ });
    const { result } = await t.platform.invoke(USER, { capabilityId: "widget-counter", operation: "widget_count" });
    assert.equal((result as { value: number }).value, 0, "nothing ran");
    assert.equal(t.platform.confirmations(USER).length, 0, "nothing waits either");
  });
});

describe("widgets in agent chats (MCP Apps)", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let url: string;
  const connect = async (token: string) => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return client;
  };
  beforeEach(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    url = serverUrl(server);
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("widgets_show is always listed (a client may never re-list), bound to ui://hewn/widget", async () => {
    const before = await connect(TOKENS.codex);
    assert.ok((await before.listTools()).tools.some((x) => x.name === "widgets_show"));
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    const c = await connect(TOKENS.codex);
    const tool = (await c.listTools()).tools.find((x) => x.name === "widgets_show");
    assert.deepEqual((tool?._meta as any)?.ui, { resourceUri: "ui://hewn/widget" });
    assert.match(c.getInstructions() ?? "", /Widgets: count\./);
  });

  test("the result carries the view model and a text rendering; the resource draws it with no network", async () => {
    await installFrom(t.platform, join(FIXTURES, "widget-counter"));
    const c = await connect(TOKENS.codex);
    const r: any = await c.callTool({ name: "widgets_show", arguments: { capabilityId: "widget-counter", widget: "count", size: "large" } });
    assert.equal(r.isError, undefined);
    assert.equal(r.content[0].text, "Count: 0\ntaps");
    assert.equal(r.structuredContent.view.template, "stat");
    assert.equal(r.structuredContent.size, "medium", "large isn't offered: falls back to medium");
    const sneaky: any = await c.callTool({ name: "widgets_show", arguments: { capabilityId: "widget-counter", widget: "count", input: { sneak: true } } });
    assert.equal(sneaky.isError, true);
    assert.match(sneaky.content[0].text, /read-only/);

    const { resources } = await c.listResources();
    assert.deepEqual(resources.map((x) => [x.uri, x.mimeType]), [["ui://hewn/widget", "text/html;profile=mcp-app"]]);
    const [html] = (await c.readResource({ uri: "ui://hewn/widget" })).contents as { text: string; _meta: any }[];
    assert.match(html.text, /function renderWidget/);
    assert.match(html.text, /ui\/notifications\/tool-result/);
    assert.match(html.text, /"tools\/call", { name: "capabilities_invoke"/, "buttons call the operation through the host");
    assert.equal(r.structuredContent.capabilityId, "widget-counter");
    assert.deepEqual(r.structuredContent.input, {});
    // The same corner icon as on Home: the capability's app icon, inlined.
    assert.deepEqual(r.structuredContent.icon, { id: "widget-counter", name: t.platform.activeManifest("widget-counter").name, hue: t.platform.hueOf("widget-counter") });
    assert.match(html.text, /icon: s\.icon/);
    assert.doesNotMatch(html.text, /<script[^>]+src=|<link[^>]+href=|^\s*import .* from/m, "everything inlined");
    assert.doesNotMatch(/<style>([\s\S]*?)<\/style>/.exec(html.text)![1], /@import|url\(\s*["']?https?:/, "its CSS loads nothing");
    assert.deepEqual(html._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    await assert.rejects(c.readResource({ uri: "ui://hewn/other" }));
  });
});

/** What a builder does in a widgets build of ui-counter: one widget, its read operation, a test. */
const addCountWidget = (ws: string) => {
  editJson(join(ws, "capability.json"), (m) => {
    m.abi = "2.3";
    m.operations.push({ name: "widget_count", description: "Count widget", version: 1, sideEffect: "read", inputSchema: { type: "object", properties: {} }, outputSchema: { type: "object", required: ["template"] } });
    m.widgets = [{ name: "count", version: 1, title: "Count", operation: "widget_count@1", sizes: ["small"], open: "ui" }];
  });
  editText(join(ws, "src/index.ts"), (s) => s.replace(/};\s*$/, `  "widget_count@1": (_: unknown, { db }: Ctx) => ({ template: "stat", value: count(db), caption: "taps" }),\n};\n`));
  editJson(join(ws, "tests/cases.json"), (c) => c.push({ name: "widget", operation: "widget_count", input: {}, expect: { template: "stat", value: 1 } }));
};

describe("widgets builds (kind widgets)", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
  });
  afterEach(() => t.cleanup());

  test("adds widgets without touching the capability, with a focused brief", async () => {
    let brief = "";
    let contract = "";
    const b = await t.build(
      () => t.platform.addWidgets(t.claude, { capabilityId: "ui-counter" }),
      (ws, job) => {
        assert.equal(job.kind, "widgets");
        brief = readFileSync(join(ws, "BUILDER.md"), "utf8");
        contract = readFileSync(join(ws, "BRIEF.md"), "utf8");
        addCountWidget(ws);
      },
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(b.kind, "widgets");
    assert.match(brief, /# Build: widgets `ui-counter`/);
    assert.match(brief, /Propose 1–3 widgets/);
    assert.match(brief, /see "Widgets \(ABI 2\.8\)" in `BRIEF\.md`/);
    assert.match(contract, /### Widgets \(ABI 2\.8\)/, "and BRIEF.md has it");
    // The tool's own widget first (#268): drawn in its look, its layout under ui/widgets/, and no Refresh button.
    assert.match(brief, /Draw each widget yourself, in the tool's own look/);
    assert.match(brief, /`ui\/widgets\/<name>\.html`/);
    assert.match(brief, /No Refresh button/);
    assert.match(contract, /\*\*Draw the app's own:\*\*[^]*#### Card widgets \(ABI 2\.3\)/, "BRIEF.md leads with the app's own widget, cards after");
    assert.match(b.log.join("\n"), /widgets only: count/);
    assert.equal(((await t.platform.widget(USER, "ui-counter", "count")).view as any).template, "stat");
  });

  test("anything beyond widgets fails the build and leaves the capability as it was", async () => {
    const cases: [string, (ws: string) => void, RegExp][] = [
      ["an existing operation", (ws) => editJson(join(ws, "capability.json"), (m) => (m.operations[0].description = "Add one more")), /increment@1 changed/],
      ["requires", (ws) => editJson(join(ws, "capability.json"), (m) => (m.requires = { hosts: ["example.com"] })), /"requires" changed/],
      ["a migration", (ws) => writeFileSync(join(ws, "migrations/002_more.sql"), "CREATE TABLE more (id INTEGER);"), /migrations\/002_more.sql added/],
      ["the UI", (ws) => editText(join(ws, "ui/index.html"), (s) => s + "<!-- -->"), /ui\/index.html changed/],
      [
        "a new write operation",
        (ws) => {
          editJson(join(ws, "capability.json"), (m) => m.operations.push({ name: "reset", description: "r", version: 1, sideEffect: "write", inputSchema: { type: "object" }, outputSchema: { type: "object" } }));
          editText(join(ws, "src/index.ts"), (s) => s.replace(/};\s*$/, `  "reset@1": () => ({}),\n};\n`));
        },
        /reset@1 is new and write/,
      ],
    ];
    for (const [what, extra, why] of cases) {
      const b = await t.build(() => t.platform.addWidgets(USER, { capabilityId: "ui-counter", request: "count" }), (ws) => (addCountWidget(ws), extra(ws)));
      assert.equal(b.status, "failed", what);
      assert.match(b.log.join("\n"), why, what);
    }
    const none = await t.build(() => t.platform.addWidgets(USER, { capabilityId: "ui-counter" }), () => {});
    assert.match(none.log.join("\n"), /declares no widgets/);
    assert.equal(t.platform.activeManifest("ui-counter").widgets, undefined);
  });

  test("needs modify; not for connections; a retry stays a widgets build", async () => {
    await assert.rejects(t.platform.addWidgets(t.codex, { capabilityId: "ui-counter" }), /lacks scope: modify/);
    await installFrom(t.platform, join(FIXTURES, "login-connection"));
    await assert.rejects(t.platform.addWidgets(USER, { capabilityId: "login-connection" }), /connections have no widgets/);
    const failed = await t.build(() => t.platform.addWidgets(USER, { capabilityId: "ui-counter", request: "the count" }), () => {});
    assert.equal(failed.status, "failed");
    t.queue(addCountWidget);
    const retry = await t.platform.retryBuild(USER, failed.buildId, { fix: true });
    const done = await settled(t.platform, retry.buildId);
    assert.equal(done.kind, "widgets");
    assert.equal(done.status, "promoted", done.log.join("\n"));
  });
});

describe("create with widgets", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  test("widgets: true chains a widgets build after the capability promotes; an agent's waits for the owner too (approval mode wait)", async () => {
    t.queue((ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }), addCountWidget);
    const b = await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter.", widgets: true });
    assert.ok(b.widgetsBuildId);
    assert.equal(t.platform.getBuild(t.claude, b.widgetsBuildId!).status, "waiting");
    assert.equal((await t.platform.settle(b.buildId)).status, "review");
    assert.equal(t.platform.getBuild(t.claude, b.widgetsBuildId!).status, "waiting", "not before the owner approves the tool");
    assert.equal((await t.platform.approveBuild(USER, b.buildId)).status, "promoted");
    const w = await t.platform.settle(b.widgetsBuildId!);
    assert.equal(w.status, "review", w.log.join("\n"));
    assert.equal(w.review!.approval, "wait");
    assert.equal(t.platform.activeManifest("ui-counter").widgets, undefined, "not live before the owner approves it");
    assert.equal((await t.platform.approveBuild(USER, w.buildId)).status, "promoted");
    assert.deepEqual(t.platform.activeManifest("ui-counter").widgets?.map((x) => x.name), ["count"]);
    await assert.rejects(t.platform.create(t.claude, { name: "Conn", purpose: "p", requirements: "r", kind: "connection", widgets: true }), /connection has no widgets/);
  });

  test("an agent's widgets build chained after the owner's create is the agent's change: on Checking required it waits for review", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    t.queue(async (ws) => {
      await gate;
      cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true });
    }, addCountWidget);
    const own = await t.platform.create(USER, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter." });
    const w = await t.platform.addWidgets(t.claude, { capabilityId: "ui-counter", after: own.buildId });
    open();
    assert.equal((await t.platform.settle(own.buildId)).status, "promoted");
    const done = await t.platform.settle(w.buildId);
    assert.equal(done.status, "review", done.log.join("\n"));
    assert.deepEqual(done.review!.newOperations.map((o) => o.key), ["widget_count@1"]);
    assert.equal(t.platform.activeManifest("ui-counter").widgets, undefined, "not live");
  });
});

describe("create with widgets across a restart", () => {
  test("the interrupted create is retried, and its widgets build follows the retry", async () => {
    const t = setup();
    // The first platform's builder never finishes: Hewn "stops" mid-build.
    t.queue(() => new Promise<void>(() => {}));
    const b = await t.platform.create(t.claude, { name: "UI Counter", purpose: "Count taps.", requirements: "A counter.", widgets: true });
    t.platform.close();

    const scripts: Script[] = [(ws) => cpSync(join(FIXTURES, "ui-counter"), ws, { recursive: true }), addCountWidget];
    const fresh = platformWith(t.home, () => ({ name: "script", build: async (job) => scripts.shift()!(job.workspace, job) }), { attempts: 1 });
    try {
      const [retry] = await fresh.recoverInterruptedBuilds();
      assert.ok(retry, "the widgets build waiting for it doesn't stop the retry");
      assert.equal(fresh.registry.getBuild(b.widgetsBuildId!)!.dependsOn, retry, "re-pointed to the retry");
      assert.equal((await settled(fresh, retry)).status, "promoted");
      const w = await settled(fresh, b.widgetsBuildId!);
      assert.equal(w.status, "promoted", w.log.join("\n"));
    } finally {
      await fresh.drain();
      fresh.close();
    }
  });
});

describe("widgets: building", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));
  afterEach(() => t.cleanup());

  const buildWith = async (edit: (m: Record<string, any>, dir: string) => void) => {
    const f = fixtureCopy(edit);
    try {
      const b = await t.platform.install(USER, { name: "Widget Counter", purpose: "p", builder: `copy:${f.dir}` });
      return await settled(t.platform, b.buildId);
    } finally {
      f.remove();
    }
  };

  test("a widget's test case must return something a template can draw", async () => {
    const bad = await buildWith((m, dir) => {
      writeFileSync(join(dir, "src/index.ts"), `export const operations = { "increment@1": () => ({ count: 1 }), "widget_count@1": () => ({ template: "stat" }) };`);
    });
    assert.equal(bad.status, "failed");
    assert.match(bad.log.join("\n"), /widget count returned something no template can draw/);
  });

  test("every widget needs a test case", async () => {
    const b = await buildWith((_m, dir) => writeFileSync(join(dir, "tests/cases.json"), JSON.stringify([{ name: "inc", operation: "increment", input: {}, expect: { count: 1 } }])));
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /count: no case calls widget_count@1/);
  });

  test("a widget's operation is tested read-only", async () => {
    const b = await buildWith((_m, dir) => writeFileSync(join(dir, "tests/cases.json"), JSON.stringify([{ name: "w", operation: "widget_count", input: { sneak: true } }])));
    assert.equal(b.status, "failed");
    assert.match(b.log.join("\n"), /widgets are read-only/);
  });
});
