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
 * (a later clean `init` doesn't undo it), and `stop(true)` is called once (`stopped`). At the end, `verdict` is the
 * refusal, also for a run that ended well without saying its tools; one that failed before saying them failed for its own
 * reason. So does one whose first event is its own error (`result`, `is_error`), which Claude Code says when it can't
 * start (its sign-in couldn't be renewed, say): it's stopped there (`stop(false)`), its failure goes on in its words
 * (`failed`), and anything it does after, an `init` included, is refused.
 *
 * The stop runs beside Claude Code, which doesn't wait for Hewn: that's enough because a tool call needs a round trip to
 * the model after `init`, and the stop lands long before it comes back.
 */
export function startGate(allowed: string[], stop: (refused: boolean) => void) {
  let started = false;
  // Failed before its start, in its own words (its result, or its errors when there's none): not a refusal.
  let failedFirst: string | undefined;
  let refused: string[] | undefined;
  const refuse = (why: string[]) => {
    refused = why;
    stop(true);
    return false;
  };
  return {
    event(j: any): boolean {
      if (refused) return false;
      // After its own error, its start-up lines only.
      if (failedFirst !== undefined) return j?.type === "system" && j.subtype !== "init" ? true : refuse([NO_LIST]);
      if (j?.type === "system" && j.subtype === "init") {
        started = true;
        const extra = unexpectedTools(j.tools, allowed);
        return extra.length ? refuse(extra) : true;
      }
      // Its own error before its start: passed on, and stopped there.
      if (!started && j?.type === "result" && j.is_error === true) {
        failedFirst = String(j.result ?? (Array.isArray(j.errors) ? j.errors.join(" ") : "")) || "it didn't say why";
        stop(false);
        return true;
      }
      // Anything it does before saying its tools: stopped (a changed start, an init that didn't parse).
      if (!started && j?.type !== "system") return refuse([NO_LIST]);
      return true;
    },
    /** Whether the check stopped the run (refused it). */
    stopped: () => refused !== undefined,
    /** Its own error, when that was its first event: it failed for its own reason, in these words. */
    failed: () => failedFirst,
    /** What was wrong (empty: nothing), counting a run that ended without saying its tools. */
    verdict: (): string[] => refused ?? (started || failedFirst !== undefined ? [] : [NO_LIST]),
  };
}
