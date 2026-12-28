// SPDX-License-Identifier: Apache-2.0
import {
  CLOUD_SLOT_MS,
  KP_SLOT_MS,
  bestHour,
  darkWindow,
  fmtKp,
  geomagneticLatitude,
  isTimeZone,
  isoMinute,
  kpNeeded,
  localHHMM,
  nightMoon,
  overlaps,
  parseClouds,
  parseKp,
  rate,
  resolveNight,
  verdictFor,
  type BestHour,
  type CloudSlot,
  type DarkWindow,
  type KpSlot,
  type Place,
} from "./aurora.ts";
import { widgetData } from "./widget.ts";
import { countSample, forgetPlace, MADE_UP, placeIsSample, listNights, readNight, readPlace, READ_FOR_SAMPLE_PLACE, removeSample, writeNight, writePlace, type Db, type Forecast } from "./store.ts";

/** `sample` is true on a sample replay's calls (ABI 2.9): the place and nights they write are marked, for Remove sample data. */
type Ctx = { db: Db; sample?: boolean };

const NOAA_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";
// MET Norway asks for coordinates of at most four decimals; two (about a kilometre) is plenty here.
const metUrl = (p: Place) => `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${p.latitude.toFixed(2)}&lon=${p.longitude.toFixed(2)}`;
// MET Norway's terms ask every client to say who it is.
const USER_AGENT = "hewn-aurora-watch/1 (+https://github.com/hewntools/hewn)";
const MIN_FETCH_INTERVAL_MS = 30 * 60_000;
const NO_PLACE = "No place set yet: choose where you watch from with set_place";

// ---------- clock and place ----------

/** The instant to evaluate at: the optional `now` input (replays and tests), else the current time. */
function clock(input: { now?: string } | undefined): number {
  if (input?.now === undefined) return Date.now();
  const ms = Date.parse(input.now);
  if (!Number.isFinite(ms)) throw new Error(`now must be an ISO timestamp, got "${input.now}"`);
  return ms;
}

function placeOrThrow(db: Db): Place {
  const p = readPlace(db);
  if (!p) throw new Error(NO_PLACE);
  return p;
}

/** The place as the operations return it: with how strong an aurora has to be to be seen there. */
function placeView(p: Place) {
  const need = kpNeeded(p.latitude, p.longitude);
  return {
    ...p,
    geomagnetic_latitude: Math.round(geomagneticLatitude(p.latitude, p.longitude) * 10) / 10,
    kp_possible: Number(fmtKp(need.possible)),
    kp_good: Number(fmtKp(need.good)),
  };
}

/** The part of the dark window from `now` on, when `now` falls inside it; else the whole window. */
function remainingWindow(win: DarkWindow, now: number): DarkWindow {
  const s = Date.parse(win.start);
  const e = Date.parse(win.end);
  return now > s && now < e ? { start: isoMinute(now), end: win.end } : win;
}

// ---------- upstream fetching with a per-URL cache ----------

async function fetchJson(db: Db, url: string, label: string): Promise<unknown> {
  const row = db.prepare("SELECT * FROM http_cache WHERE url = ?").get(url);
  const now = Date.now();
  if (row) {
    const recent = now - Date.parse(row.fetched_at) < MIN_FETCH_INTERVAL_MS;
    const unexpired = row.expires && now < Date.parse(row.expires);
    if (recent || unexpired) return JSON.parse(row.body);
  }

  const headers: Record<string, string> = { "User-Agent": USER_AGENT, Accept: "application/json" };
  if (row?.last_modified) headers["If-Modified-Since"] = row.last_modified;
  let res: Response;
  try {
    res = await fetch(url, { headers });
  } catch (e) {
    throw new Error(`${label} is unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }

  const expiresHeader = res.headers.get("expires");
  const expiresMs = expiresHeader ? Date.parse(expiresHeader) : NaN;
  const expires = Number.isFinite(expiresMs) ? new Date(expiresMs).toISOString() : null;

  if (res.status === 304 && row) {
    db.prepare("UPDATE http_cache SET fetched_at = ?, expires = ? WHERE url = ?").run(new Date(now).toISOString(), expires, url);
    return JSON.parse(row.body);
  }
  if (!res.ok) {
    const hint = res.status === 403 ? " (is the host approved?)" : "";
    throw new Error(`${label} returned HTTP ${res.status}${hint}`);
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${label} returned something that isn't JSON`);
  }
  db.prepare(
    `INSERT INTO http_cache (url, fetched_at, expires, last_modified, body) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET fetched_at = excluded.fetched_at, expires = excluded.expires,
       last_modified = excluded.last_modified, body = excluded.body`,
  ).run(url, new Date(now).toISOString(), expires, res.headers.get("last-modified"), text);
  return json;
}

