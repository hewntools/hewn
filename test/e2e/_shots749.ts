// SPDX-License-Identifier: AGPL-3.0-or-later
// Throwaway: pictures of #749 (dates in the owner's language): four widgets and Settings › General, in en-US and sv-SE.
// PLAYWRIGHT_NODE_MODULES=… SHOTS_DIR=… node test/e2e/_shots749.ts [tag]
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "../helpers.ts";

const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
const OUT = process.env.SHOTS_DIR!;
const TAG = process.argv[2] ?? "after";
const t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
// Gift Ideas needs a model to be ready: none is reached here.
await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light", standard: "test-standard" } }, prices: { "anthropic/test-light": { input: 1, output: 5 }, "anthropic/test-standard": { input: 3, output: 15 } } });
const server = await serve(t.platform, t.home);
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
const setupPage = await browser.newPage();
await setupPage.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
await setupPage.waitForLoadState("networkidle");
await setupPage.waitForTimeout(1000);
const api = (path: string, method = "GET", body?: unknown) =>
  setupPage.evaluate(async ([path, method, body]: readonly [string, string, unknown]) => {
    const res = await fetch(`/api${path}`, { method, headers: { "x-hewn-ui": "1", "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const json = await res.json();
    if (!res.ok) throw new Error(json.message ?? res.status);
    return json;
  }, [path, method, body] as const);
const APPS = { habits: "today", "gift-ideas": "upcoming", "kid-quotes": "kid_quote", "todoist-today": "today" } as const;
for (const id of ["todoist", ...Object.keys(APPS)]) {
  try {
    const preview = await api(`/hub/${id}/stage`, "POST");
    const b = await t.platform.settle((await api(`/bundles/${preview.token}/install`, "POST", { name: preview.name, sample: true })).buildId);
    if (b.status !== "promoted") console.log("not promoted", id, b.log.join("\n"));
    t.platform.approveGrants(USER, id);
  } catch (e) {
    console.log("install failed", id, (e as Error).message);
  }
}
const SIZES: [string, string, string][] = [["habits", "today", "small"], ["habits", "today", "medium"], ["gift-ideas", "upcoming", "large"], ["kid-quotes", "kid_quote", "medium"], ["todoist-today", "today", "medium"]];
for (const [id, widget, size] of SIZES) {
  try { t.platform.placeWidget(USER, { id, widget, size }); } catch (e) { console.log("place failed", id, size, (e as Error).message); }
}
const cookies = await setupPage.context().cookies();
const PLACES = { us: { locale: "en-US", timezoneId: "America/New_York" }, se: { locale: "sv-SE", timezoneId: "Europe/Stockholm" } } as const;
const DEVICES = { desktop: { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1.5 }, phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } } as const;
for (const [where, p] of Object.entries(PLACES)) {
  await api("/settings", "PUT", { timeZone: p.timezoneId, locale: p.locale });
  for (const scheme of ["light"] as const) for (const [device, d] of Object.entries(DEVICES)) {
    const ctx = await browser.newContext({ ...d, colorScheme: scheme, reducedMotion: "reduce", ...p });
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    page.on("pageerror", (e: Error) => console.log("pageerror:", e.message));
    const name = (n: string) => join(OUT, `pr749-hewn-cloud-worker-${TAG}-${n}-${where}-${scheme}-${device}.png`);
    try {
      await page.goto(`${web}/#/settings/general`);
      await page.getByText("Time zone").first().waitFor();
      await page.waitForTimeout(600);
      await page.screenshot({ path: name("settings"), fullPage: true });
      if (device === "desktop" && where === "se") {
        await page.getByRole("button", { name: "Change…" }).nth(1).click().catch(() => console.log("no Dates Change…"));
        await page.waitForTimeout(700);
        await page.screenshot({ path: name("dates-sheet") });
        await page.keyboard.press("Escape");
      }
      await page.goto(`${web}/#/`);
      await page.locator(".tile-widget").first().waitFor();
      await page.waitForTimeout(6000);
      await page.screenshot({ path: name("home"), fullPage: true });
      const tiles = page.locator(".tile-widget");
      for (let i = 0; i < (await tiles.count()); i++) {
        const [id, , size] = SIZES[i] ?? ["widget", "", String(i)];
        await tiles.nth(i).screenshot({ path: name(`w-${id}-${size}`) }).catch((e: Error) => console.log("tile", i, e.message));
      }
      // Each tile's box, to hold beside the other language's.
      console.log(where, device, JSON.stringify(await tiles.evaluateAll((els: Element[]) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }))));
      console.log(where, device, "times:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("iframe")].flatMap((f) => { try { return [...(f as HTMLIFrameElement).contentDocument!.querySelectorAll("time")].map((t) => t.textContent); } catch { return ["(frame)"]; } }))));
    } catch (e) {
      console.log("failed", where, scheme, device, (e as Error).message);
    }
    await ctx.close();
  }
}
await browser.close();
server.close();
process.exit(0);
