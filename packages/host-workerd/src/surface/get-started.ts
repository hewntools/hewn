// SPDX-License-Identifier: AGPL-3.0-or-later
import { GET_STARTED, USER } from "@hewntools/core/auth.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import type { SurfaceHost } from "./host.ts";

/** A new Hewn's Get started is still to be installed (kv): set when the store is made, gone once it's installed. */
const PENDING = "getStarted.pending";

/**
 * On a new Hewn, Get started from Official Tools, so it's there from the first start and Home opens it. Only a new
 * Hewn: one updated from an earlier version doesn't get it by itself (its update notice names it). Once only: deleted,
 * it isn't put back (Official Tools have it). A start that ends before it's installed tries again at the next.
 */
export async function installGetStarted(platform: Platform, host: Pick<SurfaceHost, "shelf">, log: (line: string) => void = () => {}): Promise<void> {
  const reg = platform.registry;
  // Marked once, on the start that made the store: false for good once it's installed.
  if (reg.fresh && reg.getKv<boolean>(PENDING) === undefined) reg.setKv(PENDING, true);
  if (reg.getKv<boolean>(PENDING) !== true) return;
  // Already there (installed on an earlier start whose mark didn't go): nothing more.
  if (reg.getCapability(GET_STARTED)?.activeVersion) return reg.setKv(PENDING, false);
  if (!host.shelf) return;
  try {
    const shelf = (await host.shelf.tools()).tools;
    if (!shelf.some((t) => t.id === GET_STARTED)) return reg.setKv(PENDING, false);
    const preview = await platform.hubStage(USER, shelf, GET_STARTED);
    const b = await platform.settle((await platform.installBundle(USER, preview.token, { name: preview.name, sample: false })).buildId);
    if (b.status === "promoted") reg.setKv(PENDING, false);
    else log(`Get started wasn't installed: ${b.log.at(-1) ?? b.status}`);
  } catch (e) {
    log(`Get started wasn't installed: ${(e as Error).message}`);
  }
}
