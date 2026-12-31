// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ABI, ABI_HISTORY } from "@hewntools/spec/abi.ts";
import { CTX_MEMBERS } from "@hewntools/spec/ctx.ts";
import { SCHEMA_FILES } from "@hewntools/spec/schemas.ts";
import { runOperation } from "@hewntools/core/abi.ts";
import { ABI_CTX, ABI_FEATURES, compileSchema, schemaErrors, ABI as HOST_ABI } from "@hewntools/core/manifest.ts";
import { USER } from "@hewntools/core/auth.ts";
import { AGENT_TOOLS, SCOPES } from "@hewntools/spec/agents.ts";
import { toolsFor } from "@hewntools/host-workerd/mcp.ts";
import { onOldNames, setup } from "./helpers.ts";

// The spec (Apache-2.0, spec/) is the contract; the host (AGPL) implements it. These keep them in step.
const ROOT = join(import.meta.dirname, "..");
const SPEC = join(ROOT, "spec");

test("spec/schemas/*.json are generated from spec/src/schemas.ts (npm run spec:schemas)", () => {
  for (const [name, schema] of Object.entries(SCHEMA_FILES)) {
    assert.equal(readFileSync(join(SPEC, "schemas", name), "utf8"), JSON.stringify(schema, null, 2) + "\n", name);
  }
});

