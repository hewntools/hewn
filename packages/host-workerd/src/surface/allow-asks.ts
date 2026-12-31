// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Allow, kept by Hewn itself (#497): Get started's ask to change how agents work is recorded here, through
// the tool's own UI session, and only Get started as shipped with Hewn may record one. The web client's confirm
// reads the record and, on Allow, has Hewn set exactly what it says, once. Nothing a tool's screen sends to the web
// client, and nothing the web client is told by one, sets anything without a record here.
import { GET_STARTED } from "@hewntools/core/auth.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import { randomToken, sha256 } from "@hewntools/core/sha256.ts";

/** What may be set in each area, and the values each takes (the web client's allow.js names them in Hewn's words). */
const ASKABLE: Record<string, Record<string, readonly string[]>> = {
  agents: { approvalMode: ["wait", "live"], codeReading: ["always", "asked"], secondLook: ["both", "critique", "off"] },
};
export type AllowChange = { area: "agents"; set: { approvalMode?: "wait" | "live"; codeReading?: "always" | "asked"; secondLook?: "both" | "critique" | "off" } };
type Ask = { capabilityId: string; version: number; load: string; change: AllowChange; expires: number };

const ASKS = "allow.asks";
const LOADS = "allow.loads";
const RENEWALS = "allow.renewals";
/** How long an ask waits for the owner's Allow. */
export const ASK_MS = 5 * 60_000;
/** How long a UI session's load is remembered (a session lasts minutes; each renewal remembers the next one). */
const LOAD_MS = 15 * 60_000;

/** The change, if it's exactly something Hewn knows: `{ area, set }`, known keys and values, at least one. Else null. */
export function readChange(change: unknown): AllowChange | null {
  if (!change || typeof change !== "object" || Array.isArray(change)) return null;
  const c = change as Record<string, unknown>;
  if (Object.keys(c).some((k) => k !== "area" && k !== "set")) return null;
  const askable = typeof c.area === "string" && Object.hasOwn(ASKABLE, c.area) ? ASKABLE[c.area] : null;
  const set = c.set;
  if (!askable || !set || typeof set !== "object" || Array.isArray(set)) return null;
  const keys = Object.keys(set);
  if (!keys.length || keys.some((k) => !Object.hasOwn(askable, k) || !askable[k].includes((set as Record<string, string>)[k]))) return null;
  return { area: c.area as "agents", set: Object.fromEntries(keys.map((k) => [k, (set as Record<string, string>)[k]])) };
}

/** A map kept in Hewn's store, without what has run out. */
const kept = <T extends { expires: number }>(platform: Platform, key: string): Record<string, T> => {
  const now = Date.now();
  return Object.fromEntries(Object.entries(platform.registry.getKv<Record<string, T>>(key) ?? {}).filter(([, v]) => v.expires > now));
};

/**
 * The frame's load a UI session belongs to: the hash of the ticket it was opened with (the web client is told the same
 * when it opens the frame), carried from session to session by each renewal.
 */
export const loadOfTicket = (ticket: string) => sha256(`load:${ticket}`).slice(0, 32);

export function bindSession(platform: Platform, session: string, load: string): void {
  const loads = kept<{ load: string; expires: number }>(platform, LOADS);
  loads[sha256(session)] = { load, expires: Date.now() + LOAD_MS };
  platform.registry.setKv(LOADS, loads);
}

const loadOfSession = (platform: Platform, session: string) => kept<{ load: string; expires: number }>(platform, LOADS)[sha256(session)]?.load;

/** A renewal the web client asked for, for the frame's load it has open: the session it becomes keeps that load. */
export function rememberRenewal(platform: Platform, renewal: string, load: string): void {
  const renewals = kept<{ load: string; expires: number }>(platform, RENEWALS);
  renewals[sha256(renewal)] = { load, expires: Date.now() + 120_000 };
  platform.registry.setKv(RENEWALS, renewals);
}

export function takeRenewalLoad(platform: Platform, renewal: string): string | undefined {
  const renewals = kept<{ load: string; expires: number }>(platform, RENEWALS);
  const load = renewals[sha256(renewal)]?.load;
  delete renewals[sha256(renewal)];
  platform.registry.setKv(RENEWALS, renewals);
  return load;
}

/** Get started as shipped with Hewn, at the version it's on now; else null. */
function shipped(platform: Platform): number | null {
  if (platform.madeByOfficialTools(GET_STARTED) !== GET_STARTED) return null;
  return platform.registry.getCapability(GET_STARTED)?.activeVersion ?? null;
}

/**
 * Record an ask from a tool's UI session (`ui.ts`): only Get started as shipped with Hewn, only a change Hewn knows,
 * only from a session the web client opened (its load). Its id is what the screen hands the web client.
 */
export function recordAsk(platform: Platform, capabilityId: string, session: string, change: unknown): string {
  const version = capabilityId === GET_STARTED ? shipped(platform) : null;
  if (version === null) throw new PlatformError("forbidden", "only Get started as shipped with Hewn may ask for this");
  const c = readChange(change);
  if (!c) throw new PlatformError("invalid_request", "not something Hewn can be asked to change");
  const load = loadOfSession(platform, session);
  if (!load) throw new PlatformError("forbidden", "this screen wasn't opened by Hewn's web client; open it again from Hewn");
  const id = randomToken();
  const asks = kept<Ask>(platform, ASKS);
  asks[sha256(id)] = { capabilityId, version, load, change: c, expires: Date.now() + ASK_MS };
  platform.registry.setKv(ASKS, asks);
  return id;
}

/**
 * The ask behind `id`, for the web client's confirm (the owner's session only, `web.ts`): from the frame's load the
 * web client has open, unexpired, and Get started still as shipped at the version that asked. `take`: used up.
 */
export function readAsk(platform: Platform, id: string, load: string, { take = false } = {}): { capabilityId: string; change: AllowChange } {
  const asks = kept<Ask>(platform, ASKS);
  const key = sha256(String(id));
  const ask = asks[key];
  if (take && ask) {
    delete asks[key];
    platform.registry.setKv(ASKS, asks);
  }
  if (!ask || ask.load !== load || shipped(platform) !== ask.version) throw new PlatformError("not_found", "no such ask, or it has run out; ask again from Get started");
  return { capabilityId: ask.capabilityId, change: ask.change };
}

/** The buildPasses a second-look answer stands for. */
export const passesOf = (look: "both" | "critique" | "off") => ({ both: ["critique", "craft"], critique: ["critique"], off: [] })[look];
