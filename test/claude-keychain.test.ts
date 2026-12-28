// SPDX-License-Identifier: AGPL-3.0-or-later
// macOS: Claude Code's keychain on this Hewn, a keychain of its own under its HOME there, checked and unlocked before
// every run and the sign-in. Against a stand-in `security` (fake-keychain.ts): the real Keychain only in
// claude-keychain-real.test.ts, with HEWN_TEST_KEYCHAIN=1.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { CLAUDE_KEYCHAIN_SERVICE, claudeEnv, claudeKeychain, forgetKeychainPasswords, claudeKeychainDir, claudeKeychainFile, claudeRunIn, claudeSignInCommand, claudeSignInHome, claudeUserHome, keychainAccount, makeClaudeKeychain, realSecurity, removeClaudeKeychain, useSecurity } from "@hewntools/cli/builders/sign-in.ts";
import { uninstallPlan } from "@hewntools/cli/uninstall.ts";
import { fakeKeychain } from "./fake-keychain.ts";

const mac = process.platform === "darwin";

test("a test never reaches the real Keychain unless asked to (HEWN_TEST_KEYCHAIN=1)", { skip: process.env.HEWN_TEST_KEYCHAIN === "1" && "asked to" }, async () => {
  assert.throws(() => realSecurity(["list-keychains"]), /a test reached the real Keychain/);
});

test("Claude Code runs with a HOME of Hewn's own beside its home, and no login in its environment", async () => {
  const env = claudeEnv("/h/hewn", { PATH: "/bin", HOME: "/Users/you", ANTHROPIC_API_KEY: "k" });
  assert.equal(env.HOME, join(claudeSignInHome("/h/hewn"), "..", "claude-user"));
  assert.equal(env.HOME, claudeUserHome("/h/hewn"));
  assert.equal(env.CLAUDE_CONFIG_DIR, claudeSignInHome("/h/hewn"));
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
});