test("every seed and fixture tool matches the published schemas", () => {
  const manifest = compileSchema(SCHEMA_FILES["capability.schema.json"]);
  const app = compileSchema(SCHEMA_FILES["app.schema.json"]);
  const cases = compileSchema(SCHEMA_FILES["cases.schema.json"]);
  const tools = [join(ROOT, "seeds"), join(ROOT, "test", "fixtures")].flatMap((d) => readdirSync(d).map((t) => join(d, t))).filter((d) => existsSync(join(d, "app.json")) || existsSync(join(d, "capability.json")));
  assert.ok(tools.length >= 5);
  for (const dir of tools) {
    // app.json against its schema; capability.json, its name before 0.5.0, against the old one.
    const [file, schema] = existsSync(join(dir, "app.json")) ? ["app.json", app] : ["capability.json", manifest];
    assert.ok(schema(JSON.parse(readFileSync(join(dir, file), "utf8"))), `${dir}/${file}: ${schemaErrors(schema).join("; ")}`);
    // The same manifest on the old names (capability.json, requires.capabilities) against capability.schema.json, which
    // stays published and valid through 0.5.x: every seed and fixture is on the new names now, so this is its test.
    if (file === "app.json") {
      const copy = mkdtempSync(join(tmpdir(), "hewn-old-schema-"));
      try {
        cpSync(join(dir, "app.json"), join(copy, "app.json"));
        const old = JSON.parse(readFileSync(join(onOldNames(copy), "capability.json"), "utf8"));
        assert.ok(manifest(old), `${dir} on the old names: ${schemaErrors(manifest).join("; ")}`);
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    }
    if (existsSync(join(dir, "tests", "cases.json"))) assert.ok(cases(JSON.parse(readFileSync(join(dir, "tests", "cases.json"), "utf8"))), `${dir}/tests/cases.json: ${schemaErrors(cases).join("; ")}`);
  }
});

test("ctx: the spec lists exactly what the host hands an operation", async () => {
  let seen: string[] = [];
  const mod = { operations: { "probe@1": (_: unknown, ctx: object) => void (seen = Object.keys(ctx).sort()) } };
  const db = { exec() {}, prepare: () => ({ run: () => ({ changes: 0, lastInsertRowid: 0 }), all: () => [], get: () => undefined }), transaction: <T>(fn: () => T) => fn() };
  await runOperation(mod, "probe@1", {}, { db, call: async () => null, caller: { kind: "agent", id: "a" }, model: async () => ({ text: "", usage: { inputTokens: 0, outputTokens: 0 }, cost: 0, model: "x/y" }) });
  assert.deepEqual(seen, CTX_MEMBERS.filter((m) => !m.when).map((m) => m.name).sort());
  // A sample replay's call has ctx.sample too, and only it.
  await runOperation(mod, "probe@1", {}, { db, call: async () => null, caller: { kind: "test", id: "sample", sample: true }, model: async () => ({ text: "", usage: { inputTokens: 0, outputTokens: 0 }, cost: 0, model: "x/y" }) });
  assert.deepEqual(seen, CTX_MEMBERS.map((m) => m.name).sort());
  for (const c of ABI_CTX) assert.equal(CTX_MEMBERS.find((m) => m.name === c.name)?.since, c.since, `ctx.${c.name}`);
});

test("versions: the spec, its package and the host agree", () => {
  assert.equal(HOST_ABI, ABI);
  assert.equal(ABI_HISTORY.at(-1)!.version, ABI, "the history ends at the current ABI");
  const versions = new Set(ABI_HISTORY.map((h) => h.version));
  for (const f of ABI_FEATURES) assert.ok(versions.has(f.since), `${f.name} (since ${f.since}) is in the history`);
  for (const m of CTX_MEMBERS) assert.ok(versions.has(m.since), `ctx.${m.name} (since ${m.since}) is in the history`);
  const pkg = JSON.parse(readFileSync(join(SPEC, "package.json"), "utf8")).version as string;
  assert.equal(pkg.split(".").slice(0, 2).join("."), ABI, "@hewntools/spec is versioned by the ABI (major.minor.patch)");
});

test("agents: the MCP server offers exactly the spec's tools, with its scopes and input schemas", () => {
  const t = setup();
  try {
    const offered = toolsFor(t.platform, USER);
    assert.deepEqual(offered.map((x) => x.name), AGENT_TOOLS.map((x) => x.name));
    for (const spec of AGENT_TOOLS) {
      const tool = offered.find((x) => x.name === spec.name)!;
      assert.deepEqual(tool.scopes, spec.scopes, spec.name);
      assert.deepEqual(tool.inputSchema, spec.inputSchema, spec.name);
      assert.ok(tool.description.startsWith(spec.description), `${spec.name}: the description is the spec's (plus the catalog)`);
      for (const s of spec.scopes) assert.ok((SCOPES as readonly string[]).includes(s));
    }
  } finally {
    t.cleanup();
  }
});

test("agents: every MCP tool's parameter is described, down to array items, and each tool says when to use it", () => {
  const undescribed = (s: any, at: string): string[] => [
    ...Object.entries(s.properties ?? {}).flatMap(([k, p]: [string, any]) => [...(p.description ? [] : [`${at}.${k}`]), ...undescribed(p, `${at}.${k}`)]),
    ...(s.items ? [...(s.items.description || s.items.properties ? [] : [`${at}[]`]), ...undescribed(s.items, `${at}[]`)] : []),
  ];
  assert.deepEqual(AGENT_TOOLS.flatMap((t) => undescribed(t.inputSchema, t.name)), []);
  // Each opens with what it does: a verb.
  const verbs = ["Add", "Ask", "Cancel", "Check", "Follow", "Get", "Hand", "Invoke", "List", "Propose", "Re-run", "Read", "Show"];
  for (const t of AGENT_TOOLS) assert.ok(verbs.includes(t.description.split(" ")[0]), `${t.name} opens with "${t.description.split(" ")[0]}", not a verb`);
  // The ones a tool-quality score found silent on it (#260), and the two that could read as each other's job.
  for (const name of ["apps_get", "schedules_list", "builds_get", "builds_cancel", "apps_modify", "apps_submit", "builds_wait"])
    assert.match(AGENT_TOOLS.find((t) => t.name === name)!.description, /\bUse (it|when)\b/, name);
  assert.match(AGENT_TOOLS.find((t) => t.name === "apps_modify")!.description, /files you wrote, use apps_submit instead/);
  assert.match(AGENT_TOOLS.find((t) => t.name === "apps_submit")!.description, /builder make a change instead, use apps_modify/);
  assert.match(AGENT_TOOLS.find((t) => t.name === "builds_get")!.description, /to follow one until it ends, use builds_wait/);
});

test("spec/agents.md's tool table matches AGENT_TOOLS: each tool's title, scopes and annotations", () => {
  const md = readFileSync(join(SPEC, "agents.md"), "utf8");
  // | `name` | Title | discover | invoke | create | modify | inbox | Annotations |
  const lines = md.split("\n");
  const head = lines.findIndex((l) => l.startsWith("| MCP tool | Title |"));
  assert.ok(head > 0, "the table's header");
  const table = lines.slice(head + 2, lines.findIndex((l, i) => i > head && !l.startsWith("|")));
  const rows = table.map((l) => {
    const cells = l.split("|").slice(1, -1).map((c) => c.trim());
    return {
      name: cells[0].slice(1, -1),
      title: cells[1],
      scopes: cells.slice(2, 2 + SCOPES.length).map((c, i) => (c === "yes" ? SCOPES[i] : null)).filter(Boolean),
      hints: [...cells[2 + SCOPES.length].matchAll(/`(\w+)`/g)].map((h) => h[1]).sort(),
    };
  });
  assert.deepEqual(rows.map((r) => r.name).sort(), AGENT_TOOLS.map((t) => t.name).sort(), "one row per tool");
  for (const t of AGENT_TOOLS) {
    const r = rows.find((x) => x.name === t.name)!;
    assert.equal(r.title, t.title, `${t.name}: title`);
    assert.deepEqual(r.scopes, SCOPES.filter((s) => t.scopes.includes(s)), `${t.name}: scopes`);
    assert.deepEqual(r.hints, Object.keys(t.annotations ?? {}).sort(), `${t.name}: annotations`);
  }
});
