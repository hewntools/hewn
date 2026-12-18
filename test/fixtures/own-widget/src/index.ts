// SPDX-License-Identifier: AGPL-3.0-or-later
type Db = { prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): any; all(...p: unknown[]): any[] } };
type Ctx = { db: Db };
const notes = (db: Db) => (db.prepare("SELECT text FROM notes ORDER BY id DESC").all() as { text: string }[]).map((n) => n.text);
export const operations = {
  "add@1": (input: { text: string }, { db }: Ctx) => (db.prepare("INSERT INTO notes (text) VALUES (?)").run(input.text), { count: notes(db).length }),
  // A widget the tool draws: the data its layouts (ui/widgets/) are filled with, and its plain words.
  "widget_notes@1": (_: unknown, { db }: Ctx) => {
    const all = notes(db);
    // A test's way to make a redraw fail after one that worked.
    if (all[0] === "!fail") throw new Error("the notes can't be read");
    return { text: all.length ? `${all.length} notes, the latest: ${all[0]}` : "No notes yet", count: all.length, latest: all[0] ?? "", notes: all.slice(0, 3).map((text) => ({ text })) };
  },
  "widget_count@1": (_: unknown, { db }: Ctx) => ({ template: "stat", value: notes(db).length, caption: "notes" }),
};
