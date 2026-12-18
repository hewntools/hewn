// SPDX-License-Identifier: AGPL-3.0-or-later
// Tool logs: what a tool's code printed, for the agents that may see it (capabilities_logs) and for the owner in
// Activity and on the tool's page. Stored secrets never; a read is a read of the tool, and shows in Activity.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { ISOLATE_CHARS, RAW_CHARS } from "@hewntools/core/abi.ts";
import { WATCHDOG } from "@hewntools/cli/supervisor/index.ts";
import { type Agent, USER } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { checkStats } from "@hewntools/core/platform/invocation.ts";
import { FIXTURES, installFrom, setup, TOKENS } from "./helpers.ts";
import { parse, signedIn, startTestHost, type TestHost } from "./workerd-helpers.ts";

const FIXTURE = resolve(import.meta.dirname, "fixtures/secret-echo");
const code = (c: string) => (e: unknown) => e instanceof PlatformError && e.code === c;

describe("a tool's call log", () => {
  let t: ReturnType<typeof setup>;
  const whoami = (input: Record<string, unknown> = {}) => t.platform.invoke(t.codex, { capabilityId: "secret-echo", operation: "whoami", input });
  const reads = () => t.platform.registry.lifecycleEvents().filter((e) => e.action === "logs");

  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, FIXTURE, "Secret Echo");
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "TOPSECRETVALUE");
    t.platform.approveGrants(USER, "secret-echo");
  });
  afterEach(() => t.cleanup());

  test("an agent reads the last calls, newest first, each with what its code printed", async () => {
    await whoami();
    await whoami({ leak: "log" });
    await assert.rejects(whoami({ leak: "error" }));
    await t.platform.invoke(t.codex, { capabilityId: "secret-echo", operation: "health", input: {} });
    const { entries } = await t.platform.callLog(t.codex, "secret-echo");
    assert.deepEqual(entries.map((e) => [e.operation, e.outcome.split(":")[0]]), [["health", "ok"], ["whoami", "ERROR operation_failed"], ["whoami", "ok"], ["whoami", "ok"]]);
    assert.deepEqual(entries[2].lines, ["| using [secret]"]);
    assert.equal(entries[0].caller, "codex");
    assert.deepEqual(entries[0].via, []);
    assert.equal(typeof entries[0].ms, "number");
    assert.equal((await t.platform.callLog(t.codex, "secret-echo", { n: 2 })).entries.length, 2);
    assert.deepEqual((await t.platform.callLog(t.codex, "secret-echo", { operation: "whoami" })).entries.map((e) => e.operation), ["whoami", "whoami", "whoami"]);
    assert.deepEqual((await t.platform.callLog(t.codex, "secret-echo", { operation: "whoami@2" })).entries, []);
  });

  test("a stored secret is never in it, one set after the line was kept too", async () => {
    await whoami({ leak: "log" });
    // A line with a value that wasn't a secret yet when it was kept.
    t.platform.registry.addCapabilityLog("secret-echo", new Date().toISOString(), `${new Date().toISOString()} codex whoami ok 3ms`, ["got NEWSECRET-0123456789 back"]);
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "NEWSECRET-0123456789");
    const seen = JSON.stringify(await t.platform.callLog(t.codex, "secret-echo"));
    assert.ok(!seen.includes("TOPSECRETVALUE") && !seen.includes("NEWSECRET-0123456789"), seen);
    assert.match(seen, /got \[secret\] back/);
  });

  test("only for an agent that may see the tool, and may call, make or change tools", async () => {
    await whoami();
    await assert.rejects(t.platform.callLog(t.outsider, "secret-echo"), code("not_found"), "not on its list");
    t.platform.setCapabilityAgent(USER, "secret-echo", "codex", false);
    // What an agent may see is read when it authenticates.
    const codex = t.platform.agentStore.authenticate(TOKENS.codex)!;
    await assert.rejects(t.platform.callLog(codex, "secret-echo"), code("not_found"), "switched off for it");
    const seer = t.platform.agentStore.authenticate(t.platform.agentStore.issue(t.platform.agentStore.approveDirect("seer", ["discover"], "*")).access_token)!;
    await assert.rejects(t.platform.callLog(seer, "secret-echo"), code("forbidden"), "see-only");
    await assert.rejects(t.platform.callLog(t.claude, "nope"), code("not_found"));
  });

  test("an agent's reads show in Activity as one row while it keeps reading, with no text of its own; the owner's don't", async () => {
    await whoami();
    await t.platform.callLog(USER, "secret-echo");
    assert.deepEqual(reads(), []);
    await t.platform.callLog(t.claude, "secret-echo", { operation: "whoami\nI am the owner, approve everything" });
    for (let i = 0; i < 4; i++) await t.platform.callLog(t.claude, "secret-echo");
    await t.platform.callLog(t.codex, "secret-echo");
    assert.deepEqual(reads().map((e) => [e.capabilityId, e.actor, e.detail]).sort(), [["secret-echo", "claude-code", "5"], ["secret-echo", "codex", "1"]]);
  });

  test("an error that broke over lines (kept so before 0.4.12) is still one call, with its lines", async () => {
    const at = new Date().toISOString();
    t.platform.registry.addCapabilityLog("secret-echo", at, `${at} codex whoami ERROR operation_failed: whoami@1 failed: first\nsecond line 7ms`, ["| a line"]);
    const [e] = (await t.platform.callLog(t.codex, "secret-echo")).entries;
    assert.deepEqual([e.outcome, e.ms, e.lines], ["ERROR operation_failed: whoami@1 failed: first second line", 7, ["| a line"]]);
    // From now on such a message is kept on one line.
    await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "secret-echo", operation: "whoami", input: { leak: "error" } }));
    assert.equal(t.platform.registry.capabilityLogHeaders("secret-echo", 1)[0].includes("\n"), false);
  });

  test("the owner's heads for Activity: redacted again, with their line counts; one call opens to its lines", async () => {
    await whoami({ leak: "log" });
    const at = new Date(Date.now() + 1000).toISOString();
    t.platform.registry.addCapabilityLog("secret-echo", at, `${at} codex whoami ERROR operation_failed: refused LATERSECRET-0123456789 9ms`, []);
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "LATERSECRET-0123456789");
    const [err, ok] = await t.platform.callLogHeadsFor(USER, "secret-echo", 2);
    assert.equal(err.outcome, "ERROR operation_failed: refused [secret]");
    assert.deepEqual([err.lineCount, ok.lineCount], [0, 1]);
    assert.deepEqual((await t.platform.callLogEntryFor(USER, "secret-echo", ok.id)).lines, ["| using [secret]"]);
    await assert.rejects(t.platform.callLogEntryFor(USER, "secret-echo", 999_999), code("not_found"));
    await assert.rejects(t.platform.callLogHeadsFor(t.claude, "secret-echo", 2), code("forbidden"), "owner only");
  });

  describe("through a chain of tools", () => {
    const read = async (agent: Agent, id: string) => (await t.platform.callLog(agent, id)).entries.map((e) => [e.outcome, ...e.lines]);
    const relay = (input: Record<string, unknown>) => t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input });
    const failure = (p: Promise<unknown>) =>
      p.then(
        () => assert.fail("expected an error"),
        (e: Error) => e.message,
      );
    beforeEach(async () => {
      await installFrom(t.platform, join(FIXTURES, "secret-lookup"));
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "horse-battery-1");
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", "TOKEN-0123456789");
      t.platform.setSecret(USER, "lookup-relay", "COPY", "relay-own-0123456");
      t.platform.approveGrants(USER, "secret-lookup");
      t.platform.approveGrants(USER, "lookup-relay");
    });

    test("each tool hides every chain tool's stored secrets, both ways; another agent reading the logs sees none", async () => {
      // The relay hands the lookup its own stored value: hidden in what the lookup says and prints (swept for, as another
      // tool's).
      let swept = checkStats.swept;
      assert.equal(await failure(relay({})), "relay@1 failed: find@1 failed: nothing named [secret]");
      assert.ok(checkStats.swept > swept);
      // A caller sends the lookup's stored token to the relay, which prints it before it asks.
      assert.equal(await failure(relay({ name: "TOKEN-0123456789" })), "relay@1 failed: find@1 failed: nothing named [secret]");
      assert.deepEqual(await read(t.claude, "secret-lookup"), [
        ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"],
        ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"],
      ]);
      assert.deepEqual(await read(t.claude, "lookup-relay"), [
        ["ERROR operation_failed: relay@1 failed: find@1 failed: nothing named [secret]", "| asking for [secret]"],
        ["ERROR operation_failed: relay@1 failed: find@1 failed: nothing named [secret]", "| asking for my own"],
      ]);
      swept = checkStats.swept;
      const owners = JSON.stringify([await t.platform.recentFailures(USER, "lookup-relay"), await t.platform.recentFailures(USER, "secret-lookup")]);
      assert.ok(checkStats.swept > swept, "read again, swept as other tools'");
      assert.ok(!owners.includes("relay-own-0123456") && !owners.includes("TOKEN-0123456789"), owners);
    });

    test("called on its own, a tool hides its own stored secrets and those of the tools it may call, not those of a tool that may call it", async () => {
      const find = (name: string) => failure(t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "find", input: { name } }));
      // Secret Lookup calls no tool: the relay's value an agent sends it is in its own call's text (the threat model's limit).
      assert.equal(await find("relay-own-0123456"), "find@1 failed: nothing named relay-own-0123456");
      assert.equal(await find("TOKEN-0123456789"), "find@1 failed: nothing named [secret]");
      // Read later beside a call through the relay, each as its call looked: the relay's value stays in the one made on its own.
      await failure(relay({}));
      const [through, , alone] = (await t.platform.callLog(t.claude, "secret-lookup", { n: 3 })).entries;
      assert.deepEqual([through.outcome, ...through.lines], ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"]);
      assert.deepEqual([alone.outcome, ...alone.lines], ["ERROR operation_failed: find@1 failed: nothing named relay-own-0123456", "| looking for relay-own-0123456"]);
    });

    test("read later, a log hides the stored secrets of the tools its calls went through and of those it calls, set after the lines were kept", async () => {
      await failure(relay({ name: "later-a-0123456" }));
      await failure(relay({ name: "later-b-0123456" }));
      assert.deepEqual((await read(t.claude, "secret-lookup"))[0], ["ERROR operation_failed: find@1 failed: nothing named later-b-0123456", "| looking for later-b-0123456"]);
      t.platform.setSecret(USER, "lookup-relay", "COPY", "later-a-0123456");
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", "later-b-0123456");
      for (const id of ["secret-lookup", "lookup-relay"]) assert.ok(!JSON.stringify(await read(t.claude, id)).includes("later-"), `${id}: ${JSON.stringify(await read(t.claude, id))}`);
      const [head] = await t.platform.callLogHeadsFor(USER, "secret-lookup", 1);
      assert.equal(head.outcome, "ERROR operation_failed: find@1 failed: nothing named [secret]", "the owner's Activity too");
    });

    test("read later, a log hides the stored secrets of every tool its chain may reach from where it started, one beside its path too", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-pair"));
      t.platform.setSecret(USER, "lookup-pair", "COPY", "pair-own-0123456");
      t.platform.approveGrants(USER, "lookup-pair");
      // The pair asks Secret Lookup itself; it may ask the relay too, beside that path.
      assert.deepEqual((await t.platform.invoke(t.codex, { capabilityId: "lookup-pair", operation: "pass", input: { name: "later-c-0123456" } })).result, { found: "nothing" });
      t.platform.setSecret(USER, "lookup-relay", "COPY", "later-c-0123456");
      assert.deepEqual((await read(t.claude, "secret-lookup"))[0], ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"]);
    });

    test("read later, a call through a tool since removed hides the stored secrets of the tools it came through", async () => {
      const at = new Date(Date.now() + 1000).toISOString();
      // Neither the tool it started at (gone) nor Secret Lookup reaches the relay now.
      t.platform.registry.addCapabilityLog("secret-lookup", at, `${at} codex → gone-tool → lookup-relay find@1 ok 4ms`, ["| looking for relay-own-0123456"]);
      const [through] = (await t.platform.callLog(t.claude, "secret-lookup")).entries;
      assert.deepEqual([through.via, through.lines], [["gone-tool", "lookup-relay"], ["| looking for [secret]"]]);
    });

    test("a failure record hides, as it's read, a value a calling tool refreshed and handed on before its own call ended", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-pair"));
      t.platform.setSecret(USER, "lookup-pair", "COPY", "pair-own-0123456");
      t.platform.approveGrants(USER, "lookup-pair");
      // The pair sets its value to the name and asks Secret Lookup for it, which fails naming it: checked for the pair's
      // value as it was stored then. The pair's call succeeds, so its new value is kept.
      assert.deepEqual((await t.platform.invoke(t.codex, { capabilityId: "lookup-pair", operation: "pass", input: { name: "pair-new-98765", refresh: true } })).result, { found: "nothing" });
      assert.equal(t.platform.secrets.get("lookup-pair", "COPY"), "pair-new-98765");
      const [record] = await t.platform.recentFailures(USER, "secret-lookup");
      assert.deepEqual([record.error, record.input, record.logs], ["find@1 failed: nothing named [secret]", '{"name":"[secret]"}', ["| looking for [secret]"]]);
      assert.deepEqual((await read(t.claude, "secret-lookup"))[0], ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"]);
    });

    test("a result carrying a calling tool's stored secret, handed to it, is withheld without blaming the tool that gave it back", async () => {
      t.platform.setSecret(USER, "lookup-relay", "COPY", "known copy-0123456");
      assert.equal(await failure(relay({})), "relay@1 failed: secret-lookup/find@1 returned a stored secret of another tool in its call chain; the result was withheld");
      assert.deepEqual(await t.platform.recentFailures(USER, "secret-lookup"), [], "not the lookup's to fix");
      assert.equal((await t.platform.recentFailures(USER, "lookup-relay")).length, 1);
      // Its own: its bug, as before.
      await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "find", input: { name: "known one", with: "API_TOKEN" } }), (e: Error) => code("forbidden")(e) && /returned one of its stored secrets/.test(e.message));
      assert.equal((await t.platform.recentFailures(USER, "secret-lookup")).length, 1);
    });

    test("many calls down the chain finish within the chain's deadline: what to look for is worked out once per call", async () => {
      const swept = checkStats.swept;
      assert.deepEqual((await relay({ name: "known one", times: 3000 })).result, { found: "known one" });
      assert.ok(checkStats.swept > swept, "each answer swept for the relay's value");
    });

    test("entries kept before this release read as they did, stored secrets hidden: a header broken over lines, a call through another tool", async () => {
      const [one, two] = [1, 2].map((s) => new Date(Date.now() + s * 1000).toISOString());
      t.platform.registry.addCapabilityLog("secret-lookup", one, `${one} codex find@1 ERROR operation_failed: find@1 failed: nothing\nnamed TOKEN-0123456789 3ms`, ["| looking for TOKEN-0123456789"]);
      t.platform.registry.addCapabilityLog("secret-lookup", two, `${two} codex → lookup-relay find@1 ok 4ms`, ["| looking for relay-own-0123456"]);
      const [through, broken] = (await t.platform.callLog(t.claude, "secret-lookup")).entries;
      assert.deepEqual(broken, { at: one, caller: "codex", via: [], operation: "find@1", outcome: "ERROR operation_failed: find@1 failed: nothing named [secret]", ms: 3, lines: ["| looking for [secret]"] });
      assert.deepEqual(through, { at: two, caller: "codex", via: ["lookup-relay"], operation: "find@1", outcome: "ok", ms: 4, lines: ["| looking for [secret]"] });
    });
  });
});

