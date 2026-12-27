// SPDX-License-Identifier: AGPL-3.0-or-later
// The string literals of the web client's and the Official Apps' scripts, for the checks that read their words
// (bare-tool-names.test.ts, copy-rules.test.ts).

/** What a backslash escape stands for: \n, \t, \xXX, \uXXXX and \u{…} decoded, anything else as itself. Its length in the code too. */
function unescape(code: string, at: number): [string, number] {
  const c = code[at + 1];
  const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };
  if (c in simple) return [simple[c], 2];
  const hex = c === "x" ? /^[\da-f]{2}/i.exec(code.slice(at + 2)) : c === "u" ? /^(?:[\da-f]{4}|\{[\da-f]+\})/i.exec(code.slice(at + 2)) : null;
  if (hex) return [String.fromCodePoint(parseInt(hex[0].replace(/[{}]/g, ""), 16)), 2 + hex[0].length];
  if (c === "\n") return ["", 2]; // a line continuation
  return [c ?? "", 2];
}

export type Lit = { text: string; at: number; call: string | null; key: string | null; compared: boolean };

/**
 * The string literals of a script (quotes and each piece of a template), each with the call it's an argument of, the
 * property it's the value of, and whether it's compared. A tokenizer, not a parser (typescript 7 has no JS API): it
 * knows comments, strings, templates with their ${…} and regular expressions, which is all the web client writes.
 */
export function literals(code: string): Lit[] {
  const out: Lit[] = [];
  const stack: { call: string | null; template: boolean; key?: string | null }[] = [];
  let last = ""; // the last token that wasn't space or a comment
  let i = 0;
  const callAt = () => [...stack].reverse().find((s) => !s.template)?.call ?? null;
  const keyBefore = (at: number) => /(["']?)([\w-]+)\1\s*:\s*$/.exec(code.slice(Math.max(0, at - 60), at))?.[2] ?? null;
  const comparedAround = (from: number, to: number) => /[!=]==\s*$/.test(code.slice(Math.max(0, from - 8), from)) || /^\s*[!=]==/.test(code.slice(to, to + 8));
  const push = (text: string, from: number, to: number, key = keyBefore(from)) => out.push({ text, at: from, call: callAt(), key, compared: comparedAround(from, to) });
  // Every piece of a template is the value of the key the template is (`style: \`…${x}…\``).
  const template = (start: number, key: string | null) => {
    // From after a backtick or a }: up to the next ${ (pushed, and its expression scanned) or the closing backtick.
    let j = start;
    let text = "";
    while (j < code.length) {
      const c = code[j];
      if (c === "\\") { const [t, n] = unescape(code, j); text += t; j += n; continue; }
      if (c === "`") { push(text, start - 1, j + 1, key); return { end: j + 1, open: false }; }
      if (c === "$" && code[j + 1] === "{") { push(text, start - 1, j, key); return { end: j + 2, open: true }; }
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
        if (code[j] === "\\") { const [t, n] = unescape(code, j); text += t; j += n - 1; continue; }
        text += code[j];
      }
      push(text, i, j + 1);
      i = j + 1;
      last = "string";
      continue;
    }
    if (c === "`") {
      const key = keyBefore(i);
      const t = template(i + 1, key);
      i = t.end;
      if (t.open) stack.push({ call: null, template: true, key });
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
        const t = template(i, top.key ?? null);
        i = t.end;
        if (t.open) stack.push({ call: null, template: true, key: top.key });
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
