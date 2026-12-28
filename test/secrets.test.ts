// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { Deadline } from "@hewntools/core/deadline.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import { maskInput } from "@hewntools/core/platform.ts";
import { ISOLATE_CHARS, MAX_TAIL, RAW_CHARS } from "@hewntools/core/abi.ts";
import { CHECK_BUDGET, checkedNow, checkStats, contains, Forms, FORMS_PER_TOOL, inTurns, redacted, swept, TOO_MUCH, turnsNow } from "@hewntools/core/platform/invocation.ts";
import { secretNeedles, secretsRefusal } from "@hewntools/core/secrets.ts";
import { editJson, FIXTURES, installFrom, setup } from "./helpers.ts";

const FIXTURE = resolve(import.meta.dirname, "fixtures/secret-echo");
const code = (c: string) => (e: unknown) => e instanceof PlatformError && e.code === c;

describe("secrets and grants", () => {
  let t: ReturnType<typeof setup>;
  const whoami = (input: Record<string, unknown> = {}, agent = t.codex) =>
    t.platform.invoke(agent, { capabilityId: "secret-echo", operation: "whoami", input });

  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, FIXTURE, "Secret Echo");
  });
  afterEach(() => t.cleanup());

  test("promoted but not ready until the user provides the secret and approves", async () => {
    assert.equal(t.platform.list(t.codex)[0].ready, false);
    const { status } = t.platform.get(t.codex, "secret-echo");
    assert.deepEqual(status.missingSecrets, ["API_TOKEN"]);
    assert.deepEqual(status.pendingGrants, ["secret:API_TOKEN"]);
    assert.match(status.userAction!, /open it in the Hewn web client/);
    assert.doesNotMatch(status.userAction!, /hewn connect/, "agents are sent to the web client, never to a command");
    await assert.rejects(whoami(), code("not_ready"));
  });

  test("a failed call is kept for 'Ask builder to fix this': operation, error, input, newest first; secrets redacted", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "TOPSECRETVALUE");
    t.platform.approveGrants(USER, "secret-echo");
    await assert.rejects(whoami({ leak: "error" }));
    await assert.rejects(whoami({ leak: "error" }, USER));
    const [last, first] = await t.platform.recentFailures(USER, "secret-echo");
    assert.equal(last.caller, "user");
    assert.equal(last.operation, "whoami");
    assert.match(last.error, /upstream refused \[secret\]/);
    assert.deepEqual(JSON.parse(last.input), { leak: "error" });
    assert.equal(first.caller, "codex");
    assert.ok(!JSON.stringify(await t.platform.recentFailures(USER, "secret-echo")).includes("TOPSECRETVALUE"), "never a stored secret");
    await assert.rejects(t.platform.recentFailures(t.codex, "secret-echo"), /owner/);
  });

  test("the failure record: credential-like inputs masked, kept no longer than the call log, gone with a purged tool", async () => {
    assert.deepEqual(maskInput({ q: "milk", password: "hunter2", nested: { apiKey: "k", list: [{ token: "t", n: 1 }] } }), { q: "milk", password: "[hidden]", nested: { apiKey: "[hidden]", list: [{ token: "[hidden]", n: 1 }] } });
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "TOPSECRETVALUE");
    t.platform.approveGrants(USER, "secret-echo");
    // An entry older than the log's retention (14 days by default) is dropped when the next one comes.
    t.platform.registry.setKv("failures:secret-echo", [{ at: "2020-01-01T00:00:00.000Z", caller: "user", operation: "whoami", error: "old", input: "{}", logs: [] }]);
    await assert.rejects(whoami({ leak: "error" }, USER));
    assert.equal((await t.platform.recentFailures(USER, "secret-echo")).length, 1);
    assert.match((await t.platform.recentFailures(USER, "secret-echo"))[0].error, /upstream refused/);
    await t.platform.archive(USER, "secret-echo");
    await t.platform.purge(USER, "secret-echo", "secret-echo");
    assert.equal(t.platform.registry.getKv("failures:secret-echo"), undefined, "purged with the tool");
  });

  test("secret alone is not enough: the grant must be approved too", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "real-token-123");
    await assert.rejects(whoami(), code("not_ready"));
    assert.deepEqual(t.platform.approveGrants(USER, "secret-echo"), ["secret:API_TOKEN"]);
    const { result } = await whoami();
    assert.deepEqual(result, { tokenLength: 14, prefix: "real", secretNames: ["API_TOKEN"] });
  });

  test("undeclared secrets cannot be set", () => {
    assert.throws(() => t.platform.setSecret(USER, "secret-echo", "OTHER", "x"), code("invalid_request"));
  });

  test("capability can refresh a declared secret; undeclared updates are ignored", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    await whoami({ rotate: true });
    assert.equal(t.platform.secrets.get("secret-echo", "API_TOKEN"), "tok-rotated");
    assert.equal(t.platform.secrets.get("secret-echo", "SOMETHING_ELSE"), undefined);
  });

  test("secret values never appear in agent-visible responses", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "TOPSECRETVALUE");
    t.platform.approveGrants(USER, "secret-echo");
    const seen = JSON.stringify([t.platform.list(t.codex), t.platform.get(t.codex, "secret-echo"), (await whoami()).result]);
    assert.ok(!seen.includes("TOPSECRETVALUE"));
  });

  test("backstop: a result carrying a stored secret is withheld; errors and logs are redacted", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "TOPSECRETVALUE");
    t.platform.approveGrants(USER, "secret-echo");
    await assert.rejects(whoami({ leak: "result" }), (e: unknown) => code("forbidden")(e) && !(e as Error).message.includes("TOPSECRETVALUE"));
    await assert.rejects(whoami({ leak: "error" }), (e: unknown) => !(e as Error).message.includes("TOPSECRETVALUE") && /\[secret\]/.test((e as Error).message));
    await whoami({ leak: "log" });
    await assert.rejects(whoami({ leak: "result", rotate: true }), code("forbidden"), "a refreshed value counts too");
    const logged = t.platform.logLines("secret-echo", 200).join("\n");
    assert.match(logged, /using \[secret\]/);
    assert.ok(!logged.includes("TOPSECRETVALUE"), "not in the capability log");
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", JSON.stringify({ access_token: "at-0123456789abcdef", user: "someone.long@example.com" }));
    await assert.rejects(whoami({ leak: "error" }), (e: unknown) => !(e as Error).message.includes("at-0123456789abcdef") && (e as Error).message.includes("someone.long@example.com"), "a token set: its tokens are secret, the signed-in address isn't");
  });

  test("a secret of 8 characters or more is hidden whole; a shorter one isn't looked for", async () => {
    t.platform.approveGrants(USER, "secret-echo");
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "pw-12345");
    await assert.rejects(whoami({ leak: "result" }), code("forbidden"));
    await assert.rejects(whoami({ leak: "error" }), (e: unknown) => (e as Error).message === "whoami@1 failed: upstream refused [secret]");
    await whoami({ leak: "log" });
    assert.deepEqual((await t.platform.callLog(t.claude, "secret-echo", { n: 1 })).entries[0].lines, ["| using [secret]"]);
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "pw-1234");
    await assert.rejects(whoami({ leak: "error" }), (e: unknown) => (e as Error).message === "whoami@1 failed: upstream refused pw-1234");
  });

  describe("the backstop where what's kept is cut, and in other forms", () => {
    const TOKEN = "QWERTY-0123456789";
    // A 64-character token, printed whole two to a line: each line is short once it's out, so what's kept of text the
    // isolate cut (RAW_CHARS of ISOLATE_CHARS, less the tail) reaches its end. `n` characters of them.
    const LONG_TOKEN = `QWERTY-${"0123456789".repeat(6)}`.slice(0, 64);
    const tokenLines = (n: number) => `${LONG_TOKEN} ${LONG_TOKEN}\n`.repeat(Math.floor(n / 130));
    const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n-----END PRIVATE KEY-----";
    const find = (input: Record<string, unknown>, agent = t.codex) => t.platform.invoke(agent, { capabilityId: "secret-lookup", operation: "find", input });
    const refusal = (input: Record<string, unknown>) =>
      find(input).then(
        () => assert.fail("expected an error"),
        (e: Error) => e.message,
      );
    const last = async () => (await t.platform.callLog(USER, "secret-lookup", { n: 1 })).entries[0];
    const lines = async () => (await last()).lines.join("\n");
    const failures = async () => JSON.stringify(await t.platform.recentFailures(USER, "secret-lookup"));
    beforeEach(async () => {
      await installFrom(t.platform, join(FIXTURES, "secret-lookup"));
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "horse-battery-1");
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", TOKEN);
      t.platform.approveGrants(USER, "secret-lookup");
    });

    test("taken out before it's cut: none of one at the cut of a log line, an error or the isolate's", async () => {
      // A console line is cut at 500 characters: "| looking for " (14) + name + " (" puts the token at 495.
      await assert.rejects(find({ name: "x".repeat(479), with: "API_TOKEN" }));
      assert.ok(!(await lines()).includes("QWE") && (await lines()).endsWith("([sec…"), (await lines()).slice(-40));
      // An error at 1000: "find@1 failed: nothing named " (29) + name + " (" puts it at 995.
      const error = await refusal({ name: "x".repeat(964), with: "API_TOKEN" });
      assert.ok(!error.includes("QWE") && error.length === 1000, error.slice(-40));
      assert.ok(!(await failures()).includes("QWE"), "nor in the record for the builder");
      // The isolate hands back 24,576 characters, of which 8,192 are kept: a long one whose start would be in the 500
      // shown, or across either.
      const long = `LONG-${"q".repeat(11_995)}`;
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", long);
      for (const pad of [464, RAW_CHARS - 6000, ISOLATE_CHARS - 6000]) {
        const message = await refusal({ name: "x".repeat(pad), with: "API_TOKEN", after: "y".repeat(20_000) });
        assert.ok(![message, (await lines()), await failures()].some((x) => x.includes("LONG-") || x.includes("qqq")), `${pad}: ${(await lines()).slice(-40)}`);
      }
      // Short ones take nothing that's shown off what the isolate cut.
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", TOKEN);
      const plain = await refusal({ name: "x".repeat(30_000) });
      assert.equal(plain, `find@1 failed: nothing named ${"x".repeat(970)}…`);
      assert.equal((await lines()), `| looking for ${"x".repeat(485)}…`);
    });

    test("text the isolate cut keeps the same lines whatever it ends with, and none of a stored secret it cut through", async () => {
      // Lines of whole tokens, then one ending where the isolate cuts (ISOLATE_CHARS), or where the 1 KB taken off there
      // for a token this short starts.
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", LONG_TOKEN);
      for (const cut of [ISOLATE_CHARS - 1024 - 1, ISOLATE_CHARS - 1]) {
        const head = tokenLines(cut - 300);
        const shown = async (end: string) => {
          const name = `${head}${"z".repeat(cut - "| looking for ".length - head.length - end.length)}${end}${"y".repeat(1200)}`;
          await assert.rejects(find({ name }));
          return (await last()).lines;
        };
        // The token's start and another text as long read the same, but for that text itself where it's shown.
        const [start, other] = [LONG_TOKEN.slice(0, 16), "ZZZZZZZZZZZZZZZX"];
        const token = await shown(start);
        assert.ok(token.length > 100, "what's kept reaches the end");
        assert.deepEqual(token.map((l) => l.replaceAll(start, other)), await shown(other), String(cut));
        assert.ok(!token.join("\n").includes(LONG_TOKEN), String(cut));
      }
    });

    test("a tool's own token printed whole anywhere near the end of text the isolate cut is taken out before the end is", async () => {
      // Lines of whole tokens, then the line with the token, under 500 so it's shown, at each place a cut can fall: what's
      // kept (RAW_CHARS), where the tail taken off text the isolate cut starts, and the isolate's cut.
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", LONG_TOKEN);
      for (const at of [RAW_CHARS, ISOLATE_CHARS - 1024, ISOLATE_CHARS].flatMap((c) => Array.from({ length: 14 }, (_, i) => c - 20 + i * 3))) {
        const head = tokenLines(at - "| looking for ".length - 300);
        await assert.rejects(find({ name: `${head}${"z".repeat(at - "| looking for ".length - head.length - 2)}`, with: "API_TOKEN", after: "y".repeat(2500) }));
        assert.ok(!(await lines()).includes("QWE") && !(await failures()).includes("QWE"), `${at}: ${(await lines()).slice(-30)}`);
      }
    });

    test("a long stored secret takes no more off what's kept than the start of a long error and line show; one longer than the most taken off leaves none of text the isolate cut", async () => {
      // 8,193 characters over lines: 9 KB goes from the end of what the isolate cut, and 8,192 characters are kept.
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", `-----BEGIN KEY-----\n${"k".repeat(8160)}\n-----END KEY-----`.slice(0, 8193));
      assert.equal(await refusal({ name: "x".repeat(30_000) }), `find@1 failed: nothing named ${"x".repeat(970)}…`);
      assert.equal((await lines()), `| looking for ${"x".repeat(485)}…`);
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "p".repeat(MAX_TAIL + 1));
      assert.equal(await refusal({ name: "x".repeat(30_000) }), "…");
      assert.equal((await lines()), "| …");
      assert.equal(await refusal({ name: "x".repeat(20_000) }), `find@1 failed: nothing named ${"x".repeat(970)}…`, "text the isolate didn't cut, as before");
    });

    test("a tool refreshing its token mid-call to a long one: none of it shows, whole before the cut or across it", async () => {
      // Lines of whole tokens (PASSWORD), so what's kept reaches the isolate's cut; the 1 KB that goes for them is too
      // little for the new token, which takes 5 KB.
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", LONG_TOKEN);
      const fresh = `FRESH-${"r".repeat(4994)}`;
      for (const pad of [0, 150, 169]) {
        t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", TOKEN);
        await t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "refresh", fill: fresh, pad } });
        assert.ok(!(await lines()).includes("FRESH") && !(await lines()).includes("rrrr"), `${pad}: ${(await lines()).slice(-40)}`);
        if (!pad) assert.match((await lines()), /^\| \[secret\]y{10}/);
      }
      assert.deepEqual((await t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "length", with: "API_TOKEN" } })).result, { found: "5000" }, "kept");
    });

    test("text a stored secret repeats all through is checked in time that grows with the text, not with what's found", async () => {
      // A tool's own secret, the same character over and over (found at every place), or after one that isn't there
      // (where a search that compares back from the end goes nearly all the way each time): console calls, an error, a
      // result of a million.
      const cases = [
        ["\u0001".repeat(12_000), "throw"],
        [`b${"\u0001".repeat(12_000)}`, "throw"],
        ["\u0001".repeat(32 * 1024), "return"],
        [`b${"\u0001".repeat(32 * 1024 - 1)}`, "return"],
        ["\u0001".repeat(64 * 1024), "throw"],
      ] as const;
      for (const [secret, end] of cases) {
        t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", secret);
        const started = Date.now();
        const ok = await t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "flood", with: "API_TOKEN", fill: "\u0001", end } }).then(() => true, () => false);
        const ms = Date.now() - started;
        assert.equal(ok, secret.startsWith("b") && end === "return", "only a result without the secret comes back");
        assert.ok(ms < 2000, `${secret.slice(0, 1)}${secret.length} ${end}: ${ms} ms`);
        // Cut by the isolate, with a secret whose longest form is more than the most taken off there: none of it kept.
        if (secret.length === 12_000) assert.deepEqual((await last()).lines, Array(10).fill("| …"));
      }
    });

    test("a call's budget for checking is the same whatever secrets are stored and whatever the text holds: a result as long as it allows comes back, one character more is withheld", async () => {
      // The result is the first text a call's check counts: its length × FORMS_PER_TOOL for the one tool here. A budget
      // smaller than Hewn's (enough for the largest result a tool hands back), so the test needn't make one that long.
      t.platform.checkBudget = 2 ** 30;
      const most = Math.floor(t.platform.checkBudget / FORMS_PER_TOOL) - '{"found":""}'.length;
      const flood = (fill: string, size: number) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "flood", fill, end: "return", size } });
      const tokens = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => `k${String(i).padStart(4, "0")}-0123456789abcdef`));
      // A short token and text unlike it; 15 strings all starting as the text does; a key over lines and text of its first character.
      for (const [token, fill] of [[TOKEN, "a"], [tokens(15), "k"], [PEM, "-"]]) {
        t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", token);
        assert.equal(((await flood(fill, most)).result as { found: string }).found.length, most, `${token.slice(0, 8)} ${fill}`);
        await assert.rejects(flood(fill, most + 1), (e: PlatformError) => e.code === "forbidden" && /returned a result too large to check for stored secrets, so it was withheld: return less at once \(page it\)/.test(e.message), `${token.slice(0, 8)} ${fill}`);
      }
      // The tool's to fix: noted for "Ask builder to fix this", saying what to do.
      assert.match((await t.platform.recentFailures(USER, "secret-lookup"))[0].error, /return less at once \(page it\)/);
    });

    test("each call checks on a budget of its own: lookups a tool makes at once are each checked whole", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "lookup-relay", "COPY", JSON.stringify(Array.from({ length: 16 }, (_, i) => `k${String(i).padStart(4, "0")}-0123456789abcdef`)));
      t.platform.approveGrants(USER, "lookup-relay");
      // 100 lookups at once, each printing and refusing 50,000 characters: together more than a budget of 1 Gi, each
      // far less.
      t.platform.checkBudget = 2 ** 30;
      const r = await t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input: { name: "k".repeat(50_000), fan: 100 } });
      assert.deepEqual(r.result, { found: "100 failed" });
      const entries = (await t.platform.callLog(USER, "secret-lookup", { n: 100 })).entries;
      assert.equal(entries.length, 100);
      for (const e of entries) {
        assert.match(e.outcome, /^ERROR operation_failed: find@1 failed: nothing named k+…$/, e.outcome.slice(0, 80));
        assert.ok(e.lines.length && e.lines.every((l) => /^\| looking for k+…$/.test(l)), JSON.stringify(e.lines).slice(0, 200));
      }
    });

    // 15 values that start "kkkk" and part right after, so each is compared on its own: 16 million "k" take seconds to
    // check; the call itself, a fraction of that.
    const slow = JSON.stringify(Array.from({ length: 15 }, (_, i) => `kkkk${String.fromCharCode(65 + i)}${String(i).padStart(3, "0")}-0123456789abcdef`));

    test("a call checks by its deadline: a check still running at it withholds the result, never passing it on unchecked", async () => {
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", slow);
      const flood = t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "flood", fill: "k", end: "return", size: 16_000_000 } }, ["codex"], Date.now() + 1500);
      await assert.rejects(flood, (e: PlatformError) => e.code === "forbidden" && /show@1 ran out of time before its result was checked for stored secrets, so it was withheld/.test(e.message));
    });

    test("values whose first characters aren't in a long text: looking for them counts, so Hewn keeps answering and the call keeps to its deadline", async () => {
      // 16 values starting "kkk" and then another character, over 16 million "k": each looked for all through.
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "kkk-password-0123");
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", JSON.stringify(Array.from({ length: 15 }, (_, i) => `kkk${String.fromCharCode(65 + i)}-0123456789abcdef`)));
      let gap = 0;
      let last = performance.now();
      const beat = () => {
        const now = performance.now();
        gap = Math.max(gap, now - last);
        last = now;
      };
      const timer = setInterval(beat, 5);
      // Hewn's own looks at the deadline, as it checks: what each said was left.
      const looks: number[] = [];
      const deadline = new (class extends Deadline {
        override remaining(now = Date.now()) {
          const left = super.remaining(now);
          looks.push(left);
          return left;
        }
      })(Date.now() + 1500);
      // No console lines (quiet): checking them would look at the deadline after the result's check, so Hewn's last look
      // is the result's.
      const outcome = await t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "flood", fill: "k", end: "return", size: 16_000_000, quiet: true } }, ["codex"], deadline).then(
        () => "passed",
        (e: Error) => e.message,
      );
      const late = Date.now() - deadline.at;
      beat();
      clearInterval(timer);
      // Checked in time and passed, or withheld once its time is up; never passed later than that. A pass is in time when
      // Hewn's last look at the deadline before passing it on still had time left: the clock read here, once the call
      // has settled, also counts the end of the check's last stretch and the call's log, and can be a ms past a pass
      // right at the deadline. The check looks as it goes (every YIELD_STEPS), so a pass on a look before the check or
      // none at all fails here too. A result withheld early (a slow isolate leaves the check little time) looks only a
      // few times: that's fine.
      assert.ok(outcome === "passed" ? looks.length > 10 && looks.at(-1)! > 0 : /show@1 ran out of time before its result was checked/.test(outcome), `${outcome.slice(0, 80)}, Hewn looked at the deadline ${looks.length} times, the last with ${looks.at(-1)} ms left; settled ${late} ms after it`);
      assert.ok(late < 500, `settled ${late} ms after its deadline`);
      assert.ok(gap < 500, `Hewn didn't answer for ${Math.round(gap)} ms`);
    });

    test("checks take turns, one per call chain and two across Hewn at most, and calls that look for the same secrets share what they look for", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "lookup-relay", "COPY", "relay-own-0123456");
      t.platform.approveGrants(USER, "lookup-relay");
      // A lookup's 50,000 "k" take several steps to check for values starting "kkkk", so checks of calls at once overlap.
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", slow);
      const relay = () => t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input: { name: "k".repeat(50_000), fan: 50 } });
      Object.assign(checkStats, { most: 0, built: 0 });
      assert.deepEqual((await relay()).result, { found: "50 failed" });
      // One chain's checks one at a time; Secret Lookup's forms and Lookup Relay's, each worked out once.
      assert.deepEqual([checkStats.most, checkStats.built], [1, 2]);
      const entries = (await t.platform.callLog(USER, "secret-lookup", { n: 50 })).entries;
      assert.equal(entries.length, 50);
      for (const e of entries) {
        assert.match(e.outcome, /^ERROR operation_failed: find@1 failed: nothing named k+…$/, e.outcome.slice(0, 80));
        assert.ok(e.lines.length && e.lines.every((l) => /^\| looking for k+…$/.test(l)), JSON.stringify(e.lines).slice(0, 200));
      }
      Object.assign(checkStats, { most: 0, built: 0 });
      const three = await Promise.all([relay(), relay(), relay()]);
      assert.deepEqual(
        three.map((r) => r.result),
        Array.from({ length: 3 }, () => ({ found: "50 failed" })),
      );
      assert.deepEqual([checkStats.most, checkStats.built], [2, 0]);
    });

    test("a check takes one turn however many texts it looks at: a call's ten console lines, and a read of 50 calls' headers and lines", async () => {
      const show = (input: Record<string, unknown>) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input });
      checkStats.turns = 0;
      // Ten console lines of 200,000 "z", and a result of 10.
      await show({ form: "flood", fill: "z", end: "return", size: 10 });
      // The result, then the lines.
      assert.equal(checkStats.turns, 2);
      for (let i = 0; i < 49; i++) await show({ form: "length" });
      checkStats.turns = 0;
      const { entries } = await t.platform.callLog(USER, "secret-lookup", { n: 50 });
      assert.equal(entries.length, 50);
      assert.equal(entries.at(-1)?.lines.length, 10);
      // The headers, then the entries.
      assert.equal(checkStats.turns, 2);
    });

    test("a call checked while other chains check a lot keeps to its deadline too", async () => {
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", slow);
      const flood = (deadline: number) =>
        t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "flood", fill: "k", end: "return", size: 16_000_000 } }, ["codex"], deadline).then(
          () => "passed",
          (e: Error) => e.message,
        );
      const others = [flood(Date.now() + 4000), flood(Date.now() + 4000)];
      const deadline = Date.now() + 1500;
      const outcome = await flood(deadline);
      const late = Date.now() - deadline;
      assert.match(outcome, /show@1 ran out of time before its result was checked for stored secrets, so it was withheld/);
      assert.ok(late < 500, `settled ${late} ms after its deadline`);
      // Each of the others checked in time, or withheld once its time was up.
      for (const o of await Promise.all(others)) assert.match(o, /^passed$|ran out of time before its result was checked/);
    });

    test("a call that runs out of time says so in the platform's words, whoever else is checking; with a turn free, its failure record's input is checked as any", async () => {
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", slow);
      const said = "show@1 timed out (call chain deadline)";
      const late = () => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "later", pad: 1000 } }, ["codex"], Date.now() + 300).then(() => "passed", (e: Error) => e.message);
      assert.equal(await late(), said);
      // Two other chains hold both turns meanwhile.
      function* hold(): Generator<number, string, void> {
        for (const end = Date.now() + 1500; Date.now() < end; ) yield 1 << 20;
        return "held";
      }
      const holding = [inTurns(hold(), new Deadline(Date.now() + 5000)), inTurns(hold(), new Deadline(Date.now() + 5000))];
      assert.equal(await late(), said);
      assert.deepEqual(await Promise.all(holding), ["held", "held"]);
      const outcomes = (await t.platform.callLog(USER, "secret-lookup", { n: 2 })).entries.map((e) => e.outcome);
      assert.deepEqual(outcomes, [`ERROR operation_failed: ${said}`, `ERROR operation_failed: ${said}`]);
      const [busy, free] = await t.platform.recentFailures(USER, "secret-lookup");
      assert.deepEqual([free.error, free.input, busy.error, busy.input], [said, '{"form":"later","pad":1000}', said, TOO_MUCH]);
    });

    test("a call further down a chain checks by the chain's deadline too: the tool that called it gets none of its result", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "lookup-relay", "COPY", "relay-own-0123456");
      t.platform.approveGrants(USER, "lookup-relay");
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", slow);
      const said = await t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input: { size: 16_000_000 } }, ["codex"], Date.now() + 1500).then((r) => JSON.stringify(r.result), (e: Error) => e.message);
      assert.ok(!said.includes("kkkk") && !/\d+ characters/.test(said), said.slice(0, 120));
      let entry: { outcome: string } | undefined;
      for (let i = 0; i < 50 && !entry?.outcome.startsWith("ERROR"); i++) {
        entry = (await t.platform.callLog(USER, "secret-lookup", { n: 1 })).entries[0];
        if (!entry?.outcome.startsWith("ERROR")) await new Promise((ok) => setTimeout(ok, 100));
      }
      assert.equal(entry?.outcome, "ERROR forbidden: secret-lookup/show@1 ran out of time before its result was checked for stored secrets, so it was withheld");
    });

    test("a read of the log past its budget, or its deadline, withholds an entry's text, never showing it unchecked", async () => {
      await refusal({ name: "nothing-like-a-secret" });
      t.platform.checkBudget = 0;
      const [entry] = (await t.platform.callLog(USER, "secret-lookup", { n: 1 })).entries;
      assert.deepEqual([entry.operation, entry.outcome, entry.lines], ["find", `ERROR operation_failed: ${TOO_MUCH}`, [TOO_MUCH]]);
    });

    test("a call's result is checked for the tool's secrets as they're stored once it's back: one another call refreshed meanwhile is found too", async () => {
      const show = (input: Record<string, unknown>) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input });
      // Given the token it had, it hands out the one another call stores while it runs.
      const later = show({ form: "later", pad: 1000, fill: "NEW-TOKEN-0123456789" });
      await show({ form: "refresh", fill: "NEW-TOKEN-0123456789" });
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), "NEW-TOKEN-0123456789");
      await assert.rejects(later, (e: PlatformError) => e.code === "forbidden" && /returned one of its stored secrets/.test(e.message));
    });

    test("a tool's stored secrets hold at most 16 values to look for: the owner is told, a tool's update past it isn't kept, and ones stored before keep working", async () => {
      const tokens = (n: number, at = 0) => JSON.stringify(Array.from({ length: n }, (_, i) => `k${String(i + at).padStart(4, "0")}-0123456789abcdef`));
      // PASSWORD is one: 15 more fit, 16 don't.
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", tokens(15));
      assert.throws(() => t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", tokens(16)), (e: PlatformError) => e.code === "invalid_request" && /more than 16 values to hide/.test(e.message));
      const show = (input: Record<string, unknown>) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "refresh", ...input } });
      await assert.rejects(show({ fill: tokens(16) }), (e: PlatformError) => e.code === "operation_failed" && /set its stored secrets to more than 16 values to hide.*so it wasn't kept/.test(e.message));
      assert.deepEqual((await show({ form: "length", with: "API_TOKEN" })).result, { found: String(tokens(15).length) });
      // Stored before the limit: its calls work and hide each of them, and a refresh no bigger is kept.
      t.platform.secrets.set("secret-lookup", "API_TOKEN", tokens(40));
      await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "find", input: { name: "known one", with: "API_TOKEN" } }), code("forbidden"));
      assert.ok(!(await lines()).includes("k0039") && (await lines()).includes("[secret]"), await lines());
      await show({ fill: tokens(40, 100) });
      assert.ok((await lines()).includes("[secret]") && !(await lines()).includes("k0139"), await lines());
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), tokens(40, 100));
      // And all of a tool's together at most 256 KB, unless they were over it before and don't grow.
      const kb = (n: number) => "x".repeat(n * 1024);
      assert.equal(secretsRefusal([], [kb(64), kb(64), kb(64), kb(64)]), undefined);
      assert.match(secretsRefusal([], [kb(64), kb(64), kb(64), kb(64), "x"]) ?? "", /more than 256 KB in all/);
      assert.equal(secretsRefusal([kb(64), kb(64), kb(64), kb(64), kb(1)], [kb(64), kb(64), kb(64), kb(64), "y".repeat(1024)]), undefined);
    });

    test("updates from a tool's calls running at once are checked against each other right before they're kept: the limits hold however they land", async () => {
      // Each fits beside what's stored (PASSWORD and API_TOKEN, one value each); the two together are 30.
      const tokens = (n: number, at = 0) => JSON.stringify(Array.from({ length: n }, (_, i) => `k${String(i + at).padStart(4, "0")}-0123456789abcdef`));
      const refresh = (set: string, fill: string) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "refresh", set, fill } });
      const outcomes = await Promise.allSettled([refresh("API_TOKEN", tokens(15)), refresh("PASSWORD", tokens(15, 100))]);
      assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1, JSON.stringify(outcomes.map((o) => (o.status === "rejected" ? String(o.reason?.message).slice(0, 80) : "ok"))));
      assert.match(String((outcomes.find((o) => o.status === "rejected") as PromiseRejectedResult).reason.message), /more than 16 values to hide/);
      const stored = ["PASSWORD", "API_TOKEN"].flatMap((n) => secretNeedles(t.platform.secrets.get("secret-lookup", n) ?? ""));
      assert.ok(stored.length <= 16, String(stored.length));
    });

    test("the limits count every value a tool has stored, one its live version no longer declares included", async () => {
      // As an earlier version of it might have left: not passed to its calls, but kept, for a version that declares it again.
      t.platform.secrets.set("secret-lookup", "OLD_KEY", "o".repeat(200 * 1024));
      assert.throws(() => t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", "y".repeat(60 * 1024)), (e: PlatformError) => e.code === "invalid_request" && /more than 256 KB in all/.test(e.message));
      await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "refresh", fill: "y".repeat(60 * 1024) } }), /set its stored secrets to more than 256 KB in all/);
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), TOKEN);
    });

    test("a tool's own refresh is kept when its result is too large to check for every tool in its chain, if it carries none of its own secrets", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "lookup-relay", "COPY", "relay-own-0123456");
      t.platform.approveGrants(USER, "lookup-relay");
      // Through the relay, Secret Lookup sets its token and answers 100,000 characters more: within its budget for its
      // own values, old and new (two sets), not with the relay's too (three).
      const result = JSON.stringify({ found: `refreshed${"y".repeat(100_000)}` });
      t.platform.checkBudget = result.length * FORMS_PER_TOOL * 2.5;
      const r = await t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input: { fan: 1, refresh: "NEW-TOKEN-0123456789" } });
      assert.match(JSON.stringify(r.result), /secret-lookup\/show@1 returned a result too large to check for stored secrets/, "its result withheld");
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), "NEW-TOKEN-0123456789");
    });

    test("a tool's own refresh isn't kept when its result is too large to check for every tool in its chain and carries one of its own secrets", async () => {
      await installFrom(t.platform, join(FIXTURES, "lookup-relay"));
      t.platform.setSecret(USER, "lookup-relay", "COPY", "relay-own-0123456");
      t.platform.approveGrants(USER, "lookup-relay");
      // Through the relay, Secret Lookup sets its token and hands back its password: within its budget for its own values,
      // old and new, which find the password; not with the relay's too. (The relay's answer is then too large for it.)
      const result = JSON.stringify({ found: "horse-battery-1" });
      t.platform.checkBudget = result.length * FORMS_PER_TOOL * 2.5;
      await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "lookup-relay", operation: "relay", input: { fan: 1, refresh: "NEW-TOKEN-0123456789", back: true } }), code("forbidden"));
      t.platform.checkBudget = CHECK_BUDGET;
      assert.match((await t.platform.recentFailures(USER, "secret-lookup"))[0].error, /show@1 returned a result too large to check for stored secrets/);
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), TOKEN);
    });

    test("a tool's refreshed token isn't kept when the call's result is withheld", async () => {
      // It hands out the token it had, and sets a new one.
      await assert.rejects(t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form: "refresh", with: "API_TOKEN", fill: "NEW-TOKEN-0123456789", end: "return" } }), (e: PlatformError) => e.code === "forbidden" && /returned one of its stored secrets/.test(e.message));
      assert.equal(t.platform.secrets.get("secret-lookup", "API_TOKEN"), TOKEN);
      assert.ok(!(await lines()).includes("NEW-TOKEN"), await lines());
    });

    test("in other forms: JSON-encoded twice, with \"/\" written \"\\/\", printed inside an object, and a property name in a schema error", async () => {
      const show = (input: Record<string, unknown>) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input });
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", PEM);
      await assert.rejects(show({ form: "twice" }), code("forbidden"));
      assert.ok(!(await lines()).includes("MIIE") && (await lines()).includes("[secret]"), (await lines()));
      await show({ form: "object" });
      assert.equal((await lines()), '| {"k":"[secret]"}');
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", "QWERTY/0123456789");
      await assert.rejects(show({ form: "slashes", with: "API_TOKEN" }), code("forbidden"));
      assert.equal((await lines()), "| token [secret]");
      for (const form of ["key", "nested"]) {
        await assert.rejects(show({ form, with: "API_TOKEN" }), (e: PlatformError) => e.code === "invalid_output" && JSON.stringify(e.details).includes("[secret]") && !/QWE/.test(JSON.stringify(e.details)), form);
      }
    });

    test("a stored secret is at most 64 KB: the owner is told; a tool's own longer update isn't kept, nor any beside it, and its call fails saying so", async () => {
      assert.throws(() => t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "p".repeat(300_000)), code("invalid_request"));
      const show = (form: string, secret?: string) => t.platform.invoke(t.codex, { capabilityId: "secret-lookup", operation: "show", input: { form, ...(secret ? { with: secret } : {}) } });
      await assert.rejects(show("grow"), (e: PlatformError) => e.code === "operation_failed" && /set PASSWORD to more than 64 KB/.test(e.message));
      assert.match((await t.platform.recentFailures(USER, "secret-lookup"))[0].error, /it wasn't kept/);
      assert.deepEqual((await show("length")).result, { found: String("horse-battery-1".length) });
      // With a new token beside it: neither is kept, as with an operation that fails. Values past the limits aren't looked
      // for, so nothing it printed is kept either.
      await assert.rejects(show("grow-both"), (e: PlatformError) => e.code === "operation_failed" && /none of its updates were kept/.test(e.message));
      assert.equal((await lines()), `| ${TOO_MUCH}`);
      assert.deepEqual((await show("length", "API_TOKEN")).result, { found: String(TOKEN.length) });
    });

    test("a key over several lines that a tool prints is hidden in every line; one set after the lines were kept too", async () => {
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", PEM);
      assert.equal(await refusal({ name: "one", with: "PASSWORD" }), "find@1 failed: nothing named one ([secret])");
      assert.deepEqual((await last()).lines, ["| looking for one ([secret])"]);
      // Sent before it was stored: kept as lines, and the error on one line; hidden once it is a stored secret.
      const later = PEM.replace("MIIE", "ZZZE");
      await assert.rejects(find({ name: later }));
      assert.equal((await last()).lines.length, 4);
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", later);
      assert.deepEqual([(await last()).outcome, ...(await last()).lines], ["ERROR operation_failed: find@1 failed: nothing named [secret]", "| looking for [secret]"]);
    });

    test("found as JSON writes it: a result, an error, a log line and a connection's health with a quote or a backslash in one", async () => {
      const quoted = 'TOK"EN\\0123456789';
      t.platform.setSecret(USER, "secret-lookup", "API_TOKEN", quoted);
      await assert.rejects(find({ name: "known one", with: "API_TOKEN" }), code("forbidden"));
      assert.equal(await refusal({ name: "one", with: "API_TOKEN", json: true }), 'find@1 failed: {"nothing":"one ([secret])"}');
      assert.equal((await lines()), '| {"looking":"one ([secret])"}');
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "say-token");
      const health = await t.platform.connectionHealth(USER, "secret-lookup");
      assert.equal(health.status, "broken");
      assert.ok(!health.detail?.includes("TOK"), String(health.detail));
    });

    test("a schedule's outcome and a health check's detail, cut at 300, keep no part of one", async () => {
      // "operation_failed: " (18) + "find@1 failed: nothing named " (29) + name + " (" puts the token at 294.
      const s = t.platform.createSchedule(USER, { capabilityId: "secret-lookup", operation: "find", input: { name: "x".repeat(245), with: "API_TOKEN" }, cadence: "hourly" });
      await t.platform.runDueSchedules(s.nextRunAt!);
      const outcome = t.platform.listSchedules(USER).find((x) => x.id === s.id)!.lastOutcome!;
      assert.ok(outcome.length === 300 && !outcome.includes("QWE"), outcome.slice(-30));
      // "health@1 failed: " (17) + 275 puts it at 292.
      t.platform.setSecret(USER, "secret-lookup", "PASSWORD", "pad-275");
      const health = await t.platform.connectionHealth(USER, "secret-lookup");
      assert.ok(health.status === "broken" && health.detail!.length === 300 && !health.detail!.includes("QWE"), String(health.detail).slice(-30));
    });
  });

  test("redacted(), contains() and swept() find what a plain search finds, on random text and needles from a few characters", () => {
    const plain = (s: string, needles: string[]) => {
      const found: [number, number][] = [];
      for (const v of needles) for (let i = 0; v && i + v.length <= s.length; i++) if (s.startsWith(v, i)) found.push([i, i + v.length]);
      const merged: [number, number][] = [];
      for (const [a, b] of found.sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
        const last = merged.at(-1);
        if (last && a < last[1]) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      let text = "";
      let at = 0;
      for (const [a, b] of merged) [text, at] = [`${text}${s.slice(at, a)}[secret]`, b];
      return text + s.slice(at);
    };
    let seed = 1;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);
    const str = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join("");
    const alphabets = ["a", "ab", "abc", "aab", "\u0001b", "ab\ud800", "abcd"];
    for (let i = 0; i < 20_000; i++) {
      const alphabet = alphabets[i % alphabets.length];
      const s = str(alphabet, Math.floor(rnd() * 40));
      const needles = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => {
        const r = rnd();
        if (r < 0.4 && s.length) {
          const a = Math.floor(rnd() * s.length);
          return s.slice(a, a + 1 + Math.floor(rnd() * 8));
        }
        return r < 0.5 ? "" : str(alphabet, 1 + Math.floor(rnd() * 8));
      });
      const want = plain(s, needles);
      assert.equal(redacted(s, needles), want, JSON.stringify({ s, needles }));
      assert.equal(contains(s, needles), want !== s, JSON.stringify({ s, needles }));
      const { text, found } = swept(s, needles);
      assert.deepEqual([text, found], [want, want !== s], JSON.stringify({ s, needles }));
    }
    // Long text, a needle only where one stretch a search looks through at once (64 Ki) meets the next, its first
    // characters on either side.
    for (let k = 0; k < 18; k++) {
      const at = 65_536 * (1 + (k % 3)) - (k % 6);
      const s = `${str("ab", at)}XYZW${str("ab", 70_000 + k)}`;
      const needles = [`XYZW${s.slice(at + 4, at + 4 + (k % 5))}`, "XYZV"];
      const want = plain(s, needles);
      assert.notEqual(want, s);
      assert.equal(redacted(s, needles), want, String(k));
      assert.equal(contains(s, needles), true, String(k));
      assert.equal(contains(s, ["XYZV"]), false, String(k));
      assert.equal(redacted(s, needles, true), want, String(k));
      assert.equal(contains(s, needles, true), true, String(k));
      assert.equal(swept(s, needles).text, want, String(k));
    }
    // Long enough to step many times, with what's looked for worked out again after each step (as for a check that let go
    // of it while it waited for its turn): found as when it's kept throughout.
    for (let k = 0; k < 40; k++) {
      const alphabet = alphabets[k % alphabets.length];
      const s = str(alphabet, 20_000 + Math.floor(rnd() * 80_000));
      const needles = Array.from({ length: 1 + (k % 4) }, () => {
        const a = Math.floor(rnd() * s.length);
        return rnd() < 0.7 ? s.slice(a, a + 1 + Math.floor(rnd() * 40)) : str(alphabet, 4 + Math.floor(rnd() * 12));
      });
      const want = plain(s, needles);
      assert.equal(redacted(s, needles, true), want, String(k));
      assert.equal(contains(s, needles, true), want !== s, String(k));
    }
    // Many needles that start alike, and a text that starts them over and over: compared as far as they're alike
    // together, then each on its own.
    for (let k = 0; k < 400; k++) {
      const alphabet = alphabets[k % alphabets.length];
      const start = str(alphabet, 1 + Math.floor(rnd() * 12));
      const needles = Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => `${start}${str(alphabet, Math.floor(rnd() * 6))}`);
      const s = Array.from({ length: 1 + Math.floor(rnd() * 60) }, () => (rnd() < 0.5 ? needles[Math.floor(rnd() * needles.length)].slice(0, 1 + Math.floor(rnd() * 20)) : str(alphabet, Math.floor(rnd() * 5)))).join("");
      const want = plain(s, needles);
      assert.equal(redacted(s, needles), want, JSON.stringify({ s, needles }));
      assert.equal(contains(s, needles), want !== s, JSON.stringify({ s, needles }));
      assert.equal(swept(s, needles).text, want, JSON.stringify({ s, needles }));
    }
    // The same, long enough to step many times, with the forms worked out again after each step.
    for (let k = 0; k < 60; k++) {
      const alphabet = alphabets[k % alphabets.length];
      const start = str(alphabet, 1 + Math.floor(rnd() * 12));
      const needles = Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => `${start}${str(alphabet, Math.floor(rnd() * 6))}`);
      const s = Array.from({ length: 2_000 + Math.floor(rnd() * 4_000) }, () => (rnd() < 0.5 ? needles[Math.floor(rnd() * needles.length)].slice(0, 1 + Math.floor(rnd() * 20)) : str(alphabet, Math.floor(rnd() * 5)))).join("");
      const want = plain(s, needles);
      assert.equal(redacted(s, needles, true), want, String(k));
      assert.equal(contains(s, needles, true), want !== s, String(k));
    }
  });

  test("checks give their turn back: one that throws, and one whose deadline passes while it waits, which searches nothing; one that has its turn at once past its deadline searches until it lets other work run", async () => {
    const until = (ms: number) => new Deadline(Date.now() + ms);
    // Steps enough each time to let other work run, so a check holds its turn across it.
    function* steps(n: number, fail = false): Generator<number, string, void> {
      for (let i = 0; i < n; i++) yield 1 << 20;
      if (fail) throw new Error("broke");
      return "done";
    }
    await assert.rejects(inTurns(steps(3, true), until(5000)), /broke/);
    assert.deepEqual(turnsNow(), { running: 0, waiting: 0 });
    // Two chains hold both turns; a third, its deadline passed, never starts.
    let started = false;
    const late = (function* (): Generator<number, string, void> {
      started = true;
      yield 1;
      return "late";
    })();
    const all = await Promise.all([inTurns(steps(20), until(5000)), inTurns(steps(20), until(5000)), inTurns(late, until(-1))]);
    assert.deepEqual(all, ["done", "done", undefined]);
    assert.equal(started, false);
    // Two chains hold both turns for 30 ms each without letting other work run; a third, whose deadline passes meanwhile,
    // gets one as the first ends, and searches nothing.
    function* busy(): Generator<number, string, void> {
      for (const end = Date.now() + 30; Date.now() < end; );
      return "busy";
    }
    const waited = (function* (): Generator<number, string, void> {
      started = true;
      yield 1;
      return "waited";
    })();
    assert.deepEqual(await Promise.all([inTurns(busy(), until(5000)), inTurns(busy(), until(5000)), inTurns(waited, until(10))]), ["busy", "busy", undefined]);
    assert.equal(started, false);
    // A turn free at once, its deadline passed (a timed-out call's lines): a short search runs to its end, a long one
    // stops where it lets other work run.
    assert.equal(await inTurns(steps(0), until(-1)), "done");
    let ran = 0;
    const long = (function* (): Generator<number, string, void> {
      for (; ran < 5; ran++) yield 1 << 20;
      return "long";
    })();
    assert.equal(await inTurns(long, until(-1)), undefined);
    assert.equal(ran, 0);
    assert.deepEqual(turnsNow(), { running: 0, waiting: 0 });
  });

  test("forms are kept for the calls that share them, the least recently used going first, within their bytes and sets; a set over half the bytes never is", () => {
    const got = (forms: Forms, id: string, v: string) => forms.sought(id, [v])[0].get();
    const built = checkStats.built;
    const two = new Forms(1024 * 1024, 2);
    const a = got(two, "a", "secret-value-aaaa");
    assert.equal(got(two, "a", "secret-value-aaaa"), a);
    got(two, "b", "secret-value-bbbb");
    got(two, "c", "secret-value-cccc");
    assert.notEqual(got(two, "a", "secret-value-aaaa"), a);
    assert.equal(checkStats.built - built, 4);
    // 10,000 characters take 40,000 bytes (the value and its one form): two fit in 100,000, a third pushes out the first.
    const small = new Forms(100_000, 64);
    const x = got(small, "x", "x".repeat(10_000));
    const y = got(small, "y", "y".repeat(10_000));
    got(small, "z", "z".repeat(10_000));
    assert.notEqual(got(small, "x", "x".repeat(10_000)), x);
    assert.notEqual(got(small, "y", "y".repeat(10_000)), y);
    // 30,000 take 120,000, over half: worked out each time, and nothing else goes.
    const z = got(small, "z", "z".repeat(10_000));
    assert.notEqual(got(small, "big", "w".repeat(30_000)), got(small, "big", "w".repeat(30_000)));
    assert.equal(got(small, "z", "z".repeat(10_000)), z);
  });

  test("a check whose forms went while it waited gets them again, and finds what it would have", async () => {
    const secret = "QWERTY-0123456789-abcdef";
    // 20,000 places its first characters are: many steps, each a place a check could let them go.
    const text = `${"lorem ipsum QWERTY- ".repeat(20_000)}${secret} and ${JSON.stringify(secret)}`;
    const kept = await checkedNow([text, "nothing here"], [secret]);
    const fresh = await checkedNow([text, "nothing here"], [secret], { fresh: true });
    assert.ok(kept.kept[0].endsWith(`[secret] and "[secret]"`), kept.kept[0].slice(-40));
    assert.equal(kept.kept[1], "nothing here");
    assert.deepEqual(fresh.kept, kept.kept);
    assert.equal(kept.built, 1);
    assert.ok(fresh.built > 10, `worked out ${fresh.built} times`);
  });

  test("swept() takes the same steps whatever the text holds: found or not, and however far it goes alike with a form", () => {
    const token = "TOKEN-a8F3kQ9zR2xW";
    const forms = [token, `"${token}"`, "another-secret-0123"];
    const fill = (s: string) => s.repeat(Math.ceil(4000 / s.length)).slice(0, 4000);
    // Nothing alike; a known start and the right next character; the same, a wrong one; all but its last; the whole.
    const texts = [fill("lorem ipsum "), fill(`${token.slice(0, 8)}F~`), fill(`${token.slice(0, 8)}G~`), fill(`${token.slice(0, -1)}~`), fill(`${token}~`)];
    const runs = texts.map((s) => swept(s, forms));
    assert.deepEqual(
      runs.map((r) => r.found),
      [false, false, false, false, true],
    );
    assert.equal(new Set(runs.map((r) => r.steps)).size, 1, String(runs.map((r) => r.steps)));
    // Asked only whether one is there: as many steps, found as well, and no place marked.
    const asked = texts.map((s) => swept(s, forms, true));
    assert.deepEqual(
      asked.map((r) => [r.found, r.steps, r.marked]),
      runs.map((r) => [r.found, r.steps, false]),
    );
    assert.equal(runs[4].marked, true);
    // As many for each stretch of each length a form has, and each form of that length compared.
    assert.equal(runs[0].steps, 4000 * (1 + 1) + 4000 * (1 + 1) + 4000 * (1 + 1));
  });

  test("in a secret written as JSON, fields that hold public things aren't looked for when they look so: a token set's scopes, a Google key file's addresses", () => {
    const key = {
      type: "external_account",
      project_id: "my-project-123456",
      private_key_id: "0123456789abcdef0123",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n",
      client_email: "x@my-project-123456.iam.gserviceaccount.com",
      client_id: "123456789012345678901",
      auth_uri: "https://accounts.google.com/o/oauth2/auth",
      token_uri: "https://oauth2.googleapis.com/token",
      auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
      client_x509_cert_url: "https://www.googleapis.com/robot/v1/metadata/x509/x%40my-project-123456.iam.gserviceaccount.com",
      universe_domain: "googleapis.com",
    };
    // Its certificate's address ends in its email address, as long as a value looked for: looked for.
    assert.deepEqual(secretNeedles(JSON.stringify(key)), [key.project_id, key.private_key_id, key.private_key, key.client_id, key.client_x509_cert_url]);
    const tokens = { access_token: "ya29.a0AfH6SMBx-0123456789", refresh_token: "1//0gAbCdEf-0123456789", scope: "https://www.googleapis.com/auth/calendar.readonly", scopes: ["https://www.googleapis.com/auth/gmail.send"], token_type: "Bearer", nested: { scope: "https://www.googleapis.com/auth/drive", id_token: "eyJhbGciOiJSUzI1NiIs-0123" } };
    assert.deepEqual(secretNeedles(JSON.stringify(tokens)), [tokens.access_token, tokens.refresh_token, tokens.nested.id_token]);
    // Not JSON: the value itself, whatever it says.
    assert.deepEqual(secretNeedles(key.token_uri), [key.token_uri]);
    // Ones that hold more than public things don't look so, and are looked for: a key in an address's query or path, a
    // token for a type, a scope with digits.
    const more = [
      { token_uri: "https://fn-0123.azurewebsites.net/api/token?code=abcDEF0123456789xyz" },
      { token_uri: "https://hooks.slack.com/services/T0000/B0000/XXXXXXXXXXXXXXXXXXXXXXXX" },
      { type: "key-0123456789abcdefABCDEF" },
      { token_type: "Bearer abcdefghijklmnopqrstuvwxyz" },
      { scope: "ghp_0123456789abcdefABCDEF" },
    ];
    for (const m of more) assert.deepEqual(secretNeedles(JSON.stringify(m)), Object.values(m), JSON.stringify(m));
  });

  test("in a secret written as JSON, an email address alone isn't looked for; a connection string or an address with a password in it is", () => {
    for (const v of ["someone.name+tag@example.co.uk", "bench@bench-project-123456.iam.gserviceaccount.com"]) assert.deepEqual(secretNeedles(JSON.stringify({ client_email: v, login: [v] })), [], v);
    for (const v of ["postgres://admin:s3cretPassw0rd@db.example.com:5432/app", "https://user:pass@host/x"]) {
      const needles = secretNeedles(JSON.stringify({ url: v }));
      assert.deepEqual(needles, [v], v);
      assert.equal(redacted(`connecting to ${v} now`, needles), "connecting to [secret] now");
    }
  });

  test("redacted(): ones that overlap go as one", () => {
    assert.equal(redacted("a ABCDEFGHIJ b", ["ABCDEFGH", "EFGHIJ"]), "a [secret] b");
    assert.equal(redacted("SECRET-1 SECRET-1", ["SECRET-1", "CRET"]), "[secret] [secret]");
    assert.equal(redacted("nothing here", ["SECRET-1"]), "nothing here");
  });

  test("validation uses test-case secrets, never the real one", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "real-token");
    t.platform.approveGrants(USER, "secret-echo");
    // The test case expects the prefix "fake".
    const r = await t.build(() => t.platform.modify(t.claude, { capabilityId: "secret-echo", request: "noop" }), () => {});
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });

  test("a new version requesting a new host is not usable until approved (the owner's own change: an agent's gets it with Allow)", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    await whoami();

    const b = await t.build(
      () => t.platform.modify(USER, { capabilityId: "secret-echo", request: "call an API" }),
      (ws) => editJson(join(ws, "capability.json"), (m) => (m.requires.hosts = ["api.example.com"])),
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));

    const { status } = t.platform.get(t.codex, "secret-echo");
    assert.deepEqual(status.pendingGrants, ["host:api.example.com"]);
    await assert.rejects(whoami(), code("not_ready"));
    t.platform.approveGrants(USER, "secret-echo");
    await whoami();
  });

  test("owner actions are refused for agents and UIs, whatever their scopes", async () => {
    const powerful = { ...t.claude, scopes: new Set(["discover", "invoke", "create", "modify"] as const) };
    const ui = { id: "ui:secret-echo", kind: "ui" as const, scopes: new Set(["discover", "invoke"] as const), capabilities: "*" as const };
    for (const p of [powerful, ui]) {
      assert.throws(() => t.platform.approveGrants(p, "secret-echo"), code("forbidden"));
      assert.throws(() => t.platform.setSecret(p, "secret-echo", "API_TOKEN", "x"), code("forbidden"));
      assert.throws(() => t.platform.revokeGrant(p, "secret-echo", "secret:API_TOKEN"), code("forbidden"));
      assert.throws(() => t.platform.agents(p), code("forbidden"));
      assert.throws(() => t.platform.updateAgent(p, "codex", { scopes: ["discover"] }), code("forbidden"));
    }
  });

  test("revoking a grant makes the capability not ready again", async () => {
    t.platform.setSecret(USER, "secret-echo", "API_TOKEN", "tok");
    t.platform.approveGrants(USER, "secret-echo");
    await whoami();
    t.platform.revokeGrant(USER, "secret-echo", "secret:API_TOKEN");
    await assert.rejects(whoami(), code("not_ready"));
    // The value stays: Undo (or Allow) gives the grant back, and nothing is pasted again (#827).
    const item = t.platform.authorization("secret-echo").items.find((i) => i.grant === "secret:API_TOKEN")!;
    assert.deepEqual([item.approved, item.set], [false, true]);
    t.platform.approveGrant(USER, "secret-echo", "secret:API_TOKEN");
    await whoami();
  });

  test("owner can edit and revoke delegated agents", () => {
    t.platform.updateAgent(USER, "codex", { scopes: ["discover"] });
    assert.deepEqual(t.platform.agents(USER).find((a) => a.id === "codex")!.scopes, ["discover"]);
    t.platform.updateAgent(USER, "codex", "revoke");
    assert.ok(!t.platform.agents(USER).some((a) => a.id === "codex"));
  });
});
