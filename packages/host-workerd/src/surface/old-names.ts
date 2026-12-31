// SPDX-License-Identifier: AGPL-3.0-or-later
// The names from before tools were called apps (hewn #996), kept beside the new ones through 0.5.x. REMOVED IN 0.6.0:
// everything here exists only for an old name, so 0.6.0 deletes this file and follows what then fails to compile.
import { PlatformError } from "@hewntools/core/errors.ts";

/** The settings' old names, each with its new one. */
const OLD_SETTINGS = { toolDataLimitMB: "appDataLimitMB", toolDataLimitsMB: "appDataLimitsMB" } as const;

/** The settings' old names, for a call that picks the settings it takes. */
export const OLD_SETTING_NAMES: string[] = Object.keys(OLD_SETTINGS);

/** A value as JSON with an object's keys in order: `{ "a": 1, "b": 2 }` and `{ "b": 2, "a": 1 }` are the same limits. */
const canonical = (v: unknown): string =>
  v && typeof v === "object" && !Array.isArray(v)
    ? `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
        .join(",")}}`
    : JSON.stringify(v);
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/**
 * Settings as given (a change, or what's kept) with each old name read as its new one, and the old names gone. A setting
 * under both names with different values:
 * - kept (`where` is KEPT: the rows Hewn stored): the old name's value. 0.5.0 deletes the old row whenever it writes
 *   the new one, so both rows are there only when a Hewn before 0.5.0 (a downgrade) wrote the old one after: the old
 *   one is the newer. Never refused: a read that throws would stop Hewn from starting;
 * - in a change (`where` is "The change"): refused, naming the one to send. Both names with the same value are taken.
 */
export function newSettingNames(s: Record<string, unknown>, where: string): Record<string, unknown> {
  const out = { ...s };
  for (const [old, name] of Object.entries(OLD_SETTINGS)) {
    const value = out[old];
    delete out[old];
    if (value === undefined) continue;
    if (out[name] === undefined || same(out[name], value)) out[name] ??= value;
    else if (where === KEPT) out[name] = value;
    else throw new PlatformError("invalid_request", `${where} has both ${name} and ${old}, its old name, with different values: send ${name} alone.`);
  }
  return out;
}

/** `where` for the rows Hewn stored: a setting there under both names is read by its old one (above), never refused. */
export const KEPT = "kept";

/** Settings as Hewn answers them: each old name beside its new one, the same value. */
export function withOldSettingNames<T extends object>(s: T): T {
  const out = { ...s } as Record<string, unknown>;
  for (const [old, name] of Object.entries(OLD_SETTINGS)) if (out[name] !== undefined) out[old] = out[name];
  return out as T;
}

/** The old names of the settings among `keys`: a setting written under its new name leaves nothing under its old. */
export const oldNamesOf = (keys: string[]): string[] => Object.entries(OLD_SETTINGS).filter(([, name]) => keys.includes(name)).map(([old]) => old);
