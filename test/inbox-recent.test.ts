// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { installFrom, serve, setup } from "./helpers.ts";

// Pictures for a pull request: PICTURES=<path prefix> writes <prefix>-phone-light.png and -dark.png.
const PICTURES = process.env.PICTURES;
const binary = findBrowser();
test("the Inbox's Recent on a phone: each row on one line; one part ends in an ellipsis (a failed build's reason, else the last: a tool's name, an address), the others stay whole, a tool's icon sits centred (follow-up to #591)", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  try {
    // Rows too long for a phone: two calls on a tool with a long name (one failed), the public address, and two failed
    // builds with a note each: one discarded, one with its charge. (Both notes at once don't fit a phone's line beside a
    // reason and a tool's name: the reason gives way, then the name, then the notes.)
    await installFrom(t.platform, join(import.meta.dirname, "../seeds/idea-tracker"));
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "list_ideas", input: {} });
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "update_idea", input: {} }).catch(() => {});
    t.platform.setPublicUrl(USER, "https://hewn-at-home.a-rather-long-tunnel-name.example.com");
    t.platform.rename(USER, "idea-tracker", "Every idea I keep meaning to come back to");
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "list_tags", input: {} });
    const fail = (request: string, charge?: number) =>
      t.build(
        () => t.platform.modify(USER, { capabilityId: "idea-tracker", request }),
        (_ws, job) => {
          if (charge) job.onCharge?.({ amount: charge, unit: "points" });
          throw new Error("the builder stopped before it wrote anything");
        },
      );
    const discarded = await fail("group ideas by season");
    assert.equal(discarded.status, "failed");
    await t.platform.discardBuild(USER, discarded.buildId);
    assert.equal((await fail("add a due date", 12)).status, "failed");
    const b = await launchBrowser(binary!);
    try {
      const page = await b.page(PHONE);
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/`, 2500);
      await page.eval(`document.querySelector(".inbox-btn").click()`);
      await new Promise((r) => setTimeout(r, 1500));
      // Activity: the same Recent rows, six of them (Needs you shows three).
      await page.eval(`[...document.querySelectorAll(".inbox-head .segmented button")].find((b) => b.textContent === "Activity").click()`);
      await new Promise((r) => setTimeout(r, 1500));
      await page.eval(`document.fonts.ready.then(() => 1)`);
      await new Promise((r) => setTimeout(r, 1000));
      const out = await page.eval<string>(`JSON.stringify([...document.querySelectorAll(".inbox-recent > li")].map((li) => {
        const row = li.querySelector(".grow > .row"), time = li.querySelector(".time");
        // The part that gives way: the marked main text, else the last part.
        const last = row.querySelector(":scope > .gives") || row.lastElementChild;
        const c = row.querySelector(".cap-ref"), icon = c && c.querySelector(".app-icon"), name = c && c.lastElementChild;
        const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const cut = (e) => e.scrollWidth > e.clientWidth;
        return { text: row.textContent, rowCut: row.scrollWidth > row.clientWidth, last: last.className || last.tagName, lastCut: cut(last), lastEnding: getComputedStyle(last).textOverflow, name: name && { cut: cut(name), ending: getComputedStyle(name).textOverflow, iconOff: Math.round((mid(icon) - mid(name)) * 10) / 10 }, rowRight: Math.round(row.getBoundingClientRect().right), timeLeft: Math.round(time.getBoundingClientRect().left) };
      }), null, 1)`);
      const rows = JSON.parse(out) as { text: string; rowCut: boolean; lastCut: boolean; lastEnding: string; name: { cut: boolean; ending: string; iconOff: number } | null; rowRight: number; timeLeft: number }[];
      const row = (start: string, has = "") => rows.find((r) => r.text.startsWith(start) && r.text.includes(has))!;
      for (const r of [row("Every idea", ": List tags"), row("Every idea", ": Update idea"), row("Set the public address"), row("Build failed", "discarded"), row("Build failed", "points")]) {
        assert.ok(r, "the row is in Recent");
        assert.equal(r.rowCut, false, `${r.text}: nothing runs past the row`);
        assert.ok(r.rowRight <= r.timeLeft, `${r.text}: the time stays clear of the text`);
        // A tool's name gives way inside its cap-ref (the icon stays); any other last part gives way itself.
        const last = r.name && !r.text.startsWith("Build failed") ? { cut: r.name.cut, ending: r.name.ending } : { cut: r.lastCut, ending: r.lastEnding };
        assert.ok(last.cut && last.ending === "ellipsis", `${r.text}: its last part gives way, ending in …`);
      }
      // The others stay whole: ": List tags" after an app at its full width, a failed build's "discarded" and its charge.
      // A part is cut when what it holds is a pixel or more wider than it's shown (under a pixel is a font's rounding).
      // A failed build's tool name gives way after its reason; its notes may give way only once both are at their least,
      // where a font this wide leaves no room (Linux's are wider than the Mac's).
      const cutOthers = await page.eval<string[]>(`[...document.querySelectorAll(".inbox-recent > li .grow > .row")].flatMap((row) => {
        const cut = (k) => k.scrollWidth - k.getBoundingClientRect().width >= 1;
        const gives = row.querySelector(":scope > .gives"), cap = row.querySelector(":scope > .cap-ref");
        const others = [...row.children].filter((k) => k !== cap && k !== (gives ?? (cap ? null : row.lastElementChild)));
        if (gives) {
          // No room: the reason and the name at their least, the rest whole, and the gaps, are wider than the row.
          const min = (k) => (k ? parseFloat(getComputedStyle(k).minWidth) : 0);
          const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
          const needed = min(gives) + min(cap) + others.reduce((n, k) => n + k.scrollWidth, 0) + gap * (row.children.length - 1);
          if (needed > row.clientWidth + 1) return [];
        }
        return others.filter(cut).map((k) => row.textContent + " › " + k.textContent);
      })`);
      assert.deepEqual(cutOthers, [], "no other part is cut");
      assert.match(row("Build failed", "discarded").text, /discarded$/, "a failed build's note is there, at the row's end");
      assert.match(row("Build failed", "points").text, /12 points$/, "and its charge");
      assert.ok(!row("Set the public address").text.includes("https://"), "the address shows without its https://");
      for (const r of [row("Every idea", ": List tags"), row("Every idea", ": Update idea")]) {
        assert.ok(Math.abs(r.name!.iconOff) <= 0.5, `${r.text}: the tool's icon sits centred on its name (${r.name!.iconOff} px off)`);
      }
      if (PICTURES) {
        writeFileSync(`${PICTURES}-phone-light.png`, await page.shot());
        await page.scheme("dark");
        await new Promise((r) => setTimeout(r, 500));
        writeFileSync(`${PICTURES}-phone-dark.png`, await page.shot());
      }
    } finally {
      await b.close();
    }
  } finally {
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
