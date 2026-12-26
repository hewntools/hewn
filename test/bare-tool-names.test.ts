// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool is named with its glyph (design/hewn/DESIGN-SYSTEM.md, Tool screens): in the web client's words, an Official
// tool's name is drawn by capRef or toolRef, never typed into a string, where it shows bare. The E2E's check reads
// every screen it reaches; this one reads the strings of screens it may not reach.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const APP = join(ROOT, "packages/host-workerd/web/app");
const FILES = [...readdirSync(APP).filter((f) => f.endsWith(".js")).map((f) => join(APP, f)), join(ROOT, "packages/host-workerd/web/kit.js")];
const shelf = JSON.parse(readFileSync(join(ROOT, "seeds/shelf.json"), "utf8")).tools as string[];
const tools = shelf.map((id) => JSON.parse(readFileSync(join(ROOT, `seeds/${id}/capability.json`), "utf8")) as { name: string; kind?: string });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A connection is named after its service: only "<name> connection" is the connection ("on GitHub" is the service).
const NAME = new RegExp(`(?<![\\p{L}\\p{N}-])(${tools.map((t) => (t.kind === "connection" ? `${esc(t.name)} connection` : esc(t.name))).join("|")})(?![\\p{L}\\p{N}-])`, "u");
/** Words that can't hold a glyph: what a screen reader says, a tooltip, a placeholder. */
const UNDRAWN = new Set(["aria-label", "title", "alt", "placeholder", "ariaLabel"]);
const DRAWS = new Set(["capRef", "toolRef", "chip"]);

type Lit = { text: string; at: number; call: string | null; key: string | null; compared: boolean };

/**
 * The string literals of a script (quotes and each piece of a template), each with the call it's an argument of, the
 * property it's the value of, and whether it's compared. A tokenizer, not a parser (typescript 7 has no JS API): it
 * knows comments, strings, templates with their ${…} and regular expressions, which is all the web client writes.
 */
