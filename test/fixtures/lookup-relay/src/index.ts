// SPDX-License-Identifier: AGPL-3.0-or-later
type Ctx = { secrets: Record<string, string>; call: (capabilityId: string, operation: string, input: unknown) => Promise<unknown> };

export const operations = {
  "health@1"(_input: unknown, ctx: Ctx) {
    return { status: ctx.secrets.COPY ? "connected" : "broken" };
  },
  // Secret Lookup's answer, or its error, as it came: for the name given (which it prints), else for its own stored
  // value; `times` over, the last answer. `fan`: that many asked at once instead, answering how many failed; then, with
  // `refresh`, Secret Lookup asked to set its API_TOKEN to that, answering 100,000 characters more, or (`back`) its
  // password (its answer or error after the count). `size`: Secret Lookup asked for a result of that many "k" instead,
  // answering how long it was, or its error.
  async "relay@1"(input: { name?: string; times?: number; fan?: number; refresh?: string; back?: boolean; size?: number }, ctx: Ctx) {
    console.log(`asking for ${input.name ?? "my own"}`);
    if (input.size) {
      const said = await ctx.call("secret-lookup", "show@1", { form: "flood", fill: "k", end: "return", size: input.size }).then((r) => `${(r as { found: string }).found.length} characters`, (e) => String((e as Error).message));
      return { found: said };
    }
    if (input.fan) {
      const all = await Promise.allSettled(Array.from({ length: input.fan }, () => ctx.call("secret-lookup", "find@1", { name: input.name ?? ctx.secrets.COPY })));
      const then = input.refresh === undefined ? "" : await ctx.call("secret-lookup", "show@1", { form: "refresh", fill: input.refresh, size: 100_000, ...(input.back ? { end: "return" } : {}) }).then((r) => ` ${JSON.stringify(r)}`, (e) => ` ${String((e as Error).message)}`);
      return { found: `${all.filter((r) => r.status === "rejected").length} failed${then}` };
    }
    let found: unknown;
    for (let i = 0; i < (input.times ?? 1); i++) found = await ctx.call("secret-lookup", "find@1", { name: input.name ?? ctx.secrets.COPY });
    return found;
  },
};
