// SPDX-License-Identifier: AGPL-3.0-or-later
// The review card's line on why an agent's change waits because the app acts in the owner's name (#845), as words with
// no page, so a test can read every one. `{ app: "the" | "The" }` marks where the app goes, named as everywhere with its
// glyph: "◎ X", or a connection as "the ◎ GitHub connection" ("The" at the start).

/**
 * The line for a held build's review `r` of kind `kind` ("create" or a change), as parts (strings and the app's
 * place), or null when HITL holds nothing. A review of all of it (`whole`, the owner's pick B) says that alone.
 */
export function hitlReasonParts(r, kind) {
  if (r.whole) return ["All of ", { app: "the" }, ` waits for you because it ${r.whole === "has" ? "gets" : "can use"} HITL after an agent changed it without your review.`];
  if (!r.hitl) return null;
  const because = r.hitl === "has" ? "because it has HITL operations." : "because it can use HITL operations.";
  // A new app: the app itself waits, not changes to it.
  return kind === "create" ? [{ app: "The" }, ` waits for you ${because}`] : ["Changes to ", { app: "the" }, ` wait for you ${because}`];
}

/**
 * The line for a held build's review `r` of kind `kind` when it waits because the app is a connection (live or with this
 * change, `r.connectionHeld`): an agent's change to one always waits for the owner. Null otherwise.
 */
export const connectionReason = (r, kind) => (r.connectionHeld ? (kind === "create" ? "A new connection always waits for you." : "Changes to a connection always wait for you.") : null);

/**
 * What the card says of the operations the change takes HITL off (`r.hitlRemoved`, their names), in the danger colour:
 * `line`, parts with the operation's place (`{ op }`), for one; a lead line and `list`, the operations, for more (#1015).
 * Null for none. Approve works as on any review.
 */
export const hitlOffParts = (r) => {
  const ops = r?.hitlRemoved ?? [];
  if (!ops.length) return null;
  return ops.length === 1 ? { line: ["This change takes HITL off ", { op: ops[0] }, "."] } : { line: ["This change takes HITL off these operations:"], list: ops };
};
