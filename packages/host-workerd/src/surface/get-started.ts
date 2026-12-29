// SPDX-License-Identifier: AGPL-3.0-or-later
import { GET_STARTED, USER } from "@hewntools/core/auth.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import type { SurfaceHost } from "./host.ts";

/** A new Hewn's Get started is still to be installed (kv): set when the store is made, gone once it's installed. */
const PENDING = "getStarted.pending";
/** Get started's widget, placed on a new Hewn's Home. */
const WIDGET = "progress";

type Card = { id: string; name: string; icon?: unknown };
/** Each Hewn's install under way (one at a time), why its last one failed, and Get started's card as Official Tools show it. */
const installs = new WeakMap<Platform, { running: Promise<void> | null; failed: string | null; card: Card | null }>();
const of = (platform: Platform) => installs.get(platform) ?? (installs.set(platform, { running: null, failed: null, card: null }), installs.get(platform)!);

/**
 * Where a new Hewn's Get started is, for Home while it's still to be installed: being installed, or not installed and
 * why. Null once it's installed, on a Hewn that doesn't install it, and before a try.
 */
export function getStartedInstall(platform: Platform): { state: "installing" | "failed"; reason?: string; card: Card } | null {
  if (platform.registry.getKv<boolean>(PENDING) !== true) return null;
  const { running, failed, card } = of(platform);
  const c = card ?? { id: GET_STARTED, name: "Get started" };
  if (running) return { state: "installing", card: c };
  return failed ? { state: "failed", reason: failed, card: c } : null;
}

/**
 * On a new Hewn, Get started from Official Tools, so it's there from the first start and Home opens it, with the
 * widget of the six steps on Home after the tile of Get started. Only a new
 * Hewn: one updated from an earlier version doesn't get it by itself (its update notice names it). Once only: deleted,
 * it isn't put back (Official Tools have it). A start that ends before it's installed tries again at the next.
 */
export function installGetStarted(platform: Platform, host: Pick<SurfaceHost, "shelf">, log: (line: string) => void = () => {}): Promise<void> {
  // One at a time: Try again while one runs waits for that one.
  const at = of(platform);
  at.running ??= install(platform, host, at, (why) => ((at.failed = why), log(`Get started wasn't installed: ${why}`))).finally(() => (at.running = null));
  return at.running;
}

async function install(platform: Platform, host: Pick<SurfaceHost, "shelf">, at: { failed: string | null; card: Card | null }, fail: (why: string) => void): Promise<void> {
  const reg = platform.registry;
  // Marked once, on the start that made the store: false for good once it's installed.
  if (reg.fresh && reg.getKv<boolean>(PENDING) === undefined) reg.setKv(PENDING, true);
  if (reg.getKv<boolean>(PENDING) !== true) return;
  // Already there (installed on an earlier start whose mark didn't go): nothing more.
  if (reg.getCapability(GET_STARTED)?.activeVersion) return reg.setKv(PENDING, false);
  if (!host.shelf) return;
  try {
    at.failed = null;
    const shelf = (await host.shelf.tools()).tools;
    if (!shelf.some((t) => t.id === GET_STARTED)) return reg.setKv(PENDING, false);
    const c = platform.hubCards(USER, shelf).find((x) => x.id === GET_STARTED);
    if (c) at.card = { id: c.id, name: c.name, icon: c.icon };
    const preview = await platform.hubStage(USER, shelf, GET_STARTED);
    const b = await platform.settle((await platform.installBundle(USER, preview.token, { name: preview.name, sample: false })).buildId);
    if (b.status === "promoted") {
      reg.setKv(PENDING, false);
      placeWidget(platform);
    }
    else fail(b.log.at(-1) ?? b.status);
  } catch (e) {
    fail((e as Error).message);
  }
}

/** Get started's widget, on a new Hewn's Home after its tile (r6). A version without it, or one that fails, leaves Home as it is. */
function placeWidget(platform: Platform): void {
  try {
    const w = platform.activeManifest(GET_STARTED).widgets?.find((x) => x.name === WIDGET);
    if (!w?.sizes.includes("large")) return;
    platform.placeWidget(USER, { id: GET_STARTED, widget: WIDGET, size: "large" });
  } catch {
    // Home without the widget: the owner can add it from Get started's page.
  }
}
