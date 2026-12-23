// SPDX-License-Identifier: AGPL-3.0-or-later
// The usage counts' daily report as the supervisor sends it (docs/what-hewn-sends.md): exactly the fields the page lists,
// once a UTC day, only while the platform says yes. Never sent to hewn.tools from a test: the endpoint is stubbed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { UsageCounts } from "@hewntools/core/platform.ts";
import { makeReport, type Report, REPORT_FIELDS, REPORT_URL, RUNS, runsFromEnv, startUsageReport } from "@hewntools/cli/supervisor/usage-report.ts";

const ROOT = join(import.meta.dirname, "..");
const COUNTS: UsageCounts = { id: "0b5a3f2e-8c1d-4e7a-9f30-2d6b1c4e5a77", ageWeeks: 3, tools: 4, builderBuilds: 6, agentBuilds: 1, installs: 2, quickChanges: 3, agents: 2, agentsActive7d: 1, personCalls24h: 5, personCalls7d: 21, agentCalls24h: 7, agentCalls7d: 30 };

/** The fields the docs page's table lists: each `name` in its first column. */
function pageFields(): string[] {
  const page = readFileSync(join(ROOT, "docs/what-hewn-sends.md"), "utf8");
  const table = page.slice(page.indexOf("| Field |"));
  const rows = table.split("\n").slice(2).filter((l) => l.startsWith("|"));
  assert.ok(rows.length > 0, "the page has its table of fields");
  return rows.flatMap((r) => [...r.split("|")[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]));
}

describe("the report", () => {
  test("its fields are exactly the ones docs/what-hewn-sends.md lists, in that order", () => {
    assert.deepEqual([...REPORT_FIELDS], pageFields());
    assert.deepEqual(Object.keys(makeReport(COUNTS, "0.5.0", "macos")), pageFields());
  });

  test("the page's sample report has exactly the fields, and is one Hewn would send", () => {
    const page = readFileSync(join(ROOT, "docs/what-hewn-sends.md"), "utf8");
    const sample = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(page)![1]) as Report;
    assert.deepEqual(Object.keys(sample), pageFields());
    const { version, runs, ...counts } = sample;
    assert.deepEqual(makeReport(counts, version, runs), sample);
  });

  test("nothing the platform adds rides along; every count a whole number from 0, else no report", () => {
    const extra = { ...COUNTS, name: "Running Log", toolNames: ["running-log"] } as UsageCounts;
    const r = makeReport(extra, "0.5.0", "linux");
    assert.deepEqual(Object.keys(r), [...REPORT_FIELDS]);
    assert.doesNotMatch(JSON.stringify(r), /Running|running-log/);
    // Numbers, and three fixed strings: the ID, the version and how it runs.
    for (const [k, v] of Object.entries(r)) if (!["id", "version", "runs"].includes(k)) assert.equal(typeof v, "number", k);
    assert.throws(() => makeReport({ ...COUNTS, tools: 1.5 }, "0.5.0", "linux"), /tools/);
    assert.throws(() => makeReport({ ...COUNTS, agentBuilds: -1 }, "0.5.0", "linux"), /agentBuilds/);
    assert.throws(() => makeReport({ ...COUNTS, id: "my-mac" }, "0.5.0", "linux"), /UUID/);
    assert.throws(() => makeReport(COUNTS, "0.5.0", "windows" as never), /runs/);
  });

  test("how it runs is one of three words: docker when the image says so, else the system; nothing guessed", () => {
    assert.deepEqual([...RUNS], ["macos", "linux", "docker"]);
    assert.deepEqual(runsFromEnv({}, "darwin"), { runs: "macos" });
    assert.deepEqual(runsFromEnv({}, "linux"), { runs: "linux" });
    assert.deepEqual(runsFromEnv({ HEWN_CONTAINER: "docker" }, "linux"), { runs: "docker" });
    assert.deepEqual(runsFromEnv({ HEWN_CONTAINER: "" }, "linux"), { runs: "linux" });
    // Anything else sends no report, rather than a word that may be wrong; Hewn starts as usual.
    assert.match((runsFromEnv({ HEWN_CONTAINER: "podman" }, "linux") as { why: string }).why, /HEWN_CONTAINER is "podman", and only docker is known/);
    assert.match((runsFromEnv({}, "win32") as { why: string }).why, /isn't macOS or Linux/);
  });

  test("it goes to hewn.tools only", () => {
    assert.equal(REPORT_URL, "https://hewn.tools/api/report");
  });
});

