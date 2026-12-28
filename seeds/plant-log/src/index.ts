// SPDX-License-Identifier: Apache-2.0
// Plant Log: houseplants per window, when each was last watered, fed and repotted,
// and which ones need water today.

type Db = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...p: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    all(...p: unknown[]): any[];
    get(...p: unknown[]): any;
  };
  transaction<T>(fn: () => T): T;
};
type Ctx = {
  db: Db;
  /** A call from a sample replay (ABI 2.9): its rows are marked, for Remove sample data. */
  sample?: boolean;
  /** The owner's time zone and language (ABI 2.9). */
  timeZone?: string;
  locale?: string;
  model?: { generate(req: object): Promise<{ text: string; json?: unknown }> };
};

type EventType = "watered" | "fed" | "repotted" | "note";
type Status = "overdue" | "today" | "ok";

type PlantRow = {
  id: number;
  name: string;
  species: string | null;
  location: string | null;
  water_every_days: number;
  feed_every_days: number | null;
  notes: string | null;
  created_at: string;
  has_photo?: number;
};

type EventRow = {
  id: number;
  plant_id: number;
  type: EventType;
  date: string;
  text: string | null;
  created_at: string;
};

type Lasts = { watered: string | null; fed: string | null; repotted: string | null };

// ---------- dates (owner's local calendar days) ----------

/**
 * The owner's time zone (ctx.timeZone, ABI 2.9), set as each operation starts (`operations` below): every call's is the
 * owner's, so calls running at once agree on it. None (a bad one): the runtime's own. Every read of it comes before
 * an operation's first await (identify_plant's model call reads no date), so a call can't see another's.
 */
let TIME_ZONE: string | undefined;
const zoneOrNone = (zone: unknown): string | undefined => {
  if (typeof zone !== "string" || !zone) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};
const DAY_MS = 86400000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Days since 1970-01-01 for a YYYY-MM-DD date; throws on anything that isn't a real date. */
export function dayNumber(date: string): number {
  if (typeof date !== "string" || !DATE_RE.test(date)) {
    throw new Error(`"${date}" is not a date in the form YYYY-MM-DD.`);
  }
  const [y, m, d] = date.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    throw new Error(`"${date}" is not a real date.`);
  }
  return Math.round(t / DAY_MS);
}

export function fromDayNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return fromDayNumber(dayNumber(date) + n);
}

/** The calendar date of an instant in the owner's time zone. */
export function localDate(at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const s = `${get("year")}-${get("month")}-${get("day")}`;
    if (DATE_RE.test(s)) return s;
  } catch {
    // fall through to UTC
  }
  return at.toISOString().slice(0, 10);
}

function resolveToday(today?: string): string {
  if (today === undefined || today === null) return localDate();
  dayNumber(today);
  return today;
}

// ---------- due logic (pure) ----------

export type Schedule = { next: string; status: Status; days_overdue: number; days_until: number };

/**
 * When something is next due: the last time it was done plus the interval. Never done means
 * due from the day the plant was added (never later than today, so an injected past 'today'
 * still reads as due today).
 */
export function schedule(lastDone: string | null, everyDays: number, addedOn: string, today: string): Schedule {
  const t = dayNumber(today);
  const next = lastDone ? dayNumber(lastDone) + everyDays : Math.min(dayNumber(addedOn), t);
  const diff = next - t;
  return {
    next: fromDayNumber(next),
    status: diff < 0 ? "overdue" : diff === 0 ? "today" : "ok",
    days_overdue: Math.max(0, -diff),
    days_until: Math.max(0, diff),
  };
}

const STATUS_RANK: Record<Status, number> = { overdue: 0, today: 1, ok: 2 };

function compareText(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1; // no location sorts last
  if (b === null) return -1;
  return a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Due order: most overdue first, then due today, then soonest; ties by location, then name. */
export function compareDue(
  a: { status: Status; days_overdue: number; days_until: number; location: string | null; name: string; id: number },
  b: { status: Status; days_overdue: number; days_until: number; location: string | null; name: string; id: number },
): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    b.days_overdue - a.days_overdue ||
    a.days_until - b.days_until ||
    compareText(a.location, b.location) ||
    compareText(a.name, b.name) ||
    a.id - b.id
  );
}

