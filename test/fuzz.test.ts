// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's schema fuzz (0.4.13): each operation called with inputs its schema accepts, the edges a tool's code most often
// forgets, after the no-loss check on the candidate's sample data.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { keysSince, markKeys } from "@hewntools/core/abi.ts";
import { USER } from "@hewntools/core/auth.ts";
import { abiDb } from "@hewntools/test-host/runtime.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { FUZZ_INPUTS_PER_OPERATION, FUZZ_LONG_STRING, fuzz, fuzzInputs, fuzzPlan, keysChanged } from "@hewntools/core/fuzz.ts";
import { compileSchema, type OperationManifest } from "@hewntools/core/manifest.ts";
import { editJson, editText, installSeed, setup } from "./helpers.ts";

describe("the fuzz's inputs", () => {
  const schema = {
    type: "object",
    required: ["title"],
    properties: {
      title: { type: "string", minLength: 1 },
      count: { type: "integer", minimum: 1, maximum: 100 },
      note: { type: ["string", "null"] },
      tags: { type: "array", items: { type: "string" } },
      when: { type: "string", format: "date" },
    },
  };

  test("only inputs the schema accepts, at most 12, the minimal input and every field set first, each edge named with its property", () => {
    const inputs = fuzzInputs(schema);
    assert.ok(inputs.length <= FUZZ_INPUTS_PER_OPERATION);
    const check = compileSchema(schema);
    for (const i of inputs) assert.ok(check(i.input), `${i.label}: ${check.errors.join("; ")}`);
    assert.deepEqual(inputs[0], { label: "the minimal input", input: { title: "sample" } });
    assert.deepEqual(inputs[1], { label: "the input with every field set", input: { title: "sample", count: 1, note: "sample", tags: ["sample"], when: "2026-01-31" } });
    // One edge of each property before the next of any, so every property gets some within the 12; an edge the schema
    // refuses (the empty title, 0 and -1 for a count from 1, any other string as a date) doesn't take a turn.
    assert.deepEqual(
      inputs.slice(2).map((i) => i.label),
      ["the shortest string in `title` (1 characters)", "the maximum in `count` (100)", "null in `note`", "an empty list in `tags`", "the 10 KB input in `title`", "the empty string in `note`", "unicode and emoji in `title`", "the 10 KB input in `note`", "unicode and emoji in `note`"],
    );
    assert.equal((inputs[6].input.title as string).length, FUZZ_LONG_STRING);
    assert.deepEqual(inputs[4].input, { title: "sample", count: 1, note: null, tags: ["sample"], when: "2026-01-31" });
  });

  test("at most 12, however many properties", () => {
    const many = { type: "object", properties: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, { type: ["string", "null"] }])) };
    const inputs = fuzzInputs(many);
    assert.equal(inputs.length, FUZZ_INPUTS_PER_OPERATION);
    assert.deepEqual(inputs.slice(2, 4).map((i) => i.label), ["null in `p0`", "null in `p1`"]);
  });

  test("the same schema gives the same inputs", () => {
    assert.deepEqual(fuzzInputs(schema), fuzzInputs(schema));
  });

  test("an operation without properties is called with {} once", () => {
    assert.deepEqual(fuzzInputs({ type: "object" }), [{ label: "the minimal input", input: {} }]);
  });

  test("the schema's own examples come first; a string with a maxLength gets its longest, not 10 KB", () => {
    const inputs = fuzzInputs({ type: "object", examples: [{ q: "bikes" }], properties: { q: { type: "string", maxLength: 50 } } });
    assert.deepEqual(inputs[0], { label: "the schema's example", input: { q: "bikes" } });
    const longest = inputs.find((i) => i.label === "the longest string in `q` (50 characters)");
    assert.equal((longest!.input.q as string).length, 50);
    assert.ok(!inputs.some((i) => /10 KB/.test(i.label)));
  });

  test("a property with a pattern takes its example; an edge the pattern refuses is left out", () => {
    const inputs = fuzzInputs({ type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^r-[0-9]+$", examples: ["r-1"] } } });
    assert.deepEqual(inputs.map((i) => i.input), [{ id: "r-1" }]);
  });

  test("enum values each get a turn; a required property that can't be made leaves only what can", () => {
    const inputs = fuzzInputs({ type: "object", required: ["mode"], properties: { mode: { enum: ["a", "b", "c"] } } });
    assert.deepEqual(inputs.map((i) => i.input.mode), ["a", "b", "c"]);
    assert.deepEqual(fuzzInputs({ type: "object", required: ["x"], properties: { x: { not: {} } } }), []);
  });
});

