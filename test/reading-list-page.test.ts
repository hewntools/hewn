// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading List's page in a real browser (#842): the page number saves on Enter or when it's left, with nothing that
// says it saved, and one that couldn't save keeps what was typed with Try again; an ISBN is added or changed from ⋯,
// as often as wanted, and the cover follows; Delete from ⋯ asks first. Covers are answered here, so nothing reaches
// Open Library.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findBrowser, launchBrowser, serveCandidate, type Screen } from "@hewntools/cli/visual.ts";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const DESK: Screen = { name: "desk", width: 1100, height: 1000, mobile: false, scale: 1 };
const START_MS = 90_000;
const TEST_MS = START_MS + 90_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An ISBN-13 with a right check digit, from its first 12 digits. */
const isbn13 = (twelve: string) => twelve + String((10 - ([...twelve].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
const A = isbn13("978030640615");
const B = isbn13("978014143960");
const C = isbn13("978006112008");
const D = isbn13("978045152493");

describe("Reading List's page (#842): fields that save as you edit, ISBNs from ⋯, and Delete that asks first", () => {
  const browser = findBrowser();
  const skip = !browser && "no Chromium-based browser on this machine";
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });
  afterEach(() => t.cleanup());
  const call = async (operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId: "reading-list", operation, input })).result as any;
  const books = async () => (await call("list_books")).books as { bookId: string; title: string; page: number; isbn: string | null }[];
  const book = async (title: string) => (await books()).find((b) => b.title === title);
  /** Waits for `read` to give something truthy, for as long as the test may take. */
  const until = async <T>(read: () => Promise<T | null | undefined | false>): Promise<T> => {
    for (;;) {
      const v = await read();
      if (v) return v;
      await sleep(100);
    }
  };

  test("the page saves on Enter and when it's left, a failed save keeps what was typed, an ISBN changes from ⋯ twice with its cover, and Delete asks first", { skip, timeout: TEST_MS }, async () => {
    await installFrom(t.platform, resolve(SEEDS, "reading-list"));
    t.platform.approveGrants(USER, "reading-list");
    const kindred = (await call("add_book", { title: "Kindred", author: "Octavia E. Butler", pages: 300, status: "reading", isbn: A })).bookId;
    await call("set_progress", { bookId: kindred, page: 50 });
    const dune = (await call("add_book", { title: "Dune", pages: 600, status: "reading" })).bookId;
    const circe = (await call("add_book", { title: "Circe", pages: 400, status: "reading" })).bookId;
    const piranesi = (await call("add_book", { title: "Piranesi", pages: 272, status: "reading", isbn: B })).bookId;
    await call("finish_book", { bookId: piranesi, rating: 4 });

    // A cover per ISBN, drawn with the ISBN in it, so the page shows which one it has.
    const cover = async (bookId: string) => {
      const isbn = (await books()).find((b) => b.bookId === bookId)?.isbn;
      return isbn ? { media_type: "image/svg+xml", image: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" data-isbn="${isbn}"/>`).toString("base64") } : null;
    };
    let failNext = false;
    const site = await serveCandidate({
      uiDir: resolve(SEEDS, "reading-list", "ui"),
      manifest: {},
      invoke: async ({ operation, input }) => {
        const op = operation.replace(/@\d+$/, "");
        const i = (input ?? {}) as any;
        if (op === "fetch_cover") return { result: { cover: await cover(i.bookId) } };
        if (op === "get_covers") return { result: { covers: (await Promise.all(i.bookIds.map(async (id: string) => ({ bookId: id, ...(await cover(id)) })))).filter((c: any) => c.image) } };
        if (op === "set_progress" && failNext) {
          failNext = false;
          return { error: "operation_failed", message: "set_progress: the network went away" };
        }
        try {
          return { result: await call(op, i) };
        } catch (e) {
          return { error: "operation_failed", message: (e as Error).message };
        }
      },
    });
    const b = await launchBrowser(browser!, { startTimeoutMs: START_MS });
    try {
      const page = await b.page(DESK);
      const ev = <T>(js: string) => page.eval<T>(js);
      const coverOf = (id: string) => ev<string>(`(() => { const i = document.querySelector('[data-cover="${id}"] img'); return i ? atob(i.src.split(",")[1]) : ""; })()`);
      await page.goto(site.url, 800);
      assert.match(await until(() => coverOf(kindred)), new RegExp(A), "the cover is the ISBN's");

      // Enter: the form is sent, and nothing says it saved.
      await ev(`(() => { const i = document.getElementById("page-${kindred}"); i.value = "120"; i.form.requestSubmit(); })()`);
      await until(async () => (await book("Kindred"))?.page === 120);
      assert.equal(await ev<number>(`document.querySelectorAll(".toast").length`), 0, "no toast says it saved");
      // Left: change runs as the box is left.
      await ev(`(() => { const i = document.getElementById("page-${kindred}"); i.value = "130"; i.dispatchEvent(new Event("change")); })()`);
      await until(async () => (await book("Kindred"))?.page === 130);

      // A save that fails: what was typed stays, the box is red, and Try again sends it again.
      failNext = true;
      await ev(`(() => { const i = document.getElementById("page-${kindred}"); i.value = "200"; i.dispatchEvent(new Event("change")); })()`);
      const failed = await until(() => ev<string>(`(() => { const i = document.getElementById("page-${kindred}"); const e = document.getElementById("page-${kindred}-err"); return e && !e.hidden ? [i.value, i.getAttribute("aria-invalid"), e.textContent].join(" | ") : ""; })()`));
      assert.equal(failed, "200 | true | Couldn't save.Try again");
      assert.equal((await book("Kindred"))?.page, 130);
      await ev(`document.getElementById("page-${kindred}-err").querySelector("button").click()`);
      await until(async () => (await book("Kindred"))?.page === 200);

      // Two cards: a save on one leaves the other as it is, with its failed save and Try again, and a page typed there
      // saves when that box is left.
      failNext = true;
      await ev(`(() => { const i = document.getElementById("page-${dune}"); i.value = "50"; i.dispatchEvent(new Event("change")); })()`);
      await until(() => ev<boolean>(`!document.getElementById("page-${dune}-err").hidden`));
      await ev(`(() => { const i = document.getElementById("page-${kindred}"); i.value = "210"; i.form.requestSubmit(); })()`);
      await until(async () => (await book("Kindred"))?.page === 210);
      await sleep(300);
      assert.equal(
        await ev<string>(`(() => { const i = document.getElementById("page-${dune}"); const e = document.getElementById("page-${dune}-err"); return [i.value, i.getAttribute("aria-invalid"), e.hidden ? "" : e.textContent].join(" | "); })()`),
        "50 | true | Couldn't save.Try again",
        "the other card keeps its failed save",
      );
      await ev(`(() => { const i = document.getElementById("page-${circe}"); i.value = "33"; })()`);
      await ev(`(() => { const i = document.getElementById("page-${kindred}"); i.value = "215"; i.form.requestSubmit(); })()`);
      await until(async () => (await book("Kindred"))?.page === 215);
      await sleep(300);
      assert.equal(await ev<string>(`document.getElementById("page-${circe}").value`), "33", "a page typed in another card stays typed");
      await ev(`document.getElementById("page-${circe}").dispatchEvent(new Event("change"))`);
      await until(async () => (await book("Circe"))?.page === 33);

      // Change ISBN… from the card's ⋯: the new ISBN's cover takes the old one's place.
      const pick = (id: string, label: string) =>
        ev(`(() => { const s = document.getElementById("more-${id}"); s.click(); [...s.parentElement.querySelectorAll(".book-menu button")].find((x) => x.textContent.startsWith(${JSON.stringify(label)})).click(); })()`);
      const box = (id: string) => `document.getElementById("isbn-${id}")`;
      // The box is drawn as the menu closes: wait for it, never read it at once (CI read it before it was there).
      const changeIsbn = async (id: string) => {
        await pick(id, "Change ISBN…");
        return until(() => ev<boolean>(`!!${box(id)}`));
      };
      await changeIsbn(kindred);
      assert.equal(await ev<string>(`${box(kindred)}.value`), A, "the box opens with the ISBN it has");
      await ev(`(() => { const i = ${box(kindred)}; i.value = "${C}"; i.form.requestSubmit(); })()`);
      await until(async () => (await book("Kindred"))?.isbn === C);
      assert.match(await until(async () => ((await coverOf(kindred)).includes(C) ? coverOf(kindred) : "")), new RegExp(C), "the cover follows the new ISBN");
      // Esc puts the box away, and Change ISBN… opens it again, as often as wanted.
      await changeIsbn(kindred);
      await ev(`${box(kindred)}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      assert.equal(await ev<boolean>(`!${box(kindred)}`), true, "Esc closes it");
      await changeIsbn(kindred);
      assert.equal(await ev<boolean>(`!!${box(kindred)}`), true, "a second Change ISBN… opens it");
      await ev(`${box(kindred)}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      assert.equal((await book("Kindred"))?.isbn, C, "Esc saved nothing");

      // A finished book: Change ISBN… from its ⋯, saved as the box is left.
      await changeIsbn(piranesi);
      await ev(`(() => { const i = ${box(piranesi)}; i.value = "${D}"; i.dispatchEvent(new FocusEvent("blur")); })()`);
      await until(async () => (await book("Piranesi"))?.isbn === D);

      // Delete from ⋯ asks first: Cancel keeps the book, Delete takes it, with Undo.
      await pick(dune, "Delete Dune…");
      const asked = await until(() => ev<string>(`(() => { const d = document.getElementById("confirmDlg"); return d.open ? [d.querySelector("h2").textContent, d.querySelector("#cdText").hidden].join(" | ") : ""; })()`));
      assert.equal(asked, "Delete Dune? | true", "a book with nothing beyond its row asks with no second line");
      await ev(`document.getElementById("cdCancel").click()`);
      await sleep(300);
      assert.ok(await book("Dune"), "Cancel keeps it");
      await pick(dune, "Delete Dune…");
      await until(() => ev<boolean>(`document.getElementById("confirmDlg").open`));
      await ev(`document.getElementById("cdOk").click()`);
      await until(async () => !(await book("Dune")));
      assert.match(await until(() => ev<string>(`document.querySelector(".toast")?.textContent ?? ""`)), /^Dune deleted/);
      assert.deepEqual(page.errors, []);
    } finally {
      await b.close();
      await site.close();
    }
  });
});