export function computePlant(row: PlantRow, last: Lasts, today: string) {
  const added = localDate(new Date(row.created_at));
  const t = dayNumber(today);
  const water = schedule(last.watered, row.water_every_days, added, today);
  const feed = row.feed_every_days ? schedule(last.fed, row.feed_every_days, added, today) : null;
  return {
    id: row.id,
    name: row.name,
    species: row.species,
    location: row.location,
    water_every_days: row.water_every_days,
    feed_every_days: row.feed_every_days,
    notes: row.notes,
    created_at: row.created_at,
    added_on: added,
    last_watered: last.watered,
    watered_days_ago: last.watered ? t - dayNumber(last.watered) : null,
    next_water: water.next,
    status: water.status,
    days_overdue: water.days_overdue,
    days_until: water.days_until,
    last_fed: last.fed,
    fed_days_ago: last.fed ? t - dayNumber(last.fed) : null,
    next_feed: feed ? feed.next : null,
    feed_status: feed ? feed.status : null,
    feed_days_overdue: feed ? feed.days_overdue : null,
    feed_days_until: feed ? feed.days_until : null,
    last_repotted: last.repotted,
    repotted_days_ago: last.repotted ? t - dayNumber(last.repotted) : null,
    has_photo: !!row.has_photo,
  };
}

export type Plant = ReturnType<typeof computePlant>;

// ---------- storage helpers ----------

function cleanText(v: unknown, max: number, field: string): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if ([...s].length > max) throw new Error(`${field} is too long (at most ${max} characters).`);
  return s;
}

function cleanName(v: unknown): string {
  const s = cleanText(v, 80, "Name");
  if (!s) throw new Error("A plant needs a name.");
  return s;
}

function cleanInterval(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new Error(`${field} must be a whole number of days, at least 1.`);
  }
  return v;
}

function pastDate(date: string, field: string): string {
  const n = dayNumber(date);
  if (n > dayNumber(localDate())) throw new Error(`${field} can't be in the future.`);
  return date;
}

const HAS_PHOTO = "EXISTS (SELECT 1 FROM photos WHERE photos.plant_id = plants.id) AS has_photo";

function plantRow(db: Db, id: unknown): PlantRow {
  const row = db.prepare(`SELECT *, ${HAS_PHOTO} FROM plants WHERE id = ?`).get(id) as PlantRow | undefined;
  if (!row) throw new Error("That plant isn't there anymore.");
  return row;
}

function lastsFor(db: Db, plantId?: number): Map<number, Lasts> {
  const rows = (
    plantId === undefined
      ? db.prepare(
          "SELECT plant_id, type, MAX(date) AS last FROM events WHERE type IN ('watered','fed','repotted') GROUP BY plant_id, type",
        ).all()
      : db.prepare(
          "SELECT plant_id, type, MAX(date) AS last FROM events WHERE plant_id = ? AND type IN ('watered','fed','repotted') GROUP BY plant_id, type",
        ).all(plantId)
  ) as { plant_id: number; type: "watered" | "fed" | "repotted"; last: string }[];
  const map = new Map<number, Lasts>();
  for (const r of rows) {
    const l = map.get(r.plant_id) ?? { watered: null, fed: null, repotted: null };
    l[r.type] = r.last;
    map.set(r.plant_id, l);
  }
  return map;
}

const NO_LASTS: Lasts = { watered: null, fed: null, repotted: null };

function loadPlant(db: Db, id: number, today: string): Plant {
  const row = plantRow(db, id);
  return computePlant(row, lastsFor(db, id).get(id) ?? NO_LASTS, today);
}

function loadPlants(db: Db, today: string): Plant[] {
  const rows = db.prepare(`SELECT *, ${HAS_PHOTO} FROM plants`).all() as PlantRow[];
  const lasts = lastsFor(db);
  return rows.map((r) => computePlant(r, lasts.get(r.id) ?? NO_LASTS, today)).sort(compareDue);
}

function isDue(p: Plant): boolean {
  return p.status === "overdue" || p.status === "today";
}

