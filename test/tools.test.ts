// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeSignInCommand } from "@hewntools/cli/builders/sign-in.ts";
import { signInsFor, toolStatus } from "@hewntools/cli/setup/tools.ts";

test("first run / doctor: a missing or signed-out builder CLI comes with its fix; Claude Code's says where to go, with the command for this Hewn", async () => {
  const s = await toolStatus("/nowhere", (bin) => bin !== "codex", (name) => (name === "claude" ? false : undefined));
  assert.deepEqual(s, [
    { name: "claude", label: "Claude Code", harnessId: "claude-code", found: true, loggedIn: false, fix: "Not signed in.", command: "HEWN_HOME=/nowhere hewn builder sign-in claude" },
    { name: "codex", label: "Codex", harnessId: "codex", found: false, fix: "Install it: npm install -g @openai/codex", command: "npm install -g @openai/codex" },
    // OpenCode runs on keys from the environment, local models and its free tier too: no login can't be told, so no fix.
    { name: "opencode", label: "OpenCode", harnessId: "opencode", found: true },
  ]);
  const ok = await toolStatus("/nowhere", () => true, () => true);
  assert.ok(ok.every((t) => t.found && t.loggedIn && !t.fix && !t.command));
  assert.equal(claudeSignInCommand("/nowhere"), "HEWN_HOME=/nowhere hewn builder sign-in claude");
});

test("in Hewn's Docker image: a builder that isn't there is downloaded when picked (no command), and its sign-in is the docker compose line", async () => {
  const states = { claude: { state: "failed", why: "the volume for builders is full" }, codex: { state: "fetching" }, opencode: undefined } as const;
  const fetcher = { status: (name: keyof typeof states) => states[name] };
  const s = await toolStatus("/nowhere", (bin) => bin === "codex", () => false, fetcher, true);
  assert.deepEqual(s, [
    { name: "claude", label: "Claude Code", harnessId: "claude-code", image: true, found: false, fetchable: true, fetchFailed: "the volume for builders is full", fix: "Couldn't download: the volume for builders is full" },
    // Downloading: not found yet, even where npm has already put a part of it.
    { name: "codex", label: "Codex", harnessId: "codex", image: true, found: false, fetchable: true, fetching: true, fix: "Downloading…" },
    { name: "opencode", label: "OpenCode", harnessId: "opencode", image: true, found: false, fetchable: true, fix: "Downloaded when you pick it" },
  ]);
  const there = await toolStatus("/nowhere", () => true, () => false, { status: () => ({ state: "done", version: "1.0.0" }) }, true);
  assert.deepEqual(
    there.map((t) => t.command),
    ["docker compose exec hewn hewn builder sign-in claude", "docker compose exec -u hewn hewn /hewn/builders/cli/bin/codex login --device-auth", "docker compose exec -u hewn hewn /hewn/builders/cli/bin/opencode auth login"],
  );
  // The web looks again while it waits for the sign-in in the terminal; only here, never outside the image.
  assert.ok(there.every((t) => t.fix === `${t.label} in Docker is not signed in.` && !t.fetchable && t.signInWaits));
  // Named "in Docker" once signed in too: one name in every state (#900).
  assert.ok((await toolStatus("/nowhere", () => true, () => true, { status: () => undefined }, true)).every((t) => t.image));
  assert.ok((await toolStatus("/nowhere", () => true, () => true)).every((t) => !t.image));
  // OpenCode never says "no", only that it holds a credential: without one it runs on its free models or a key from the
  // environment, so it isn't shown as signed out, in the image as outside.
  const open = await toolStatus("/nowhere", () => true, (name) => (name === "opencode" ? undefined : true), { status: () => undefined }, true);
  assert.deepEqual(
    open.map((t) => [t.name, t.loggedIn, !!t.signInWaits]),
    [["claude", true, false], ["codex", true, false], ["opencode", undefined, false]],
  );
  const outside = await toolStatus("/nowhere", () => true, () => false, undefined, false);
  assert.ok(outside.every((t) => !t.signInWaits));
});

test("a builder's sign-in that starts a process to tell is looked at once a minute at most; Claude Code's each time", () => {
  let t = 0;
  const asked: string[] = [];
  const signedIn = signInsFor("/nowhere", 60_000, () => t, (name) => (asked.push(name), name !== "opencode"));
  for (const name of ["claude", "codex", "opencode", "claude", "codex", "opencode"] as const) signedIn(name);
  assert.deepEqual(asked, ["claude", "codex", "opencode", "claude"]);
  t = 59_999;
  assert.equal(signedIn("codex"), true);
  assert.equal(signedIn("opencode"), false);
  assert.deepEqual(asked, ["claude", "codex", "opencode", "claude"]);
  t = 60_000;
  signedIn("codex");
  assert.deepEqual(asked.slice(4), ["codex"]);
});
