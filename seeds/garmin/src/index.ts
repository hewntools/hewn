// SPDX-License-Identifier: Apache-2.0
// A connection to Garmin's Personal API that only reads: sleep, activities, daily steps, HRV and Body Battery.
// The owner's Personal API key is traded for a short-lived token (the one POST it makes, which changes
// nothing on Garmin); every read is a GET to personal.connectapi.garmin.com. Nothing here writes to Garmin.

type Ctx = { secrets: Record<string, string | undefined> };

const API = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const NEW_KEY = "Make a new key in Garmin Connect on the web (connect.garmin.com/app/settings/personalApiToken) and paste it on this connection's page.";
const DAY = 86_400_000;

/** What went wrong with a request, with what to do about it. `keyRefused` is Garmin refusing the key itself. */
class GarminError extends Error {
  readonly keyRefused: boolean;
  constructor(message: string, keyRefused = false) {
    super(message);
    this.keyRefused = keyRefused;
  }
}

/** Garmin's message, or the start of what it said. */
async function said(r: Response): Promise<string> {
  const body = await r.text().catch(() => "");
  try {
    const j = JSON.parse(body) as { message?: unknown; error?: unknown };
    return String(j.message ?? j.error ?? "").slice(0, 200);
  } catch {
    return body.slice(0, 200);
  }
}

/** Hewn's own refusal (a host not approved, the network off) isn't Garmin's answer. */
async function hewnRefused(r: Response): Promise<void> {
  if (r.status !== 403) return;
  const body = await r.clone().text().catch(() => "");
  if (body.startsWith("egress denied")) throw new GarminError(`Hewn didn't send the request: ${body.slice("egress denied: ".length)}.`);
}

/** When a token expires (ms), from its JWT `exp`; an hour from now if it doesn't say. */
function expiresAt(token: string): number {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const exp = (JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4))) as { exp?: unknown }).exp;
    if (typeof exp === "number" && Number.isFinite(exp)) return exp * 1000;
  } catch {
    // Not a JWT we can read: fall through.
  }
  return Date.now() + 3_600_000;
}

// The token for the key it was made from, in memory only. A new key never uses an old key's token.
let cached: { key: string; token: string; expires: number } | null = null;

/** Trades the Personal API key for a token. A key Garmin refuses (wrong, expired, revoked) is keyRefused. */
async function exchange(key: string): Promise<string> {
  const r = await fetch(`${API}${TOKEN_PATH}`, { method: "POST", headers: { accept: "*/*", authorization: `ApiKey ${key}`, "user-agent": "hewn-garmin/1 (+https://github.com/hewntools/hewn)" } });
  await hewnRefused(r);
  if (r.status === 400 || r.status === 401 || r.status === 403) {
    cached = null; // A key Garmin refuses reads nothing more, not even with the token it gave before.
    throw new GarminError(`Garmin refused the Personal API key: it's wrong, expired or revoked (a key lasts a year at most). ${NEW_KEY}`, true);
  }
  if (!r.ok) {
    const m = await said(r);
    throw new GarminError(`Garmin answered ${r.status} when asked for a token${m ? `: ${m}` : ""}.`);
  }
  const token = (await r.text()).trim();
  if (!token) throw new GarminError("Garmin gave no token for the key.");
  cached = { key, token, expires: expiresAt(token) };
  return token;
}

/** A token for the key: the one in memory while it has more than five minutes left, else a new one. */
async function token(ctx: Ctx, fresh = false): Promise<string> {
  const key = ctx.secrets.GARMIN_API_KEY?.trim();
  if (!key) throw new GarminError(`No Personal API key yet. ${NEW_KEY}`, true);
  if (!fresh && cached && cached.key === key && cached.expires - Date.now() > 300_000) return cached.token;
  return exchange(key);
}

