// SPDX-License-Identifier: AGPL-3.0-or-later
// Claude Code's start, checked: it says which tools it has (its `init` event) before it does anything, and a run that
// has any tool beyond the ones Hewn names, or doesn't say, is stopped there.

/** Tools a CLI says it has at its start beyond `allowed`: none, or the run stops. One missing is fine. */
export const unexpectedTools = (reported: unknown, allowed: string[]): string[] =>
  Array.isArray(reported) ? reported.map(String).filter((t) => !allowed.includes(t)) : [NO_LIST];

const NO_LIST = "(no list of its tools)";

/** A run stopped at its start: what was wrong, and what the owner can do (the web's words). */
export const toolsRefused = (cli: string, extra: string[]) =>
  Object.assign(
    new Error(
      `${extra.includes(NO_LIST) ? `${cli} didn't say which tools it has` : `${cli} started with tools Hewn doesn't give it (${extra.join(", ")})`}, so Hewn stopped it before it did anything. Check for a Hewn update, or pick another builder under Settings › AI.`,
    ),
    { unavailable: true, toolsRefused: true },
  );

/**
 * The check on one run's events. `event` takes each one (parsed) and says whether the run may go on: the first event that
 * isn't a system one must come after `init`, and `init`'s tools must be among `allowed`. Once refused it stays refused
 * (a later clean `init` doesn't undo it), and `stop` is called once (`stopped`). At the end, `verdict` is the refusal, also
 * for a run that ended well without saying its tools; one that failed before saying them failed for its own reason.
 *
 * The stop runs beside Claude Code, which doesn't wait for Hewn: that's enough because a tool call needs a round trip to
 * the model after `init`, and the stop lands long before it comes back.
 */
export function startGate(allowed: string[], stop: () => void) {
  let started = false;
  let refused: string[] | undefined;
  const refuse = (why: string[]) => {
    refused = why;
    stop();
    return false;
  };
  return {
    event(j: any): boolean {
      if (refused) return false;
      if (j?.type === "system" && j.subtype === "init") {
        started = true;
        const extra = unexpectedTools(j.tools, allowed);
        return extra.length ? refuse(extra) : true;
      }
      // Anything it does before saying its tools: stopped (a changed start, an init that didn't parse).
      if (!started && j?.type !== "system") return refuse([NO_LIST]);
      return true;
    },
    /** Whether the check stopped the run. */
    stopped: () => refused !== undefined,
    /** What was wrong (empty: nothing), counting a run that ended without saying its tools. */
    verdict: (): string[] => refused ?? (started ? [] : [NO_LIST]),
  };
}
