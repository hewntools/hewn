// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** What an operation gets: its database, the owner's time zone and language, and `sample` on a sample replay's calls, whose books are marked for Remove sample data (ABI 2.9). */
type Ctx = { db: DatabaseSync; sample?: boolean; timeZone?: string; locale?: string };
type Status = "want" | "reading" | "finished";
type BookRow = {
  id: string;
  title: string;
  author: string | null;
  status: Status;
  pages: number | null;
  page: number;
  rating: number | null;
  finished_on: string | null;
  isbn: string | null;
};

/** Today in the owner's zone (ctx.timeZone): the runtime's own needn't be theirs. */
function today(timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function book(db: DatabaseSync, bookId: string): BookRow {
  const row = db.prepare("SELECT * FROM books WHERE id = ?").get(bookId) as BookRow | undefined;
  if (!row) throw new Error("That book isn't on the list anymore.");
  return row;
}

// Letters NFKD leaves whole: "Søren" is "soren", not "s-ren".
const LETTERS: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

// Readable, stable ids ("middlemarch", "piranesi-2"): easy for agents to say back, and
// predictable enough that sample data can log progress on the books it adds.
function newBookId(db: DatabaseSync, title: string): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[øæœßłđðþı]/g, (c) => LETTERS[c])
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "book";
  const taken = db.prepare("SELECT 1 FROM books WHERE id = ?");
  if (!taken.get(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken.get(`${base}-${n}`)) return `${base}-${n}`;
  return `${base}-${randomUUID().slice(0, 8)}`;
}

// An ISBN as printed, its hyphens and spaces dropped, checked by its check digit: 10 or 13 characters, or null.
export function cleanIsbn(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const s = String(raw).replace(/[\s-]/g, "").toUpperCase();
  const bad = () => new Error("Check the digits of the ISBN.");
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((n, c, i) => n + (c === "X" ? 10 : Number(c)) * (10 - i), 0);
    if (sum % 11) throw bad();
    return s;
  }
  if (/^\d{13}$/.test(s)) {
    const sum = [...s].reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0);
    if (sum % 10) throw bad();
    return s;
  }
  throw bad();
}

