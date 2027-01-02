// SPDX-License-Identifier: AGPL-3.0-or-later
// One connection, as `hewn connections` prints it.
import { printable } from "./printable.ts";

/**
 * ✔ or ✖, its name and id, its status and the detail of its check, then what uses it. A second line of the detail (a
 * "\n" in it) is indented under the first, one sentence a line (#1017).
 */
export const connectionLines = (x: { id: string; name: string; health: { status: string; detail?: string }; usedBy: { id: string }[] }) => {
  // A connection's name and the detail of its check are its own words: nothing the terminal acts on, a second line indented.
  const users = printable(x.usedBy.map((u) => u.id).join(", ") || "nothing yet");
  return `${x.health.status === "connected" ? "✔" : "✖"} ${printable(x.name)} (${printable(x.id)}): ${printable(x.health.status)}${x.health.detail ? ` — ${printable(x.health.detail, { lines: true }).replace(/\n/g, "\n    ")}` : ""}\n    used by ${users}`;
};
