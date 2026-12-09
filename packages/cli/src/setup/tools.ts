// SPDX-License-Identifier: AGPL-3.0-or-later
// Is a builder / intake CLI installed and signed in? Claude Code: its own sign-in on this Hewn; Codex and OpenCode: your
// own login. Used by `hewn doctor`, the first run and Settings › AI.
import { spawnSync } from "node:child_process";
import { CLI_AGENT_NAMES, CLI_AGENTS, type CliAgentName } from "../builders/cli-agents.ts";
import { claudeSignInCommand } from "../builders/sign-in.ts";

export interface ToolStatus {
  name: CliAgentName;
  label: string;
  /** Its id as an agent connected to Hewn (Claude Code's differs from its builder name); the web shows its tile by it. */
  harnessId?: string;
  found: boolean;
  /** undefined: can't tell. */
  loggedIn?: boolean;
  /** What to do when it isn't ready. */
  fix?: string;
  /** The command that does it, in a terminal on the machine that runs Hewn: the web shows it to copy. */
  command?: string;
}

export const onPath = (bin: string) => spawnSync("sh", ["-c", `command -v ${bin}`], { encoding: "utf8" }).status === 0;

/** What the web says when Claude Code isn't signed in on this Hewn: where to go; the command (`command`) shows beside it. */
export const SIGN_IN_FIX = "Not signed in on this Hewn · sign it in from the terminal on the machine that runs Hewn";

export async function toolStatus(platformHome: string, which = onPath, signedIn: (name: CliAgentName) => Promise<boolean | undefined> | boolean | undefined = (name) => CLI_AGENTS[name].loggedIn(platformHome)): Promise<ToolStatus[]> {
  return Promise.all(
    CLI_AGENT_NAMES.map(async (name) => {
      const a = CLI_AGENTS[name];
      const found = which(a.bin);
      const li = found ? await signedIn(name) : undefined;
      const fix = !found ? `Install it: ${a.install}` : li === false ? (name === "claude" ? SIGN_IN_FIX : `Sign in: ${a.login}`) : undefined;
      const command = !found ? a.install : li === false ? (name === "claude" ? claudeSignInCommand(platformHome) : a.login.replace(/^run /, "")) : undefined;
      return { name, label: a.label, harnessId: a.harnessId, found, ...(li === undefined ? {} : { loggedIn: li }), ...(fix ? { fix } : {}), ...(command ? { command } : {}) };
    }),
  );
}
