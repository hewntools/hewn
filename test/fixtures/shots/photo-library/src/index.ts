// SPDX-License-Identifier: AGPL-3.0-or-later
// A photo library's connection for the docs' screenshots: its session has ended, so it asks to be signed in again.
type Ctx = { secrets: Record<string, string> };

export const operations = {
  "health@1"(_input: unknown, ctx: Ctx) {
    return ctx.secrets.SESSION_TOKEN ? { status: "expired", detail: "The session ended on 12 October" } : { status: "broken", detail: "not signed in" };
  },
  "list_albums@1"() {
    return { albums: ["Summer 2026", "Bike trips"] };
  },
};
