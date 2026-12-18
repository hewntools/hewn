// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

type Ctx = { db: DatabaseSync };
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
};

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function book(db: DatabaseSync, bookId: string): BookRow {
  const row = db.prepare("SELECT * FROM books WHERE id = ?").get(bookId) as BookRow | undefined;
  if (!row) throw new Error(`no book with id ${bookId}`);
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

const percent = (b: Pick<BookRow, "page" | "pages">) => (b.pages ? Math.min(100, Math.round((b.page / b.pages) * 100)) : null);

// The cloth a book is bound in, 1 to 6: the same one the tool's own screen gives it (ui/app.js).
function cloth(bookId: string): number {
  let h = 2166136261;
  for (let i = 0; i < bookId.length; i++) h = Math.imul(h ^ bookId.charCodeAt(i), 16777619);
  return ((h >>> 0) % 6) + 1;
}

export const operations = {
  "add_book@1"(input: { title: string; author?: string; pages?: number; status?: "want" | "reading" }, { db }: Ctx) {
    const bookId = newBookId(db, input.title);
    db.prepare("INSERT INTO books (id, title, author, status, pages, added_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      bookId,
      input.title,
      input.author ?? null,
      input.status ?? "want",
      input.pages ?? null,
      new Date().toISOString(),
    );
    return { bookId };
  },

  "set_progress@1"(input: { bookId: string; page: number }, { db }: Ctx) {
    const b = book(db, input.bookId);
    if (b.status === "finished") throw new Error(`"${b.title}" is already finished`);
    const page = b.pages ? Math.min(input.page, b.pages) : input.page;
    db.prepare("UPDATE books SET page = ?, status = 'reading' WHERE id = ?").run(page, b.id);
    return { bookId: b.id, page, percent: percent({ page, pages: b.pages }) };
  },

  "finish_book@1"(input: { bookId: string; rating?: number; date?: string }, { db }: Ctx) {
    const b = book(db, input.bookId);
    const finishedOn = input.date ?? today();
    db.prepare("UPDATE books SET status = 'finished', page = COALESCE(pages, page), rating = ?, finished_on = ? WHERE id = ?").run(
      input.rating ?? null,
      finishedOn,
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
      })),
    };
  },

  "remove_book@1"(input: { bookId: string }, { db }: Ctx) {
    const r = db.prepare("DELETE FROM books WHERE id = ?").run(input.bookId);
    return { removed: Number(r.changes) > 0 };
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
    const [first, ...rest] = reading.map(row);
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