// ---------- operations ----------

type NightInput = { date?: string; now?: string };

/** Everything wrong with a place, each said plainly; empty when it's fine. */
export function placeProblems(input: { name?: unknown; latitude?: unknown; longitude?: unknown; timezone?: unknown }): string[] {
  const out: string[] = [];
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) out.push("Give the place a name, e.g. Tromsø");
  else if (name.length > 60) out.push(`The name is ${name.length} characters long: keep it to 60`);
  const lat = input.latitude;
  if (typeof lat !== "number" || !Number.isFinite(lat)) out.push("Latitude needs a number in decimal degrees, e.g. 69.65");
  else if (lat < -90 || lat > 90) out.push(`Latitude must be between -90 and 90 (north is positive), not ${lat}`);
  const lon = input.longitude;
  if (typeof lon !== "number" || !Number.isFinite(lon)) out.push("Longitude needs a number in decimal degrees, e.g. 18.96");
  else if (lon < -180 || lon > 180) out.push(`Longitude must be between -180 and 180 (east is positive), not ${lon}`);
  const tz = typeof input.timezone === "string" ? input.timezone.trim() : "";
  if (!tz) out.push("Choose the place's time zone, e.g. Europe/Oslo");
  else if (tz.length > 64 || !isTimeZone(tz)) out.push(`Unknown time zone "${tz}": use a name such as Europe/Oslo or America/Anchorage`);
  return out;
}

/** Open-Meteo's geocoding: a place name to coordinates and its time zone, free and without a key. */
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";

export type FoundPlace = { name: string; region: string | null; country_code: string | null; latitude: number; longitude: number; timezone: string };

