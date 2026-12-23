// SPDX-License-Identifier: AGPL-3.0-or-later
// Who had a hand in a build's work: the owner alone, or an agent too. What a build measures on the owner's data
// goes in its log only when the owner alone did (validation.ts, stalls.ts).
import { USER, WEB_USER } from "../auth.ts";
import type { BuildRow } from "../registry.ts";

/** The owner asked for it (on the web or the command line). */
export const byOwner = (build: Pick<BuildRow, "requestedBy">) => build.requestedBy === USER.id || build.requestedBy === WEB_USER.id;

/**
 * Whether a build is the owner's own ask: it and every build it retries or fixes asked for by the owner. An owner's
 * retry or "Ask builder to fix" of an agent's build carries the agent's request, so it is the agent's. Who made the
 * version it's built on doesn't count here (Builds.behind does). Its request's words go to a build (THREAD.md) and the
 * chat only then.
 */
export function ownersAsk(build: BuildRow, getBuild: (id: string) => BuildRow | undefined): boolean {
  const seen = new Set<string>();
  for (const todo = [build]; todo.length; ) {
    const b = todo.shift()!;
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    if (!byOwner(b)) return false;
    const r = b.request as { retryOf?: string; fixOf?: string; autoRetryOf?: string };
    for (const from of [r.retryOf, r.fixOf, r.autoRetryOf]) {
      const x = from ? getBuild(from) : undefined;
      if (x) todo.push(x);
    }
  }
  return true;
}

/**
 * The agent whose request a build carries: its requester when that's an agent, else the first agent among the builds
 * it retries or fixes (an owner's retry or fix of an agent's build). Undefined when the owner alone asked (`ownersAsk`).
 */
export function agentBehind(build: BuildRow, getBuild: (id: string) => BuildRow | undefined): string | undefined {
  const seen = new Set<string>();
  for (const todo = [build]; todo.length; ) {
    const b = todo.shift()!;
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    if (!byOwner(b)) return b.requestedBy;
    const r = b.request as { retryOf?: string; fixOf?: string; autoRetryOf?: string };
    for (const from of [r.retryOf, r.fixOf, r.autoRetryOf]) {
      const x = from ? getBuild(from) : undefined;
      if (x) todo.push(x);
    }
  }
  return undefined;
}

/**
 * Whether an agent had a hand in a build's work, by the builds behind it (Builds.behind: its requester, every build it
 * retries or fixes, and the builds that made the versions it's built on; a walk cut short counts). What a build
 * measures on the owner's data stays out of its log then (validation.ts, stalls.ts). A version installed from a file
 * or a link (`foreign`) doesn't count here: whether it should is the owner's to say.
 */
export const agentHand = (behind: { agents: Set<string>; truncated: boolean }) => behind.agents.size > 0 || behind.truncated;
