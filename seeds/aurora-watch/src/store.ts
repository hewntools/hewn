// SPDX-License-Identifier: Apache-2.0
// The one place that reads and writes stored nights and the owner's place. fetch_tonight
// writes through writeNight; get_tonight, list_nights and the widget read through
// readNight/listNights, so they always agree on the key (night_date, YYYY-MM-DD local),
// the columns and the JSON fields.

import type { BestHour, CloudSlot, KpSlot, Place, Rating } from "./aurora.ts";

export type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...p: unknown[]): { changes: number; lastInsertRowid: number }; all(...p: unknown[]): any[]; get(...p: unknown[]): any };
  transaction<T>(fn: () => T): T;
};

export type Forecast = {
  night_date: string;
  /** Made up by the sample data (nothing read): only then. */
  sample?: true;
  /** For the place the sample data chose (made up, or read for real there): not the owner's place. */
  sample_place?: true;
  fetched_at: string;
  dark_start: string | null;
  dark_end: string | null;
  kp_max: number | null;
  kp_slots: KpSlot[];
  cloud_avg_pct: number | null;
  cloud_slots: CloudSlot[];
  rating: Rating;
  reason: string;
  /** Best hour of the dark window, or null when there is none (too light). */
  best_hour: BestHour | null;
  /** How bright the moon is, 0 (dark) to 1 (full), or null when not known. */
  moon_brightness: number | null;
  /** Short label for the moon brightness, or null when not known. */
  moon_label: string | null;
  /** Short verdict derived from the rating and moon, or null when not known. */
  verdict: string | null;
};

/** A stored row as the operations return it (writeNight is the only writer). */
export function toForecast(row: any): Forecast {
  const { sample, ...rest } = row;
  return {
    ...rest,
    // Made up by the sample data, not read from NOAA and MET Norway: the page says so in place of when it was read.
    ...(sample === MADE_UP ? { sample: true } : {}),
    // Read for real, but for the place the sample data chose: an agent tells it apart from the owner's own forecast.
    ...(sample === MADE_UP || sample === READ_FOR_SAMPLE_PLACE ? { sample_place: true } : {}),
    kp_slots: JSON.parse(row.kp_slots),
    cloud_slots: JSON.parse(row.cloud_slots),
    best_hour: row.best_hour ? JSON.parse(row.best_hour) : null,
  };
}

export function readPlace(db: Db): Place | null {
  const row = db.prepare("SELECT name, latitude, longitude, timezone FROM place WHERE id = 1").get();
  return row ? { name: row.name, latitude: row.latitude, longitude: row.longitude, timezone: row.timezone } : null;
}

/** `sample`: written by a sample replay (ctx.sample). A place the owner sets, even the same one again, is theirs. */
/** Whether the place is still the one the sample data chose: a night fetched for it is sample data too. */
export function placeIsSample(db: Db): boolean {
  return !!db.prepare("SELECT 1 FROM place WHERE id = 1 AND sample = 1").get();
}

export function writePlace(db: Db, p: Place, sample = false): void {
  db.prepare(
    `INSERT INTO place (id, name, latitude, longitude, timezone, sample) VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, latitude = excluded.latitude,
       longitude = excluded.longitude, timezone = excluded.timezone, sample = excluded.sample`,
  ).run(p.name, p.latitude, p.longitude, p.timezone, sample ? 1 : 0);
}

/** Moving: the nights rated for the old place, and the cached answers that carry its coordinates (MET Norway's URLs). */
export function forgetPlace(db: Db): void {
  db.prepare("DELETE FROM forecasts").run();
  db.prepare("DELETE FROM http_cache WHERE url LIKE 'https://api.met.no/%'").run();
}

/** The latest nights first, at most `limit` (1–60). */
export function listNights(db: Db, limit: number): Forecast[] {
  const n = Math.max(1, Math.min(60, Math.floor(limit)));
  return db.prepare("SELECT * FROM forecasts ORDER BY night_date DESC LIMIT ?").all(n).map(toForecast);
}

export function readNight(db: Db, date: string): Forecast | null {
  const row = db.prepare("SELECT * FROM forecasts WHERE night_date = ?").get(date);
  return row ? toForecast(row) : null;
}

/** A night's `sample`: 0 the owner's, 1 made up by a sample replay (ctx.sample), 2 read for real for the sample place. */
export const MADE_UP = 1;
export const READ_FOR_SAMPLE_PLACE = 2;

/** `sample`: as above. Both kinds go with Remove sample data. */
export function writeNight(db: Db, f: Forecast, sample: 0 | 1 | 2 = 0): void {
  db.prepare(
    `INSERT INTO forecasts (night_date, fetched_at, dark_start, dark_end, kp_max, kp_slots, cloud_avg_pct, cloud_slots, rating, reason, best_hour, moon_brightness, moon_label, verdict, sample)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(night_date) DO UPDATE SET fetched_at = excluded.fetched_at, dark_start = excluded.dark_start,
       dark_end = excluded.dark_end, kp_max = excluded.kp_max, kp_slots = excluded.kp_slots,
       cloud_avg_pct = excluded.cloud_avg_pct, cloud_slots = excluded.cloud_slots,
       rating = excluded.rating, reason = excluded.reason, best_hour = excluded.best_hour,
       moon_brightness = excluded.moon_brightness, moon_label = excluded.moon_label, verdict = excluded.verdict,
       sample = excluded.sample`,
  ).run(
    f.night_date,
    f.fetched_at,
    f.dark_start,
    f.dark_end,
    f.kp_max,
    JSON.stringify(f.kp_slots),
    f.cloud_avg_pct,
    JSON.stringify(f.cloud_slots),
    f.rating,
    f.reason,
    f.best_hour ? JSON.stringify(f.best_hour) : null,
    f.moon_brightness,
    f.moon_label,
    f.verdict,
    sample,
  );
}

/**
 * What Remove sample data deletes: the nights the sample data rated or a fetch stored for the sample place, and that
 * place, unless a night of the owner's is stored.
 */
function sampleWhat(db: Db): { nights: number; place: number } {
  const nights = db.prepare("SELECT COUNT(*) AS n FROM forecasts WHERE sample > 0").get().n as number;
  const place = db.prepare("SELECT COUNT(*) AS n FROM place WHERE sample = 1 AND NOT EXISTS (SELECT 1 FROM forecasts WHERE sample = 0)").get().n as number;
  return { nights, place };
}

export function countSample(db: Db): number {
  const { nights, place } = sampleWhat(db);
  return nights + place;
}

/** Deletes what the sample data wrote, and only that. A sample place with a night of the owner's stays, unmarked. */
export function removeSample(db: Db): { removed: number; nights: number; places: number } {
  return db.transaction(() => {
    const nights = db.prepare("DELETE FROM forecasts WHERE sample > 0").run().changes;
    db.prepare("UPDATE place SET sample = 0 WHERE sample = 1 AND EXISTS (SELECT 1 FROM forecasts)").run();
    const places = db.prepare("DELETE FROM place WHERE sample = 1").run().changes;
    // The sample place's cached cloud forecasts go with it.
    if (places) db.prepare("DELETE FROM http_cache WHERE url LIKE 'https://api.met.no/%'").run();
    return { removed: nights + places, nights, places };
  });
}
