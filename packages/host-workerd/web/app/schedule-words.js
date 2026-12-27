// SPDX-License-Identifier: AGPL-3.0-or-later
// Operations and schedules in words (no DOM here: the tests read it).
import { cadenceWords } from "./zones.js";

/** An operation in words, for the owner: "fetch_tonight@1" → "Fetch tonight". */
export const opWords = (op = "") => {
  const w = String(op).split("@")[0].replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/**
 * A schedule row in the Inbox, one sentence: "Codex wants to run Fetch tonight daily at 6:00 PM", and one that
 * stopped, "Fetch tonight stopped running daily at 6:00 PM after 3 failures in a row". The operation as its name reads,
 * the cadence as this browser writes a time (a cron one as written). Any other row as it came.
 */
export const scheduleDetail = (n, locale) => {
  if (n.kind !== "schedule" || !n.operation) return n.detail;
  const when = n.cadence === "hourly" ? "every hour" : /^(daily|weekly) /.test(n.cadence ?? "") ? cadenceWords(n.cadence, locale) : `on “${n.cadence}”`;
  if (n.stopped) return `${opWords(n.operation)} stopped running ${when}${n.failures > 1 ? ` after ${n.failures} failures in a row` : n.failures === 1 ? " after a failure" : ""}`;
  return `${n.by ?? "An agent"} wants to run ${opWords(n.operation)} ${when}`;
};
