// SPDX-License-Identifier: AGPL-3.0-or-later
// The intake's CLI run: a hung one is stopped, and the owner is told so in words.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { INTAKE_TIMEOUT_MS, run } from "@hewntools/cli/intake.ts";

test("intake: a run past its time is stopped and says how long it had", async () => {
  assert.equal(INTAKE_TIMEOUT_MS, 15 * 60_000);
  const hang = ["-e", "console.log('{\"type\":\"stream_event\"}'); setTimeout(() => {}, 60_000)"];
  await assert.rejects(run(process.execPath, hang, tmpdir(), process.env, 300), /intake took longer than \d+ minutes, so Hewn stopped it$/);
  await assert.rejects(run(process.execPath, ["-e", "process.exit(3)"], tmpdir(), process.env, 60_000), /exited 3/);
});

test("intake: the prompt goes in on stdin, so a big one fits (one argument is capped at 128 KiB on Linux); a CLI that stops early is its exit", async () => {
  const prompt = "   1| x\n".repeat(40_000);
  const echo = ["-e", "let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write(String(s.length)))"];
  assert.equal(await run(process.execPath, echo, tmpdir(), process.env, 60_000, undefined, undefined, prompt), String(prompt.length));
  await assert.rejects(run(process.execPath, ["-e", "process.exit(2)"], tmpdir(), process.env, 60_000, undefined, undefined, prompt.repeat(10)), /exited 2/);
});

test("intake: your sign-in renewed while it answered (its copy stopped working) asks again with a fresh copy; not renewed, it says what to do", async () => {
  const { intakeOn } = await import("@hewntools/cli/intake.ts");
  const { signInStopped } = await import("@hewntools/cli/builders/cli.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "hewn-intake-renewed-"));
  try {
    const words = { what: "it answered you", again: "send your message again" };
    let calls = 0;
    const renewedOnce = intakeOn(root, {}, { web: false }, async () => {
      calls++;
      if (calls === 1) throw signInStopped("Claude Code", { signInRenewed: () => true }, words);
      return JSON.stringify({ kind: "questions", message: "", questions: ["Which feed?"] });
    });
    const reply = await renewedOnce({ mode: "create", messages: [{ role: "user", content: "a tool" }] });
    assert.equal(calls, 2);
    assert.equal(reply.kind, "questions");
    const unchanged = intakeOn(root, {}, { web: false }, async () => {
      throw signInStopped("Claude Code", { signInRenewed: () => false }, words);
    });
    await assert.rejects(unchanged({ mode: "create", messages: [{ role: "user", content: "a tool" }] }), /^Error: Claude Code's sign-in was renewed or ended while it answered you, and Hewn couldn't get a fresh copy: use Claude Code once to sign in, then send your message again$/);
    // Renewed again and again: three tries, then it says so (never "carrying on").
    let tries = 0;
    const always = intakeOn(root, {}, { web: false }, async () => {
      tries++;
      throw signInStopped("Claude Code", { signInRenewed: () => true }, words);
    });
    await assert.rejects(always({ mode: "create", messages: [{ role: "user", content: "a tool" }] }), (e: any) => e.signIn && /^Claude Code's sign-in kept being renewed while it answered you: send your message again$/.test(e.message));
    assert.equal(tries, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
