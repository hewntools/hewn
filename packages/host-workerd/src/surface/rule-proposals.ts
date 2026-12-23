// SPDX-License-Identifier: AGPL-3.0-or-later
// A rule the intake proposes (to remember or to drop) is recorded here, bound to the conversation and its turn, and
// saved only when the owner keeps it, once, from their own session in the web client. The intake's words come from a
// model, and what it read (a tool, a page, an agent's words) can lead it: nothing it says saves a rule by itself.
import { PlatformError } from "@hewntools/core/errors.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import type { Instruction } from "@hewntools/core/platform/instructions.ts";
import { randomToken, sha256 } from "@hewntools/core/sha256.ts";

export type RuleProposal = Instruction & { what: "remember" | "forget" };
type Recorded = RuleProposal & { capabilityId?: string; session?: string; turn: number; expires: number };

const PROPOSALS = "intake.rule-proposals";
/** How long a proposal waits for the owner's Keep: the conversation is still in front of them. */
export const PROPOSAL_MS = 24 * 60 * 60_000;
/** At most this many proposals wait at once (the oldest go first). */
const MAX_WAITING = 200;

const waiting = (platform: Platform): Record<string, Recorded> => {
  const all = platform.registry.getKv<Record<string, Recorded>>(PROPOSALS) ?? {};
  const now = Date.now();
  return Object.fromEntries(Object.entries(all).filter(([, p]) => p.expires > now));
};

/**
 * What the intake asked to remember or drop in one turn, as it would change the rules now, recorded: each gets an id
 * for the owner's Keep. Nothing is saved.
 */
export function recordProposals(
  platform: Platform,
  owner: Parameters<Platform["proposeIntakeMemory"]>[0],
  at: { capabilityId?: string; session?: string; turn: number },
  remember: unknown,
  forget: unknown,
): { remember: (Instruction & { id: string })[]; forget: (Instruction & { id: string })[] } {
  const would = platform.proposeIntakeMemory(owner, at.capabilityId, remember, forget);
  const out = { remember: [] as (Instruction & { id: string })[], forget: [] as (Instruction & { id: string })[] };
  if (!would.remember.length && !would.forget.length) return out;
  const all = waiting(platform);
  const expires = Date.now() + PROPOSAL_MS;
  for (const what of ["remember", "forget"] as const)
    for (const x of would[what]) {
      const id = randomToken();
      all[sha256(id)] = { what, scope: x.scope, text: x.text, ...(x.scope === "tool" ? { capabilityId: at.capabilityId } : {}), ...(at.session ? { session: at.session } : {}), turn: at.turn, expires };
      out[what].push({ ...x, id });
    }
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_WAITING))) delete all[k];
  platform.registry.setKv(PROPOSALS, all);
  return out;
}

/**
 * The owner's answer to one proposal, used up whatever it is: Keep saves exactly what was proposed; Not now drops it.
 * Not found when it's unknown, used, run out, or from another conversation (`session`).
 */
export function takeProposal(platform: Platform, id: string, session: unknown): Recorded {
  const all = waiting(platform);
  const key = sha256(id);
  const p = all[key];
  if (!p) throw new PlatformError("not_found", "no such proposal");
  delete all[key];
  platform.registry.setKv(PROPOSALS, all);
  if ((p.session ?? null) !== (typeof session === "string" ? session : null)) throw new PlatformError("not_found", "no such proposal");
  return p;
}
