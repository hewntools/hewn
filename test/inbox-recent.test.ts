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
test("the Inbox's Recent on a phone: each row on one line; its last part (a tool's name, an address) ends in an ellipsis, the others stay whole, a tool's icon sits centred (follow-up to #591)", { skip: !binary && "no Chromium-based browser on this machine" }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  try {
    // Three rows too long for a phone: two calls on a tool with a long name (one failed), and the public address.
    await installFrom(t.platform, join(import.meta.dirname, "../seeds/idea-tracker"));
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "list_ideas", input: {} });
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "update_idea", input: {} }).catch(() => {});
    t.platform.setPublicUrl(USER, "https://hewn-at-home.a-rather-long-tunnel-name.example.com");
    t.platform.rename(USER, "idea-tracker", "Every idea I keep meaning to come back to");
    await t.platform.invoke(USER, { capabilityId: "idea-tracker", operation: "list_tags", input: {} });
    const b = await launchBrowser(binary!);
    try {
      const page = await b.page(PHONE);
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/`, 2500);
      await page.eval(`document.querySelector(".inbox-btn").click()`);
      await new Promise((r) => setTimeout(r, 1500));
      await page.eval(`document.fonts.ready.then(() => 1)`);
      await new Promise((r) => setTimeout(r, 1000));
      const out = await page.eval<string>(`JSON.stringify([...document.querySelectorAll(".inbox-recent > li")].map((li) => {
        const row = li.querySelector(".grow > .row"), last = row.lastElementChild, time = li.querySelector(".time");
        const c = row.querySelector(".cap-ref"), icon = c && c.querySelector(".app-icon"), name = c && c.lastElementChild;
        const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const cut = (e) => e.scrollWidth > e.clientWidth;
        return { kids: [], text: row.textContent, rowCut: row.scrollWidth > row.clientWidth, last: last.className || last.tagName, lastCut: cut(last), lastEnding: getComputedStyle(last).textOverflow, name: name && { cut: cut(name), ending: getComputedStyle(name).textOverflow, iconOff: Math.round((mid(icon) - mid(name)) * 10) / 10 }, rowRight: Math.round(row.getBoundingClientRect().right), timeLeft: Math.round(time.getBoundingClientRect().left) };
      }), null, 1)`);
      const rows = JSON.parse(out) as { text: string; rowCut: boolean; lastCut: boolean; lastEnding: string; kids: [string, number, ...unknown[]][]; name: { cut: boolean; ending: string; iconOff: number } | null; rowRight: number; timeLeft: number }[];
      const row = (start: string) => rows.find((r) => r.text.startsWith(start))!;
      for (const r of [row("list_tags"), row("update_idea"), row("Set the public address")]) {
        assert.ok(r, "the row is in Recent");
        assert.equal(r.rowCut, false, `${r.text}: nothing runs past the row`);
        assert.ok(r.rowRight <= r.timeLeft, `${r.text}: the time stays clear of the text`);
        // A tool's name gives way inside its cap-ref (the icon stays); any other last part gives way itself.
        const last = r.name ? { cut: r.name.cut, ending: r.name.ending } : { cut: r.lastCut, ending: r.lastEnding };
        assert.ok(last.cut && last.ending === "ellipsis", `${r.text}: its last part gives way, ending in …`);
      }
      // The parts before the last stay whole: "list_tags" and "on" at their full width.
      const whole = await page.eval<boolean>(`[...document.querySelectorAll(".inbox-recent > li .grow > .row")].every((row) => [...row.children].slice(0, -1).every((k) => k.scrollWidth <= k.clientWidth))`);
      assert.ok(whole, "no part but the last is cut");
      for (const r of [row("list_tags"), row("update_idea")]) {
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