describe("the fuzz's inputs, after review", () => {
  const quick = (schema: object) => {
    const t = Date.now();
    const inputs = fuzzInputs(schema);
    assert.ok(Date.now() - t < 1000, `made in ${Date.now() - t} ms`);
    return inputs;
  };
  test("a schema an agent wrote can't hold the platform up: huge lists and strings are left out, many properties capped", () => {
    assert.deepEqual(quick({ type: "object", required: ["xs"], properties: { xs: { type: "array", minItems: 1_000_000, items: { type: "integer" } } } }), []);
    assert.deepEqual(quick({ type: "object", required: ["s"], properties: { s: { type: "string", minLength: 540_000_000 } } }), []);
    quick({ type: "object", properties: { a: { type: "array", minItems: 300, items: { type: "array", minItems: 300, items: { type: "array", minItems: 300, items: { type: "string" } } } } } });
    const many = quick({ type: "object", properties: Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`p${i}`, { type: ["string", "null"] }])) });
    assert.equal(many.length, FUZZ_INPUTS_PER_OPERATION);
  });
  test("null through a nullable anyOf; unicode cut by characters, never inside one; edges on the minimal input when every field set is refused", () => {
    const labels = fuzzInputs({ type: "object", properties: { v: { anyOf: [{ type: "string" }, { type: "null" }] } } }).map((i) => i.label);
    assert.ok(labels.includes("null in `v`"), labels.join(", "));
    const short = fuzzInputs({ type: "object", properties: { s: { type: "string", maxLength: 3 } } }).find((i) => /unicode/.test(i.label))!;
    assert.equal([...(short.input.s as string)].length, 3);
    assert.doesNotMatch(short.input.s as string, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    const one = fuzzInputs({ type: "object", maxProperties: 1, properties: { a: { type: "string" }, b: { type: "string" } } });
    assert.ok(one.some((i) => i.label === "the empty string in `a`" && JSON.stringify(i.input) === '{"a":""}'), JSON.stringify(one));
  });
  test("nested lists and objects stay within 1 MB an input, however they multiply; a pattern gets no strings of Hewn's", () => {
    const nest = (k: number, leaf: object): object => (k ? { type: "array", minItems: 100, items: nest(k - 1, leaf) } : leaf);
    for (const [k, leaf] of [[5, { type: "integer" }], [3, { type: "string", minLength: 10_240 }], [2, { type: "string", minLength: 10_240 }]] as const) {
      const inputs = quick({ type: "object", required: ["a"], properties: { a: nest(k, leaf) } });
      assert.deepEqual(inputs, [], `${k} levels`);
    }
    const wide = { type: "object", properties: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`p${i}`, { type: "object", properties: Object.fromEntries(Array.from({ length: 64 }, (_, j) => [`q${j}`, { type: "string", minLength: 10_240 }])) }])) };
    for (const i of quick(wide)) assert.ok(JSON.stringify(i.input).length < 1_100_000, `${i.label}: ${JSON.stringify(i.input).length}`);
    quick({ type: "object", properties: { s: { type: "string", pattern: "^(x+x+)+y$", minLength: 30 } } });
    const plan = fuzzPlan({ type: "object", properties: { ...Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`p${i}`, { type: "string" }])) } });
    assert.ok(plan.untried >= 6, `${plan.untried}`);
    assert.equal(fuzzPlan({ type: "object", properties: { id: { type: "string", pattern: "^r-\\d+$" } } }).untried, 1);
  });

  test("a big required property doesn't make every edge's check big; many optional ones too big aren't built in full", () => {
    const big = { type: "array", minItems: 100, items: { type: "array", minItems: 100, items: { type: "string", minLength: 100 } } };
    const refused = Object.fromEntries(Array.from({ length: 63 }, (_, i) => [`e${i}`, { enum: ["a", "b", "c", "d", "e", "f", "g", "h"], not: { enum: ["b", "c", "d", "e", "f", "g", "h"] } }]));
    quick({ type: "object", required: ["big"], properties: { big, ...refused } });
    const optional = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`o${i}`, { type: "array", minItems: 100, items: { type: "string", minLength: 10_000 } }]));
    quick({ type: "object", properties: optional });
  });

  test("a table that was empty and fills counts as changed", () => {
    const raw = new DatabaseSync(":memory:");
    const db = abiDb(raw);
    db.exec("CREATE TABLE log (id INTEGER PRIMARY KEY, at TEXT)");
    markKeys(db);
    db.exec("INSERT INTO log (at) VALUES ('now')");
    assert.deepEqual(keysChanged(keysSince(db)), ["`log` went from 0 to 1 rows"]);
    raw.close();
  });
});

