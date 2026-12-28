// Untracked: pictures for #840 (Daily Brief: Suggest lines…, the last-sent line), light and dark, desktop and phone.
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { serve, setup } from "./helpers.ts";
const t = setup();
const OUT = process.env.SHOTS_DIR!;
mkdirSync(OUT, { recursive: true });
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES!)("playwright-core");
const server = await serve(t.platform, t.home);
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ executablePath: findBrowser() });
let installed = false;
for (const [scheme, device] of [["light", "desktop"], ["dark", "desktop"], ["light", "phone"], ["dark", "phone"]]) {
  const ctx = await browser.newContext({ ...(device === "phone" ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } }), deviceScaleFactor: 2, colorScheme: scheme, locale: "en-GB", timezoneId: "Europe/Stockholm" });
  const page = await ctx.newPage();
  await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
  await page.waitForTimeout(1000);
  if (!installed) {
    for (const id of ["habits", "telegram", "daily-brief"]) {
      const r = await page.evaluate(async (id: string) => {
        const h = { "x-hewn-ui": "1", "content-type": "application/json" };
        const p = await fetch(`/api/hub/${id}/stage`, { method: "POST", headers: h }).then((r) => r.json());
        const b = await fetch(`/api/bundles/${p.token}/install`, { method: "POST", headers: h, body: JSON.stringify({ name: p.suggestedName, sample: id === "habits", schedules: [] }) }).then((r) => r.json());
        for (let i = 0; i < 120; i++) {
          const s = await fetch(`/api/builds/${b.buildId}`, { headers: h }).then((r) => r.json());
          if (s.status === "promoted" || s.status === "failed") return s.status;
          await new Promise((r) => setTimeout(r, 500));
        }
        return "slow";
      }, id);
      console.log(id, r);
    }
    // What the owner allows on the sheet: Daily Brief reads Habits and sends through Telegram.
    console.log("approved", t.platform.approveGrants(USER as any, "daily-brief"));
    // Yesterday's habits, as an owner checks them: all but the last done.
    const day = (await t.platform.invoke(USER as any, { capabilityId: "habits", operation: "get_day", operationVersion: 1, input: {} })) as any;
    const habits = (day.result?.habits ?? day.habits ?? []) as any[];
    const y = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    for (const hb of habits.slice(0, -1)) await t.platform.invoke(USER as any, { capabilityId: "habits", operation: "check_in", operationVersion: 1, input: { habitId: hb.habitId, date: y } });
    console.log("habits", habits.map((x) => x.name));
    installed = true;
  }
  await page.goto(`${web}/#/app/daily-brief`);
  const f = async () => {
    for (let i = 0; i < 75; i++) {
      const x = page.frames().find((x: any) => /\/tools\/daily-brief\//.test(x.url()));
      if (x && (await x.evaluate(() => !!document.querySelector("#suggest-band")).catch(() => false))) return x;
      await page.waitForTimeout(200);
    }
    throw new Error("no page");
  };
  const frame = await f();
  await page.waitForTimeout(2500);
  if (process.env.PROBE) {
    console.log("preview", await frame.evaluate(() => (window as any).hewn.call("preview", {}).then((r: any) => JSON.stringify(r).slice(0, 800), (e: any) => "ERR " + String(e?.message ?? e))));
    process.exit(0);
  }
  if (scheme === "light" && device === "desktop") console.log("text", (await frame.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 700), "send off", await frame.evaluate(() => (document.querySelector("#send") as HTMLButtonElement).disabled));
  if (scheme === "light" && device === "desktop") console.log("band hidden", await frame.evaluate(() => (document.querySelector("#suggest-band") as HTMLElement).hidden), await frame.evaluate(() => document.querySelector("#where")?.textContent));
  await page.screenshot({ path: join(OUT, `daily-brief-${scheme}-${device}.png`) });
  await page.frameLocator(".app-frame").getByRole("button", { name: "Suggest lines…" }).click();
  await page.locator(".drawer textarea").first().waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, `daily-brief-suggest-${scheme}-${device}.png`) });
  await ctx.close();
}
await browser.close();
server.close();
process.exit(0);