function literals(code: string): Lit[] {
  const out: Lit[] = [];
  const stack: { call: string | null; template: boolean }[] = [];
  let last = ""; // the last token that wasn't space or a comment
  let i = 0;
  const callAt = () => [...stack].reverse().find((s) => !s.template)?.call ?? null;
  const keyBefore = (at: number) => /(["']?)([\w-]+)\1\s*:\s*$/.exec(code.slice(Math.max(0, at - 60), at))?.[2] ?? null;
  const comparedAround = (from: number, to: number) => /[!=]==\s*$/.test(code.slice(Math.max(0, from - 8), from)) || /^\s*[!=]==/.test(code.slice(to, to + 8));
  const push = (text: string, from: number, to: number) => out.push({ text, at: from, call: callAt(), key: keyBefore(from), compared: comparedAround(from, to) });
  const template = (start: number) => {
    // From after a backtick or a }: up to the next ${ (pushed, and its expression scanned) or the closing backtick.
    let j = start;
    let text = "";
    while (j < code.length) {
      const c = code[j];
      if (c === "\\") { text += code[j + 1]; j += 2; continue; }
      if (c === "`") { push(text, start - 1, j + 1); return { end: j + 1, open: false }; }
      if (c === "$" && code[j + 1] === "{") { push(text, start - 1, j); return { end: j + 2, open: true }; }
      text += c;
      j++;
    }
    return { end: j, open: false };
  };
  while (i < code.length) {
    const c = code[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && code[i + 1] === "/") { i = code.indexOf("\n", i); if (i < 0) break; continue; }
    if (c === "/" && code[i + 1] === "*") { i = code.indexOf("*/", i + 2) + 2; continue; }
    if (c === "/" && (last === "" || /[(,=:[!&|?{};+\-*%<>~^]$/.test(last) || /^(return|typeof|case|in|of)$/.test(last))) {
      // A regular expression.
      let j = i + 1, cls = false;
      for (; j < code.length && (code[j] !== "/" || cls); j++) {
        if (code[j] === "\\") j++;
        else if (code[j] === "[") cls = true;
        else if (code[j] === "]") cls = false;
      }
      i = j + 1;
      while (/[a-z]/.test(code[i] ?? "")) i++;
      last = "regex";
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, text = "";
      for (; j < code.length && code[j] !== c; j++) {
        if (code[j] === "\\") { text += code[++j]; continue; }
        text += code[j];
      }
      push(text, i, j + 1);
      i = j + 1;
      last = "string";
      continue;
    }
    if (c === "`") {
      const t = template(i + 1);
      i = t.end;
      if (t.open) stack.push({ call: null, template: true });
      last = t.open ? "{" : "string";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      stack.push({ call: c === "(" ? /([\w$.]+)\s*$/.exec(code.slice(Math.max(0, i - 40), i))?.[1]?.split(".").pop() ?? null : callAt(), template: false });
      i++;
      last = c;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      const top = stack.pop();
      i++;
      if (c === "}" && top?.template) {
        const t = template(i);
        i = t.end;
        if (t.open) stack.push({ call: null, template: true });
        last = t.open ? "{" : "string";
        continue;
      }
      last = c;
      continue;
    }
    const word = /^[\w$]+/.exec(code.slice(i, i + 40))?.[0];
    if (word) { i += word.length; last = word; continue; }
    last = c;
    i++;
  }
  return out;
}

/** Strings with an Official tool's name in them that the screen shows as text: file:line and the string. */
function bareNames(file: string, text = readFileSync(file, "utf8")): string[] {
  const lines = text.split("\n");
  const lineOf = (at: number) => text.slice(0, at).split("\n").length;
  return literals(text).flatMap((l) => {
    const m = NAME.exec(l.text);
    if (!m) return [];
    // Drawn by capRef or toolRef; words that can't hold a glyph; a comparison by name.
    if ((l.call && DRAWS.has(l.call)) || (l.key && UNDRAWN.has(l.key)) || l.compared) return [];
    // Marked where it's written, with why: `// bare-name: <why>` on the line or the one above.
    const n = lineOf(l.at);
    if (/\/\/ bare-name: \S/.test(lines[n - 1] ?? "") || /\/\/ bare-name: \S/.test(lines[n - 2] ?? "")) return [];
    return [`${file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file}:${n} "${m[1]}" in ${JSON.stringify(l.text.slice(0, 100))}`];
  });
}

test("the web client names an Official tool with its glyph (capRef, toolRef), never in a string of its own", () => {
  assert.ok(tools.length > 5 && tools.some((t) => t.name === "Get started"), "the Official Tools are read");
  assert.deepEqual(FILES.flatMap((f) => bareNames(f)), []);
});

test("the check catches a bare name and lets a drawn one, an undrawn word, a service and a marked one be", () => {
  const caught = (code: string) => bareNames("x.js", code).map((f) => f.replace(/^x\.js:\d+ /, ""));
  assert.deepEqual(caught(`h("a", {}, "Back to Get started")`), [`"Get started" in "Back to Get started"`]);
  assert.deepEqual(caught("h('p', {}, `Install the GitHub connection, then ${x}`)"), [`"GitHub connection" in "Install the GitHub connection, then "`]);
  assert.deepEqual(caught(`h("a", {}, "Back to ", capRef(gs, "Get started"))`), []);
  assert.deepEqual(caught(`h("section", { "aria-label": "Get started" })`), []);
  assert.deepEqual(caught(`if (name === "Get started") go();`), []);
  assert.deepEqual(caught(`h("p", {}, "Asks npm and GitHub at most twice a day.")`), [], "GitHub here is the service");
  assert.deepEqual(caught(`// bare-name: the eyebrow over its own icon\nh("span", {}, "Get started")`), []);
});

test("a glyph an Official tool's screen draws for another tool (window.hewnCapRef) is that tool's own icon and hue", () => {
  const rows = (id: string) => {
    const grid = Array.from({ length: 5 }, () => Array(5).fill("."));
    const svg = readFileSync(join(ROOT, `seeds/${id}/ui/icon.svg`), "utf8");
    for (const [, x, y, w, h] of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)) for (let j = +y; j < +y + +h; j++) for (let i = +x; i < +x + +w; i++) grid[j][i] = "#";
    return grid.map((r) => r.join("")).join("/");
  };
  const byName = new Map(
    shelf.map((id, i) => {
      const m = JSON.parse(readFileSync(join(ROOT, `seeds/${id}/capability.json`), "utf8")) as { hue: number; saturation?: number };
      return [tools[i].name, { id, hue: m.hue, saturation: (m.saturation ?? 100) / 100 }];
    }),
  );
  let seen = 0;
  for (const id of shelf) {
    let code: string;
    try {
      code = readFileSync(join(ROOT, `seeds/${id}/ui/app.js`), "utf8");
    } catch {
      continue;
    }
    // hewnCapRef("Name", CONST) or hewnCapRef("Name", { ...CONST, size }), with `const CONST = { glyph: "…", hue: N }` in the same
    // file, and `, saturation: S` when the tool's manifest sets one (GitHub and Notion are 0).
    for (const [, name, ref] of code.matchAll(/hewnCapRef\("([^"]+)", (?:\{ \.\.\.)?(\w+)/g)) {
      const def = new RegExp(`const ${ref} = \\{ glyph: "([.#/]+)", hue: (\\d+)(?:, saturation: ([\\d.]+))? \\}`).exec(code);
      const tool = byName.get(name);
      assert.ok(def && tool, `${id}: ${name}'s glyph is a const in the file, and ${name} is an Official tool`);
      assert.deepEqual([def[1], Number(def[2]), def[3] === undefined ? 1 : Number(def[3])], [rows(tool.id), tool.hue, tool.saturation], `${id} draws ${name} with its own glyph, hue and saturation`);
      seen++;
    }
  }
  assert.ok(seen > 0, "an Official tool's screen names another tool with its glyph");
});