/** Open-Meteo's answer, cut to places with coordinates and a time zone this runtime knows. */
export function foundPlaces(json: unknown): FoundPlace[] {
  const results = (json as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const out: FoundPlace[] = [];
  for (const r of results as Record<string, unknown>[]) {
    const name = typeof r?.name === "string" ? r.name.trim().slice(0, 60) : "";
    const { latitude, longitude, timezone } = r ?? {};
    if (!name || typeof latitude !== "number" || typeof longitude !== "number" || typeof timezone !== "string" || !isTimeZone(timezone)) continue;
    const region = [r.admin1, r.country].filter((x): x is string => typeof x === "string" && x.trim() !== "" && x !== name).join(", ");
    out.push({ name, region: region || null, country_code: typeof r.country_code === "string" ? r.country_code : null, latitude, longitude, timezone });
  }
  return out;
}

/** Open-Meteo's forecast, asked only for the time zone at a place (timezone=auto). */
const ZONE_URL = "https://api.open-meteo.com/v1/forecast";

export const operations = {
  "find_timezone@1": async (input: { latitude: number; longitude: number }) => {
    const { latitude, longitude } = input ?? ({} as { latitude: number; longitude: number });
    const problems = placeProblems({ name: "x", latitude, longitude, timezone: "UTC" });
    if (problems.length) throw new Error(problems.join(". "));
    const url = `${ZONE_URL}?latitude=${latitude.toFixed(2)}&longitude=${longitude.toFixed(2)}&timezone=auto&forecast_days=1`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    } catch (e) {
      throw new Error(`Couldn't find the time zone there, since Open-Meteo is unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`Couldn't find the time zone there, since Open-Meteo answered HTTP ${res.status}.`);
    const timezone = ((await res.json().catch(() => null)) as { timezone?: unknown } | null)?.timezone;
    if (typeof timezone !== "string" || !isTimeZone(timezone)) throw new Error("Couldn't find the time zone there, since Open-Meteo didn't name one this app knows.");
    return { timezone };
  },

  "search_places@1": async (input: { query: string; count?: number; language?: string }) => {
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    if (query.length < 2) throw new Error("Type at least two letters of the name.");
    if (query.length > 100) throw new Error("Keep a place name to 100 characters.");
    const count = Math.min(10, Math.max(1, Math.round(Number(input.count ?? 6)) || 6));
    const language = typeof input.language === "string" && /^[a-z]{2}$/.test(input.language) ? input.language : "en";
    const url = `${GEOCODE_URL}?name=${encodeURIComponent(query)}&count=${count}&language=${language}&format=json`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    } catch (e) {
      throw new Error(`Couldn't search for places, since Open-Meteo is unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`Couldn't search for places, since Open-Meteo answered HTTP ${res.status}.`);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Error("Couldn't search for places, since the answer from Open-Meteo wasn't JSON.");
    }
    return { places: foundPlaces(json) };
  },

  "set_place@1": (input: { name: string; latitude: number; longitude: number; timezone: string }, ctx: Ctx) => {
    const problems = placeProblems(input);
    if (problems.length) throw new Error(problems.join(". "));
    const name = String(input.name).trim();
    const { latitude, longitude } = input;
    const place: Place = { name, latitude, longitude, timezone: String(input.timezone).trim() };
    const before = readPlace(ctx.db);
    ctx.db.transaction(() => {
      // Nights rated for somewhere else, or dated in another time zone, say nothing about the new place;
      // the old place's coordinates go with them. A new name alone keeps them.
      if (before && (before.latitude !== latitude || before.longitude !== longitude || before.timezone !== place.timezone)) forgetPlace(ctx.db);
      writePlace(ctx.db, place, ctx.sample);
    });
    return placeView(place);
  },

  "get_place@1": (_input: unknown, ctx: Ctx) => {
    const p = readPlace(ctx.db);
    // `sample`: still the place the sample data chose: the page says what it shows is for the sample place.
    return p ? { ...placeView(p), ...(placeIsSample(ctx.db) ? { sample: true } : {}) } : null;
  },

  "fetch_tonight@1": async (input: NightInput & { noaa?: unknown; met?: unknown; quiet?: boolean }, ctx: Ctx) => {
    input = input ?? {};
    if (!input.quiet) return fetchTonight(input, ctx);
    // Quiet: a page opening offline (or before the hosts are approved) gets null, not an error.
    // The stored forecast stays as it was; the reason goes to the owner's logs.
    try {
      return await fetchTonight(input, ctx);
    } catch (e) {
      console.log(`fetch_tonight (quiet) fetched nothing: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  },

  "get_tonight@1": (input: NightInput, ctx: Ctx): Forecast | null => {
    input = input ?? {};
    const place = readPlace(ctx.db);
    if (!place) return null;
    return readNight(ctx.db, input.date ?? resolveNight(clock(input), place));
  },

  "list_nights@1": (input: { limit?: number }, ctx: Ctx) => {
    return { nights: listNights(ctx.db, input?.limit ?? 14) };
  },

  "dark_window@1": (input: NightInput, ctx: Ctx) => darkWindowOp(input, ctx),

  "sample_rows@1": (_input: unknown, ctx: Ctx) => ({ rows: countSample(ctx.db) }),

  "remove_sample_data@1": (_input: unknown, ctx: Ctx) => removeSample(ctx.db),

  "widget_aurora@1": (input: { date?: string }, ctx: Ctx) => {
    // Only the resolved night's record counts; an older night shows what's known offline.
    input = input ?? {};
    const place = readPlace(ctx.db);
    const now = Date.now();
    if (!place) return widgetData(null, null, now, input.date);
    return widgetData(place, readNight(ctx.db, input.date ?? resolveNight(now, place)), now, input.date, placeIsSample(ctx.db));
  },
};

async function fetchTonight(input: NightInput & { noaa?: unknown; met?: unknown }, ctx: Ctx): Promise<Forecast | null> {
  const place = readPlace(ctx.db);
  // A schedule may run before a place is chosen: nothing to fetch, and nothing wrong.
  if (!place) return null;
  const now = clock(input);
  const date = input.date ?? resolveNight(now, place);
  const win = darkWindow(date, place);
  const moon = nightMoon(date, place);

  // Light all night (no window): nothing upstream can change the answer, so nothing is fetched.
  let kpSlots: KpSlot[] = [];
  let cloudSlots: CloudSlot[] = [];
  let best: BestHour | null = null;
  if (win) {
    // Any failure here throws before the upsert, so a stored good record survives.
    const noaaJson = input.noaa ?? (await fetchJson(ctx.db, NOAA_URL, "NOAA SWPC"));
    const metJson = input.met ?? (await fetchJson(ctx.db, metUrl(place), "MET Norway"));
    // A night already in progress is rated on what's left of it: MET only forecasts from
    // now on, so the past part of the window can't (and needn't) be covered.
    const remaining = remainingWindow(win, now);
    const which = remaining === win ? "the night" : "the rest of the night";
    kpSlots = parseKp(noaaJson).filter((s) => overlaps(s.time, KP_SLOT_MS, remaining));
    cloudSlots = parseClouds(metJson).filter((s) => overlaps(s.time, CLOUD_SLOT_MS, remaining));
    if (!kpSlots.length) throw new Error(`NOAA's Kp forecast doesn't cover ${which} of ${date}`);
    if (!cloudSlots.length) throw new Error(`MET Norway's forecast doesn't cover ${which} of ${date}`);
    best = bestHour(remaining, kpSlots, cloudSlots, place.timezone);
  }
  const kpMax = kpSlots.length ? Math.max(...kpSlots.map((s) => s.kp)) : null;
  const cloudAvg = cloudSlots.length ? Math.round(cloudSlots.reduce((a, s) => a + s.pct, 0) / cloudSlots.length) : null;
  const rating = rate({ kp_max: kpMax, cloud_avg: cloudAvg, dark: win !== null, place });
  const forecast: Forecast = {
    night_date: date,
    fetched_at: isoMinute(now),
    dark_start: win?.start ?? null,
    dark_end: win?.end ?? null,
    kp_max: kpMax,
    kp_slots: kpSlots,
    cloud_avg_pct: cloudAvg,
    cloud_slots: cloudSlots,
    ...rating,
    best_hour: best,
    moon_brightness: moon.brightness,
    moon_label: moon.label,
    verdict: verdictFor(rating.rating, moon),
  };
  // A night for the place the sample data chose is sample data too, even fetched for real (the 18:00 schedule, the
  // fetch on open): it goes with the place. Only the owner's own set_place makes the place theirs.
  const forSample = !!ctx.sample || placeIsSample(ctx.db);
  writeNight(ctx.db, forecast, ctx.sample ? MADE_UP : forSample ? READ_FOR_SAMPLE_PLACE : 0);
  return forSample ? { ...forecast, sample_place: true } : forecast;
}

function darkWindowOp(input: NightInput, ctx: Ctx) {
  input = input ?? {};
  const place = placeOrThrow(ctx.db);
  const date = input.date ?? resolveNight(clock(input), place);
  const win = darkWindow(date, place);
  const moon = nightMoon(date, place);
  const moonFields = { moon_brightness: moon.brightness, moon_label: moon.label };
  if (!win) {
    return { date, dark: false, dark_start: null, dark_end: null, dark_start_local: null, dark_end_local: null, dark_hours: 0, ...moonFields };
  }
  const s = Date.parse(win.start);
  const e = Date.parse(win.end);
  return {
    date,
    dark: true,
    dark_start: win.start,
    dark_end: win.end,
    dark_start_local: localHHMM(s, place.timezone),
    dark_end_local: localHHMM(e, place.timezone),
    dark_hours: Math.round((e - s) / 3_600_000),
    ...moonFields,
  };
}

