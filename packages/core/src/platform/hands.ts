// SPDX-License-Identifier: AGPL-3.0-or-later
// Who had a hand in a build's work: the owner alone, or an agent too. What a build measures on the owner's data
// goes in its log only when the owner alone did (validation.ts, stalls.ts).
import { USER, WEB_USER } from "../auth.ts";
import type { BuildRow } from "../registry.ts";

type Hands = Pick<BuildRow, "requestedBy" | "request">;

/** The owner asked for it (on the web or the command line). */
export const byOwner = (build: Pick<BuildRow, "requestedBy">) => build.requestedBy === USER.id || build.requestedBy === WEB_USER.id;

/**
 * Whether an agent had a hand in a build's work: it asked for it, or the build retries, carries on from or fixes one an
 * agent had a hand in (`retryOf`, `autoRetryOf`, `fixOf`: the owner's Retry of an agent's failed build, or Ask builder
 * to fix on an agent's held change, runs the agent's code as the owner's build). A build in the chain that's gone
 * counts as an agent's. Not followed yet: the version a build starts from. The owner's change of a version an agent
 * made, or the owner's install of a file an agent wrote, counts as the owner's own, though the old version's reads it
 * calls are the agent's; #152's behind() walks that chain too.
 */
export function agentHand(build: Hands, getBuild: (id: string) => Hands | undefined): boolean {
  const seen = new Set<string>();
  const walk = (b: Hands): boolean => {
    if (!byOwner(b)) return true;
    const marks = (b.request ?? {}) as { retryOf?: string; autoRetryOf?: string; fixOf?: string };
    return [marks.retryOf, marks.autoRetryOf, marks.fixOf].some((id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      const prior = getBuild(id);
      return !prior || walk(prior);
    });
  };
  return walk(build);
}