describe("the fuzz's run", () => {
  const op = (name: string, sideEffect: OperationManifest["sideEffect"]): OperationManifest => ({ name, description: name, version: 1, sideEffect, inputSchema: { type: "object", properties: { s: { type: "string" } } }, outputSchema: { type: "object" } });
  const thrown = (name: string, extra: object = {}) => new PlatformError("operation_failed", `x@1 failed: boom`, { logs: [], thrown: name, ...extra });
  /** A run where `fail` says how a call fails (or nothing), each call taking `ms` on a fake clock. */
  /** `rows`: the tool's rows per table now (a fake of the copy the fuzz runs on). */
  const run = async (ops: OperationManifest[], fail: (op: string, label: string, n: number) => unknown = () => undefined, ms = 0, rows: () => Record<string, number> = () => ({})) => {
    let marked: Record<string, number> = {};
    let clock = 0;
    const calls: string[] = [];
    const report = await fuzz(ops, {
      call: async (o, f) => {
        calls.push(`${o.name} ${f.label}`);
        clock += ms;
        const e = fail(o.name, f.label, calls.length);
        if (e) throw e;
        return {};
      },
      mark: async () => void (marked = rows()),
      since: async () => {
        const now = rows();
        const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
        return { tables: Object.fromEntries(Object.entries(marked).filter(([, n]) => n).map(([t, n]) => [t, { before: n, after: now[t] ?? 0, kept: Math.min(n, now[t] ?? 0) }])), added: Object.fromEntries(Object.entries(now).filter(([t]) => !(t in marked))), rows: { before: sum(marked), now: sum(now) } };
      },
      between: async () => {},
      now: () => clock,
    });
    return { report, calls };
  };

  test("reads first, each input twice, then writes, destructive ones last", async () => {
    const { report, calls } = await run([op("d", "destructive"), op("w", "write"), op("r", "read")]);
    assert.deepEqual(calls.slice(0, 3), ["r the minimal input", "r the minimal input", "r the input with every field set"]);
    assert.deepEqual([...new Set(calls.map((c) => c.split(" ")[0]))], ["r", "w", "d"]);
    assert.deepEqual(report.problems, []);
    assert.equal(report.calls, calls.length);
  });

  test("what counts: a crash, an output its schema refuses, a call past its deadline; not: a refusal, an error after reaching for a setting, another tool's stall", async () => {
    const cases: [unknown, string | undefined][] = [
      [thrown("TypeError"), "x@1 crashed on the minimal input: TypeError: boom"],
      [thrown("SyntaxError"), "x@1 crashed on the minimal input: SyntaxError: boom"],
      [new PlatformError("invalid_output", "implementation returned output violating x@1 outputSchema", ["$.n must be integer"]), "x@1 returned output its outputSchema refuses, on the minimal input: $.n must be integer"],
      [new PlatformError("operation_failed", "x@1 timed out (call chain deadline)"), "x@1 ran past its deadline (30 s), on the minimal input"],
      [thrown("Error"), undefined],
      [new PlatformError("operation_failed", "x@1 failed: no such run", { logs: [] }), undefined],
      [thrown("TypeError", { reached: true }), undefined],
      [new PlatformError("operation_failed", "x@1 failed: another tool's code held up Hewn's tools", { heldUp: true, thrown: "TypeError" }), undefined],
      [new Error("Hewn's own"), undefined],
    ];
    for (const [e, problem] of cases) {
      const { report } = await run([op("x", "write")], (_, label) => (label === "the minimal input" ? e : undefined));
      assert.deepEqual(report.problems, problem ? [problem] : [], String((e as Error).message));
    }
    const { report } = await run([op("x", "write")], () => thrown("TypeError", { reached: true }));
    assert.deepEqual(report.notes, ["x@1 reached for the network, a secret, a setting, another tool or the model, which the fuzz doesn't give it: its errors, output and deadline after that aren't judged"]);
  });

  test("one problem per operation, then the next operation", async () => {
    const { report, calls } = await run([op("a", "write"), op("b", "write")], (name) => (name === "a" ? new PlatformError("operation_failed", "a@1 failed: boom", { thrown: "TypeError" }) : undefined));
    assert.deepEqual(report.problems, ["a@1 crashed on the minimal input: TypeError: boom"]);
    assert.equal(calls.filter((c) => c.startsWith("a ")).length, 1);
    assert.ok(calls.filter((c) => c.startsWith("b ")).length > 1);
  });

  test("a read that changes the tool's data when called again isn't idempotent; one that fills a cache once is", async () => {
    let rows = 0;
    const visits = await run([op("visit", "read")], () => void rows++, 0, () => ({ visits: rows }));
    assert.deepEqual(visits.report.problems, ["visit@1 isn't idempotent: called again with the minimal input, it changed the tool's rows (`visits` went from 1 to 2 rows)"]);
    let cached = false;
    const cache = await run([op("cache", "read")], () => void (cached = true), 0, () => ({ cache: cached ? 1 : 0 }));
    assert.deepEqual(cache.report.problems, []);
  });

  test("what a second call changed, in words: a table without a key is judged by its rows", () => {
    const rows = { before: 3, now: 3 };
    assert.deepEqual(keysChanged({ tables: { log: { before: 3, after: 3, kept: null } }, added: {}, rows }), [], "no key: the same rows");
    assert.deepEqual(keysChanged({ tables: { runs: { before: 3, after: 3, kept: 2 } }, added: {}, rows }), ["`runs`'s keys changed"]);
    assert.deepEqual(keysChanged({ tables: { runs: { before: 3, after: 4, kept: 3 } }, added: { cache: 1 }, rows }), ["`runs` went from 3 to 4 rows", "`cache` went from 0 to 1 rows"]);
  });

  test("its bounds stop it, naming what wasn't tried, and fail nothing: 5 s an operation, 60 s the tool", async () => {
    const one = await run([op("slow", "write")], undefined, 2000);
    assert.deepEqual(one.report.notes, ["slow@1: 2 of its 5 inputs not tried (the fuzz's 5 s for an operation)"]);
    assert.deepEqual(one.report.problems, []);
    const many = await run(Array.from({ length: 14 }, (_, i) => op(`w${i}`, "write")), undefined, 1000);
    assert.equal(many.report.operations, 12);
    assert.deepEqual(many.report.notes.at(-1), "not reached within the fuzz's 60 s for the tool: w12@1, w13@1");
    assert.deepEqual(many.report.problems, []);
  });

  test("a stall stops it there", async () => {
    const { report, calls } = await run([op("a", "write"), op("b", "write")], (name) => (name === "a" ? new PlatformError("operation_failed", "a@1 failed: stalled", { stalled: true }) : undefined));
    assert.equal(report.stalled, true);
    assert.deepEqual(calls, ["a the minimal input"]);
  });
});

