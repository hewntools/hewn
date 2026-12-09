// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeSignInCommand } from "@hewntools/cli/builders/sign-in.ts";
import { toolStatus } from "@hewntools/cli/setup/tools.ts";

test("first run / doctor: a missing or signed-out builder CLI comes with its fix; Claude Code's says where to go, with the command for this Hewn", async () => {
  const s = await toolStatus("/nowhere", (bin) => bin !== "codex", (name) => (name === "claude" ? false : undefined));
  assert.deepEqual(s, [
    { name: "claude", label: "Claude Code", harnessId: "claude-code", found: true, loggedIn: false, fix: "Not signed in on this Hewn · sign it in from the terminal on the machine that runs Hewn", command: "HEWN_HOME=/nowhere hewn builder sign-in claude" },
    { name: "codex", label: "Codex", harnessId: "codex", found: false, fix: "Install it: npm install -g @openai/codex", command: "npm install -g @openai/codex" },
    // OpenCode runs on keys from the environment, local models and its free tier too: no login can't be told, so no fix.
    { name: "opencode", label: "OpenCode", harnessId: "opencode", found: true },
  ]);
  const ok = await toolStatus("/nowhere", () => true, () => true);
  assert.ok(ok.every((t) => t.found && t.loggedIn && !t.fix && !t.command));
  assert.equal(claudeSignInCommand("/nowhere"), "HEWN_HOME=/nowhere hewn builder sign-in claude");
});
