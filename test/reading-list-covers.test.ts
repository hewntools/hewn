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

describe("Reading List: covers by ISBN (#689)", () => {
  let t: ReturnType<typeof setup>;
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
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
      if (url.includes(`/isbn/${FOUND}-M.jpg`)) return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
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
});