describe("the fuzz's run, after review", () => {
  const op = (name: string, sideEffect: OperationManifest["sideEffect"] = "write", inputSchema: object = { type: "object", properties: { s: { type: "string" } } }): OperationManifest => ({ name, description: name, version: 1, sideEffect, inputSchema, outputSchema: { type: "object" } });
  const run = async (ops: OperationManifest[], fail: (label: string, n: number, until: number, started: number) => unknown = () => undefined, opts: { ms?: number; skip?: Set<string>; mark?: () => Promise<unknown> } = {}) => {
    let clock = 0;
    let n = 0;
    const report = await fuzz(ops, {
      call: async (_o, f, until) => {
        const started = clock;
        clock += opts.ms ?? 0;
        const e = fail(f.label, ++n, until, started);
        if (e) throw e;
      },
      mark: opts.mark ?? (async () => {}),
      since: async () => ({ tables: {}, added: {}, rows: { before: 0, now: 0 } }),
      between: async () => {},
      skip: opts.skip,
      now: () => clock,
    });
    return report;
  };
  const once = (e: unknown) => (label: string) => (label === "the minimal input" ? e : undefined);

  test("after reaching for a setting, a refused output and a deadline aren't the input's either; a stopped isolate is a crash", async () => {
    const refused = Object.assign(new PlatformError("invalid_output", "implementation returned output violating x@1 outputSchema", ["/title required"]), { reached: true });
    assert.deepEqual((await run([op("x")], once(refused))).problems, []);
    assert.deepEqual((await run([op("x")], once(new PlatformError("operation_failed", "x@1 timed out (call chain deadline)", { reached: true })))).problems, []);
    assert.deepEqual((await run([op("x")], once(new PlatformError("operation_failed", "x@1 failed: memory limit exceeded", { crashed: true })))).problems, ["x@1 crashed on the minimal input: its isolate stopped (x@1 failed: memory limit exceeded)"]);
    // Only an engine error's own name counts as one.
    assert.deepEqual((await run([op("x")], once(new PlatformError("operation_failed", "x@1 failed: boom", { thrown: "TypeError".padEnd(50, "x") })))).problems, []);
  });

  test("an operation the build doesn't answer for (a widgets build's old ones): its problem is noted, not failed", async () => {
    let clock = 0;
    const report = await fuzz([op("old"), op("new")], {
      judge: new Set(["new@1"]),
      call: async () => {
        clock += 1;
        throw new PlatformError("operation_failed", "x@1 failed: boom", { thrown: "TypeError" });
      },
      mark: async () => {},
      since: async () => ({ tables: {}, added: {}, rows: { before: 0, now: 0 } }),
      between: async () => {},
      now: () => clock,
    });
    assert.deepEqual(report.problems, ["new@1 crashed on the minimal input: TypeError: x@1 failed: boom"]);
    assert.ok(report.notes.includes("not failed (it went live before): old@1 crashed on the minimal input: TypeError: x@1 failed: boom"), report.notes.join("\n"));
  });

  test("the operations a build answers for go first; a stall in one it doesn't is a note that ends the fuzz", async () => {
    const order: string[] = [];
    let clock = 0;
    const report = await fuzz([op("old"), op("new")], {
      judge: new Set(["new@1"]),
      call: async (o, _f, _until, judged) => {
        clock += 1;
        order.push(`${o.name}${judged ? "" : " (old)"}`);
        if (o.name === "old") throw new PlatformError("operation_failed", "old@1 failed: stalled", { stalled: true });
      },
      mark: async () => {},
      since: async () => ({ tables: {}, added: {}, rows: { before: 0, now: 0 } }),
      between: async () => {},
      now: () => clock,
    });
    assert.equal(order[0], "new");
    assert.ok(order.includes("old (old)"));
    assert.equal(report.stalled, undefined);
    assert.ok(report.notes.some((l) => /^old@1 worked too long without a pause on the minimal input; it went live before, so it doesn't fail this build, and the fuzz stopped there$/.test(l)), report.notes.join("\n"));
  });

  test("a call that can never answer (a promise nothing settles) is a problem, unless it reached past its input first", async () => {
    assert.deepEqual((await run([op("x")], once(new PlatformError("operation_failed", "x@1 failed: The script will never generate a response.", { neverAnswers: true })))).problems, ["x@1 never answers, on the minimal input: its code waits on a promise nothing settles"]);
    assert.deepEqual((await run([op("x")], once(new PlatformError("operation_failed", "x@1 failed: The script will never generate a response.", { neverAnswers: true, reached: true })))).problems, []);
  });

  test("a call the tool's 60 s cut short is out of time, not past its deadline", async () => {
    // Each call takes 29 s; the third starts at 58 s, so the tool's 60 s (and 5 s of grace) cut its deadline short.
    const report = await run([op("a"), op("b"), op("c"), op("d")], (_l, _n, until, started) => (until < started + 30_000 ? new PlatformError("operation_failed", "c@1 timed out (call chain deadline)") : undefined), { ms: 29_000 });
    assert.deepEqual(report.problems, []);
    assert.ok(report.notes.some((l) => /^c@1: stopped on .+, at the fuzz's 60 s for the tool$/.test(l)), report.notes.join("\n"));
    assert.ok(report.notes.some((l) => /not reached within the fuzz's 60 s for the tool: d@1/.test(l)), report.notes.join("\n"));
  });

  test("an operation that stalled before is left out; one no input can be made for is named, not counted; a failed measurement is noted and the fuzz goes on", async () => {
    const skipped = await run([op("spin", "read"), op("x")], undefined, { skip: new Set(["spin@1"]) });
    assert.ok(skipped.notes.includes("spin@1 left out (it stalled before)"));
    const none = await run([op("odd", "write", { type: "object", required: ["p"], properties: { p: { type: "string", pattern: "^z+$" } } })]);
    assert.deepEqual([none.operations, none.notes], [0, ["odd@1: 1 of its properties got no input of their own (past the first 64, too big to make, with a pattern, or every one refused)", "no input could be made for odd@1 from its inputSchema"]]);
    const unmeasured = await run([op("r", "read"), op("w")], undefined, { mark: async () => { throw new Error("data limit"); } });
    assert.ok(unmeasured.notes.some((l) => /wasn't measured \(data limit\)/.test(l)), unmeasured.notes.join("\n"));
    assert.equal(unmeasured.operations, 2);
  });
});

describe("the schema fuzz in validation", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    await installSeed(t.platform);
  });
  afterEach(() => t.cleanup());
  const op = (name: string, sideEffect: string, inputSchema: object, outputSchema: object = { type: "object" }) => ({ name, description: name, version: 1, sideEffect, inputSchema, outputSchema });
  /** The running log with one operation more (its manifest entry and its code), and maybe a migration. */
  const withOp = (entry: object, code: string, migration?: [string, string]) => (ws: string) => {
    editJson(join(ws, "capability.json"), (m) => m.operations.push(entry));
    editText(join(ws, "src/index.ts"), (s) => s.replace(/\n};\s*$/, `\n  ${code}\n};\n`));
    if (migration) writeFileSync(join(ws, "migrations", migration[0]), migration[1]);
  };
  const change = async (edit: (ws: string) => void) => {
    t.queue(edit);
    return t.platform.settle((await t.platform.modify(USER, { capabilityId: "running-log", request: "change" })).buildId);
  };
  const active = () => t.platform.registry.getCapability("running-log")!.activeVersion;
  const tagRun = withOp(op("tag_run", "write", { type: "object", properties: { note: { type: ["string", "null"] } } }), `"tag_run@1"(input: any) { return input.note === undefined ? {} : { note: input.note.trim() }; },`);

  test("a crash on a value its schema allows stops the build, naming the operation and the input; not caught (the tool's data was never at risk)", async () => {
    const before = active();
    const b = await change(tagRun);
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.match(b.log.join("\n"), /Hewn's own tests called each operation with inputs its inputSchema accepts, and found problems:\n {2}- tag_run@1 crashed on null in `note`: TypeError: Cannot read properties of null \(reading 'trim'\)/);
    assert.equal(b.failure?.title, "Hewn's own tests found a problem");
    assert.match(b.failure!.detail, /^tag_run@1 crashed on null in `note`: TypeError/);
    assert.equal(b.failure?.caught, undefined);
    assert.equal(active(), before, "nothing went live");
  });

  test("an output its outputSchema refuses stops it, on the input that gave it", async () => {
    const b = await change(withOp(op("count_runs", "read", { type: "object", properties: { from: { type: "string" } } }, { type: "object", required: ["n"], properties: { n: { type: "integer" } } }), `"count_runs@1"(input: any, { db }: Ctx) { const n = (db.prepare("SELECT count(*) AS n FROM runs").get() as any).n; return { n: input.from === "" ? String(n) : n }; },`));
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.match(b.log.join("\n"), /- count_runs@1 returned output its outputSchema refuses, on the empty string in `from`: /);
  });

  test("a read that writes again each time isn't idempotent; one that fills a cache once goes live", async () => {
    const table: [string, string] = ["002_visits.sql", "CREATE TABLE visits (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT);\n"];
    const cache = await change(withOp(op("cached", "read", { type: "object" }), `"cached@1"(_: unknown, { db }: Ctx) { db.prepare("INSERT OR IGNORE INTO visits (id, at) VALUES (1, 'cache')").run(); return {}; },`, table));
    assert.equal(cache.status, "promoted", cache.log.join("\n"));
    const b = await change(withOp(op("visit", "read", { type: "object" }), `"visit@1"(_: unknown, { db }: Ctx) { db.prepare("INSERT INTO visits (at) VALUES ('now')").run(); return {}; },`));
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.match(b.log.join("\n"), /- visit@1 isn't idempotent: called again with the minimal input, it changed the tool's rows \(`visits` went from \d+ to \d+ rows\)/);
  });

  test("an error the tool throws is its refusal, and one after reading a setting isn't judged: the build goes live, its log says what the fuzz did", async () => {
    const b = await change((ws) => {
      withOp(op("find_run", "read", { type: "object", properties: { id: { type: "string" } } }), `"find_run@1"() { throw new Error("no such run"); },`)(ws);
      withOp(op("site", "read", { type: "object" }), `"site@1"(_: unknown, ctx: any) { return { title: ctx.config.SITE.trim() }; },`)(ws);
      // A setting it declares (one it doesn't is always empty, live too: crashing on it is a real crash).
      editJson(join(ws, "capability.json"), (m) => Object.assign(m, { abi: m.abi < "2.1" ? "2.1" : m.abi, config: [{ name: "SITE", description: "The site" }] }));
    });
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.ok(b.log.some((l) => /schema fuzz: site@1 reached for the network, a secret, a setting, another tool or the model, which the fuzz doesn't give it: its errors, output and deadline after that aren't judged/.test(l)), b.log.join("\n"));
    assert.ok(b.log.some((l) => /schema fuzz: \d+ calls on 5 operations, nothing found/.test(l)), b.log.join("\n"));
  });

  test("an agent's check runs it too", async () => {
    const pack = await t.platform.pack(t.claude, { kind: "modify", capabilityId: "running-log" });
    const files = pack.files.filter((f) => !/^(CONTRACTS\.md|OTHER_TOOLS\.md|PLATFORM_UI\.css|\.hewn-contracts\/)/.test(f.path));
    const edited = files.map((f) => {
      if (f.path === "capability.json") {
        const m = JSON.parse(f.content);
        m.operations.push(op("tag_run", "write", { type: "object", properties: { note: { type: ["string", "null"] } } }));
        return { ...f, content: JSON.stringify(m) };
      }
      if (f.path === "src/index.ts") return { ...f, content: f.content.replace(/\n};\s*$/, `\n  "tag_run@1"(input: any) { return input.note === undefined ? {} : { note: input.note.trim() }; },\n};\n`) };
      return f;
    });
    const checked = await t.platform.checkFiles(t.claude, { files: edited, capabilityId: "running-log" });
    assert.equal(checked.passed, false, checked.text);
    assert.match(checked.failures.join("\n"), /- tag_run@1 crashed on null in `note`: TypeError/);
  });
  test("after review: a fetch kept from load time, a destructive call on the copy, a live call cloning its settings", async () => {
    await t.platform.invoke(USER, { capabilityId: "running-log", operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500, date: "2026-10-01" } });
    const b = await change((ws) => {
      withOp(op("ping", "read", { type: "object" }), `async "ping@1"() { const r = await keptFetch("http://127.0.0.1:9/"); return JSON.parse(await r.text()); },`)(ws);
      withOp(op("wipe", "destructive", { type: "object" }), `"wipe@1"(_: unknown, { db }: Ctx) { db.prepare("DELETE FROM runs").run(); return {}; },`)(ws);
      withOp(op("settings", "read", { type: "object" }), `"settings@1"(_: unknown, ctx: any) { return { copy: structuredClone(ctx.config) }; },`)(ws);
      editText(join(ws, "src/index.ts"), (s) => s.replace("type Ctx = ", "const keptFetch = globalThis.fetch;\ntype Ctx = "));
    });
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.ok(b.log.some((l) => /schema fuzz: ping@1 reached for/.test(l)), b.log.join("\n"));
    const runs = (await t.platform.invoke(USER, { capabilityId: "running-log", operation: "list_runs", input: {} })).result as { runs: unknown[] };
    assert.equal(runs.runs.length, 1, "the fuzz's destructive call ran on the copy, never the tool's data");
    assert.deepEqual((await t.platform.invoke(USER, { capabilityId: "running-log", operation: "settings", input: {} })).result, { copy: {} }, "a live call's settings are a plain object");
  });
  test("settings it declares, read directly, spread, by entries or cloned, count as reached; an output refused after that isn't judged; a tool's own test can clone them", async () => {
    const b = await change((ws) => {
      editJson(join(ws, "capability.json"), (m) => Object.assign(m, { abi: m.abi < "2.1" ? "2.1" : m.abi, config: [{ name: "SITE", description: "The site" }] }));
      withOp(op("site", "read", { type: "object" }, { type: "object", required: ["title"], properties: { title: { type: "string" } } }), `"site@1"(_: unknown, ctx: any) { return { title: ctx.config.SITE }; },`)(ws);
      withOp(op("spread", "read", { type: "object" }), `"spread@1"(_: unknown, ctx: any) { const all = { ...ctx.config }; return { title: all.SITE.trim() }; },`)(ws);
      withOp(op("listed", "read", { type: "object" }), `"listed@1"(_: unknown, ctx: any) { const [[, site]] = Object.entries(ctx.config) as [string, string][]; return { n: site.length }; },`)(ws);
      withOp(op("settings", "read", { type: "object" }), `"settings@1"(_: unknown, ctx: any) { return { copy: structuredClone(ctx.config) }; },`)(ws);
      withOp(op("tweak", "write", { type: "object" }), `"tweak@1"(_: unknown, ctx: any) { const keys = Object.keys(ctx.config); ctx.config.SITE ??= "x"; Object.assign(ctx.config, { SITE: "y" }); const after = ctx.config.SITE; delete ctx.config.SITE; return { keys, after, gone: !("SITE" in ctx.config) }; },`)(ws);
      editJson(join(ws, "tests/cases.json"), (cases) => {
        cases.push({ name: "clones its settings", operation: "settings", input: {}, config: { SITE: "x" }, expect: { copy: { SITE: "x" } } });
        // As live: every declared setting is listed (a tool isn't called live until they're saved), and a tool may set,
        // assign and delete them.
        cases.push({ name: "changes its settings", operation: "tweak", input: {}, config: {}, expect: { keys: ["SITE"], after: "y", gone: true } });
        cases.push({ name: "changes a given one", operation: "tweak", input: {}, config: { SITE: "s" }, expect: { keys: ["SITE"], after: "y", gone: true } });
      });
    });
    assert.equal(b.status, "promoted", b.log.join("\n"));
    for (const name of ["site", "spread", "listed"]) assert.ok(b.log.some((l) => new RegExp(`schema fuzz: ${name}@1 reached for`).test(l)), `${name}: ${b.log.join("\n")}`);
  });
  test("a tool's own failing test says what failed without the fuzz's marks", async () => {
    const b = await change((ws) => {
      withOp(op("bad", "read", { type: "object" }), `"bad@1"(_: unknown) { return (null as any).x; },`)(ws);
      editJson(join(ws, "tests/cases.json"), (cases) => cases.push({ name: "bad works", operation: "bad", input: {}, expect: {} }));
    });
    assert.equal(b.status, "failed", b.log.join("\n"));
    assert.match(b.log.join("\n"), /test 'bad works': operation_failed: bad@1 failed: Cannot read properties of null/);
    assert.doesNotMatch(b.log.join("\n"), /"thrown"|"reached"|"crashed"/);
  });
});
