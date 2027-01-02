// SPDX-License-Identifier: AGPL-3.0-or-later
// The usage counts' daily report (docs/what-hewn-sends.md): only after the owner's yes (Settings › General › Send usage
// counts), once a UTC day, to hewn.tools only. Numbers and fixed words, never a name or a text. A hosted Hewn and a copy
// started with HEWN_NETWORK never start it, nor read HEWN_CONTAINER (startSupervisor); the platform answers "don't send"
// without the yes.
import { existsSync, readFileSync } from "node:fs";
import type { UsageCounts } from "@hewntools/core/platform.ts";
import { writeFileAtomic } from "../home.ts";

/** Where the report goes (hewn.tools' receiving end: one row per ID per UTC day, a later report that day replaces it). */
export const REPORT_URL = "https://hewn.tools/api/report";

/** How a Hewn runs: one fixed word. */
export const RUNS = ["macos", "linux", "docker"] as const;
export type Runs = (typeof RUNS)[number];

/** Every field of the report, as docs/what-hewn-sends.md lists them; nothing else is sent. */
export const REPORT_FIELDS = ["id", "version", "runs", "ageWeeks", "apps", "builderBuilds", "agentBuilds", "installs", "quickChanges", "agents", "agentsActive7d", "personCalls24h", "personCalls7d", "agentCalls24h", "agentCalls7d"] as const;
export type Report = { id: string; version: string; runs: Runs } & Omit<UsageCounts, "id">;

/**
 * How this Hewn runs: `docker` when Hewn's Docker image says so (HEWN_CONTAINER=docker), else the machine's system.
 * Nothing is guessed from inside a container: any other HEWN_CONTAINER, or a system that isn't one of the three,
 * sends no report (`why` says so for the log) rather than a word that may be wrong.
 */
export function runsFromEnv(env: NodeJS.ProcessEnv = process.env, system: NodeJS.Platform = process.platform): { runs: Runs } | { why: string } {
  const c = env.HEWN_CONTAINER ?? "";
  if (c === "docker") return { runs: "docker" };
  if (c !== "") return { why: `HEWN_CONTAINER is ${JSON.stringify(c.slice(0, 40))}, and only docker is known` };
  return system === "darwin" ? { runs: "macos" } : system === "linux" ? { runs: "linux" } : { why: `this system (${system}) isn't macOS or Linux` };
}

const COUNTS = REPORT_FIELDS.filter((k) => k !== "id" && k !== "version" && k !== "runs") as Exclude<(typeof REPORT_FIELDS)[number], "id" | "version" | "runs">[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The report from the platform's counts: exactly REPORT_FIELDS, each count a whole number from 0. Throws on anything else. */
export function makeReport(counts: UsageCounts, version: string, runs: Runs): Report {
  if (typeof counts.id !== "string" || !UUID.test(counts.id)) throw new Error("the install ID isn't a UUID");
  if (!(RUNS as readonly string[]).includes(runs)) throw new Error(`runs must be one of ${RUNS.join(", ")}`);
  const out: Record<string, unknown> = { id: counts.id, version, runs };
  for (const k of COUNTS) {
    const n = counts[k];
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${k} isn't a whole number from 0`);
    out[k] = n;
  }
  return out as Report;
}

/** The UTC day of a time: the receiving end keeps one report per ID per UTC day. */
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type UsageTick = "off" | "sent today" | "sent" | "failed";

/**
 * Look every `everyMs` (an hour; the first look `firstAfterMs` after start) and send the report once each UTC day. The
 * day of the last report that was taken is kept in `file`, so a restart the same day doesn't send another. `counts`
 * asks the platform (its admin route): `send: false` without the owner's yes, which is the switch going off too.
 */
export function startUsageReport(o: {
  file: string;
  counts: () => Promise<{ send: false } | { send: true; counts: UsageCounts }>;
  version: string;
  runs: Runs;
  url: string;
  log: (m: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
  firstAfterMs?: number;
  everyMs?: number;
}) {
  const now = o.now ?? Date.now;
  const post = o.fetch ?? fetch;
  let failing = false;
  let running: Promise<UsageTick> | undefined;
  const sentDay = (): string | undefined => {
    try {
      const day = existsSync(o.file) ? (JSON.parse(readFileSync(o.file, "utf8")) as { sentDay?: unknown }).sentDay : undefined;
      return typeof day === "string" ? day : undefined;
    } catch {
      return undefined;
    }
  };
  const failed = (why: string): UsageTick => {
    // Said once while it keeps failing (a machine offline for hours would say it every hour).
    if (!failing) o.log(`usage counts: not sent (${why}); trying again in an hour`);
    failing = true;
    return "failed";
  };
  const once = async (): Promise<UsageTick> => {
    const today = utcDay(now());
    if (sentDay() === today) return "sent today";
    let answer: Awaited<ReturnType<typeof o.counts>>;
    try {
      answer = await o.counts();
    } catch (e) {
      return failed(`Hewn didn't answer: ${(e as Error).message}`);
    }
    // Off is no failure: a look that failed before the yes mustn't hush the first real one after it.
    if (!answer.send) return (failing = false), "off";
    let report: Report;
    try {
      report = makeReport(answer.counts, o.version, o.runs);
    } catch (e) {
      return failed((e as Error).message);
    }
    // The very text that is sent: the log line below shows the owner the same, to check it against docs/what-hewn-sends.md.
    const body = JSON.stringify(report);
    let res: Response;
    try {
      res = await post(o.url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      return failed((e as Error).message);
    }
    if (res.status !== 204) {
      const why = (await res.text().catch(() => "")).slice(0, 200);
      return failed(`HTTP ${res.status}${why ? `: ${why}` : ""}`);
    }
    o.log(`usage counts: sent ${body}`);
    try {
      writeFileAtomic(o.file, JSON.stringify({ sentDay: today }) + "\n");
    } catch (e) {
      // Sent, but not noted: the next look may send today's again, which hewn.tools takes in place of this one.
      o.log(`usage counts: sent, but couldn't note it (${(e as Error).message})`);
    }
    failing = false;
    return "sent";
  };
  /** One look now (a second one while the first is still out waits for it). */
  const tick = (): Promise<UsageTick> => (running ??= once().finally(() => (running = undefined)));
  // Nothing a look does may end Hewn: whatever it didn't catch is said, and the next look tries again.
  const look = () => void tick().catch((e) => o.log(`usage counts: ${(e as Error).message}`));
  const first = setTimeout(look, o.firstAfterMs ?? 60_000);
  const every = setInterval(look, o.everyMs ?? 3600_000);
  first.unref();
  every.unref();
  return {
    tick,
    stop() {
      clearTimeout(first);
      clearInterval(every);
    },
  };
}
