// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { installFrom, serve, setup } from "./helpers.ts";

const binary = findBrowser();
test("Info › Schedules: a schedule that waits for approval shows that, with View, and no earlier failed run nor Try again; not waiting, they show (follow-up to #571)", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  try {
    await installFrom(t.platform, resolve(import.meta.dirname, "../seeds/aurora-watch"));
    const s = t.platform.createSchedule(USER, { capabilityId: "aurora-watch", operation: "fetch_tonight", cadence: "daily 18:00" });
    // A run that failed before the tool came to wait (an update that asks for more, say).
    t.platform.schedules.update(s.id, { lastRunAt: new Date(Date.now() - 7200_000).toISOString(), lastOutcome: "operation_failed: fetch_tonight@1 failed: NOAA is unreachable", failures: 1 });
    const b = await launchBrowser(binary!);
    try {
      const page = await b.page(PHONE);
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      const row = async () => {
        await page.goto(`http://hewn.localhost:${port}/#/c/aurora-watch`, 2500);
        return page.eval<{ text: string; buttons: string[] }>(`(() => {
          const li = [...document.querySelectorAll(".info-section li")].find((e) => e.textContent.startsWith("Fetch tonight") && e.textContent.includes("Daily at"));
          return li ? { text: li.innerText, buttons: [...li.querySelectorAll("button")].map((x) => x.textContent) } : { text: "", buttons: [] };
        })()`);
      };
      const waiting = await row();
      assert.match(waiting.text, /Daily at (18:00|6:00\sPM), waits for your approval/);
      assert.ok(waiting.buttons.includes("View"), JSON.stringify(waiting.buttons));
      assert.doesNotMatch(waiting.text, /Last run|failed/, "no earlier failed run while it waits");
      assert.ok(!waiting.buttons.includes("Try again") && !waiting.buttons.includes("Ask builder to fix this"), JSON.stringify(waiting.buttons));
      // The owner says no to its hosts: it doesn't wait any more, and its last failed run shows, with Try again.
      for (const g of t.platform.readiness("aurora-watch").pendingGrants) t.platform.declineGrant(USER, "aurora-watch", g);
      const declined = await row();
      assert.match(declined.text, /Last run .* failed\./);
      assert.doesNotMatch(declined.text, /NOAA is unreachable/, "why stays folded under the line (#653)");
      // Why opens under it, in the tool's words, without the call's prefixes (the owner's "yes folded").
      const why = await page.eval<string>(`(() => {
        const d = [...document.querySelectorAll(".info-section li .fail-fold details")][0];
        if (!d) return "";
        d.open = true;
        return d.innerText;
      })()`);
      assert.match(why, /^Why\s+NOAA is unreachable$/);
      assert.ok(declined.buttons.includes("Try again"), JSON.stringify(declined.buttons));
    } finally {
      await b.close();
    }
  } finally {
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
