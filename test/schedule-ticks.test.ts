// SPDX-License-Identifier: AGPL-3.0-or-later
// A proposal's suggested schedule, ticked: what runs, when under it, and the reason in a Why fold, as the install sheet
// shows one. In 0.5.0's plain-words pass the dots between them went and nothing took their place: the row read
// "Service due, Weekly on Sunday at 6:00 PMSunday evening, before the week's rides".
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "./helpers.ts";

const binary = findBrowser();
test("a proposal's suggested schedule: the operation, the cadence on a line under it, and the reason in a Why fold", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  try {
    const b = await launchBrowser(binary!);
    try {
      const page = await b.page({ name: "desk", width: 1000, height: 800, mobile: false, scale: 1 });
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      const row = await page.eval<{ name: string; when: string; summary: string; why: string; lines: string[] }>(`import("/app/intake.js").then(({ scheduleTicks }) => {
        const { el } = scheduleTicks([{ operation: "service_due", cadence: "weekly sun 18:00", why: "Sunday evening, before the week's rides" }]);
        document.body.append(el);
        const label = el.querySelector("label");
        const grow = label.querySelector(".grow");
        label.querySelector("details").open = true;
        return { name: grow.firstChild.textContent, when: grow.querySelector(".sub").textContent, summary: grow.querySelector("summary").textContent, why: grow.querySelector("details p").textContent, lines: label.innerText.split("\\n").map((l) => l.trim()).filter(Boolean) };
      })`);
      assert.equal(row.name, "Service due");
      assert.match(row.when, /^Weekly on Sunday at (6:00\sPM|18:00)$/);
      assert.equal(row.summary, "Why");
      assert.equal(row.why, "Sunday evening, before the week's rides.");
      // Each on a line of its own: nothing runs into the next.
      assert.deepEqual(row.lines.map((l) => l.replace(/\s/g, " ")), ["Service due", row.when.replace(/\s/g, " "), "Why", "Sunday evening, before the week's rides."]);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  } finally {
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