// Covers come from Open Library's Covers API, by ISBN, and are kept by ISBN: a missing one is kept as missing (no data).
// Its answer redirects to archive.org's storage, so those hosts are declared too.
const COVER_URL = (isbn: string) => `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
const MAX_COVER_BYTES = 1024 * 1024;
/** The biggest cover a widget shows, in base64 characters (Hewn takes 96 000 of pictures a size): the rest keep the drawn cover. */
const WIDGET_COVER_CHARS = 90_000;
/** How long a cover may take: well inside the 30 seconds a call gets. */
const COVER_TIMEOUT_MS = 8000;
/** A response's body, read until it passes `max` bytes: one past it comes back as nothing (it isn't kept). */
async function readUpTo(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return Buffer.alloc(0);
    }
    chunks.push(Buffer.from(value));
  }
}
type CoverRow = { isbn: string; media_type: string | null; data: string | null };
const coverOf = (db: DatabaseSync, isbn: string) => db.prepare("SELECT isbn, media_type, data FROM covers WHERE isbn = ?").get(isbn) as CoverRow | undefined;
const coverState = (db: DatabaseSync, isbn: string | null): "found" | "missing" | "not_fetched" | null => {
  if (!isbn) return null;
  const c = coverOf(db, isbn);
  return !c ? "not_fetched" : c.data ? "found" : "missing";
};

const percent = (b: Pick<BookRow, "page" | "pages">) => (b.pages ? Math.min(100, Math.round((b.page / b.pages) * 100)) : null);

// The cloth a book is bound in, 1 to 6: the same one the tool's own screen gives it (ui/app.js).
function cloth(bookId: string): number {
  let h = 2166136261;
  for (let i = 0; i < bookId.length; i++) h = Math.imul(h ^ bookId.charCodeAt(i), 16777619);
  return ((h >>> 0) % 6) + 1;
}

export const operations = {
  "add_book@1"(input: { title: string; author?: string; pages?: number; status?: "want" | "reading"; isbn?: string }, { db, sample }: Ctx) {
    const isbn = cleanIsbn(input.isbn);
    const bookId = newBookId(db, input.title);
    db.prepare("INSERT INTO books (id, title, author, status, pages, isbn, added_at, sample) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      bookId,
      input.title,
      input.author ?? null,
      input.status ?? "want",
      input.pages ?? null,
      isbn,
      new Date().toISOString(),
      sample ? 1 : 0,
    );
    return { bookId };
  },

  "set_progress@1"(input: { bookId: string; page: number }, { db, sample }: Ctx) {
    const b = book(db, input.bookId);
    if (b.status === "finished") throw new Error(`"${b.title}" is already finished`);
    const page = b.pages ? Math.min(input.page, b.pages) : input.page;
    // A sample book the owner reads on, finishes or gives an ISBN is theirs from then on: Remove sample data leaves it.
    db.prepare("UPDATE books SET page = ?, status = 'reading', sample = sample AND ? WHERE id = ?").run(page, sample ? 1 : 0, b.id);
    return { bookId: b.id, page, percent: percent({ page, pages: b.pages }) };
  },

  "finish_book@1"(input: { bookId: string; rating?: number; date?: string }, { db, sample, timeZone }: Ctx) {
    const b = book(db, input.bookId);
    const finishedOn = input.date ?? today(timeZone);
    db.prepare("UPDATE books SET status = 'finished', page = COALESCE(pages, page), rating = ?, finished_on = ?, sample = sample AND ? WHERE id = ?").run(
      input.rating ?? null,
      finishedOn,
      sample ? 1 : 0,
      b.id,
    );
    return { bookId: b.id, finishedOn };
  },

  "list_books@1"(input: { status?: Status }, { db }: Ctx) {
    const rows = (
      input.status
        ? db.prepare("SELECT * FROM books WHERE status = ? ORDER BY added_at DESC, rowid DESC").all(input.status)
        : db.prepare("SELECT * FROM books ORDER BY added_at DESC, rowid DESC").all()
    ) as BookRow[];
    return {
      books: rows.map((r) => ({
        bookId: r.id,
        title: r.title,
        status: r.status,
        page: r.page,
        ...(r.author !== null ? { author: r.author } : {}),
        ...(r.pages !== null ? { pages: r.pages } : {}),
        ...(r.rating !== null ? { rating: r.rating } : {}),
        ...(r.finished_on !== null ? { finishedOn: r.finished_on } : {}),
        ...(r.isbn !== null ? { isbn: r.isbn, cover: coverState(db, r.isbn) } : {}),
      })),
    };
  },

  "remove_book@1"(input: { bookId: string }, { db }: Ctx) {
    const was = db.prepare("SELECT * FROM books WHERE id = ?").get(input.bookId) as (BookRow & { added_at: string }) | undefined;
    const r = db.prepare("DELETE FROM books WHERE id = ?").run(input.bookId);
    // Its cover goes with it, unless another book on the list has the same ISBN.
    if (was?.isbn) db.prepare("DELETE FROM covers WHERE isbn = ? AND NOT EXISTS (SELECT 1 FROM books WHERE isbn = ?)").run(was.isbn, was.isbn);
    if (!was || Number(r.changes) === 0) return { removed: false };
    // The book as it was, for restore_book (the page's Undo).
    return {
      removed: true,
      book: {
        bookId: was.id,
        title: was.title,
        status: was.status,
        page: was.page,
        addedAt: was.added_at,
        ...(was.author !== null ? { author: was.author } : {}),
        ...(was.pages !== null ? { pages: was.pages } : {}),
        ...(was.rating !== null ? { rating: was.rating } : {}),
        ...(was.finished_on !== null ? { finishedOn: was.finished_on } : {}),
        ...(was.isbn !== null ? { isbn: was.isbn } : {}),
      },
    };
  },

  // Undo for remove_book: the book back as remove_book gave it, with its id, place, rating and dates.
  "restore_book@1"(input: { book: { bookId: string; title: string; status: Status; page: number; addedAt: string; author?: string; pages?: number; rating?: number; finishedOn?: string; isbn?: string } }, { db }: Ctx) {
    const b = input.book;
    if (db.prepare("SELECT 1 FROM books WHERE id = ?").get(b.bookId)) throw new Error("That book is on the list already.");
    if (!b.title.trim()) throw new Error("A book needs a title.");
    if (b.pages !== undefined && b.page > b.pages) throw new Error("The page is past the last page of the book.");
    db.prepare("INSERT INTO books (id, title, author, status, pages, page, rating, finished_on, added_at, isbn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      b.bookId, b.title.trim(), b.author ?? null, b.status, b.pages ?? null, b.page, b.status === "finished" ? (b.rating ?? null) : null, b.status === "finished" ? (b.finishedOn ?? null) : null, b.addedAt, cleanIsbn(b.isbn ?? null),
    );
    return { bookId: b.bookId };
  },

  "sample_rows@1"(_input: {}, { db }: Ctx) {
    return { rows: (db.prepare("SELECT COUNT(*) AS n FROM books WHERE sample = 1").get() as { n: number }).n };
  },

  "remove_sample_data@1"(_input: {}, { db }: Ctx) {
    const books = Number(db.prepare("DELETE FROM books WHERE sample = 1").run().changes);
    // Their covers go too, unless a book of the owner's has the same ISBN.
    db.prepare("DELETE FROM covers WHERE isbn NOT IN (SELECT isbn FROM books WHERE isbn IS NOT NULL)").run();
    return { removed: books, books };
  },

  "set_isbn@1"(input: { bookId: string; isbn: string | null }, { db, sample }: Ctx) {
    const b = book(db, input.bookId);
    const isbn = cleanIsbn(input.isbn);
    db.prepare("UPDATE books SET isbn = ?, sample = sample AND ? WHERE id = ?").run(isbn, sample ? 1 : 0, b.id);
    // The old ISBN's cover goes with it, unless another book still has that ISBN.
    if (b.isbn && b.isbn !== isbn) db.prepare("DELETE FROM covers WHERE isbn = ? AND NOT EXISTS (SELECT 1 FROM books WHERE isbn = ?)").run(b.isbn, b.isbn);
    return { bookId: b.id, isbn, cover: coverState(db, isbn) };
  },

  "get_covers@1"(input: { bookIds: string[] }, { db }: Ctx) {
    const covers = [];
    for (const bookId of input.bookIds) {
      const row = db.prepare("SELECT isbn FROM books WHERE id = ?").get(bookId) as { isbn: string | null } | undefined;
      const c = row?.isbn ? coverOf(db, row.isbn) : undefined;
      if (c?.data) covers.push({ bookId, media_type: c.media_type!, image: c.data });
    }
    return { covers };
  },

  async "fetch_cover@1"(input: { bookId: string }, { db }: Ctx) {
    const b = book(db, input.bookId);
    if (!b.isbn) return { bookId: b.id, cover: null };
    const kept = coverOf(db, b.isbn);
    if (!kept) {
      let res: Response;
      // Open Library down, erring or stalled: a quiet answer, nothing kept, so the next call asks again. Its own time
      // limit ends well inside the call's, which would otherwise fail the call.
      try {
        res = await fetch(COVER_URL(b.isbn), { signal: AbortSignal.timeout(COVER_TIMEOUT_MS) });
      } catch {
        return { bookId: b.id, cover: null, unavailable: true };
      }
      const now = new Date().toISOString();
      if (res.status === 404) {
        db.prepare("INSERT INTO covers (isbn, media_type, data, fetched_at) VALUES (?, NULL, NULL, ?) ON CONFLICT(isbn) DO NOTHING").run(b.isbn, now);
      } else if (!res.ok) {
        await res.body?.cancel();
        return { bookId: b.id, cover: null, unavailable: true };
      } else {
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
        // One that says it's too big isn't read at all; one that doesn't say is read only up to the limit.
        const said = Number(res.headers.get("content-length") ?? NaN);
        let bytes: Buffer;
        try {
          bytes = said > MAX_COVER_BYTES ? Buffer.alloc(0) : await readUpTo(res, MAX_COVER_BYTES);
        } catch {
          return { bookId: b.id, cover: null, unavailable: true }; // the time limit ran out while the picture came
        }
        const image = /^image\/(jpeg|png|webp|gif)$/.test(type) && bytes.length > 0 && bytes.length <= MAX_COVER_BYTES;
        // Two fetches of one cover at once: the first written stays.
        db.prepare("INSERT INTO covers (isbn, media_type, data, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(isbn) DO NOTHING").run(
          b.isbn,
          image ? type : null,
          image ? bytes.toString("base64") : null,
          now,
        );
      }
    }
    const c = coverOf(db, b.isbn)!;
    return { bookId: b.id, cover: c.data ? { media_type: c.media_type!, image: c.data } : null };
  },

  // Widgets get a read-only database: compute from what's stored, write nothing. This one is drawn by the tool
  // itself: what's returned here fills ui/widgets/nightstand.html, and `text` says it in plain words.
  "widget_nightstand@1"(_input: Record<string, never>, { db }: Ctx) {
    const reading = db.prepare("SELECT * FROM books WHERE status = 'reading' ORDER BY added_at DESC, rowid DESC").all() as BookRow[];
    // Every row has every key, so a book with no author never shows the one above it.
    const row = (b: BookRow) => {
      const p = percent(b);
      const left = b.pages ? b.pages - b.page : null;
      return {
        title: b.title,
        author: b.author ?? "",
        cloth: cloth(b.id),
        counted: p !== null,
        percent: p ?? 0,
        page: b.page,
        left: left === null ? "" : left > 0 ? `${left.toLocaleString("en-US")} ${left === 1 ? "page" : "pages"} to go` : "On the last page",
      };
    };
    const words = (b: BookRow) => `${b.title}${b.author ? ` by ${b.author}` : ""}, ${percent(b) !== null ? `${percent(b)}% read` : `page ${b.page}`}`;
    // The book being read shows its own cover, as on the page: the stored picture, in a data URL (a widget frame loads
    // nothing from outside). One too big for a widget (Hewn takes 96 KB of pictures a size) keeps the drawn cover.
    const imageOf = (b: BookRow) => {
      const c = b.isbn ? coverOf(db, b.isbn) : undefined;
      return c?.data && c.media_type && c.data.length <= WIDGET_COVER_CHARS ? `data:${c.media_type};base64,${c.data}` : "";
    };
    const [first, ...rest] = reading.map(row);
    if (first) Object.assign(first, { image: imageOf(reading[0]) });
    const others = rest.slice(0, 4);
    // The widget's plain words: at most 2000 characters, what Hewn takes (ten long titles would pass it).
    const said = reading.length
      ? `On the nightstand: ${reading.slice(0, 10).map(words).join("; ")}${reading.length > 10 ? `; and ${reading.length - 10} more` : ""}.`
      : "Nothing on the nightstand.";
    return {
      text: said.length > 2000 ? `${said.slice(0, 1999)}…` : said,
      count: reading.length,
      ...(first ? { first } : {}),
      others,
      also: rest.length ? `and ${rest.length} more on the nightstand` : "",
      more: rest.length - others.length,
    };
  },
};
