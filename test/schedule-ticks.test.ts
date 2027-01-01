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
      const row = await page.eval<{ name: string; when: string; summary: string; why: string; lines: string[]; indent: number }>(`import("/app/intake.js").then(({ scheduleTicks }) => {
        const { el } = scheduleTicks([{ operation: "service_due", cadence: "weekly sun 18:00", why: "Sunday evening, before the week's rides" }]);
        document.body.append(el);
        const row = el.querySelector(".schedule-tick");
        const grow = row.querySelector("label .grow");
        const details = row.querySelector(":scope > details");
        details.open = true;
        // The fold starts where the label's text does.
        const indent = Math.round(details.querySelector("summary").getBoundingClientRect().left - grow.getBoundingClientRect().left);
        return { name: grow.firstChild.textContent, when: grow.querySelector(".sub").textContent, summary: details.querySelector("summary").textContent, why: details.querySelector("p").textContent, lines: row.innerText.split("\\n").map((l) => l.trim()).filter(Boolean), indent };
      })`);
      assert.equal(row.name, "Service due");
      assert.match(row.when, /^Weekly on Sunday at (6:00\sPM|18:00)$/);
      assert.equal(row.summary, "Why");
      assert.equal(row.why, "Sunday evening, before the week's rides.");
      // Each on a line of its own: nothing runs into the next.
      assert.equal(row.indent, 0, "the Why fold starts at the label's text");
      assert.deepEqual(row.lines.map((l) => l.replace(/\s/g, " ")), ["Service due", row.when.replace(/\s/g, " "), "Why", "Sunday evening, before the week's rides."]);
      // The box's side and the sub line's colour are ui.css's: the fold sits the box's width (--check) and --s2 in, read
      // with --check changed, and the cadence line is --text-2, as the row was before ui.css drew it.
      const part = await page.eval<{ fold: number; box: number; gap: number; sub: string; text2: string }>(`(() => {
        const row = document.querySelector(".schedule-ticks > :first-child");
        const root = document.documentElement;
        root.style.setProperty("--check", "22px");
        const box = row.querySelector("input[type=checkbox]");
        const fold = Math.round(row.querySelector(":scope > details").getBoundingClientRect().left - box.getBoundingClientRect().left);
        const width = box.getBoundingClientRect().width;
        root.style.removeProperty("--check");
        const probe = document.body.appendChild(Object.assign(document.createElement("span"), { style: "color: var(--text-2); margin-left: var(--s2)" }));
        const out = { fold, box: width, gap: parseFloat(getComputedStyle(probe).marginLeft), sub: getComputedStyle(row.querySelector("label .grow > .sub")).color, text2: getComputedStyle(probe).color };
        probe.remove();
        return out;
      })()`);
      assert.equal(part.box, 22, "the box takes its side from --check");
      assert.equal(part.fold, part.box + part.gap, "the Why fold sits the box's width and --s2 in");
      assert.equal(part.sub, part.text2, "the cadence line is --text-2");
      // A click on Why opens the reason and leaves the approval as it was: the fold isn't part of the box's label.
      const after = await page.eval<{ ticked: boolean; open: boolean; name: string }>(`(() => {
        const row = document.querySelector(".schedule-ticks > :first-child");
        const box = row.querySelector("input[type=checkbox]");
        const details = row.querySelector("details");
        details.open = false;
        details.querySelector("summary").click();
        return { ticked: box.checked, open: details.open, name: box.labels[0].innerText.replace(/\\s+/g, " ").trim() };
      })()`);
      assert.equal(after.ticked, true, "a click on Why leaves the box ticked");
      assert.equal(after.open, true, "a click on Why opens the reason");
      assert.doesNotMatch(after.name, /Why|before the week/, "the box's name is the schedule, not its reason");
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
    }
  } finally {
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