/** A GET to the Personal API; its JSON (null when empty). A refused token is renewed once. */
async function get(ctx: Ctx, path: string, query: Record<string, string | number | undefined>, what: string): Promise<unknown> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v));
  const qs = q.toString();
  const url = `${API}${path}${qs ? `?${qs}` : ""}`;
  for (let renewed = false; ; renewed = true) {
    const r = await fetch(url, { headers: { accept: "application/json", authorization: `Bearer ${await token(ctx, renewed)}`, "user-agent": "hewn-garmin/1 (+https://github.com/hewntools/hewn)" } });
    await hewnRefused(r);
    if (r.status === 401 && !renewed) continue;
    if (r.ok) {
      const body = await r.text();
      return body.trim() ? JSON.parse(body) : null;
    }
    if (r.status === 401) throw new GarminError(`Garmin refused the token it gave for the key. ${NEW_KEY}`, true);
    if (r.status === 429) throw new GarminError("Garmin's limit on requests is used up for now. Try again later.");
    const m = await said(r);
    throw new GarminError(`Garmin answered ${r.status} for ${what}${m ? `: ${m}` : ""}.`);
  }
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The days asked for: `end` and `start` (default six days before it, a week), at most `max` days. `end` defaults to
 * tomorrow in UTC: a night is filed under the day you woke up, and east of UTC that day is often UTC's tomorrow.
 */
function range(input: { start?: string; end?: string }, max: number): { start: string; end: string } {
  const end = input.end ?? iso(Date.now() + DAY);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(endMs) || iso(endMs) !== end) throw new Error(`${end} isn't a date.`);
  const start = input.start ?? iso(endMs - 6 * DAY);
  const startMs = Date.parse(`${start}T00:00:00Z`);
  if (!Number.isFinite(startMs) || iso(startMs) !== start) throw new Error(`${start} isn't a date.`);
  if (startMs > endMs) throw new Error(`start (${start}) is after end (${end}).`);
  if ((endMs - startMs) / DAY + 1 > max) throw new Error(`Garmin gives at most ${max} days at a time; ${start} to ${end} is ${(endMs - startMs) / DAY + 1}.`);
  return { start, end };
}

/**
 * A list from Garmin's answer: the array itself, or the array under `field`. Nothing at all (an empty answer) is no
 * days; any other shape is an error naming what Garmin sent, so a changed answer never reads as "no data".
 */
