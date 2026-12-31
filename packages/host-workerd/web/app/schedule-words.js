// SPDX-License-Identifier: AGPL-3.0-or-later
// Operations and schedules in words (no DOM here: the tests read it).
import { cadenceWords } from "./zones.js";

/** An operation in words, for the owner: "fetch_tonight@1" → "Fetch tonight". */
export const opWords = (op = "") => {
  const w = String(op).split("@")[0].replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** "every hour", "daily at 6:00 PM", "weekdays at 7:00 AM"; a cron one that reads as none of them, quoted. */
export const whenWords = (cadence, locale) => {
  const w = cadenceWords(cadence, locale);
  return w === "hourly" ? "every hour" : w === String(cadence ?? "").trim() ? `on “${w}”` : w;
};
/** A cadence after a verb: "on weekdays at 7:00 AM", "daily at 6:00 PM", "every hour". */
export const runsWhen = (cadence, locale) => whenWords(cadence, locale).replace(/^(weekdays|weekends) /, "on $1 ");
/**
 * A schedule row in the Inbox, one sentence: "Codex wants to run Fetch tonight daily at 6:00 PM", and one that
 * stopped, "Fetch tonight stopped running daily at 6:00 PM after 3 failures in a row". The operation as its name reads,
 * the cadence as this browser writes a time (a cron one as written). Any other row as it came.
 */
export const scheduleDetail = (n, locale) => {
  if (n.kind !== "schedule" || !n.operation) return n.detail;
  const when = whenWords(n.cadence, locale);
  if (n.stopped) return `${opWords(n.operation)} stopped running ${when}${n.failures > 1 ? ` after ${n.failures} failures in a row` : n.failures === 1 ? " after a failure" : ""}`;
  return `${n.by ?? "An agent"} wants to run ${opWords(n.operation)} ${runsWhen(n.cadence, locale)}`;
};
