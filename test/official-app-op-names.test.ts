// SPDX-License-Identifier: AGPL-3.0-or-later
// A long operation name on an Official App's page stays inside its card on a phone (a follow-up to #1021). Info's rows
// break a name only after an underscore (a <wbr> there); the Official App's page draws its rows without those, so the
// rule that keeps a name whole mustn't reach them.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser } from "@hewntools/cli/visual.ts";
import { serve, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const browser = findBrowser();
const LONG = "record_sample_watering_for_every_plant_in_the_house";

/** Waits in the page until `expr` is truthy, and returns it. */
const until = (expr: string, ms = 10_000) => `new Promise((done, no) => {
  const end = Date.now() + ${ms};
  const look = () => { let v; try { v = ${expr}; } catch {} if (v) return done(v instanceof Node ? true : v); if (Date.now() > end) return no(new Error("never: " + ${JSON.stringify(expr)})); setTimeout(look, 50); };
  look();
})`;

describe("an Official App's page keeps a long operation name inside its card", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let shelf: string;
  let b: Awaited<ReturnType<typeof launchBrowser>>;
  let port: number;

  before(async () => {
    // A shelf of one: Plant Log, with one operation's name made long (only the page reads it).
    shelf = mkdtempSync(join(tmpdir(), "hewn-op-names-"));
    cpSync(join(SEEDS, "plant-log"), join(shelf, "plant-log"), { recursive: true });
    const file = join(shelf, "plant-log", "app.json");
    const m = JSON.parse(readFileSync(file, "utf8"));
    m.operations[0].name = LONG;
    writeFileSync(file, JSON.stringify(m));
    writeFileSync(join(shelf, "shelf.json"), JSON.stringify({ tools: ["plant-log"] }));
    t = setup();
    server = await serve(t.platform, t.home, { shelfDir: shelf });
    port = (server.address() as AddressInfo).port;
    b = await launchBrowser(browser!);
  });
  after(async () => {
    await b?.close();
    await new Promise((r) => server.close(r));
    t.cleanup();
    rmSync(shelf, { recursive: true, force: true });
  });

  for (const width of [390, 320]) {
    test(`at ${width} px the name breaks inside the card`, async () => {
      const phone = await b.page({ name: `phone${width}`, width, height: 844, mobile: true, scale: 2 });
      await phone.goto(`http://hewn.localhost:${port}/auth?ticket=${t.platform.createWebTicket(USER)}`, 2000);
      await phone.goto(`http://hewn.localhost:${port}/#/new/apps/plant-log`, 1500);
      const name = `[...document.querySelectorAll(".op-row .mono")].find((m) => m.textContent === ${JSON.stringify(LONG)})`;
      await phone.eval(until(name));
      // The text's own box (a Range): the name's box stays the column's width while its text runs past it.
      const m = await phone.eval<{ name: DOMRect; row: DOMRect; card: DOMRect; wrap: string; lines: number }>(
        `(() => { const n = ${name}; const box = (e) => e.getBoundingClientRect().toJSON(); const r = document.createRange(); r.selectNodeContents(n); return { name: r.getBoundingClientRect().toJSON(), row: box(n.closest("li")), card: box(n.closest(".card")), wrap: getComputedStyle(n).overflowWrap, lines: Math.round(r.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)) }; })()`,
      );
      assert.ok(m.name.right <= m.row.right + 0.5, `the name within its row (${m.name.right} > ${m.row.right})`);
      assert.ok(m.name.right <= m.card.right + 0.5, "the name within the card");
      assert.notEqual(m.wrap, "normal", "the name may break inside a word");
      assert.ok(m.lines > 1, "the name takes more than one line");
      assert.deepEqual(phone.errors, []);
    });
  }
});
