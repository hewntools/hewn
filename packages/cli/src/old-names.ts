// SPDX-License-Identifier: AGPL-3.0-or-later
// The names from before tools were called apps (hewn #996), kept beside the new ones through 0.5.x. Removed in 0.6.0:
// everything here exists only for an old name, so 0.6.0 deletes this file and follows what then fails to compile.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { settingsUnderBothNames } from "@hewntools/host-workerd/surface/old-names.ts";
import type { Home } from "./home.ts";

/** `hewn status --json`: the apps also under `tools`. */
export const oldStatusKeys = <T>(apps: T) => ({ tools: apps });

/** `hewn status --json`'s `supervisor`: the apps' process also as `toolsPid` and `toolsRestarts`. */
export const oldSupervisorKeys = (s: { appsPid: number | null; appsRestarts: number }) => ({ toolsPid: s.appsPid, toolsRestarts: s.appsRestarts });

/** The metrics also sent under their old names, the same values: new name → old name. */
const OLD_METRICS: Record<string, string> = { hewn_apps: "hewn_tools", hewn_apps_used: "hewn_tools_used" };

/** A metric's old name, if it has one. */
export const oldMetricName = (name: string): string | undefined => OLD_METRICS[name];

/** A build or a model call sent to a host with HEWN_BUILD_URL also says `capabilityId`, the same as its `appId`. */
export const oldAppIdKeys = (appId: string) => ({ capabilityId: appId });

/**
 * `hewn doctor`: a data limit in platform.json under both its name and its old one, with different values (a hand edit,
 * or a downgrade). Hewn reads the old one's value and starts as ever; this says which line to delete.
 */
export function platformJsonUnderBothNames(home: Home): { name: string; state: "warn"; detail: string; fix: string }[] {
  const file = join(home.root, "platform.json");
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  return settingsUnderBothNames(raw).map(({ name, old, value, used }) => ({
    name: "Settings",
    state: "warn",
    detail: `platform.json has ${name} (${JSON.stringify(value)}) and its old name ${old} (${JSON.stringify(used)}): Hewn uses ${JSON.stringify(used)}`,
    fix: `in ${file}, delete the ${old} line, and set ${name} to the limit you want`,
  }));
}
