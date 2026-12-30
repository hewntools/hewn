// SPDX-License-Identifier: AGPL-3.0-or-later
// The names from before tools were called apps (hewn #996), kept beside the new ones through 0.5.x. Removed in 0.6.0:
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
 * - kept (`where` is KEPT: what Hewn stored, or platform.json): the old name's value. 0.5.0 deletes the old name
 *   whenever it writes the new one, so both are there only when a Hewn before 0.5.0 (a downgrade) wrote the old name
 *   after: the old one is the newer. Never refused: a read that throws would stop Hewn from starting;
 * - in a change, when one of the two is the setting as it is now (`now`: a script that read the settings, which answer
 *   both names, changed one and sent them all back): the other one, the one that changes it;
 * - otherwise refused, naming both; `where` says where they were (`platform.json`, `The change`).
 */
export function newSettingNames(s: Record<string, unknown>, where: string, now?: Record<string, unknown>): Record<string, unknown> {
  const out = { ...s };
  for (const [old, name] of Object.entries(OLD_SETTINGS)) {
    const value = out[old];
    delete out[old];
    if (value === undefined) continue;
    if (out[name] === undefined || same(out[name], value)) out[name] ??= value;
    else if (where === KEPT) out[name] = value;
    else if (now && same(out[name], now[name])) out[name] = value;
    else if (!(now && same(value, now[name]))) throw new PlatformError("invalid_request", `${where} has both ${name} and ${old}, its old name, with different values. Keep ${name}: ${old} is removed in 0.6.0.`);
  }
  return out;
}

/** `where` for what Hewn stored itself, and platform.json: a setting there under both names is read by its old one (above), never refused. */
export const KEPT = "kept";

/** Settings as Hewn answers them: each old name beside its new one, the same value. */
export function withOldSettingNames<T extends object>(s: T): T {
  const out = { ...s } as Record<string, unknown>;
  for (const [old, name] of Object.entries(OLD_SETTINGS)) if (out[name] !== undefined) out[old] = out[name];
  return out as T;
}

/** The settings given under both names with different values: `hewn doctor` names them, with the value Hewn uses (the old name's). */
export function settingsUnderBothNames(s: Record<string, unknown>): { name: string; old: string; value: unknown; used: unknown }[] {
  return Object.entries(OLD_SETTINGS).flatMap(([old, name]) => (s[old] !== undefined && s[name] !== undefined && !same(s[old], s[name]) ? [{ name, old, value: s[name], used: s[old] }] : []));
}

/** The old names of the settings among `keys`: a setting written under its new name leaves nothing under its old. */
export const oldNamesOf = (keys: string[]): string[] => Object.entries(OLD_SETTINGS).filter(([, name]) => keys.includes(name)).map(([old]) => old);
