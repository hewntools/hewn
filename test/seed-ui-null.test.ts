// SPDX-License-Identifier: AGPL-3.0-or-later
// An Official App's page never puts the text "null" on screen (#663): DOM's append, prepend and replaceChildren write a
// null as the text "null", so no argument handed straight to them may be a `… : null`. A page's own helper that skips
// nulls (el, h) is fine.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SEEDS = join(import.meta.dirname, "..", "seeds");

/** The top-level arguments of the call whose "(" is at `open`, split at commas outside brackets, strings and templates. */
function args(src: string, open: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = open + 1;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) {
        out.push(src.slice(start, i));
        return out;
      }
    } else if (c === "," && depth === 1) {
      out.push(src.slice(start, i));
      start = i + 1;
    }
  }
  return out;
}

test("no Official App hands a null straight to append, prepend or replaceChildren", () => {
  const found: string[] = [];
  for (const id of readdirSync(SEEDS)) {
    const ui = join(SEEDS, id, "ui");
    if (!existsSync(ui)) continue;
    for (const f of readdirSync(ui).filter((x) => x.endsWith(".js"))) {
      const src = readFileSync(join(ui, f), "utf8");
      for (const m of src.matchAll(/\.(append|prepend|replaceChildren)\(/g)) {
        for (const a of args(src, m.index! + m[0].length - 1)) {
          if (/:\s*null\s*$/.test(a.trim())) found.push(`${id}/ui/${f}:${src.slice(0, m.index).split("\n").length}`);
        }
      }
    }
  }
  assert.deepEqual(found, []);
});