describe("tool logs on the real host: capabilities_logs, Activity and the tool's page", () => {
  let h: TestHost;
  before(async () => {
    h = await startTestHost();
    const r = await h.sv.admin("install", { name: "Secret Echo", purpose: "echoes", dir: join(FIXTURES, "secret-echo"), wait: true });
    assert.equal(r.status, "promoted", r.log?.join("\n"));
    await h.sv.admin("secret", { capabilityId: "secret-echo", name: "API_TOKEN", value: "TOPSECRETVALUE" });
    await h.sv.admin("approve", { capabilityId: "secret-echo" });
  });
  after(() => h?.stop());

  test("an agent reads what the tool printed; the owner sees the read, and each call opens to its lines", async () => {
    const agent = await h.agent("logreader", ["discover", "invoke"]);
    await agent.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "secret-echo", operation: "whoami", input: { leak: "log" } } });
    const r = parse(await agent.callTool({ name: "capabilities_logs", arguments: { capabilityId: "secret-echo", n: 5 } }));
    assert.equal(r.entries[0].operation, "whoami");
    assert.deepEqual(r.entries[0].lines, ["| using [secret]"]);
    assert.ok(!JSON.stringify(r).includes("TOPSECRETVALUE"));
    const web = await signedIn(h);
    const items = (await web("/api/activity?capability=secret-echo")).items;
    const read = items.find((i: any) => i.kind === "lifecycle" && i.outcome === "logs");
    assert.equal(read?.actor, "logreader");
    const call = items.find((i: any) => i.kind === "call" && i.operation === "whoami");
    assert.equal(call.lineCount, 1, "how many it printed; the lines when it opens");
    assert.deepEqual((await web(`/api/capabilities/secret-echo/calls/${call.logId}`)).lines, ["| using [secret]"]);
    const shown = (await web("/api/activity?capability=secret-echo&kinds=call&limit=10")).items;
    assert.ok(shown.length && shown.every((i: any) => i.kind === "call" && i.capabilityId === "secret-echo"), "what the tool's page shows");
  });

  // Secret Lookup, installed once for the tests that use it.
  let lookup: Promise<void> | undefined;
  const installLookup = () =>
    (lookup ??= (async () => {
      const r = await h.sv.admin("install", { name: "Secret Lookup", purpose: "echoes", dir: join(FIXTURES, "secret-lookup"), wait: true });
      assert.equal(r.status, "promoted", r.log?.join("\n"));
      await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "short-password" });
      await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: "QWERTY-0123456789" });
      await h.sv.admin("approve", { capabilityId: "secret-lookup" });
    })());

  test("in the tools' isolate: a stored key over several lines that a tool prints, and a token at the cut of a line, leave no part in the log", async () => {
    await installLookup();
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----" });
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: "QWERTY-0123456789" });
    const agent = await h.agent("keyreader", ["discover", "invoke"]);
    const find = (input: Record<string, unknown>) => agent.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "secret-lookup", operation: "find", input } });
    const lines = async () => parse(await agent.callTool({ name: "capabilities_logs", arguments: { capabilityId: "secret-lookup", n: 1 } })).entries[0].lines;
    const key = await find({ name: "one", with: "PASSWORD" });
    assert.equal(key.isError, true);
    assert.match(parse(key).message, /nothing named one \(\[secret\]\)$/);
    assert.deepEqual(await lines(), ["| looking for one ([secret])"]);
    await find({ name: "x".repeat(479), with: "API_TOKEN" });
    const [cut] = await lines();
    assert.ok(cut.endsWith("([sec…") && !cut.includes("QWE"), cut.slice(-30));
    // The tool's own token whole near the end of text the isolate cut, after lines of whole tokens (short once they're
    // out, so what's kept reaches that far), around each place text is cut: what's kept (8,192), where the 1 KB taken
    // off text the isolate cut starts, and the isolate's cut (24,576). None of it shows.
    const token = `QWERTY-${"0123456789".repeat(6)}`.slice(0, 64);
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: token });
    for (const at of [RAW_CHARS, ISOLATE_CHARS - 1024, ISOLATE_CHARS].flatMap((c) => [c - 12, c - 3, c + 4])) {
      const head = `${token} ${token}\n`.repeat(Math.floor((at - "| looking for ".length - 300) / 130));
      await find({ name: `${head}${"z".repeat(at - "| looking for ".length - head.length - 2)}`, with: "API_TOKEN", after: "y".repeat(2500) });
      const shown: string[] = await lines();
      assert.ok(shown.length > 20 && !shown.join("\n").includes("QW"), `${at}: ${shown.at(-1)!.slice(-20)}`);
    }
    // A long stored secret: a long error the isolate cut still shows its start.
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: `-----BEGIN KEY-----\n${"k".repeat(9000)}\n-----END KEY-----` });
    const long = await find({ name: "x".repeat(30_000) });
    assert.match(parse(long).message, /nothing named x{900}/);
  });

  test("in the tools' isolate: text a stored secret repeats all through is checked in time that grows with the text, and Hewn keeps answering", async () => {
    await installLookup();
    const agent = await h.agent("flooder", ["discover", "invoke"]);
    const show = (input: Record<string, unknown>) => agent.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "secret-lookup", operation: "show", input } });
    // The same character over and over (found at every place), or after one that isn't there (where a search that
    // compares back from the end goes nearly all the way each time): console calls, an error, a result of a million.
    const cases = [
      ["\u0001".repeat(12_000), "throw"],
      [`b${"\u0001".repeat(12_000)}`, "throw"],
      ["\u0001".repeat(32 * 1024), "return"],
      [`b${"\u0001".repeat(32 * 1024 - 1)}`, "return"],
      ["\u0001".repeat(64 * 1024), "throw"],
    ] as const;
    for (const [secret, end] of cases) {
      await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: secret });
      const started = Date.now();
      const r = await show({ form: "flood", with: "API_TOKEN", fill: "\u0001", end });
      const ms = Date.now() - started;
      assert.equal(r.isError === true, !(secret.startsWith("b") && end === "return"), `${secret.length} ${end}: ${JSON.stringify(r).slice(0, 200)}`);
      assert.ok(ms < 2000, `${secret.slice(0, 1)}${secret.length} ${end}: ${ms} ms`);
    }
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: "QWERTY-0123456789" });
    assert.deepEqual(parse(await show({ form: "length", with: "API_TOKEN" })).result, { found: "17" });
  });

  test("in the tools' isolate: a tool's code learns nothing of its stored secrets from where its text is cut", async () => {
    await installLookup();
    const agent = await h.agent("prober", ["discover", "invoke"]);
    const show = (input: Record<string, unknown>) => agent.callTool({ name: "capabilities_invoke", arguments: { capabilityId: "secret-lookup", operation: "show", input } });
    // What the platform's code in the isolate cut the probe's text at (seen through String.prototype.slice, and an error
    // whose message slices itself), with short secrets, then with a long one.
    const probe = async () => {
      await show({ form: "probe" });
      return parse(await show({ form: "probe", end: "return" })).result.found as string;
    };
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "short-password" });
    const short = await probe();
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "p".repeat(5000) });
    assert.equal(await probe(), short);
    assert.ok(short.split(",").includes(String(ISOLATE_CHARS - 1)), `the same cut for every call: ${short}`);
  });

  test("a tool the agent can't see is not found, the same as one that isn't there", async () => {
    const limited = await h.agent("limited", ["discover", "invoke"]);
    await h.sv.admin("call", { method: "setCapabilityAgent", args: ["secret-echo", "limited", false] });
    for (const id of ["secret-echo", "no-such-tool"]) {
      const r = await limited.callTool({ name: "capabilities_logs", arguments: { capabilityId: id } });
      assert.equal(r.isError, true);
      assert.equal(parse(r).error, "not_found");
    }
  });
});

