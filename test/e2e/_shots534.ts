// Throwaway (not committed): the intake naming one of Hewn's own tools, with its link.
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "../helpers.ts";
const OUT = process.env.OUT!;
const TAG = process.env.TAG!;
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES!)("playwright-core");
const t = setup();
const server = await serve(t.platform, t.home, {
  intake: async (req) => {
    const last = req.messages.at(-1)?.content ?? "";
    if (/Todoist/.test(last))
      return { kind: "answer", message: "The Official Todoist connection already reads your tasks.\n\nInstall it, then ask again: I'll draft a tool that puts your overdue tasks on Home through it.", official: ["todoist"] };
    return { kind: "answer", message: "The Official Issue Tracker tool does this: it follows repositories and issues and shows what needs you. It reads GitHub through the Official GitHub connection, so install that first.", official: ["issue-tracker", "github"] };
  },
});
const web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
const browser = process.env.ENGINE === "webkit" ? await pw.webkit.launch() : await pw.chromium.launch({ executablePath: findBrowser() });
const shot = async (name: string, ask: string, width: number, height: number, mobile: boolean, dark = false) => {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, colorScheme: dark ? "dark" : "light" });
  const page = await ctx.newPage();
  await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`);
  await page.waitForTimeout(1000);
  await page.goto(`${web}/#/new`);
  const box = page.locator("textarea.composer-input");
  await box.waitFor();
  await box.fill(ask);
  await box.press("Enter");
  await page.locator(".official-note:not([hidden])").waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, `${TAG} · ${name}.png`) });
  // The link opens the tool's page among Hewn's tools.
  await page.locator(".official-note a").first().click();
  await page.waitForTimeout(1500);
  console.log("✔", name, "→", page.url().replace(web, ""));
  if (name.includes("Todoist") && !name.includes("retake")) await page.screenshot({ path: join(OUT, `${TAG} · ${name}, the link opened.png`) });
  await ctx.close();
};
try {
  if (process.env.ENGINE === "webkit") await shot("retake · Todoist, phone light, WebKit", "Put my overdue Todoist tasks on Home", 390, 844, true);
  else {
    await shot("Todoist, phone light", "Put my overdue Todoist tasks on Home", 390, 844, true);
    await shot("Todoist, desktop light", "Put my overdue Todoist tasks on Home", 1280, 820, false);
    await shot("GitHub issues, phone dark", "Follow my GitHub issues and show what needs me", 390, 844, true, true);
  }
} finally {
  await browser.close();
  server.close();
  t.cleanup();
}
