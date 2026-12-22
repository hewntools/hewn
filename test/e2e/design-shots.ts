// SPDX-License-Identifier: AGPL-3.0-or-later
// The design system steward's screenshots of the web client: every page asked for, light and dark, on a desktop and
// a phone, with empty data and with long names. The steward picks the pages, never the change's author:
// PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/design-shots.ts [page…] → SHOTS_DIR (/tmp/design-shots)
// A page is an address after `#`, such as `/settings/ai`; `{tool}` stands for a tool, and such a page is taken with
// long names only (four shots, not eight). Each shot is <data>-<light|dark>-<desktop|phone>-<page>.png. Motion is
// reduced, so two runs match.
import { mkdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "../helpers.ts";

const OUT = process.env.SHOTS_DIR ?? "/tmp/design-shots";
const PAGES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["/", "/new", "/new/tools", "/activity", "/agents", "/connections", "/settings", "/settings/ai", "/c/{tool}", "/run/{tool}"];
const SEEDS = resolve(import.meta.dirname, "../../seeds");
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
mkdirSync(OUT, { recursive: true });

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
/** Names as long as a builder may give: three of the Official Tools, each installed under one, with its sample data. */
const LONG: readonly (readonly [id: string, name: string])[] = [
  ["reading-list", "Every book, article and long read I mean to get to before the end of the year"],
  ["plant-log", "Which houseplants need watering, feeding or repotting this week, and what each got"],
  ["gift-ideas", "Gift ideas for family and friends, with sizes, budgets and who already gave what"],
];
const SHELF = new Set((JSON.parse(readFileSync(join(SEEDS, "shelf.json"), "utf8")) as { tools: string[] }).tools);
const slug = (p: string) => p.replace(/^\/|\/$/g, "").replace(/\{tool\}/g, "tool").replace(/[^a-z0-9]+/gi, "-") || "home";

const browser = await pw.chromium.launch({ executablePath: findBrowser() });
let shots = 0;
try {
  for (const data of ["empty", "long"] as const) {
    // A test host whose model provider answers key checks offline: tools that use a model are ready to draw.
    const t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    const server = await serve(t.platform, t.home);
    const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
    try {
      let tool: string | undefined;
      if (data === "long") tool = await installLong(t, web);
      for (const theme of ["light", "dark"] as const) {
        for (const [device, opts] of Object.entries(DEVICES)) {
          const ctx = await browser.newContext({ ...opts, colorScheme: theme, reducedMotion: "reduce" });
          const page = await ctx.newPage();
          await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
          // The sign-in redirect lands first; a page asked for sooner is cut off by it.
          await page.waitForTimeout(1000);
          for (const p of PAGES) {
            if (p.includes("{tool}") && !tool) continue;
            await page.goto(`${web}/#${p.replaceAll("{tool}", tool ?? "")}`);
            await page.waitForLoadState("networkidle").catch(() => {});
            await page.waitForTimeout(900);
            await page.screenshot({ path: join(OUT, `${data}-${theme}-${device}-${slug(p)}.png`), fullPage: true });
            shots++;
          }
          await ctx.close();
        }
      }
    } finally {
      server.close();
      t.cleanup();
    }
  }
} finally {
  await browser.close();
}
console.log(`${shots} shots in ${OUT}`);

/** Three tools from the shelf, installed with long names and their sample data. Returns the first one's id. */
async function installLong(t: ReturnType<typeof setup>, web: string): Promise<string> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
  await page.waitForTimeout(500);
  const api = (path: string, method = "GET", body?: unknown) =>
    page.evaluate(
      async ([path, method, body]: readonly [string, string, unknown]) => {
        const res = await fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        const json = await res.json();
        if (!res.ok) throw new Error(json.message ?? res.status);
        return json;
      },
      [path, method, body] as const,
    );
  await api("/models/keys/anthropic", "PUT", { key: "sk-ant-placeholder-for-screenshots" });
  await api("/models", "PUT", { provider: "anthropic" });
  const tiers = { light: "placeholder-light", standard: "placeholder-standard", strong: "placeholder-strong", max: "placeholder-max" };
  await api("/models", "PUT", { tiers: { anthropic: tiers }, prices: Object.fromEntries(Object.values(tiers).map((id) => [`anthropic/${id}`, { input: 1, output: 5 }])) });
  const installed: string[] = [];
  for (const [id, name] of LONG.filter(([id]) => SHELF.has(id))) {
    const preview = await api(`/hub/${id}/stage`, "POST");
    const b = await t.platform.settle((await api(`/bundles/${preview.token}/install`, "POST", { name, sample: true })).buildId);
    if (b.status !== "promoted") throw new Error(`${id}: ${b.log.join("\n")}`);
    // A tool's id comes from its name.
    installed.push(b.capabilityId);
    await api(`/capabilities/${b.capabilityId}/grants/approve`, "POST");
  }
  await ctx.close();
  return installed[0];
}
