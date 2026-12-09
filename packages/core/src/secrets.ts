// SPDX-License-Identifier: AGPL-3.0-or-later
// Stored secrets: what of one a call looks for in what a tool gives back, and the limits on a tool's (abi.ts), which
// bound that looking.
import { SECRET_NEEDLES, SECRETS_TOTAL } from "./abi.ts";

/**
 * What of a stored secret must never leave a capability: the value itself, or for a JSON object (a
 * token set) each long string in it, except email addresses (who is signed in isn't secret).
 * Short values would match by accident; real credentials aren't short.
 */
export function secretNeedles(value: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // not JSON
  }
  if (!parsed || typeof parsed !== "object") return value.length >= 8 ? [value] : [];
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (v.length >= 16 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out.push(v);
    } else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(parsed);
  return out;
}

/**
 * Why a tool's stored secrets can't go from `before` to `after` (its values, each within SECRET_CHARS): over
 * SECRETS_TOTAL together, or over SECRET_NEEDLES values to look for. Undefined if they can, and where they were over a
 * limit already and don't grow past where they were, so secrets stored before the limits keep working.
 */
export function secretsRefusal(before: string[], after: string[]): string | undefined {
  const size = (vs: string[]) => vs.reduce((n, v) => n + v.length, 0);
  const needles = (vs: string[]) => vs.reduce((n, v) => n + secretNeedles(v).length, 0);
  if (size(after) > SECRETS_TOTAL && size(after) > size(before)) return `more than ${SECRETS_TOTAL / 1024} KB in all, the most a tool's stored secrets can be`;
  if (needles(after) > SECRET_NEEDLES && needles(after) > needles(before)) return `more than ${SECRET_NEEDLES} values to hide, the most a tool's stored secrets can hold (each secret of 8 characters or more, or in one written as JSON, each string in it of 16 or more)`;
  return undefined;
}
