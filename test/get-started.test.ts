// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started (#478): an Official tool a new Hewn installs by itself, for the owner and its own screen only.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { after, describe, test } from "node:test";
import { type Agent, GET_STARTED, USER } from "@hewntools/core/auth.ts";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { getStartedInstall, installGetStarted } from "@hewntools/host-workerd/surface/get-started.ts";
import { toolsFor } from "@hewntools/host-workerd/mcp.ts";
import { editJson, installSeed, setup } from "./helpers.ts";

const shelf = readShelf(resolve(import.meta.dirname, "../seeds"));
const host = { shelf: { tools: async () => shelf, image: async () => undefined } };

describe("Get started (#478)", () => {
  const made: ReturnType<typeof setup>[] = [];
  const fresh = () => {
    const t = setup();
    made.push(t);
    return t;
  };
  after(() => made.forEach((t) => t.cleanup()));

  test("a new Hewn installs it from Official Tools, once: deleted, it isn't put back by itself, and Official Tools bring it back", async () => {
    const t = fresh();
    assert.equal(t.platform.registry.fresh, true);
    await installGetStarted(t.platform, host);
    const cap = t.platform.registry.getCapability(GET_STARTED);
    assert.equal(cap?.activeVersion, 1);
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), GET_STARTED);
    // Home: its tile, then its widget of the six steps, 4 × 4 (r6).
    assert.deepEqual(
      t.platform.homeLayout(USER).map((e) => (e.type === "widget" ? [e.type, e.id, e.widget, e.size] : e.type === "icon" ? [e.type, e.id] : [e.type])),
      [["icon", GET_STARTED], ["widget", GET_STARTED, "progress", "large"]],
    );
    // Its own data, empty: nothing chosen yet.
    assert.deepEqual((await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} })).result, { path: null, screen: "start", done: [], skipped: [], style: null, updated_at: null });

    t.platform.archive(USER, GET_STARTED);
    await t.platform.purge(USER, GET_STARTED, GET_STARTED);
    assert.equal(t.platform.registry.getCapability(GET_STARTED)?.activeVersion ?? null, null);
    await installGetStarted(t.platform, host);
    assert.equal(t.platform.registry.getCapability(GET_STARTED)?.activeVersion ?? null, null, "put back after a delete");

    const preview = await t.platform.hubStage(USER, shelf.tools, GET_STARTED);
    assert.equal((await t.platform.settle((await t.platform.installBundle(USER, preview.token, { name: preview.name })).buildId)).status, "promoted");
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), GET_STARTED);
  });

  test("while it's installed, Home is told; a failed install says why, and Try again installs it", async () => {
    const t = fresh();
    let fail = true;
    const flaky = { shelf: { tools: async () => (fail ? Promise.reject(new Error("Official Tools couldn't be read")) : shelf), image: async () => undefined } };
    // Before a try: nothing to say.
    assert.equal(getStartedInstall(t.platform), null);
    const first = installGetStarted(t.platform, flaky);
    assert.equal(getStartedInstall(t.platform)?.state, "installing");
    // Twice at once: the one under way.
    assert.equal(installGetStarted(t.platform, flaky), first);
    await first;
    assert.deepEqual(getStartedInstall(t.platform), { state: "failed", reason: "Official Tools couldn't be read", card: { id: GET_STARTED, name: "Get started" } });
    fail = false;
    await installGetStarted(t.platform, flaky);
    assert.equal(t.platform.registry.getCapability(GET_STARTED)?.activeVersion, 1);
    // Installed: nothing more to say.
    assert.equal(getStartedInstall(t.platform), null);
  });

  test("it never counts in the usage counts: not as a tool, its install not as a build, its use not as a call; an ordinary tool's use counts (#492)", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // The owner, and its own screen, use it: on the first day and again.
    const page: Agent = { id: `ui:${GET_STARTED}`, kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities: new Set([GET_STARTED]) };
    for (const who of [USER, page]) {
      await t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
      await t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "save_progress", operationVersion: 1, input: { path: "build", screen: "sent", done: ["sent", "usage"] } });
    }
    const only = t.platform.usageCounts(USER);
    assert.deepEqual(
      { tools: only.tools, builds: only.builderBuilds + only.agentBuilds + only.installs + only.quickChanges, personCalls24h: only.personCalls24h, personCalls7d: only.personCalls7d, agentCalls24h: only.agentCalls24h, agentCalls7d: only.agentCalls7d },
      { tools: 0, builds: 0, personCalls24h: 0, personCalls7d: 0, agentCalls24h: 0, agentCalls7d: 0 },
    );
    // Used again: still nothing.
    await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
    const again = t.platform.usageCounts(USER);
    assert.deepEqual([again.tools, again.personCalls24h, again.personCalls7d], [0, 0, 0]);
    // The owner's own metrics still have it, as before.
    assert.equal(t.platform.metrics(USER).tools.active, 1);

    // An ordinary tool after it: it, its install (from a folder) and its use count.
    await installSeed(t.platform);
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs" });
    const after = t.platform.usageCounts(USER);
    assert.deepEqual([after.tools, after.installs, after.personCalls24h], [1, 1, 1]);
  });

  test("its widget counts the six steps, marks the next, and says when all are done (r6)", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation, operationVersion: 1, input })).result as any;
    const view = () => call("widget_progress");
    const rows = (v: any) => v.steps.map((s: any) => (s.ok ? "ok" : s.next ? "next" : "todo"));
    let v = await view();
    assert.equal(v.count, 0);
    assert.deepEqual(rows(v), ["next", "todo", "todo", "todo", "todo", "todo"]);
    assert.equal(v.all, false);
    assert.equal(v.text, "Get started: 0 of 6 steps done, next Install an app.");
    // An app installed from the first step, and the second step left for the third.
    await call("save_progress", { screen: "agent", done: ["ready-habits", "seen-open"] });
    v = await view();
    assert.equal(v.count, 2);
    assert.deepEqual(rows(v), ["ok", "ok", "next", "todo", "todo", "todo"]);
    assert.deepEqual(v.bar.map((b: any) => b.on), [true, true, false, false, false, false]);
    // All six: Finish setup is done once its page is reached (saved as it's drawn).
    await call("save_progress", { screen: "finish", done: ["seen-agent", "seen-change", "seen-waits"] });
    assert.equal((await view()).count, 5);
    await call("save_progress", { screen: "finish", done: ["seen-finish"] });
    v = await view();
    assert.equal(v.count, 6);
    assert.equal(v.all, true);
    assert.equal(v.text, "Get started: 6 of 6 steps done.");
  });

  test("a Hewn updated from an earlier version doesn't get it by itself", async () => {
    const t = fresh();
    // As a store made before this version: not made at this start.
    (t.platform.registry as { fresh: boolean }).fresh = false;
    await installGetStarted(t.platform, host);
    assert.equal(t.platform.registry.getCapability(GET_STARTED), undefined);
    assert.ok(!t.platform.homeLayout(USER).some((e) => e.type === "widget"), "no widget on Home");
  });

  test("no agent and no other tool sees it or can call it; the owner and its own screen can", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    const other: Agent = { id: "capability:habits", kind: "capability", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    const screen: Agent = { id: `ui:${GET_STARTED}`, kind: "ui", scopes: new Set(["discover", "invoke"]), capabilities: new Set([GET_STARTED]) };
    const call = (who: Agent) => t.platform.invoke(who, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} });
    for (const who of [agent, other]) {
      assert.ok(!t.platform.list(who).some((c) => c.id === GET_STARTED), `${who.kind} lists it`);
      assert.throws(() => t.platform.get(who, GET_STARTED), /no capability 'get-started'/);
      await assert.rejects(call(who), /no capability 'get-started'/);
    }
    assert.ok(t.platform.list(USER).some((c) => c.id === GET_STARTED));
    assert.equal(((await call(screen)).result as { screen: string }).screen, "start");
  });

  test("a copy someone changed is no longer Get started as shipped", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // A quick change (its sample data, written by the owner) makes a version of the owner's: not one Official Tools made.
    const b = await t.platform.settle((await t.platform.setSample(USER, GET_STARTED, JSON.stringify([{ operation: "save_progress", input: { screen: "start" } }]))).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(t.platform.madeByOfficialTools(GET_STARTED), null);
    // The owner's own now: agents see it like any other tool.
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    assert.ok(t.platform.list(agent).some((c) => c.id === GET_STARTED));
  });

  test("a tool of the owner's named Get started, with Get started deleted, is the owner's like any other: agents see it", async () => {
    const t = fresh();
    // A tool of the owner's own (not from Official Tools) that took Get started's id.
    const dir = mkdtempSync(join(tmpdir(), "own-get-started-"));
    cpSync(resolve(import.meta.dirname, "fixtures/running-log"), dir, { recursive: true });
    editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: GET_STARTED, name: "Get started" }));
    const own = await t.platform.settle((await t.platform.install(USER, { name: "Get started", purpose: "My own list of first steps.", builder: `copy:${dir}` })).buildId);
    assert.equal(own.status, "promoted", own.log.join("\n"));
    assert.equal(own.capabilityId, GET_STARTED);
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke"]), capabilities: "*" };
    assert.ok(t.platform.list(agent).some((c) => c.id === GET_STARTED), "the owner's own Get started is hidden from agents");
    assert.equal(t.platform.get(agent, GET_STARTED).id, GET_STARTED);
  });

  test("Hewn's setup (#490) and its Allow (#497): no agent's call, schedule or widget can read or ask; only the web client answers, and only Get started as shipped", async () => {
    const t = fresh();
    await installGetStarted(t.platform, host);
    // An agent: no MCP tool tells of setup, and Get started itself is out of its reach.
    const agent: Agent = { id: "claude-code", kind: "agent", scopes: new Set(["discover", "invoke", "create", "modify"]), capabilities: "*" };
    const names = toolsFor(t.platform, agent).map((x) => `${x.name} ${x.description}`).join("\n");
    assert.doesNotMatch(names, /setup state|hewn\.setup|hewn\.allow|passkey|backup folder|usage counts/i);
    // A schedule: an agent can't propose one on Get started, and its own operations hold only where the owner is in it.
    assert.throws(() => t.platform.proposeSchedule(agent, { capabilityId: GET_STARTED, operation: "get_progress", cadence: "daily 07:00" }), /no capability 'get-started'/);
    const progress = (await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "get_progress", operationVersion: 1, input: {} })).result as Record<string, unknown>;
    assert.deepEqual(Object.keys(progress).sort(), ["done", "path", "screen", "skipped", "style", "updated_at"]);
    // A widget: the one of Get started (r6) is its own steps alone, from a read, in a frame that runs no script; and
    // widgets' frames carry no answer: only the tool screen's page (tool.js) answers a "setup" message, and it answers
    // Get started as shipped alone.
    assert.deepEqual(t.platform.get(USER, GET_STARTED).widgets?.map((w) => [w.name, w.operation]), [["progress", "widget_progress@1"]]);
    const shown = (await t.platform.invoke(USER, { capabilityId: GET_STARTED, operation: "widget_progress", operationVersion: 1, input: {} })).result as Record<string, unknown>;
    assert.deepEqual(Object.keys(shown).sort(), ["all", "bar", "count", "steps", "text"]);
    const app = resolve(import.meta.dirname, "../packages/host-workerd/web/app");
    for (const type of ["setup", "ask", "allow"]) {
      const answering = readdirSync(app).filter((f) => f.endsWith(".js") && new RegExp(`m\\.type === "${type}"`).test(readFileSync(resolve(app, f), "utf8")));
      assert.deepEqual(answering, ["tool.js"], type);
    }
    const toolJs = readFileSync(resolve(app, "tool.js"), "utf8");
    // Each ask checks again: the frame's load was Get started as shipped, and the tool still is, at that version.
    assert.match(toolJs, /async function answerSetup\(m, frame, shipped\) \{[\s\S]{0,300}?if \(!\(await shipped\(\)\)\) return answer\("refused"\);/);
    assert.match(toolJs, /async function answerAsk\(m, frame, shipped, drawerApi, here\) \{[\s\S]{0,300}?\|\| !\(await shipped\(\)\)\) return answer\("refused"\);/);
    assert.match(toolJs, /async function answerAllow\(m, frame, c, shipped, loadNow, clicked\) \{[\s\S]{0,400}?if \(typeof m\.ask !== "string" \|\| !clicked \|\| !\(await shipped\(\)\)\) return answer\("refused"\);/);
    assert.match(toolJs, /const shipped = async \(\{ settled = false \} = \{\}\) => \{\n\s*const was = settled \? await gate\.settled\(\) : await gate\.now\(\);\n\s*if \(!was\?\.getStarted\) return false;[\s\S]{0,200}?return now\?\.getStarted === true && now\.version === was\.version;/);
    // What the screen is changes only on its own load (the way in's second), never when the way in answers
    // (screen-gate.js, tested in screen-gate.test.ts): each way in and each load go to the gate, and only there.
    assert.equal(toolJs.match(/gate\.way\(/g)?.length, 2, "the first way in and a Reload in place");
    assert.match(toolJs, /frame\.addEventListener\("load", \(\) => gate\.load\(\)\);/);
    // The setup read is answered as the screen a Reload in place brings; a sheet or Allow as the one that is there.
    assert.match(toolJs, /if \(m\.type === "setup"\) answerSetup\(m, frame, \(\) => shipped\(\{ settled: true \}\)\);/);
    assert.match(toolJs, /if \(m\.type === "ask"\) answerAsk\(m, frame, shipped, drawerApi, here\);/);
    // What Allow shows and sets is the server's record of the ask (allow-asks.ts), read back for the screen's load, never the message.
    assert.match(toolJs, /answerAllow\(m, frame, c, shipped, \(\) => gate\.opened\?\.load \?\? null, clicked\)/);
    // Allow's click is checked as it starts (focus and the owner's activation), and the ask must follow that start.
    assert.match(toolJs, /if \(m\.type === "allow-start"\) allowStart = document\.activeElement === frame && navigator\.userActivation\?\.isActive !== false \? \{ id: m\.id, at: Date\.now\(\) \} : null;/);
    assert.match(toolJs, /const clicked = allowStart\?\.id === m\.id && Date\.now\(\) - allowStart\.at < ALLOW_ROUND_TRIP_MS;\n\s*allowStart = null;/);
    assert.match(toolJs, /const recorded = load \? await api\(`\/allow\/\$\{enc\(m\.ask\)\}\?load=\$\{enc\(load\)\}`\)/);
    const allowJs = readFileSync(resolve(app, "allow.js"), "utf8");
    assert.doesNotMatch(allowJs, /method: "PUT"/, "allow.js sets nothing itself");
    for (const f of ["widget-frame.js", "widget-own.js"]) {
      const p = resolve(import.meta.dirname, "../packages/ui/src", f);
      try {
        assert.doesNotMatch(readFileSync(p, "utf8"), /"setup"|"allow"/, f);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  });

  test("what it shows of each app is the app's own: its operations and their kinds, the one its agent calls, its pictures and four changes to try (#839)", () => {
    const app = readFileSync(resolve(import.meta.dirname, "../seeds/get-started/ui/app.js"), "utf8");
    const ready = new Function(`return ${/^const READY = (\[[\s\S]*?\n\]);$/m.exec(app)?.[1]}`)() as { id: string; ops: [string, string][]; try: { call: string } }[];
    const changes = new Function("el", `return ${/^const CHANGES = (\{[\s\S]*?\n\});$/m.exec(app)?.[1]}`)(() => null) as Record<string, [string, () => unknown][]>;
    const manifest = (id: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `../seeds/${id}/capability.json`), "utf8"));
    for (const a of ready) {
      const ops = manifest(a.id).operations as { name: string; version: number; sideEffect: string }[];
      assert.equal(a.ops.length, 5, `${a.id}: five operations`);
      // Read for a read, write for any other (a destructive one writes too).
      for (const [name, kind] of a.ops) assert.equal(kind, ops.find((o) => o.name === name)?.sideEffect === "read" ? "read" : "write", `${a.id}: ${name} is a ${kind}`);
      // The agent's calls, as an MCP client shows them, one a line: "<app> · <operation>@<version>". Two: the prompt makes
      // what it then uses (Get started installs without sample data).
      const calls = a.try.call.split("\n");
      assert.equal(calls.length, 2, `${a.id}: two calls`);
      assert.match(calls[0], / · add_\w+@\d+$/, `${a.id}: what it uses is made first`);
      for (const call of calls) {
        const [, id, op, version] = /^(\S+) · (\w+)@(\d+)$/.exec(call) ?? [];
        assert.equal(id, a.id, `${a.id}: the call names the app`);
        assert.ok(ops.some((o) => o.name === op && o.version === Number(version)), `${a.id}: ${op}@${version} is one of its operations`);
      }
      for (const f of ["screen", "screen-dark", "widget", "widget-dark"]) assert.ok(statSync(resolve(import.meta.dirname, `../seeds/get-started/ui/pics/${a.id}-${f}.png`)).size > 0, `${a.id}: its ${f} picture`);
      assert.equal(changes[a.id]?.length, 4, `${a.id}: four changes to try`);
      for (const [text] of changes[a.id]) assert.ok(text.length > 0 && text.length <= 500, `${a.id}: "${text}" fits a Change box`);
    }
  });

  test("each docs link it has goes to a page and a heading there (#839)", () => {
    const app = readFileSync(resolve(import.meta.dirname, "../seeds/get-started/ui/app.js"), "utf8");
    const base = /^const DOCS_BASE = "([^"]+)";$/m.exec(app)?.[1];
    assert.equal(base, "https://docs.hewn.tools/");
    // The web client's own copies are the same: the base, and how a page's address is made from its file (#981).
    const links = readFileSync(resolve(import.meta.dirname, "../packages/host-workerd/web/app/links.js"), "utf8");
    assert.match(links, new RegExp(`^export const DOCS_BASE = "${base}";$`, "m"));
    const docsAt = /^const docsAt = .+$/m.exec(app)?.[0];
    assert.ok(docsAt, "app.js makes its docs addresses with docsAt");
    assert.ok(links.split("\n").includes(`export ${docsAt}`), "links.js's docsAt is app.js's");
    // Every link goes through it: none is made by hand.
    assert.doesNotMatch(app.replace(docsAt, ""), /DOCS_BASE \+|\$\{DOCS_BASE\}/);
    /** A heading's anchor as GitHub writes it. */
    const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
    const paths = new Set([...app.matchAll(/"([a-z-]+\.md(?:#[a-z0-9-]+)?)"/g)].map((m) => m[1]));
    assert.ok(paths.size >= 15, "app.js names its docs pages");
    for (const p of paths) {
      const [file, anchor] = p.split("#");
      const page = readFileSync(resolve(import.meta.dirname, "../docs", file), "utf8");
      if (anchor) assert.ok(page.split("\n").some((l) => /^#{1,6} /.test(l) && slug(l.replace(/^#+ /, "")) === anchor), `${p}: a heading there`);
    }
  });

  test("every docs address Hewn links to, in its code, its pages and its scripts, is a page in docs/ and a heading there (#981)", () => {
    const root = resolve(import.meta.dirname, "..");
    const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".") && e.name !== ".hub") continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|ts|md|sh|json|html)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ["packages", "seeds", "plugins", "scripts"]) walk(d);
    files.push("mcp-inspect.Dockerfile");
    const links = new Map<string, string>();
    for (const f of files) {
      const text = readFileSync(join(root, f), "utf8");
      for (const m of text.matchAll(/docsAt\("([a-z-]+\.md(?:#[a-z0-9-]+)?)"\)/g)) links.set(m[1], f);
      for (const m of text.matchAll(/https:\/\/docs\.hewn\.tools\/([a-z-]*)\/?(?:#([a-z0-9-]+))?/g)) links.set(`${m[1] || "README"}.md${m[2] ? `#${m[2]}` : ""}`, f);
    }
    // Get started's own, made from paths (docsAt(path)), are the test above's.
    assert.ok(links.size >= 6, `found ${links.size}`);
    for (const [p, f] of links) {
      const [file, anchor] = p.split("#");
      assert.ok(existsSync(join(root, "docs", file)), `${f}: docs/${file}`);
      if (anchor) assert.ok(readFileSync(join(root, "docs", file), "utf8").split("\n").some((l) => /^#{1,6} /.test(l) && slug(l.replace(/^#+ /, "")) === anchor), `${f}: ${p} has no heading there`);
    }
  });

  test("an app Get started offers has its own glyph and hue there, as its icon.svg and manifest give them", () => {
    const app = readFileSync(resolve(import.meta.dirname, "../seeds/get-started/ui/app.js"), "utf8");
    const manifest = (id: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `../seeds/${id}/capability.json`), "utf8"));
    const hue = (id: string) => manifest(id).hue;
    /** An icon.svg's cells as Get started writes a glyph: five rows of five, # lit. */
    const rows = (id: string) => {
      const grid = Array.from({ length: 5 }, () => Array(5).fill("."));
      const svg = readFileSync(resolve(import.meta.dirname, `../seeds/${id}/ui/icon.svg`), "utf8");
      for (const [, x, y, w, h] of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)) for (let j = +y; j < +y + +h; j++) for (let i = +x; i < +x + +w; i++) grid[j][i] = "#";
      return grid.map((r) => r.join("")).join("/");
    };
    // The apps it offers (#839), and Get started's own glyph and hue.
    const ready = new Function(`return ${/^const READY = (\[[\s\S]*?\n\]);$/m.exec(app)?.[1]}`)() as { id: string; name: string; glyph: string; hue: number; line?: string }[];
    assert.ok(ready.length > 0, "app.js has its READY list");
    for (const a of ready) {
      assert.deepEqual([a.glyph, a.hue], [rows(a.id), hue(a.id)], `${a.id}: the app's own glyph and hue`);
      assert.equal(a.name, JSON.parse(readFileSync(resolve(import.meta.dirname, `../seeds/${a.id}/capability.json`), "utf8")).name, `${a.id}: its name`);
      if ("line" in a) assert.equal(a.line, JSON.parse(readFileSync(resolve(import.meta.dirname, `../seeds/${a.id}/.hub/listing.json`), "utf8")).line, `${a.id}: the line its card has in Official Apps`);
    }
    const own = new Function(`return ${/^const OWN = (\{[^\n]*\});$/m.exec(app)?.[1]}`)() as { glyph: string; hue: number };
    assert.deepEqual([own.glyph, own.hue], [rows("get-started"), hue("get-started")], "Get started's own glyph and hue");
  });

  test("the drawing of the ••• menu in Finish setup has the glyphs of the menu in Hewn (r6, follow-up to #839)", () => {
    const app = readFileSync(resolve(import.meta.dirname, "../seeds/get-started/ui/app.js"), "utf8");
    const kit = readFileSync(resolve(import.meta.dirname, "../packages/host-workerd/web/kit.js"), "utf8");
    const drawn = /^const MENU = \{\n([\s\S]*?)\n\};$/m.exec(app)?.[1];
    assert.ok(drawn, "app.js has MENU");
    for (const [, name, rows] of drawn.matchAll(/^ {2}(\w+): "([.#/]+)",$/gm)) {
      const real = new RegExp(`^ {2}${name}: (\\[[^\\]]*\\]),`, "m").exec(kit)?.[1];
      assert.ok(real, `kit.js MENU_GLYPHS has ${name}`);
      assert.equal(rows, (JSON.parse(real) as string[]).join("/"), `the ${name} glyph`);
    }
  });
});
