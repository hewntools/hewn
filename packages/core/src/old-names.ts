// SPDX-License-Identifier: AGPL-3.0-or-later
// The names from before tools were called apps (hewn #996), kept beside the new ones through 0.5.x. Removed in 0.6.0:
// everything here exists only for an old name, so 0.6.0 deletes this file and follows what then fails to compile.

/** `hewn feedback --json`: a build's row also says `capabilityId`, the same as its `appId`. */
export const oldBuildRowKeys = (appId: string) => ({ capabilityId: appId });

/** `hewn export`: the file also says `capability`, the same as its `app`. */
export const oldExportKeys = (app: string) => ({ capability: app });

/** Which app and version a shared app file (hewn-bundle.json) holds. */
export type SidecarApp = { id: string; version: number; hash: string };

/** A shared app file also says `tool`, the same as its `app`: a Hewn before 0.5.0 reads only `tool`. */
export const oldSidecarKeys = (app: SidecarApp) => ({ tool: app });

/**
 * The app a shared app file names: its `app`, or `tool` in a file from a Hewn before 0.5.0. A file with both is read by
 * its `app` (one this Hewn wrote has the same in both).
 */
export const sidecarApp = (sidecar: { app?: unknown; tool?: unknown }): unknown => sidecar.app ?? sidecar.tool;
