// SPDX-License-Identifier: AGPL-3.0-or-later
type Db = { prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): any; all(...p: unknown[]): any[] } };
type Ctx = { db: Db };
const items = (db: Db) => (db.prepare("SELECT id, name, done FROM items ORDER BY id").all() as { id: number; name: string; done: number }[]).map((i) => ({ id: i.id, name: i.name, done: !!i.done }));
export const operations = {
  "add@1": (input: { name: string }, { db }: Ctx) => (db.prepare("INSERT INTO items (name) VALUES (?)").run(input.name), { id: items(db).at(-1)!.id }),
  "toggle@1": (input: { id: number }, { db }: Ctx) => {
    db.prepare("UPDATE items SET done = 1 - done WHERE id = ?").run(input.id);
    return { done: !!items(db).find((i) => i.id === input.id)?.done };
  },
  "clear_done@1": (_: unknown, { db }: Ctx) => {
    const removed = items(db).filter((i) => i.done).length;
    db.prepare("DELETE FROM items WHERE done = 1").run();
    return { removed };
  },
  // The data the widget's layout (ui/widgets/list.html) is filled with, and its plain words.
  "widget_list@1": (_: unknown, { db }: Ctx) => {
    const all = items(db);
    const left = all.filter((i) => !i.done).length;
    return { text: all.length ? `${left} of ${all.length} left` : "Nothing on the list", left, count: all.length, items: all.slice(0, 5), first: all[0] ?? null };
  },
};
