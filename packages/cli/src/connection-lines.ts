// SPDX-License-Identifier: AGPL-3.0-or-later
// One connection, as `hewn connections` prints it.

/**
 * ✔ or ✖, its name and id, its status and the detail of its check, then what uses it. A second line of the detail (a
 * "\n" in it) is indented under the first, one sentence a line (#1017).
 */
export const connectionLines = (x: { id: string; name: string; health: { status: string; detail?: string }; usedBy: { id: string }[] }) => {
  const users = x.usedBy.map((u) => u.id).join(", ") || "nothing yet";
  return `${x.health.status === "connected" ? "✔" : "✖"} ${x.name} (${x.id}): ${x.health.status}${x.health.detail ? ` — ${x.health.detail.replace(/\n/g, "\n    ")}` : ""}\n    used by ${users}`;
};
