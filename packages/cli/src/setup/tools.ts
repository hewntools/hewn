// SPDX-License-Identifier: AGPL-3.0-or-later
// Is a builder / intake CLI installed and signed in? Claude Code: its own sign-in on this Hewn; Codex and OpenCode: your
// own login. Used by `hewn doctor`, the first run and Settings › AI.
import { CLI_AGENT_NAMES, CLI_AGENTS, type CliAgentName } from "../builders/cli-agents.ts";
import { claudeSignInCommand } from "../builders/sign-in.ts";
import { type BuilderFetcher, DOCKER_SIGN_IN, inImage } from "../builders/fetch.ts";
import { onPath } from "../on-path.ts";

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
  /**
   * Hewn's Docker image: Hewn downloads it (`fetchable`, when it isn't there), is downloading it now (`fetching`), or
   * couldn't (`fetchFailed`: why).
   */
  fetchable?: true;
  fetching?: true;
  fetchFailed?: string;
  /** Hewn's Docker image: downloaded, and its sign-in waits for the owner's terminal (the web looks again for it). */
  signInWaits?: true;
  /** In Hewn's Docker image, in every state: the web names it "in Docker" (#900). */
  image?: true;
}

export { onPath };

/** What the web says when Claude Code isn't signed in: the fact alone, as the command (`command`) shows under it. */
export const SIGN_IN_FIX = "Not signed in.";

/**
 * Each builder's sign-in, as `CLI_AGENTS[name].loggedIn` tells it, looked at again only after `ttlMs`. Codex and
 * OpenCode tell it by starting a process, and Get started's last screen asks every 3 s while a terminal step shows.
 * Claude's comes from a file in its home here: read each time.
 */
export function signInsFor(
  platformHome: string,
  ttlMs = 60_000,
  now = Date.now,
  check: (name: CliAgentName) => Promise<boolean | undefined> | boolean | undefined = (name) => CLI_AGENTS[name].loggedIn(platformHome),
): (name: CliAgentName) => Promise<boolean | undefined> | boolean | undefined {
  const seen = new Map<CliAgentName, { at: number; li: Promise<boolean | undefined> | boolean | undefined }>();
  return (name) => {
    if (name === "claude") return check(name);
    const hit = seen.get(name);
    if (hit && now() - hit.at < ttlMs) return hit.li;
    const li = check(name);
    seen.set(name, { at: now(), li });
    return li;
  };
}

/**
 * `fetcher`: Hewn's Docker image, where a builder that isn't there is downloaded (no command to install it), and its
 * sign-in is the `docker compose exec` line, in full.
 */
export async function toolStatus(platformHome: string, which = onPath, signedIn: (name: CliAgentName) => Promise<boolean | undefined> | boolean | undefined = (name) => CLI_AGENTS[name].loggedIn(platformHome), fetcher?: Pick<BuilderFetcher, "status">, image = inImage()): Promise<ToolStatus[]> {
  return Promise.all(
    CLI_AGENT_NAMES.map(async (name) => {
      const a = CLI_AGENTS[name];
      const fetch = image ? fetcher?.status(name) : undefined;
      const found = fetch?.state !== "fetching" && which(a.bin);
      let li = found ? await signedIn(name) : undefined;
      if (image) {
        // OpenCode says only that it holds a credential, never that it doesn't: without one it still runs, on its free
        // models or a provider's key from the container's environment, so it isn't shown as signed out (as outside).
        const fix = !found ? (fetch?.state === "fetching" ? "Downloading…" : fetch?.state === "failed" ? `Couldn't download: ${fetch.why}` : "Downloaded when you pick it") : li === false ? `${a.label} in Docker is not signed in.` : undefined;
        const command = found && li === false ? DOCKER_SIGN_IN[name] : undefined;
        const state = found ? {} : fetch?.state === "fetching" ? { fetching: true as const } : fetch?.state === "failed" ? { fetchFailed: fetch.why } : {};
        return { name, label: a.label, harnessId: a.harnessId, image: true as const, found, ...(li === undefined ? {} : { loggedIn: li }), ...(found ? {} : { fetchable: true as const }), ...state, ...(fix ? { fix } : {}), ...(command ? { command, signInWaits: true as const } : {}) };
      }
      const fix = !found ? `Install it: ${a.install}` : li === false ? (name === "claude" ? SIGN_IN_FIX : `Sign in: ${a.login}`) : undefined;
      const command = !found ? a.install : li === false ? (name === "claude" ? claudeSignInCommand(platformHome) : a.login.replace(/^run /, "")) : undefined;
      return { name, label: a.label, harnessId: a.harnessId, found, ...(li === undefined ? {} : { loggedIn: li }), ...(fix ? { fix } : {}), ...(command ? { command } : {}) };
    }),
  );
}
