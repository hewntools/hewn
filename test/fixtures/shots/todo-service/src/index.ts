// SPDX-License-Identifier: AGPL-3.0-or-later
// A to-do service's connection for the docs' screenshots: made-up tasks, no requests.
type Ctx = { secrets: Record<string, string> };
const TASKS = [
  { id: "t1", title: "Return the library books", due: "2026-12-08" },
  { id: "t2", title: "Book the bike service", due: "2026-12-09" },
  { id: "t3", title: "Water the fern", due: "2026-12-07" },
];

export const operations = {
  "health@1"(_input: unknown, ctx: Ctx) {
    return ctx.secrets.API_TOKEN ? { status: "connected" } : { status: "broken", detail: "no token" };
  },
  "list_tasks@1"(input: { dueBy?: string }) {
    return { tasks: TASKS.filter((t) => !input.dueBy || t.due <= input.dueBy) };
  },
  "complete_task@1"(input: { id: string }) {
    return { done: TASKS.some((t) => t.id === input.id) };
  },
};