function list(body: unknown, what: string, field?: string): Record<string, unknown>[] {
  if (body === null) return [];
  const v = field && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[field] : body;
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  const sent = Array.isArray(body) ? "a list" : typeof body === "object" ? `an object with ${Object.keys(body).slice(0, 10).join(", ") || "no fields"}` : `a ${typeof body}`;
  throw new GarminError(`Garmin's answer for ${what} wasn't the list this connection reads${field ? ` (under ${field})` : ""}: it sent ${sent}.`);
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A time Garmin gives in epoch milliseconds, as ISO 8601 in UTC. */
const isoTime = (v: unknown) => (num(v) === null ? null : new Date(v as number).toISOString());
/** A wall-clock time Garmin encodes as epoch milliseconds in UTC, as "YYYY-MM-DD HH:MM:SS" (as list_activities' start_local). */
const localTime = (v: unknown) => (num(v) === null ? null : new Date(v as number).toISOString().slice(0, 19).replace("T", " "));

/**
 * A night from Garmin's daily sleep summary, by name. Garmin's own identifiers (the summary's id, the profile and
 * device numbers in its sleep need) are left out.
 */
function night(n: Record<string, unknown>) {
  const scores = obj(n.sleepScores);
  return {
    date: str(n.calendarDate),
    sleep_s: num(n.sleepTimeSeconds),
    nap_s: num(n.napTimeSeconds),
    deep_s: num(n.deepSleepSeconds),
    light_s: num(n.lightSleepSeconds),
    rem_s: num(n.remSleepSeconds),
    awake_s: num(n.awakeSleepSeconds),
    score: num(obj(scores.overall).value),
    start_gmt: isoTime(n.sleepStartTimestampGMT),
    end_gmt: isoTime(n.sleepEndTimestampGMT),
    start_local: localTime(n.sleepStartTimestampLocal),
    end_local: localTime(n.sleepEndTimestampLocal),
    avg_hr: num(n.avgHeartRate),
    avg_respiration: num(n.averageRespirationValue),
    avg_stress: num(n.avgSleepStress),
    awake_count: num(n.awakeCount),
  };
}

type Range = { start?: string; end?: string };

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    if (!ctx.secrets.GARMIN_API_KEY?.trim()) return { status: "broken", detail: `No Personal API key yet. ${NEW_KEY}` };
    try {
      const t = await token(ctx, true);
      return { status: "connected", detail: `Garmin takes the key; its token lasts until ${new Date(expiresAt(t)).toISOString().slice(0, 16).replace("T", " ")} UTC.` };
    } catch (e) {
      if (e instanceof GarminError && e.keyRefused) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  async "get_sleep@1"(input: Range, ctx: Ctx) {
    const r = range(input, 31);
    const what = `sleep from ${r.start} to ${r.end}`;
    const nights = list(await get(ctx, "/sleep-service/sleep/dailySleepSummariesByDate", { startDate: r.start, endDate: r.end }, what), what).map(night);
    return { ...r, nights };
  },

  async "list_activities@1"(input: Range & { offset?: number; limit?: number }, ctx: Ctx) {
    const r = range(input, 366);
    const limit = input.limit ?? 20;
    const offset = input.offset ?? 0;
    const what = `activities from ${r.start} to ${r.end}`;
    const found = list(await get(ctx, "/activitylist-service/activities/search/activities", { start: offset, limit, startDate: r.start, endDate: r.end }, what), what);
    const activities = found.map((a) => ({
      id: num(a.activityId),
      name: str(a.activityName),
      type: str((a.activityType as { typeKey?: unknown } | undefined)?.typeKey),
      start_local: str(a.startTimeLocal),
      duration_s: num(a.duration),
      distance_m: num(a.distance),
      calories: num(a.calories),
      average_hr: num(a.averageHR),
      max_hr: num(a.maxHR),
      steps: num(a.steps),
    }));
    return { ...r, activities, next_offset: found.length === limit ? offset + limit : null };
  },

  async "get_steps@1"(input: Range, ctx: Ctx) {
    const r = range(input, 28);
    const what = `steps from ${r.start} to ${r.end}`;
    const days = list(await get(ctx, `/usersummary-service/stats/steps/daily/${r.start}/${r.end}`, {}, what), what).map((d) => ({
      date: str(d.calendarDate),
      steps: num(d.totalSteps),
      goal: num(d.stepGoal),
      distance_m: num(d.totalDistance),
    }));
    return { ...r, days };
  },

  async "get_recovery@1"(input: Range, ctx: Ctx) {
    const r = range(input, 31);
    const what = `from ${r.start} to ${r.end}`;
    const hrv = list(await get(ctx, `/hrv-service/hrv/daily/${r.start}/${r.end}`, {}, `HRV ${what}`), `HRV ${what}`, "hrvSummaries").map((d) => ({
      date: str(d.calendarDate),
      last_night_avg_ms: num(d.lastNightAvg),
      weekly_avg_ms: num(d.weeklyAvg),
      last_night_5min_high_ms: num(d.lastNight5MinHigh),
      // A night with no reading comes as "NONE": no status, as null like any value Garmin didn't record.
      status: str(d.status) === "NONE" ? null : str(d.status),
    }));
    const body_battery = list(await get(ctx, "/wellness-service/wellness/bodyBattery/reports/daily", { startDate: r.start, endDate: r.end }, `Body Battery ${what}`), `Body Battery ${what}`).map((d) => ({
      date: str(d.date) ?? str(d.calendarDate),
      charged: num(d.charged),
      drained: num(d.drained),
    }));
    return { ...r, hrv, body_battery };
  },
};
