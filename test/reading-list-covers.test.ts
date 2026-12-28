// SPDX-License-Identifier: AGPL-3.0-or-later
// Reading List's covers come from Open Library's Covers API by ISBN, kept once fetched; a missing one is kept as missing (#689).
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

/** A 1×1 JPEG's first bytes are enough: Hewn keeps what Open Library sends. */
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
const FOUND = "9780141439549";
const MISSING = "9780441478125";
/** One Open Library says is too big: its body isn't read. */
const BIG = "9780306406157";
/** One that doesn't say its size and sends more than the limit: reading stops past it. */
const ENDLESS = "9780262033848";
/** One Open Library answers with an error for. */
const ERRING = "9780131103627";
/** One Open Library never answers for, and one whose picture stops coming: only the time limit ends them. */
const STALLED = "9780132350884";
const STALLED_BODY = "9780596517748";

describe("Reading List: covers by ISBN (#689)", () => {
  let t: ReturnType<typeof setup>;
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  /** Open Library unreachable: every fetch to it fails. */
  let down = false;
  const call = async (operation: string, input: Record<string, unknown>) => (await t.platform.invoke(USER, { capabilityId: "reading-list", operation, input })).result as any;

  before(async () => {
    t = setup();
    await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "reading-list"));
    t.platform.approveGrants(USER, "reading-list");
    // Open Library, as the tool reaches it: a cover for one ISBN, a 404 for the other.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://covers.openlibrary.org/")) return realFetch(input, init);
      asked.push(url);
      if (down) throw new TypeError("fetch failed");
      if (url.includes(`/isbn/${ERRING}-M.jpg`)) return new Response("", { status: 503 });
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const aborted = () => new Promise<never>((_, no) => signal?.addEventListener("abort", () => no(signal.reason), { once: true }));
      if (url.includes(`/isbn/${STALLED}-M.jpg`)) return aborted();
      if (url.includes(`/isbn/${STALLED_BODY}-M.jpg`)) {
        const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); }, pull: () => aborted() });
        return new Response(body, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      // A moment's wait, so two fetches at once both ask before either keeps what came.
      await new Promise((r) => setTimeout(r, 20));
      if (url.includes(`/isbn/${FOUND}-M.jpg`)) return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
      if (url.includes(`/isbn/${ENDLESS}-M.jpg`)) {
        let sent = 0;
        const body = new ReadableStream({ pull(c) { if (sent > 4 * 1024 * 1024) return c.close(); sent += 65536; c.enqueue(new Uint8Array(65536)); } });
        return new Response(body, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      if (url.includes(`/isbn/${BIG}-M.jpg`)) return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(5 * 1024 * 1024) } });
      return new Response("", { status: 404 });
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    t.cleanup();
  });

  test("a book with an ISBN gets its cover once; it's kept and read back", async () => {
    const { bookId } = await call("add_book", { title: "Middlemarch", isbn: "978-0-14-143954-9" });
    assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "not_fetched");
    const first = await call("fetch_cover", { bookId });
    assert.deepEqual(first.cover, { media_type: "image/jpeg", image: JPEG.toString("base64") });
    assert.deepEqual(asked, [`https://covers.openlibrary.org/b/isbn/${FOUND}-M.jpg?default=false`]);
    await call("fetch_cover", { bookId });
    assert.equal(asked.length, 1, "a kept cover isn't fetched again");
    assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "found");
    assert.deepEqual((await call("get_covers", { bookIds: [bookId] })).covers, [{ bookId, media_type: "image/jpeg", image: JPEG.toString("base64") }]);
  });

  test("the book read now shows its cover on the nightstand widget, as on the page: the kept picture, in the frame's markup", async () => {
    const { bookId } = (await call("list_books", {})).books.find((b: any) => b.title === "Middlemarch");
    await call("set_progress", { bookId, page: 12 });
    const data = await call("widget_nightstand", {});
    assert.equal(data.first.image, `data:image/jpeg;base64,${JPEG.toString("base64")}`);
    const drawn = (await t.platform.widget(USER, "reading-list", "nightstand")).view as Record<string, { html: string }>;
    for (const size of ["strip", "small", "medium", "large"]) assert.ok(drawn[size].html.includes(`<img class="art" src="${data.first.image}" alt="">`), size);
    // The drawn cover's title and author give way to the picture.
    assert.ok(!drawn.medium.html.includes("<b>Middlemarch</b>"));
  });

  test("a cover Open Library doesn't have is kept as missing, and isn't asked for again", async () => {
    const { bookId } = await call("add_book", { title: "The Left Hand of Darkness", isbn: MISSING });
    assert.equal((await call("fetch_cover", { bookId })).cover, null);
    await call("fetch_cover", { bookId });
    assert.equal(asked.filter((u) => u.includes(MISSING)).length, 1);
    assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "missing");
    assert.deepEqual((await call("get_covers", { bookIds: [bookId] })).covers, []);
  });

  test("a book without an ISBN has no cover state; a removed book's cover goes with it", async () => {
    const { bookId } = await call("add_book", { title: "Kindred" });
    assert.equal("cover" in (await call("list_books", {})).books.find((b: any) => b.bookId === bookId), false);
    assert.equal((await call("fetch_cover", { bookId })).cover, null);
    const covers = async () => (await t.platform.dataSummary(USER, "reading-list")).tables.covers;
    assert.equal(await covers(), 2);
    await call("remove_book", { bookId: "middlemarch" });
    assert.equal(await covers(), 1);
  });

  test("Undo: restore_book puts a removed book back as it was", async () => {
    await call("add_book", { title: "Piranesi", author: "Susanna Clarke", pages: 272, status: "reading", isbn: "9781526622426" });
    await call("set_progress", { bookId: "piranesi", page: 120 });
    const before = (await call("list_books", {})).books.find((b: any) => b.bookId === "piranesi");
    const { removed, book } = await call("remove_book", { bookId: "piranesi" });
    assert.equal(removed, true);
    assert.deepEqual(await call("restore_book", { book }), { bookId: "piranesi" });
    const after = (await call("list_books", {})).books.find((b: any) => b.bookId === "piranesi");
    // The same book in the same place; its cover was removed with it and is fetched again.
    assert.deepEqual({ ...after, cover: undefined }, { ...before, cover: undefined });
    await assert.rejects(call("restore_book", { book }), /on the list already/);
    assert.deepEqual(await call("remove_book", { bookId: "not-there" }), { removed: false });
  });

  test("two fetches of one cover at once both answer with it, and it's kept once", async () => {
    const covers = async () => (await t.platform.dataSummary(USER, "reading-list")).tables.covers;
    const { bookId } = await call("add_book", { title: "Persuasion", isbn: FOUND });
    const before = await covers();
    const [a, b] = await Promise.all([call("fetch_cover", { bookId }), call("fetch_cover", { bookId })]);
    assert.deepEqual(a.cover, { media_type: "image/jpeg", image: JPEG.toString("base64") });
    assert.deepEqual(b.cover, a.cover);
    assert.equal(await covers(), before + 1);
  });

  test("a new ISBN drops the old one's cover, unless another book has it", async () => {
    const covers = async () => (await t.platform.dataSummary(USER, "reading-list")).tables.covers;
    const { bookId } = await call("add_book", { title: "Emma", isbn: FOUND });
    await call("fetch_cover", { bookId });
    const kept = await covers();
    const persuasion = (await call("list_books", {})).books.find((b: any) => b.title === "Persuasion").bookId;
    await call("set_isbn", { bookId, isbn: MISSING });
    assert.equal(await covers(), kept, "Persuasion still has that ISBN: its cover stays");
    await call("set_isbn", { bookId: persuasion, isbn: null });
    assert.equal(await covers(), kept - 1, "no book has it now: it goes");
  });

  test("Open Library down or erring gets a quiet answer, keeps nothing, and is asked again next time", async () => {
    const { bookId } = await call("add_book", { title: "The C Programming Language", isbn: ERRING });
    assert.deepEqual(await call("fetch_cover", { bookId }), { bookId, cover: null, unavailable: true });
    assert.deepEqual(await call("fetch_cover", { bookId }), { bookId, cover: null, unavailable: true });
    assert.equal(asked.filter((u) => u.includes(ERRING)).length, 2, "nothing is kept: the next call asks again");
    assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "not_fetched");
    const { bookId: other } = await call("add_book", { title: "Design Patterns", isbn: "9780201633610" });
    down = true;
    try {
      assert.deepEqual(await call("fetch_cover", { bookId: other }), { bookId: other, cover: null, unavailable: true });
    } finally {
      down = false;
    }
    assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === other).cover, "not_fetched");
    await call("fetch_cover", { bookId: other });
    assert.equal(asked.filter((u) => u.includes("9780201633610")).length, 2, "once it's back, the next call asks again");
  });

  test("a stalled Open Library ends at the cover's own time limit, well inside the call's, as unavailable", async () => {
    // The limit asked for is kept; a short one stands in for it, so the test doesn't wait 8 seconds.
    const realTimeout = AbortSignal.timeout;
    const limits: number[] = [];
    AbortSignal.timeout = (ms: number) => (limits.push(ms), realTimeout.call(AbortSignal, 50));
    try {
      for (const [title, isbn] of [["Clean Code", STALLED], ["JavaScript: The Good Parts", STALLED_BODY]]) {
        const { bookId } = await call("add_book", { title, isbn });
        const started = Date.now();
        assert.deepEqual(await call("fetch_cover", { bookId }), { bookId, cover: null, unavailable: true }, title);
        assert.ok(Date.now() - started < 5000, `${title} ended at the limit`);
        assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "not_fetched");
      }
    } finally {
      AbortSignal.timeout = realTimeout;
    }
    assert.ok(limits.length >= 2 && limits.every((ms) => ms >= 5000 && ms <= 10_000), `a limit well inside the call's 30 seconds: ${limits}`);
  });

  test("a cover that's too big isn't kept, whether Open Library says its size or not", async () => {
    for (const [title, isbn] of [["Big Book", BIG], ["Endless Book", ENDLESS]]) {
      const { bookId } = await call("add_book", { title, isbn });
      assert.equal((await call("fetch_cover", { bookId })).cover, null);
      assert.equal((await call("list_books", {})).books.find((b: any) => b.bookId === bookId).cover, "missing");
    }
  });
});
