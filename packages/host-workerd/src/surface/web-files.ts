// SPDX-License-Identifier: AGPL-3.0-or-later
// The files of the web client and of the shared design system, by name: what the host serves the same to every visitor.
// Here on their own, without imports, so the public listener's rate limits (public.ts) can tell them apart too.

/**
 * A fingerprint of the web client's code, sent on every API response (x-hewn-web) so a page that
 * stays open across an upgrade notices it is running old code and offers a reload. The host can't
 * list its files, so every one is named here, the client's modules in app/ too (`test/web.test.ts`
 * checks none is missing).
 */
export const WEB_CODE = [
  ...["index.html", "boot.js", "app.js", "kit.js", "passkey.js", "app.css"],
  ...["accounts", "activity", "add-passkey", "agents", "allow", "appearance", "brief", "build", "builder-watch", "connect", "connect-service", "docs-button", "files", "frame", "glyphs", "grants", "highlight", "home", "hosts", "hub", "inbox", "info", "install", "install-wait", "intake", "links", "models", "motion", "old-links", "palette", "review", "review-words", "router", "schedule-words", "schedules", "screen-gate", "secret-steps", "secret-words", "settings", "setup-sheets", "share", "tool", "tool-actions", "tool-model", "trail", "turns", "versions", "widgets", "zones"].map((m) => `app/${m}.js`),
];

/** Served without a session: branding and install metadata only (browsers fetch manifests without cookies). */
export const PUBLIC_FILES = new Set(["app.css", "passkey.js", "hewn-mark.svg", "hewn-glyph.svg", "manifest.webmanifest", "icons/hewn-180.png", "icons/hewn-192.png", "icons/hewn-512.png"]);

/** The shared design system, served at /_platform/<name>. */
export const PLATFORM_ASSETS = new Set(["ui.css", "parts.css", "chart.js", "widgets.js", "widget-own.js", "widget-frame.js", "ascii.js", "session.js", "cap-ref.js"]);
