// SPDX-License-Identifier: AGPL-3.0-or-later
// Today's tasks, through the Todo Service connection (the docs' screenshots).
type Ctx = { call: (id: string, op: string, input: unknown) => Promise<{ tasks: unknown[] }> };

export const operations = {
  async "due_today@1"(_input: unknown, ctx: Ctx) {
    const { tasks } = await ctx.call("todo-service", "list_tasks@1", { dueBy: new Date().toISOString().slice(0, 10) });
    return { tasks };
  },
};
