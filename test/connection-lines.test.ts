// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn connections`: one connection as the terminal shows it, a second line of its detail indented under the first (#1017).
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionLines } from "@hewntools/cli/connection-lines.ts";

test("hewn connections: a detail with a \\n has its second line indented under the first; one without prints as before", () => {
  const pairing = { id: "telegram", name: "Telegram", health: { status: "broken", detail: "Open t.me/bot?start=K3X9 in Telegram and press Start.\nOnly a message with this code sets the chat that the Telegram connection sends to." }, usedBy: [{ id: "daily-brief" }] };
  assert.equal(
    connectionLines(pairing),
    "✖ Telegram (telegram): broken — Open t.me/bot?start=K3X9 in Telegram and press Start.\n    Only a message with this code sets the chat that the Telegram connection sends to.\n    used by daily-brief",
  );
  assert.equal(connectionLines({ id: "github", name: "GitHub", health: { status: "connected", detail: "as octocat" }, usedBy: [] }), "✔ GitHub (github): connected — as octocat\n    used by nothing yet");
  assert.equal(connectionLines({ id: "notion", name: "Notion", health: { status: "broken" }, usedBy: [] }), "✖ Notion (notion): broken\n    used by nothing yet");
});

test("hewn connections: a name and a detail show without control characters; a CR LF in the detail is a second line, indented", () => {
  const x = { id: "feed", name: "Feed\x1b[2K\u202e", health: { status: "broken", detail: "Sign in again.\r\nThe code\x07 expired.\x1b[0m" }, usedBy: [{ id: "daily-brief" }] };
  assert.equal(connectionLines(x), "✖ Feed[2K (feed): broken — Sign in again.\n    The code expired.[0m\n    used by daily-brief");
});