describe("sending it", () => {
  let dir: string;
  let posted: { url: string; body: Record<string, unknown> }[];
  /** Each body exactly as it went out. */
  let sentRaw: string[];
  let status: number;
  let yes: boolean;
  let clock: number;
  let logs: string[];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    posted.push({ url, body: JSON.parse(String(init.body)) });
    sentRaw.push(String(init.body));
    return new Response(status === 204 ? null : "id: a UUID v4, lower case", { status });
  }) as typeof fetch;
  const start = () =>
    startUsageReport({
      file: join(dir, "usage-report.json"),
      counts: async () => (yes ? { send: true, counts: COUNTS } : { send: false }),
      version: "0.5.0",
      runs: "linux",
      url: "http://127.0.0.1:9/stub",
      log: (m) => logs.push(m),
      fetch: fakeFetch,
      now: () => clock,
      firstAfterMs: 3_600_000,
      everyMs: 3_600_000,
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hewn-usage-"));
    posted = [];
    sentRaw = [];
    status = 204;
    yes = false;
    clock = Date.parse("2026-12-22T10:00:00Z");
    logs = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("not answered or no: nothing is sent", async () => {
    const r = start();
    assert.equal(await r.tick(), "off");
    clock += 86_400_000;
    assert.equal(await r.tick(), "off");
    r.stop();
    assert.equal(posted.length, 0);
  });

  test("after a yes, one report a UTC day, whatever the restarts; switched off, it stops", async () => {
    yes = true;
    let r = start();
    assert.equal(await r.tick(), "sent");
    assert.deepEqual(posted.map((p) => p.url), ["http://127.0.0.1:9/stub"]);
    assert.deepEqual(posted[0].body, { id: COUNTS.id, version: "0.5.0", runs: "linux", ageWeeks: 3, tools: 4, builderBuilds: 6, agentBuilds: 1, installs: 2, quickChanges: 3, agents: 2, agentsActive7d: 1, personCalls24h: 5, personCalls7d: 21, agentCalls24h: 7, agentCalls7d: 30 });
    clock += 3_600_000;
    assert.equal(await r.tick(), "sent today");
    r.stop();
    // A restart the same day sends no second one.
    r = start();
    assert.equal(await r.tick(), "sent today");
    assert.equal(posted.length, 1);
    // The next UTC day: one more.
    clock = Date.parse("2026-12-23T00:30:00Z");
    assert.equal(await r.tick(), "sent");
    assert.equal(posted.length, 2);
    // Off in Settings: nothing the day after.
    yes = false;
    clock += 86_400_000;
    assert.equal(await r.tick(), "off");
    r.stop();
    assert.equal(posted.length, 2);
  });

  test("a day that can't be noted (a full disk, a home it can't write) is said, and Hewn keeps running", async () => {
    yes = true;
    const r = startUsageReport({
      file: join(dir, "gone", "usage-report.json"),
      counts: async () => ({ send: true, counts: COUNTS }),
      version: "0.5.0",
      runs: "linux",
      url: "http://127.0.0.1:9/stub",
      log: (m) => logs.push(m),
      fetch: fakeFetch,
      now: () => clock,
      firstAfterMs: 3_600_000,
      everyMs: 3_600_000,
    });
    assert.equal(await r.tick(), "sent", "no rejection out of the look");
    assert.match(logs.join("\n"), /usage counts: sent, but couldn't note it/);
    r.stop();
  });

  test("each report sent is one line in Hewn's log: the text that went out, exactly", async () => {
    yes = true;
    const r = start();
    assert.equal(await r.tick(), "sent");
    clock = Date.parse("2026-12-23T09:00:00Z");
    assert.equal(await r.tick(), "sent");
    r.stop();
    assert.equal(sentRaw.length, 2);
    assert.deepEqual(logs, sentRaw.map((b) => `usage counts: sent ${b}`));
    assert.deepEqual(JSON.parse(logs[0].slice("usage counts: sent ".length)), posted[0].body);
  });

  test("not sent, not in the log as sent: off, or refused", async () => {
    const r = start();
    assert.equal(await r.tick(), "off");
    yes = true;
    status = 400;
    assert.equal(await r.tick(), "failed");
    r.stop();
    assert.ok(!logs.some((l) => l.startsWith("usage counts: sent")), logs.join("\n"));
  });

  test("a failure before the yes doesn't hush the first failure after it", async () => {
    yes = true;
    status = 400;
    const r = start();
    assert.equal(await r.tick(), "failed");
    yes = false;
    assert.equal(await r.tick(), "off");
    yes = true;
    assert.equal(await r.tick(), "failed");
    r.stop();
    assert.equal(logs.filter((l) => l.includes("not sent")).length, 2, logs.join("\n"));
  });

  test("a refused or failed report is tried again an hour later, said once in the log", async () => {
    yes = true;
    status = 400;
    const r = start();
    assert.equal(await r.tick(), "failed");
    clock += 3_600_000;
    assert.equal(await r.tick(), "failed");
    assert.equal(logs.length, 1, "said once while it keeps failing");
    assert.match(logs[0], /usage counts: not sent \(HTTP 400: id: a UUID v4/);
    status = 204;
    clock += 3_600_000;
    assert.equal(await r.tick(), "sent");
    assert.equal(posted.length, 3);
    assert.equal(logs[1], `usage counts: sent ${sentRaw[2]}`, "the one that went out is in the log");
    r.stop();
  });
});
