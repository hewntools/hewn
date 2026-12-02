// SPDX-License-Identifier: AGPL-3.0-or-later
// Who had a hand in a build's work: the owner alone, or an agent too. What a build measures on the owner's data
// goes in its log only when the owner alone did (validation.ts, stalls.ts).
import { USER, WEB_USER } from "../auth.ts";
import type { BuildRow } from "../registry.ts";

/** The owner asked for it (on the web or the command line). */
export const byOwner = (build: Pick<BuildRow, "requestedBy">) => build.requestedBy === USER.id || build.requestedBy === WEB_USER.id;

/**
 * Whether an agent had a hand in a build's work, by the builds behind it (Builds.behind: its requester, every build it
 * retries or fixes, and the builds that made the versions it's built on; a walk cut short counts). What a build
 * measures on the owner's data stays out of its log then (validation.ts, stalls.ts). A version installed from a file
 * or a link (`foreign`) doesn't count here: whether it should is the owner's to say.
 */
export const agentHand = (behind: { agents: Set<string>; truncated: boolean }) => behind.agents.size > 0 || behind.truncated;
