// SPDX-License-Identifier: AGPL-3.0-or-later
// A reply as the intake reads it back next turn. Hewn writes the same for a tool's thread (surface/web.ts
// intakeTurnText); test/thread.test.ts keeps the two saying the same.

export { draftText, scheduleText, turnOf };

/** A reply as a turn of the conversation: its text, as the intake reads it back next turn, and the reply (for its card). */
const turnOf = (reply) => ({
  role: "intake",
  content:
    reply.kind === "questions"
      ? [reply.message, ...reply.questions].filter(Boolean).join("\n")
    : reply.kind === "answer"
      ? reply.message
    : reply.kind === "widgets"
      ? [reply.message, ...reply.proposals.map((p, i) => `${i + 1}. ${p.title} (${p.template ?? "own"}; ${p.sizes.join(", ")}${p.replaces ? `; replaces ${p.replaces}` : ""}): ${p.shows}`)].filter(Boolean).join("\n")
    : reply.kind === "ideas"
      ? [reply.message, `IDEAS\n${reply.ideas.map((d, i) => `${i + 1}. ${draftText(d)}`).join("\n\n")}`].filter(Boolean).join("\n\n")
    : reply.kind === "schedules"
      ? [reply.message, `SCHEDULES\n${scheduleText(reply.schedules)}`].filter(Boolean).join("\n\n")
    : reply.kind === "polish"
      ? [reply.message, `POLISH${reply.polish.note ? `\nNote: ${reply.polish.note}` : ""}`].filter(Boolean).join("\n\n")
    : reply.kind === "new_tool"
      ? [reply.message, `NEW TOOL (not built from here: the owner starts it from New tool)\n${draftText(reply.draft)}`].filter(Boolean).join("\n\n")
    : [reply.message, `DRAFT\n${draftText(reply.draft)}`].filter(Boolean).join("\n\n"),
  reply,
});

/** A draft (or one idea) in full, as the intake's own turn in the conversation. */
const draftText = (d) =>
  [
    d.name && `${d.name}: ${d.purpose}`,
    d.requirements ?? d.request,
    d.connection && (d.connection.mode === "create" ? `First builds the connection ${d.connection.name}: ${d.connection.purpose}\n${d.connection.requirements}` : `First changes the connection ${d.connection.capabilityId}: ${d.connection.request}`),
    d.schedules?.length && `Schedules:\n${scheduleText(d.schedules)}`,
  ]
    .filter(Boolean)
    .join("\n");

/** Schedules, one per line. */
const scheduleText = (list) => list.map((x) => `- ${x.operation} ${x.cadence}${x.why ? ` (${x.why})` : ""}`).join("\n");