describe("its keychain, checked before every run and the sign-in", { skip: !mac && "macOS keeps the login in a keychain" }, () => {
  let fake: ReturnType<typeof fakeKeychain>;
  let was: ReturnType<typeof useSecurity>;
  let root: string;
  const roots: string[] = [];
  const fresh = () => {
    root = mkdtempSync(join(tmpdir(), "cc-kc-"));
    roots.push(root);
    mkdirSync(join(root, "builds", "b-1"), { recursive: true });
    mkdirSync(claudeSignInHome(root), { recursive: true });
    return root;
  };
  before(() => {
    fake = fakeKeychain();
    was = useSecurity(fake.run);
  });
  after(() => {
    useSecurity(was);
    for (const r of roots) rmSync(r, { recursive: true, force: true });
  });

  test("none yet: not signed in, and a run stops before Claude Code starts", async () => {
    fresh();
    assert.equal(await claudeKeychain(root), "missing");
    await assert.rejects(claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {}), (e: any) => e.notSignedIn === true && /^Claude Code is not signed in\.\nRun this once in a terminal on the machine that runs Hewn:\n/.test(e.message));
  });

  test("made: claude.keychain-db with a random password kept in your login keychain, never locking, and login.keychain-db a link to it", async () => {
    fresh();
    fake.calls.length = 0;
    assert.equal(await makeClaudeKeychain(root), "open");
    assert.ok(existsSync(claudeKeychainFile(root)));
    const link = join(claudeKeychainDir(root), "login.keychain-db");
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readlinkSync(link), "claude.keychain-db");
    const pw = [...fake.items.entries()].find(([k]) => k.startsWith(`${CLAUDE_KEYCHAIN_SERVICE}|`))?.[1];
    assert.ok(pw && pw.length >= 30);
    // The password goes on stdin, never in a program's arguments.
    assert.ok(fake.calls.every((c) => !c.args.join(" ").includes(pw!)));
    assert.ok(fake.calls.some((c) => c.args[0] === "set-keychain-settings" && c.args.length === 2), "no lock on sleep or timeout");
    // Every call on that keychain's file is confined to its folder; those on its password (your login keychain) name no file.
    for (const c of fake.calls) {
      const onFile = c.args.includes(claudeKeychainFile(root)) || !!c.input?.includes(claudeKeychainFile(root));
      assert.equal(c.keychainOf, onFile ? root : undefined, JSON.stringify(c.args) + (c.input ?? "").slice(0, 30));
    }
    // Its password: in your login keychain, named by its path in every call (the stand-in refuses any other).
    const yours = join(userInfo().homedir, "Library", "Keychains", "login.keychain-db");
    const onPassword = fake.calls.filter((c) => /-generic-password /.test(`${c.args.join(" ")} ${c.input ?? ""}`));
    assert.ok(onPassword.length > 0 && onPassword.every((c) => [yours, `"${yours}"`].some((y) => `${c.args.join(" ")} ${c.input ?? ""}`.trim().endsWith(y))), JSON.stringify(onPassword.map((c) => c.args)));
    // Open again: unlocked with its password, read once per Hewn process.
    fake.calls.length = 0;
    assert.equal(await claudeKeychain(root), "open");
    assert.ok(!fake.calls.some((c) => c.args[0] === "find-generic-password"));
    assert.ok(fake.calls.some((c) => c.input?.startsWith("unlock-keychain -p ")));
  });

  test("not intact: its link or its password gone, an unlock refused; a run says so in words, the sign-in makes it again", async () => {
    for (const harm of ["no link", "no password", "wrong password"]) {
      fresh();
      await makeClaudeKeychain(root);
      const link = join(claudeKeychainDir(root), "login.keychain-db");
      if (harm === "no link") rmSync(link);
      if (harm === "no password") for (const k of [...fake.items.keys()]) if (k.startsWith(`${CLAUDE_KEYCHAIN_SERVICE}|`)) fake.items.delete(k);
      if (harm === "wrong password") fake.keychains.set(claudeKeychainFile(root), "not it");
      // As a Hewn started after the harm: what this process kept of the password is gone.
      forgetKeychainPasswords();
      assert.equal(await claudeKeychain(root), "broken", harm);
      await assert.rejects(claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {}), (e: any) => e.notSignedIn === true && e.message === `The Claude Code keychain is damaged.\nRun this in a terminal on the machine that runs Hewn:\n${claudeSignInCommand(root)}`, harm);
      assert.equal(await makeClaudeKeychain(root), "open", `${harm}: made again`);
    }
  });

  test("the Keychain not answering (a timeout, an error): can't tell, nothing is made again, and the build tries again", async () => {
    fresh();
    await makeClaudeKeychain(root);
    forgetKeychainPasswords();
    const silent = useSecurity(async (args, o) => (args[0] === "find-generic-password" ? { status: null, stdout: "", stderr: "" } : fake.run(args, o)));
    try {
      assert.equal(await claudeKeychain(root), "unclear");
      await assert.rejects(claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {}), (e: any) => !e.notSignedIn && !e.unavailable && !e.signIn && /^The Keychain didn't answer when the Claude Code keychain was opened\.\nTry again in a moment\.$/.test(e.message));
    } finally {
      useSecurity(silent);
    }
    assert.equal(await claudeKeychain(root), "open", "the same keychain, never made again");
  });

  test("its password changed since this process read it (a sign-in in the terminal made it afresh): read again, and open", async () => {
    fresh();
    await makeClaudeKeychain(root);
    assert.equal(await claudeKeychain(root), "open");
    // Another process (the terminal's sign-in) makes it again, with another password.
    fake.items.set(`${CLAUDE_KEYCHAIN_SERVICE}|${keychainAccount(root)}`, "the new one");
    fake.keychains.set(claudeKeychainFile(root), "the new one");
    assert.equal(await claudeKeychain(root), "open");
  });

  test("its folder holding what Hewn didn't make: a link in its place or above it, a link pointing elsewhere, a keychain with another name; never touched, by a run, the sign-in or uninstall", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cc-kc-yours-"));
    const yours = join(outside, "Library", "Keychains");
    mkdirSync(yours, { recursive: true });
    writeFileSync(join(yours, "login.keychain-db"), "YOURS");
    writeFileSync(join(yours, "claude.keychain-db"), "YOURS TOO");
    const intact = (harm: string) => {
      assert.equal(readFileSync(join(yours, "login.keychain-db"), "utf8"), "YOURS", harm);
      assert.equal(readFileSync(join(yours, "claude.keychain-db"), "utf8"), "YOURS TOO", harm);
    };
    const user = () => claudeUserHome(root);
    const harms: Record<string, () => void> = {
      "Keychains a link": () => (rmSync(claudeKeychainDir(root), { recursive: true }), symlinkSync(yours, claudeKeychainDir(root))),
      "Library a link": () => (rmSync(join(user(), "Library"), { recursive: true }), symlinkSync(join(outside, "Library"), join(user(), "Library"))),
      "its HOME a link": () => (rmSync(user(), { recursive: true }), symlinkSync(outside, user())),
      "its link pointing elsewhere": () => (rmSync(join(claudeKeychainDir(root), "login.keychain-db")), symlinkSync(join(yours, "login.keychain-db"), join(claudeKeychainDir(root), "login.keychain-db"))),
      "its keychain a folder": () => (rmSync(claudeKeychainFile(root)), mkdirSync(claudeKeychainFile(root))),
    };
    for (const [harm, doIt] of Object.entries(harms)) {
      fresh();
      await makeClaudeKeychain(root);
      doIt();
      forgetKeychainPasswords();
      assert.equal(await claudeKeychain(root), "foreign", harm);
      await assert.rejects(claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {}), (e: any) => e.notSignedIn === true && /holds files from elsewhere/.test(e.message), harm);
      assert.equal(await makeClaudeKeychain(root), "foreign", harm);
      intact(harm);
      await assert.rejects(removeClaudeKeychain(root), /holds files from elsewhere\.\nRemove those files yourself\.$/, harm);
      intact(harm);
      assert.ok(!fake.items.has(`${CLAUDE_KEYCHAIN_SERVICE}|${keychainAccount(root)}`), `${harm}: its password, Hewn's own, removed`);
    }
    rmSync(outside, { recursive: true, force: true });
  });

  test("a second sign-in makes it again, open, with a new password: the login it held goes", async () => {
    fresh();
    assert.equal(await makeClaudeKeychain(root), "open");
    const first = fake.keychains.get(claudeKeychainFile(root));
    writeFileSync(claudeKeychainFile(root), "THE FIRST LOGIN");
    assert.equal(await makeClaudeKeychain(root), "open");
    assert.equal(readFileSync(claudeKeychainFile(root), "utf8"), "", "a keychain made afresh");
    assert.notEqual(fake.keychains.get(claudeKeychainFile(root)), first);
    assert.equal(fake.items.get(`${CLAUDE_KEYCHAIN_SERVICE}|${keychainAccount(root)}`), fake.keychains.get(claudeKeychainFile(root)), "the password kept is the new one");
    assert.equal(readlinkSync(join(claudeKeychainDir(root), "login.keychain-db")), "claude.keychain-db");
    assert.equal(await claudeKeychain(root), "open");
  });

  test("a renewal another run left held (it stopped partway): said in words, with when to try again, and tried again", async () => {
    fresh();
    await makeClaudeKeychain(root);
    const run = await claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {});
    const e = (await run.failed(new Error("exited 1"), "API Error: OAuth access token could not be refreshed: another Claude Code process is holding the refresh lock")) as Error;
    assert.match(e.message, /^A run that renewed the Claude Code sign-in stopped partway\.\nTry again in a minute or two\.$/);
    // A passing fault: the build tries again.
    assert.ok(!(e as any).unavailable && !(e as any).signIn && !(e as any).notSignedIn);
    run.done();
  });

  test("on your key: no keychain made, opened or asked for", async () => {
    fresh();
    fake.calls.length = 0;
    const run = await claudeRunIn(root, join(root, "builds", "b-1"), "b-1", {}, "sk-ant-x");
    assert.deepEqual(fake.calls, []);
    assert.equal(await claudeKeychain(root), "missing");
    run.done();
  });

  test("uninstall: the keychain, its link, its lock files and its password go", async () => {
    fresh();
    await makeClaudeKeychain(root);
    writeFileSync(join(claudeKeychainDir(root), ".fl5C8D755E"), "");
    await removeClaudeKeychain(root);
    assert.deepEqual(readdirSync(claudeKeychainDir(root)), [], "its folder emptied");
    assert.ok(!fake.items.has(`${CLAUDE_KEYCHAIN_SERVICE}|${keychainAccount(root)}`));
    // Its password not removed (the Keychain didn't answer): said, not passed over.
    await makeClaudeKeychain(root);
    const silent = useSecurity(async (args, o) => (args[0] === "delete-generic-password" ? { status: null, stdout: "", stderr: "" } : fake.run(args, o)));
    try {
      await assert.rejects(removeClaudeKeychain(root), /The Keychain didn't answer when the password of the Claude Code keychain was removed\.\nRemove "Hewn: Claude Code's keychain" in Keychain Access\.$/);
    } finally {
      useSecurity(silent);
    }
  });

  test("its password is kept by the builder home the keychain is in: a sign-in with HEWN_BUILDER_HOME set leaves another Hewn's alone", async () => {
    const live = fresh();
    assert.equal(await makeClaudeKeychain(live), "open");
    assert.equal(keychainAccount(live), realpathSync(join(live, "builder-home")));
    // The bench's way: a throwaway Hewn, its builder home elsewhere, signed in from the live Hewn's terminal.
    const bench = fresh();
    const shared = join(bench, "shared");
    mkdirSync(join(shared, "claude"), { recursive: true });
    process.env.HEWN_BUILDER_HOME = shared;
    try {
      assert.equal(keychainAccount(live), realpathSync(shared), "a Hewn run with it set keys the item by that builder home");
      assert.equal(await makeClaudeKeychain(live), "open");
      assert.ok(existsSync(join(shared, "claude-user", "Library", "Keychains", "claude.keychain-db")));
    } finally {
      delete process.env.HEWN_BUILDER_HOME;
    }
    forgetKeychainPasswords();
    // After a restart (nothing kept in memory), the live Hewn's keychain still opens with its own password.
    assert.equal(await claudeKeychain(live), "open");
    assert.equal(fake.items.get(`${CLAUDE_KEYCHAIN_SERVICE}|${realpathSync(join(live, "builder-home"))}`), fake.keychains.get(claudeKeychainFile(live)));
    process.env.HEWN_BUILDER_HOME = shared;
    try {
      assert.equal(await claudeKeychain(live), "open", "and the shared one with its own");
      await removeClaudeKeychain(live);
    } finally {
      delete process.env.HEWN_BUILDER_HOME;
    }
    assert.equal(await claudeKeychain(live), "open", "removing the shared one leaves the live Hewn's");
  });

  test("uninstall with the keychain folder already gone: its password in your login keychain still goes", async () => {
    fresh();
    await makeClaudeKeychain(root);
    rmSync(claudeUserHome(root), { recursive: true, force: true });
    const plan = (once: boolean) => uninstallPlan({ homeRoot: root, backupDir: join(root, "backups"), appDir: root, bundled: true, userHome: root, harnesses: [], exec: () => {}, service: { installed: false, uninstall: () => {} }, binDirs: [], keySource: "file", linux: false, claudeSignedInOnce: once });
    assert.ok(!plan(false).steps.some((s) => /the Claude Code keychain/.test(s.describe)), "never signed in, nothing there: no step");
    const step = plan(true).steps.find((s) => /the Claude Code keychain/.test(s.describe));
    assert.ok(step);
    await step.run();
    assert.ok(!fake.items.has(`${CLAUDE_KEYCHAIN_SERVICE}|${keychainAccount(root)}`));
  });
});
