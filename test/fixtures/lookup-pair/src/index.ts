// SPDX-License-Identifier: AGPL-3.0-or-later
type Ctx = { secrets: Record<string, string>; updateSecret: (name: string, value: string) => void; call: (capabilityId: string, operation: string, input: unknown) => Promise<unknown> };

export const operations = {
  "health@1"(_input: unknown, ctx: Ctx) {
    return { status: ctx.secrets.COPY ? "connected" : "broken" };
  },
  // Secret Lookup's answer for the name, or "nothing" when it fails. `refresh`: its own value set to the name first, so
  // Secret Lookup is handed a value it refreshed before its call ends.
  async "pass@1"(input: { name: string; refresh?: boolean }, ctx: Ctx) {
    if (input.refresh) ctx.updateSecret("COPY", input.name);
    return ctx.call("secret-lookup", "find@1", { name: input.name }).then(
      (r) => r as { found: string },
      () => ({ found: "nothing" }),
    );
  },
};
