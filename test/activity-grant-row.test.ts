// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, PHONE } from "@hewntools/cli/visual.ts";
import { installFrom, serve, setup } from "./helpers.ts";

const binary = findBrowser();
test("Activity on a phone: a grant's row is one sentence, the app's glyph and name together in it, spaced as words (#653)", { skip: !binary && "no browser", timeout: 120_000 }, async () => {
  const t = setup();
  const server = await serve(t.platform, t.home);
  const port = (server.address() as AddressInfo).port;
  try {
    // A long app name, so the sentence can't fit a phone's line beside who and when.
    await installFrom(t.platform, join(import.meta.dirname, "../seeds/github"));
    t.platform.rename(USER, "github", "GitHub for the issues I keep an eye on");
    t.platform.setSecret(USER, "github", "GITHUB_TOKEN", "github-token-test-only");
    t.platform.approveGrants(USER, "github");
    const b = await launchBrowser(binary!);
    try {
      const page = await b.page(PHONE);
      await page.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await page.goto(`http://hewn.localhost:${port}/#/activity`, 2500);
      await page.eval(`document.fonts.ready.then(() => 1)`);
      const rows = JSON.parse(
        await page.eval<string>(`JSON.stringify([...document.querySelectorAll(".list.activity > li .says")].map((s) => {
          const c = s.querySelector(".cap-ref"), icon = c && c.querySelector(".app-icon"), name = c && c.lastElementChild;
          const box = (e) => e.getBoundingClientRect();
          return { text: s.textContent, lines: Math.round(box(s).height / parseFloat(getComputedStyle(s).lineHeight)), display: getComputedStyle(s).display,
            together: !!c && Math.abs(box(icon).top + box(icon).height / 2 - (box(name).top + box(name).height / 2)) <= 2, inside: box(s).right <= box(s.closest("li")).right };
        }))`),
      ) as { text: string; lines: number; display: string; together: boolean; inside: boolean }[];
      const row = rows.find((r) => r.text.endsWith("to use the secret"));
      assert.ok(row, `the grant's row is there: ${JSON.stringify(rows.map((r) => r.text))}`);
      assert.equal(row.text, "You allowed GitHub for the issues I keep an eye on to use the secret", "one sentence, spaced as words");
      assert.equal(row.display, "block", "it flows as text, not as a row of parts");
      assert.ok(row.together, "the app's glyph sits on its name's line");
      assert.ok(row.inside, "the sentence stays inside its row");
      assert.ok(row.lines >= 2 && row.lines <= 3, `it wraps as text does, on ${row.lines} lines`);
    } finally {
      await b.close();
    }
  } finally {
    await new Promise((r) => server.close(r));
    t.cleanup();
  }
});