/** Records an event. A repeat of the same watering/feeding/repotting on the same day is not stored twice. */
function recordEvent(db: Db, plantId: number, type: EventType, date: string, text: string | null, sample = false): EventRow {
  if (type !== "note" && !text) {
    const existing = db
      .prepare("SELECT * FROM events WHERE plant_id = ? AND type = ? AND date = ? ORDER BY id LIMIT 1")
      .get(plantId, type, date) as EventRow | undefined;
    // The same watering logged again by the owner: theirs from then on, even if the sample data logged it first.
    if (existing) return (sample || db.prepare("UPDATE events SET sample = 0 WHERE id = ? AND sample = 1").run(existing.id), existing);
  }
  const res = db
    .prepare("INSERT INTO events (plant_id, type, date, text, created_at, sample) VALUES (?, ?, ?, ?, ?, ?)")
    .run(plantId, type, date, text, new Date().toISOString(), sample ? 1 : 0);
  return db.prepare("SELECT * FROM events WHERE id = ?").get(Number(res.lastInsertRowid)) as EventRow;
}

function waterPlants(db: Db, ids: number[], date: string, today: string, sample = false) {
  return db.transaction(() => {
    const unique = [...new Set(ids)];
    const rows = unique.map((id) => plantRow(db, id));
    for (const r of rows) recordEvent(db, r.id, "watered", date, null, sample);
    return rows.map((r) => {
      const p = loadPlant(db, r.id, today);
      return { id: p.id, name: p.name, next_water: p.next_water };
    });
  });
}

// ---------- widget (pure) ----------

