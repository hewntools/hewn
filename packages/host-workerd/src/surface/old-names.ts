// SPDX-License-Identifier: AGPL-3.0-or-later
// The names from before tools were called apps (hewn #996), kept beside the new ones through 0.5.x. Removed in 0.6.0:
// everything here exists only for an old name, so 0.6.0 deletes this file and follows what then fails to compile.
import { PlatformError } from "@hewntools/core/errors.ts";

/** The settings' old names, each with its new one. */
const OLD_SETTINGS = { toolDataLimitMB: "appDataLimitMB", toolDataLimitsMB: "appDataLimitsMB" } as const;

/** The settings' old names, for a call that picks the settings it takes. */
export const OLD_SETTING_NAMES: string[] = Object.keys(OLD_SETTINGS);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Settings as given (a change, or what's kept) with each old name read as its new one, and the old names gone. A setting
 * under both names with different values is refused, naming both; `where` says where they were (`platform.json`).
 */
export function newSettingNames(s: Record<string, unknown>, where: string): Record<string, unknown> {
  const out = { ...s };
  for (const [old, name] of Object.entries(OLD_SETTINGS)) {
    const value = out[old];
    delete out[old];
    if (value === undefined) continue;
    if (out[name] === undefined) out[name] = value;
    else if (!same(out[name], value)) throw new PlatformError("invalid_request", `${where} has both ${name} and ${old}, its old name, with different values. Keep ${name}: ${old} is removed in 0.6.0.`);
  }
  return out;
}

/** Settings as Hewn answers them: each old name beside its new one, the same value. */
export function withOldSettingNames<T extends object>(s: T): T {
  const out = { ...s } as Record<string, unknown>;
  for (const [old, name] of Object.entries(OLD_SETTINGS)) if (out[name] !== undefined) out[old] = out[name];
  return out as T;
}

/** The old names of the settings among `keys`: a setting written under its new name leaves nothing under its old. */
export const oldNamesOf = (keys: string[]): string[] => Object.entries(OLD_SETTINGS).filter(([, name]) => keys.includes(name)).map(([old]) => old);
