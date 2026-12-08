// SPDX-License-Identifier: AGPL-3.0-or-later
// Claude Code's keychain on this Hewn, against the real Keychain: only with HEWN_TEST_KEYCHAIN=1, from one session at a
// time (a test that went wrong here could put a password prompt on your screen). Everything in a throwaway Hewn home:
// its keychain, the link to it, and its password item, all removed after.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { builderSandboxAvailable, builderTools, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";
import { CLAUDE_KEYCHAIN_SERVICE, claudeKeychain, signInCommand, claudeKeychainDir, claudeKeychainFile, claudeUserHome, forgetKeychainPasswords, makeClaudeKeychain, realSecurity, removeClaudeKeychain } from "@hewntools/cli/builders/sign-in.ts";

const asked = process.env.HEWN_TEST_KEYCHAIN === "1" && process.platform === "darwin" && builderSandboxAvailable().ok;

describe("Claude Code's keychain on this Hewn, for real", { skip: !asked && "only with HEWN_TEST_KEYCHAIN=1, on macOS" }, () => {
  const root = mkdtempSync(join(tmpdir(), "cc-kc-real-"));
  const ws = join(root, "builds", "b-1");
  mkdirSync(ws, { recursive: true });
  // Your keychain search list, as it was: no test here adds to it.
  const searchList = () => spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
  const yourList = searchList();
  after(async () => {
    await removeClaudeKeychain(root);
    rmSync(root, { recursive: true, force: true });
    assert.equal(searchList(), yourList, "your keychain search list, unchanged");
  });
  /** `security` as a Claude Code run has it: its HOME on this Hewn, inside its sandbox, its own keychain folder open. */
  const inRun = (...args: string[]) => {
    const w = wrapBuilder("/usr/bin/security", args, { workspace: ws, platformRoot: root, ownState: [], denyKeychain: true, claudeKeychain: claudeKeychainDir(root), ...builderTools("claude") });
    const r = spawnSync(w.command, w.args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: claudeUserHome(root), USER: process.env.USER }, timeout: 20_000 });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  test("made, linked and open", async () => {
    assert.equal(await claudeKeychain(root), "missing");
    assert.equal(await makeClaudeKeychain(root), "open");
    assert.equal(readlinkSync(join(claudeKeychainDir(root), "login.keychain-db")), "claude.keychain-db");
    assert.ok(lstatSync(claudeKeychainFile(root)).isFile());
  });

  test("a save with no keychain named (Claude Code's first) lands in it, and a run finds it there", async () => {
    assert.equal(inRun("add-generic-password", "-U", "-a", "hewn-test", "-s", "hewn-test-claude-item", "-w", "v").status, 0);
    const found = inRun("find-generic-password", "-a", "hewn-test", "-s", "hewn-test-claude-item");
    assert.equal(found.status, 0);
    assert.match(found.out, /keychain: ".*\/claude\.keychain-db"/);
    // An update in place, as Claude Code renews its login: to the keychain it was found in.
    assert.equal(inRun("add-generic-password", "-U", "-a", "hewn-test", "-s", "hewn-test-claude-item", "-w", "v2", claudeKeychainFile(root)).status, 0);
  });

  test("nothing of yours from a run: your Claude Code's item, Hewn's secrets key, your login keychain by its path", async () => {
    for (const service of ["Claude Code-credentials", "hewn-master"]) assert.notEqual(inRun("find-generic-password", "-s", service).status, 0, service);
    assert.notEqual(inRun("find-generic-password", "-s", "Claude Code-credentials", join(homedir(), "Library", "Keychains", "login.keychain-db")).status, 0);
  });

  test("locked (a restart, say): opened again with its password before the next run, with no prompt", async () => {
    assert.equal((await realSecurity(["lock-keychain", claudeKeychainFile(root)], { keychainOf: root })).status, 0);
    forgetKeychainPasswords();
    assert.equal(await claudeKeychain(root), "open");
    assert.equal(inRun("find-generic-password", "-a", "hewn-test", "-s", "hewn-test-claude-item").status, 0);
  });

  test("locked, or set to lock by itself, from a run: open again, never locking, before the next run", async () => {
    // An hour, and on sleep: nothing locks while this runs (a locked keychain asked about could raise a prompt).
    assert.equal(inRun("set-keychain-settings", "-l", "-t", "3600", claudeKeychainFile(root)).status, 0);
    assert.equal(inRun("lock-keychain", claudeKeychainFile(root)).status, 0);
    assert.equal(await claudeKeychain(root), "open");
    const info = await realSecurity(["show-keychain-info", claudeKeychainFile(root)], { keychainOf: root });
    assert.match(info.stdout + info.stderr, /no-timeout/);
    assert.doesNotMatch(info.stdout + info.stderr, /lock-on-sleep/);
    assert.equal(inRun("find-generic-password", "-a", "hewn-test", "-s", "hewn-test-claude-item").status, 0);
  });

  test("Hewn's own calls on that keychain reach no other keychain of yours, even one it's handed the path of", async () => {
    // Another Hewn's keychain, made the way Hewn makes one (confined to its own folder), with a password Hewn knows:
    // a call confined to this one's folder can't open it.
    const otherRoot = mkdtempSync(join(tmpdir(), "cc-kc-other-"));
    const other = claudeKeychainFile(otherRoot);
    mkdirSync(claudeKeychainDir(otherRoot), { recursive: true });
    try {
      assert.equal((await realSecurity(["-i"], { input: `create-keychain -p "pw-other" "${other}"\n`, keychainOf: otherRoot })).stderr, "");
      assert.equal((await realSecurity(["-i"], { input: `unlock-keychain -p "pw-other" "${other}"\n`, keychainOf: otherRoot })).stderr, "", "its own folder's call opens it");
      const r = await realSecurity(["-i"], { input: `unlock-keychain -p "pw-other" "${other}"\n`, keychainOf: root });
      assert.match(r.stderr, /returned|could not|UNIX\[/i, "refused");
      // Never tried on your login keychain: a call that reached it while locked could raise a prompt.
    } finally {
      rmSync(otherRoot, { recursive: true, force: true });
    }
  });

  test("the sign-in in the terminal: its save lands in this keychain, and your Keychains folder is closed to it", async () => {
    // `security` as `claude auth login` has it: Hewn's sign-in sandbox, its HOME on this Hewn.
    const inSignIn = (...args: string[]) => {
      const c = signInCommand("/usr/bin/security", args);
      const r = spawnSync(c.command, c.args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: claudeUserHome(root), USER: process.env.USER }, timeout: 20_000 });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    assert.equal(await claudeKeychain(root), "open");
    assert.equal(inSignIn("add-generic-password", "-U", "-a", "hewn-test", "-s", "hewn-test-sign-in-item", "-w", "v").status, 0);
    assert.match(inSignIn("find-generic-password", "-a", "hewn-test", "-s", "hewn-test-sign-in-item").out, /keychain: ".*\/claude\.keychain-db"/);
    assert.notEqual(inSignIn("find-generic-password", "-s", "Claude Code-credentials", join(homedir(), "Library", "Keychains", "login.keychain-db")).status, 0, "your login keychain, closed");
  });

  test("removed: the keychain, its link and its password", async () => {
    await removeClaudeKeychain(root);
    assert.ok(!lstatSync(claudeKeychainFile(root), { throwIfNoEntry: false }));
    assert.ok(!lstatSync(join(claudeKeychainDir(root), "login.keychain-db"), { throwIfNoEntry: false }));
    assert.notEqual((await realSecurity(["find-generic-password", "-s", CLAUDE_KEYCHAIN_SERVICE, "-a", realpathSync(root)])).status, 0);
    assert.equal(await claudeKeychain(root), "missing");
  });
});