function lateLabel(p: Plant): string {
  if (p.status === "today") return "today";
  return `${p.days_overdue} day${p.days_overdue === 1 ? "" : "s"} late`;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeHead(data: string, maxBytes: number): Uint8Array {
  const out = new Uint8Array(maxBytes);
  let buffer = 0;
  let bits = 0;
  let n = 0;
  for (let i = 0; i < data.length && n < maxBytes; i++) {
    const ch = data.charAt(i);
    if (ch === "=") break;
    const value = B64_ALPHABET.indexOf(ch);
    if (value < 0) break;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

const IDENTIFY_SCHEMA = {
  type: "object",
  required: ["not_a_plant", "candidates"],
  properties: {
    not_a_plant: { type: "boolean", description: "True only when the photo shows no plant." },
    candidates: {
      type: "array",
      description: "Likely plants, best first.",
      items: {
        type: "object",
        required: ["common_name", "species", "confidence", "water_every_days", "feed_every_days", "care_note"],
        properties: {
          common_name: { type: "string" },
          species: { type: "string", description: "Botanical name." },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          water_every_days: { type: "integer", minimum: 1, maximum: 3650 },
          feed_every_days: { type: ["integer", "null"], minimum: 1, maximum: 3650 },
          care_note: { type: "string", description: "One or two short sentences on light and watering, with no semicolons." },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

function imageMime(bytes: Uint8Array): MediaType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function readImage(image: unknown, mediaType: MediaType, maxBytes = MAX_IMAGE_BYTES): string {
  if (typeof image !== "string" || !image.trim()) throw new Error("Choose a photo to identify.");
  let b64 = image.trim().replace(/\s+/g, "");
  if (b64.startsWith("data:")) {
    const comma = b64.indexOf(",");
    if (comma >= 0) b64 = b64.slice(comma + 1);
  }
  if (!b64) throw new Error("Choose a photo to identify.");
  if (b64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
    throw new Error("That image couldn't be read, so try a JPEG, PNG or WebP photo.");
  }
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const padding = padded.endsWith("==") ? 2 : padded.endsWith("=") ? 1 : 0;
  const size = (padded.length / 4) * 3 - padding;
  if (size > maxBytes) {
    throw new Error(`That photo is over ${maxBytes / (1024 * 1024)} MB, so try a smaller one.`);
  }
  const actual = imageMime(decodeHead(padded, 12));
  if (actual && actual !== mediaType) {
    const label = actual === "image/jpeg" ? "JPEG" : actual === "image/png" ? "PNG" : "WebP";
    throw new Error(`That photo is a ${label} file, not the format it was labelled with.`);
  }
  return padded;
}

/** A plant's own picture, the photo it was identified from: the page sends a small copy, kept under one row's limit. */
const MAX_PHOTO_BYTES = 1024 * 1024;
type PhotoInput = { image: string; media_type: MediaType };

function keepPhoto(db: Db, plantId: number, photo: PhotoInput) {
  const data = readImage(photo.image, photo.media_type, MAX_PHOTO_BYTES);
  if (!imageMime(decodeHead(data, 12))) throw new Error("That image couldn't be read, so try a JPEG, PNG or WebP photo.");
  db.prepare(
    "INSERT INTO photos (plant_id, media_type, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (plant_id) DO UPDATE SET media_type = excluded.media_type, data = excluded.data, created_at = excluded.created_at",
  ).run(plantId, photo.media_type, data, new Date().toISOString());
}

function modelText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const chars = [...value.trim().replace(/\s+/g, " ")];
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : chars.join("");
}

function modelConfidence(value: unknown): number {
  let n = typeof value === "number" ? value : Number.parseFloat(String(value ?? "").replace("%", "").trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) return 0;
  if (n > 1) n = n / 100;
  return n;
}

function modelDays(value: unknown, fallback: number | null): number | null {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  if (!Number.isFinite(n)) return fallback;
  const days = Math.round(n);
  if (days < 1) return fallback;
  return Math.min(3650, days);
}

type Candidate = {
  common_name: string;
  species: string;
  confidence: number;
  water_every_days: number;
  feed_every_days: number | null;
  care_note: string;
};

export function normalizeIdentification(raw: unknown): { not_a_plant: boolean; candidates: Candidate[] } {
  const data = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (data.not_a_plant === true) return { not_a_plant: true, candidates: [] };
  const list = Array.isArray(data.candidates) ? data.candidates : [];
  const candidates: Candidate[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const species = modelText(c.species, 120);
    const common = modelText(c.common_name, 80) || species;
    if (!common) continue;
    candidates.push({
      common_name: common,
      species,
      confidence: modelConfidence(c.confidence),
      water_every_days: modelDays(c.water_every_days, 7) ?? 7,
      feed_every_days: modelDays(c.feed_every_days, null),
      care_note: modelText(c.care_note, 240),
    });
    if (candidates.length === 3) break;
  }
  return { not_a_plant: false, candidates };
}

const IDENTIFY_SYSTEM = [
  "You identify houseplants from photos for a plant-care log.",
  "Only name what the photo supports. Never invent certainty: if the plant is unclear, small in the frame or hard to tell apart, give a low confidence (0 to 1).",
  "If there is no plant in the photo, set not_a_plant to true and return no candidates.",
  "Otherwise return at most three candidates, best first.",
  "For each candidate give the common name, botanical species, confidence, a typical indoor watering interval in days, a typical feeding interval in days (or null when feeding is not usually needed) and one short care line covering light and watering.",
].join(" ");

// ---------- operations ----------

type PlantFields = {
  name?: string;
  species?: string | null;
  location?: string | null;
  water_every_days?: number;
  feed_every_days?: number | null;
  notes?: string | null;
};

/** delete_plant@2: the same as @1, hitl (ABI 2.9), so it waits for the owner whenever they didn't start it. */
function deletePlantHitl(input: { id: number }, ctx: Ctx): unknown {
  return ops["delete_plant@1"](input, ctx);
}

const ops = {
  "add_plant@1": (input: PlantFields & { name: string; last_watered?: string; photo?: PhotoInput }, ctx: Ctx) => {
    const db = ctx.db;
    const name = cleanName(input.name);
    const species = cleanText(input.species, 120, "Species");
    const location = cleanText(input.location, 80, "Location");
    const notes = cleanText(input.notes, 500, "Notes");
    const water = input.water_every_days === undefined ? 7 : cleanInterval(input.water_every_days, "Water every");
    const feed =
      input.feed_every_days === undefined || input.feed_every_days === null
        ? null
        : cleanInterval(input.feed_every_days, "Feed every");
    const lastWatered = input.last_watered ? pastDate(input.last_watered, "Last watered") : null;
    const today = localDate();
    return db.transaction(() => {
      const res = db
        .prepare(
          "INSERT INTO plants (name, species, location, water_every_days, feed_every_days, notes, created_at, sample) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(name, species, location, water, feed, notes, new Date().toISOString(), ctx.sample ? 1 : 0);
      const id = Number(res.lastInsertRowid);
      if (lastWatered) recordEvent(db, id, "watered", lastWatered, null, ctx.sample);
      if (input.photo) keepPhoto(db, id, input.photo);
      return loadPlant(db, id, today);
    });
  },

  "update_plant@1": (input: PlantFields & { id: number; photo?: PhotoInput }, ctx: Ctx) => {
    const db = ctx.db;
    plantRow(db, input.id);
    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      params.push(v);
    };
    if (input.name !== undefined) set("name", cleanName(input.name));
    if (input.species !== undefined) set("species", cleanText(input.species, 120, "Species"));
    if (input.location !== undefined) set("location", cleanText(input.location, 80, "Location"));
    if (input.notes !== undefined) set("notes", cleanText(input.notes, 500, "Notes"));
    if (input.water_every_days !== undefined) set("water_every_days", cleanInterval(input.water_every_days, "Water every"));
    if (input.feed_every_days !== undefined) {
      set("feed_every_days", input.feed_every_days === null ? null : cleanInterval(input.feed_every_days, "Feed every"));
    }
    // A sample plant the owner edits is theirs from then on: Remove sample data leaves it.
    if (sets.length || input.photo) set("sample", 0);
    db.transaction(() => {
      if (sets.length) db.prepare(`UPDATE plants SET ${sets.join(", ")} WHERE id = ?`).run(...params, input.id);
      if (input.photo) keepPhoto(db, input.id, input.photo);
    });
    return loadPlant(db, input.id, localDate());
  },

  "delete_plant@2": deletePlantHitl,
  "delete_plant@1": (input: { id: number }, ctx: Ctx) => {
    const db = ctx.db;
    plantRow(db, input.id);
    db.transaction(() => {
      db.prepare("DELETE FROM events WHERE plant_id = ?").run(input.id);
      db.prepare("DELETE FROM photos WHERE plant_id = ?").run(input.id);
      db.prepare("DELETE FROM plants WHERE id = ?").run(input.id);
    });
    return { deleted: true };
  },

  "sample_rows@1": (_input: {}, ctx: Ctx) => {
    // What remove_sample_data deletes, so the count the owner is asked about is the one that goes: not a sample plant
    // the owner logged something for (it stays).
    const n = (sql: string) => Number((ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get() as { n: number }).n);
    return { rows: n("events WHERE sample = 1") + n("plants WHERE sample = 1 AND id NOT IN (SELECT plant_id FROM events WHERE sample = 0)") };
  },

  "remove_sample_data@1": (_input: {}, ctx: Ctx) => {
    const db = ctx.db;
    return db.transaction(() => {
      const events = db.prepare("DELETE FROM events WHERE sample = 1").run().changes;
      // A sample plant with something the owner logged is theirs, and stays; the others go with their photo.
      db.prepare("UPDATE plants SET sample = 0 WHERE sample = 1 AND id IN (SELECT plant_id FROM events)").run();
      db.prepare("DELETE FROM photos WHERE plant_id IN (SELECT id FROM plants WHERE sample = 1)").run();
      const plants = db.prepare("DELETE FROM plants WHERE sample = 1").run().changes;
      return { removed: plants + events, plants, events };
    });
  },

  "log_event@1": (input: { plant_id: number; type: EventType; date?: string; text?: string }, ctx: Ctx) => {
    const db = ctx.db;
    plantRow(db, input.plant_id);
    const text = cleanText(input.text, 500, "Text");
    if (input.type === "note" && !text) throw new Error("A note needs some text.");
    const date = input.date ? pastDate(input.date, "Date") : localDate();
    return recordEvent(db, input.plant_id, input.type, date, text, ctx.sample);
  },

  "water@1": (input: { plant_ids: number[]; date?: string }, ctx: Ctx) => {
    if (!input.plant_ids.length) throw new Error("Pick at least one plant to water.");
    const today = localDate();
    const date = input.date ? pastDate(input.date, "Date") : today;
    return { watered: waterPlants(ctx.db, input.plant_ids, date, today, ctx.sample) };
  },

  "water_due@1": (input: { today?: string }, ctx: Ctx) => {
    const today = resolveToday(input?.today);
    const due = loadPlants(ctx.db, today).filter(isDue);
    waterPlants(
      ctx.db,
      due.map((p) => p.id),
      today,
      today,
      ctx.sample,
    );
    return { count: due.length, names: due.map((p) => p.name) };
  },

  "water_next@1": (input: { today?: string }, ctx: Ctx) => {
    const today = resolveToday(input?.today);
    const first = loadPlants(ctx.db, today).find(isDue);
    if (!first) return { plant: null };
    const [watered] = waterPlants(ctx.db, [first.id], today, today, ctx.sample);
    return { plant: watered };
  },

  "delete_event@1": (input: { id: number }, ctx: Ctx) => {
    const res = ctx.db.prepare("DELETE FROM events WHERE id = ?").run(input.id);
    if (res.changes === 0) throw new Error("That entry is already gone.");
    return { deleted: true };
  },

  "list_plants@1": (input: { location?: string; today?: string }, ctx: Ctx) => {
    const today = resolveToday(input?.today);
    const all = loadPlants(ctx.db, today);
    const locations = [...new Set(all.map((p) => p.location).filter((l): l is string => !!l))].sort((a, b) =>
      compareText(a, b),
    );
    const want = input?.location?.trim().toLowerCase();
    const plants = want ? all.filter((p) => (p.location ?? "").toLowerCase() === want) : all;
    return { today, plants, locations, due_count: plants.filter(isDue).length };
  },

  "get_plant@1": (input: { id: number; today?: string }, ctx: Ctx) => {
    const today = resolveToday(input.today);
    const plant = loadPlant(ctx.db, input.id, today);
    const events = ctx.db
      .prepare("SELECT * FROM events WHERE plant_id = ? ORDER BY date DESC, id DESC")
      .all(input.id) as EventRow[];
    return { ...plant, today, events };
  },

  "get_photo@1": (input: { id: number }, ctx: Ctx) => {
    plantRow(ctx.db, input.id);
    const row = ctx.db.prepare("SELECT media_type, data FROM photos WHERE plant_id = ?").get(input.id) as { media_type: MediaType; data: string } | undefined;
    return { photo: row ? { media_type: row.media_type, image: row.data } : null };
  },

  "identify_plant@1": async (input: { image: string; media_type: MediaType }, ctx: Ctx) => {
    const model = ctx.model;
    if (!model) throw new Error("The plant recognizer isn't available right now.");
    const image = readImage(input.image, input.media_type);
    let reply: { text: string; json?: unknown };
    try {
      reply = await model.generate({
        system: IDENTIFY_SYSTEM,
        prompt: [
          { type: "text", text: "Identify the houseplant in this photo and suggest care defaults." },
          { type: "image", data: image, mediaType: input.media_type },
        ],
        schema: IDENTIFY_SCHEMA,
        maxTokens: 1200,
      });
    } catch (e) {
      const message = String((e && (e as Error).message) || e || "").toLowerCase();
      if (/busy|overload|overloaded|heavy load|high load|capacity|throttl|rate.?limit|too many|timeout|timed out|unavailable/.test(message)) {
        throw new Error("The plant recognizer is busy right now.");
      }
      if (/budget|quota|credit|spend/.test(message)) {
        throw new Error("The plant recognizer isn't available while the model budget is used up.");
      }
      if (/cut off|too long/.test(message)) {
        throw new Error("The answer from the plant recognizer was cut off.");
      }
      if (/image|media|decode|encode|format|unsupported/.test(message)) {
        throw new Error("That image couldn't be read, so try a JPEG, PNG or WebP photo.");
      }
      throw new Error("Couldn't identify the plant right now.");
    }
    if (!reply || !reply.json || typeof reply.json !== "object") {
      throw new Error("The plant recognizer didn't return an answer.");
    }
    return normalizeIdentification(reply.json);
  },

  // The widget Plant Log draws itself (ui/widgets/due.html): this returns what fills it, and its plain words.
  "widget_due@1": (input: { today?: string }, ctx: Ctx) => {
    const today = resolveToday(input?.today);
    return widgetData(loadPlants(ctx.db, today), today);
  },
};

/** Which foliage a plant's pot gets, from its name or species, as on the windowsill. */
function foliage(p: Plant): "spiky" | "broad" | "trailing" | "bushy" {
  const s = `${p.name} ${p.species ?? ""}`.toLowerCase();
  if (/snake|sansevieria|dracaena|aloe|cact|succulent|yucca|zamioculcas|\bzz\b|spider|grass|agave|haworthia/.test(s)) return "spiky";
  if (/pothos|epipremnum|ivy|hedera|philodendron|string of|hoya|tradescantia|trailing|vine|scindapsus|ceropegia/.test(s)) return "trailing";
  if (/fern|basil|herb|mint|parsley|thyme|rosemary|oregano|coriander|cilantro|moss|asparagus|chive|lavender/.test(s)) return "bushy";
  if (/monstera|fig|ficus|calathea|alocasia|pilea|lily|spathiphyllum|rubber|banana|bird|anthurium|begonia|maranta/.test(s)) return "broad";
  let h = 0;
  for (const c of p.name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (["broad", "spiky", "trailing", "bushy"] as const)[h % 4];
}

/** A pot as the layout draws it: its foliage, its mood, and its water as a shape inside the pot's body. */
function potOf(p: Plant) {
  // How much of the watering interval is left: 1 just watered, 0 thirsty (as on the windowsill).
  const level = p.status !== "ok" ? 0 : Math.max(0.1, Math.min(1, p.days_until / Math.max(1, p.water_every_days)));
  const y = Math.round((98 - 28 * level) * 10) / 10;
  // The body's sides run from (19, 66) to (23.4, 94.2) and from (61, 66) to (56.6, 94.2).
  const side = Math.round(Math.min(4.4, ((y - 66) * 4.4) / 28.2) * 10) / 10;
  const l = Math.round((19 + side) * 10) / 10;
  const r = Math.round((61 - side) * 10) / 10;
  const kind = foliage(p);
  return {
    id: p.id,
    name: p.name,
    due: isDue(p),
    status: p.status,
    when: p.status === "today" ? "today" : p.status === "overdue" ? `${p.days_overdue} d late` : p.days_until === 1 ? "tomorrow" : `in ${p.days_until} d`,
    short: p.status === "today" ? "today" : p.status === "overdue" ? `${p.days_overdue} d late` : `in ${p.days_until} d`,
    mood: p.status === "overdue" ? "parched" : p.status === "today" ? "thirsty" : "fresh",
    wet: level > 0,
    wd: `M${l} ${y}H${r}L56.6 94.2Q56 98 52.2 98H27.8Q24 98 23.4 94.2Z`,
    wl: l,
    wr: r,
    wy: y,
    spiky: kind === "spiky",
    broad: kind === "broad",
    trailing: kind === "trailing",
    bushy: kind === "bushy",
  };
}

/** What the widget's layout is filled with: the pots (thirsty ones first), how many need water, the next two weeks. */
export function widgetData(plants: Plant[], today: string) {
  if (plants.length === 0) return { text: "No plants yet.", any: false };
  const due = plants.filter(isDue);
  const upcoming = plants.find((p) => p.status === "ok") ?? null;
  const pots = plants.map(potOf);
  // The next two weeks: a drop on each day a plant is due (today while it's late), red for the late one.
  const t = dayNumber(today);
  const weekday = (n: number) => new Date(Date.UTC(1970, 0, 1 + n)).getUTCDay();
  const axis = Array.from({ length: 14 }, (_, i) => ({ d: "SMTWTFS"[weekday(t + i)], today: i === 0 }));
  const weeks = plants.slice(0, 5).map((p) => {
    const first = p.status === "ok" ? p.days_until : 0;
    const days = new Set<number>();
    for (let d = first; d < 14; d += Math.max(1, p.water_every_days)) days.add(d);
    return {
      name: p.name,
      cells: axis.map((_, i) => ({ c: [days.has(i) ? "w" : "", days.has(i) && i === 0 && p.status === "overdue" ? "late" : "", [0, 6].includes(weekday(t + i)) ? "wkend" : ""].filter(Boolean).join(" ") })),
    };
  });
  const allgood = upcoming ? `Next: ${upcoming.name}, ${upcoming.days_until === 1 ? "tomorrow" : `in ${upcoming.days_until} days`}` : "All watered";
  const text = due.length
    ? `${due.length} ${due.length === 1 ? "plant needs" : "plants need"} water. ${due.map((p) => `${p.name}${p.location ? ` (${p.location})` : ""}, ${lateLabel(p)}`).join(". ")}.${upcoming ? ` ${allgood}.` : ""}`.slice(0, 2000)
    : `All watered. ${allgood}.`;
  return {
    text,
    any: true,
    count: due.length,
    needs: due.length === 1 ? "needs water" : "need water",
    allgood,
    one: pots.slice(0, 1),
    three: pots.slice(0, 3),
    five: pots.slice(0, 5),
    axis,
    weeks,
  };
}

/** Each operation, the owner's zone set first (TIME_ZONE): the call's ctx.timeZone. */
export const operations = Object.fromEntries(
  Object.entries(ops).map(([key, op]) => [key, (input: never, ctx: Ctx) => ((TIME_ZONE = zoneOrNone(ctx?.timeZone)), (op as (i: never, c: Ctx) => unknown)(input, ctx))]),
) as typeof ops;