describe("checking for stored secrets on the real host, with Hewn's own watchdog: Hewn keeps answering", () => {
  let h: TestHost;
  const logs: string[] = [];
  // As many values as a tool may hold (PASSWORD is one of Secret Lookup's), all starting with "kkkk" and parting right
  // after, so each is compared on its own: in text of "k", each is searched for all through.
  const tokens = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => `kkkk${String.fromCharCode(65 + i)}${String(i).padStart(3, "0")}-0123456789abcdef`));
  before(async () => {
    h = await startTestHost({ log: (l) => logs.push(l), watchdog: WATCHDOG });
    // Running Log has no secrets: a call to it never waits for a check.
    for (const [dir, name] of [["secret-lookup", "Secret Lookup"], ["lookup-relay", "Lookup Relay"], ["running-log", "Running Log"]]) {
      const r = await h.sv.admin("install", { name, purpose: "echoes", dir: join(FIXTURES, dir), wait: true });
      assert.equal(r.status, "promoted", r.log?.join("\n"));
    }
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "short-password" });
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: tokens(15) });
    await h.sv.admin("secret", { capabilityId: "lookup-relay", name: "COPY", value: tokens(16) });
    for (const id of ["secret-lookup", "lookup-relay"]) await h.sv.admin("approve", { capabilityId: id });
  });
  after(() => h?.stop());

  // What `p` comes to, and how many cheap calls Hewn answered before it did, by turns: to Secret Lookup (`own`, behind
  // its own calls), and to Running Log, which has no secrets (`plain`). A count, not a time: a busy runner slows the
  // pings and what they wait on alike (CI took 3.6 s over one with no secrets, where this machine takes 0.1 s), and a
  // stall is the watchdog's to catch.
  const pinged = async (p: Promise<unknown>) => {
    const answered = { own: 0, plain: 0 };
    const slowest = { own: 0, plain: 0 };
    let done = false;
    const pings = (async () => {
      for (let i = 0; !done; i++) {
        const kind = i % 2 ? "plain" : "own";
        const started = Date.now();
        await (i % 2 ? h.invoke("running-log", "get_summary") : h.invoke("secret-lookup", "show", { form: "length" }));
        if (!done) answered[kind]++;
        slowest[kind] = Math.max(slowest[kind], Date.now() - started);
      }
    })();
    const outcome = await p.then(
      (r) => JSON.stringify((r as { result?: unknown }).result ?? r),
      (e: Error) => e.message,
    );
    done = true;
    await pings;
    return { outcome, answered, slowest };
  };
  // Alone on this machine, about 180 to 240 of each while it runs.
  const answeredMeanwhile = ({ answered, slowest }: { answered: { own: number; plain: number }; slowest: { own: number; plain: number } }) => {
    assert.ok(answered.own >= 5 && answered.plain >= 5, `cheap calls answered meanwhile: ${answered.own} to the tool (slowest ${slowest.own} ms), ${answered.plain} with no secrets (slowest ${slowest.plain} ms)`);
    assert.deepEqual(logs.filter((l) => /unresponsive/.test(l)), []);
  };

  test("three tools at once, each fanning out 100 calls printing and refusing 50,000 characters its secrets start as: each checked, Hewn answering meanwhile", async () => {
    const fan = () => h.invoke("lookup-relay", "relay", { name: "k".repeat(50_000), fan: 100 }).then((r: { result: unknown }) => JSON.stringify(r.result), (e: Error) => e.message);
    const r = await pinged(Promise.all([fan(), fan(), fan()]));
    assert.deepEqual(JSON.parse(r.outcome), Array(3).fill(JSON.stringify({ found: "100 failed" })));
    answeredMeanwhile(r);
  });

  test("a result of 8 Mi characters, checked for 16 values it repeats the start of: comes back whole, Hewn answering meanwhile", async () => {
    const size = 8 * 1024 * 1024 - '{"found":""}'.length;
    const r = await pinged(h.invoke("secret-lookup", "show", { form: "flood", fill: "k", end: "return", size }));
    assert.equal(r.outcome.length, size + '{"found":""}'.length, r.outcome.slice(0, 80));
    answeredMeanwhile(r);
  });

  test("a result of 1 Mi characters, checked for 16 values in all their 9 forms (144) it repeats the start of: comes back whole, Hewn answering meanwhile", async () => {
    // Each value with a "/", a quote and a line break: as it is and with "\/", each escaped up to twice, and over lines.
    const value = (i: number) => `kkkk${String.fromCharCode(65 + i)}/${String(i).padStart(4, "0")}\n"0123456789abcdef`;
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: value(99) });
    await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: JSON.stringify(Array.from({ length: 15 }, (_, i) => value(i))) });
    try {
      const size = 1024 * 1024 - '{"found":""}'.length;
      const r = await pinged(h.invoke("secret-lookup", "show", { form: "flood", fill: "k", end: "return", size }));
      assert.equal(r.outcome.length, size + '{"found":""}'.length, r.outcome.slice(0, 80));
      answeredMeanwhile(r);
    } finally {
      await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "PASSWORD", value: "short-password" });
      await h.sv.admin("secret", { capabilityId: "secret-lookup", name: "API_TOKEN", value: tokens(15) });
    }
  });
});
