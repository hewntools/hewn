// SPDX-License-Identifier: AGPL-3.0-or-later
// The copy rules (design/hewn/DESIGN-SYSTEM.md, Content fundamentals and the 0.5.0 smoke test's rules), checked on the
// words of the web client and the Official Apps: the strings of their scripts, and the text and the words of their pages
// (aria-label, title, placeholder, alt). What a script compares, or a one-word string it hands to code (a class, an id,
// a time zone), isn't copy. Where a pattern is right (code, a prompt to a model, mono text), the line says why:
// `// copy-ok: <why>` (in a page, `<!-- copy-ok: <why> -->`) on the line or the one above. Where only the one-sentence
// rule doesn't apply (a fold body, a tooltip), `// copy-ok-sentences: <why>` lifts that rule alone, and every other
// rule still holds.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { literals } from "./copy-strings.ts";

const ROOT = join(import.meta.dirname, "..");
const WEB = join(ROOT, "packages/host-workerd/web");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
/** Not shown to anyone: an app's stand-in data for its own preview (?preview=demo), never in Hewn. */
const NOT_SHOWN = new Set(["seeds/idea-tracker/ui/fake.js"]);
const FILES = [
  ...walk(join(WEB, "app")),
  ...["kit.js", "app.js", "boot.js", "passkey.js", "index.html"].map((f) => join(WEB, f)),
  ...readdirSync(join(ROOT, "seeds")).flatMap((id) => (statSync(join(ROOT, "seeds", id)).isDirectory() && readdirSync(join(ROOT, "seeds", id)).includes("ui") ? walk(join(ROOT, "seeds", id, "ui")) : [])),
].filter((f) => /\.(js|html)$/.test(f) && !NOT_SHOWN.has(relative(ROOT, f)));

/** Words whose 's isn't a thing's: contractions, people, and time. */
const NOT_A_THING = "it|that|what|there|here|who|let|he|she|where|how|one|someone|anyone|everyone|everybody|anybody|nobody|somebody|else|other|another|owner|user|person|people|child|kid|friend|author|maintainer|today|tomorrow|yesterday|tonight|week|month|year|day|night|morning|evening|hour|minute|second";
/** Plurals whose s' isn't a thing's: people, and time. */
const NOT_THINGS = "users|owners|others|people|friends|kids|children|authors|maintainers|days|weeks|months|years|hours|minutes";
const POSSESSIVE = new RegExp(
  `\\b[Ii]ts(?:\\s+[\\p{L}\\p{N}]|\\s+$)` +
    `|(?<![‘'])\\b(?!(?:${NOT_THINGS})['’])\\p{L}+s['’](?=\\s+\\p{L})` +
    `|(?<!\\p{L})(?!(?:${NOT_A_THING})['’]s\\b)\\p{Ll}[\\p{Ll}-]*['’]s\\b`,
  "u",
);

/** A sentence's end followed by another sentence. */
const TWO_SENTENCES = /(?<!\b(?:e\.g|i\.e|etc|vs|incl|approx|Mr|Mrs|Ms|Dr|St|No|a\.m|p\.m)|^\s*\d+|\.\.)[.!?]["”’)]*\s+["“‘(]*\p{Lu}/u;

export const RULES: { name: string; re: RegExp }[] = [
  { name: "a dot separator (layout separates)", re: /·/ },
  // A semicolon in a sentence: followed by a space and a word, or ending a string ("…; " joins).
  { name: "a semicolon", re: /;(?=\s+["“'(]?[\p{L}\p{N}]|\s+$|$)/u },
  { name: "Authorize (the word is Allow)", re: /\bauthori[sz]/i },
  { name: "Hewn's (Hewn is never an owner)", re: /\bHewn['’]s\b/ },
  // A phone's screen lock and Home Screen, and a screen reader, are what they say.
  { name: "screen (the app, or the page of the app)", re: /(?<!\bHome )\bscreens?\b(?! lock| reader)/i },
  { name: "only. (no reassurance)", re: /\bonly\./ },
  { name: "nothing else (no reassurance)", re: /\bnothing else\b/i },
  { name: "null (a field that's null is left out)", re: /\bnull\b/ },
  { name: "an id (sch-…)", re: /\bsch-[\da-f]/ },
  { name: "UTC (your time zone)", re: /\bUTC\b/ },
  // No possessive on a thing (the owner, 2026-12-27): "its X", "Xs' Y", and 's on a word in lower case. A name's is
  // fine ("Ghost's guide", "iPhone's"), people keep theirs (the owner's, users'), a contraction isn't one (it's,
  // that's), and neither is a time phrase (today's brief, two weeks' time). Not caught: a thing in capitals at the start
  // of a label ("Bot's secret"), and a plural cut off by an interpolation (`apps' ${n}`).
  { name: "a possessive on a thing (of or from, or name it)", re: POSSESSIVE },
  // Every line is one sentence (the owner, 2026-12-27): a description, a row's second line, a hint, a notice, a
  // confirm's text, a toast. A sentence ends at . ! or ? before a capital. An abbreviation (e.g., i.e., etc.), a list
  // number at the start ("1. Open") and an ellipsis don't end one. Text across elements in an HTML template string is
  // read as one line (a line and its button). Such a pair, a fold body and a tooltip (where details go) take
  // copy-ok-sentences, which lifts this rule alone.
  { name: "two sentences (one per line, details behind a fold or cut)", re: TWO_SENTENCES },
];

/** Calls and keys whose one-word string is shown: an element's text, a toast, a label. */
const SHOWN_CALLS = new Set(["h", "toast", "capRef", "toolRef", "confirmDialog", "notice"]);
const SHOWN_KEYS = new Set(["text", "title", "label", "message", "aria-label", "ariaLabel", "placeholder", "alt", "textContent", "ok", "cancel"]);
const SHOWN_ATTRS = /\b(?:aria-label|title|placeholder|alt)="([^"]*)"/g;

/** An entity as what it shows where it's one the rules are about (·), else a space. */
const entities = (s: string) => s.replace(/&(?:middot|#183|#x0*b7);/gi, "·").replace(/&#?\w+;/g, " ");
/** A string that is CSS: what a `style` or `cssText` is set to. */
const STYLE_KEYS = new Set(["style", "cssText"]);

/** What a string shows: its own words, without markup, entities, inline CSS or data URLs (each has semicolons of its own). */
function words(text: string, css = false): string[] {
  if (css) return [];
  const attrs = [...text.matchAll(SHOWN_ATTRS)].map((m) => m[1]);
  const shown = text
    .replace(/\bstyle=(["'])[\s\S]*?(?:\1|$)/g, " ")
    .replace(/<\/?[a-z][^>]*>?/gi, " ")
    .replace(/data:[\w/+.-]+;base64,?/g, " ");
  return [entities(shown), ...attrs.map(entities)];
}

type Hit = { file: string; line: number; text: string };

/** Each shown string of a script or a page, with its line. */
function strings(file: string, code: string): Hit[] {
  const lineOf = (at: number) => code.slice(0, at).split("\n").length;
  const fromScript = (js: string, offset: number): Hit[] =>
    literals(js).flatMap((l) => {
      if (l.compared) return [];
      // A one-word string goes to code (a class, an id, a key, a time zone) unless it's what's shown.
      if (/^\S*$/.test(l.text) && !((l.call && SHOWN_CALLS.has(l.call)) || (l.key && SHOWN_KEYS.has(l.key)))) return [];
      return words(l.text, !!l.key && STYLE_KEYS.has(l.key)).map((text) => ({ file, line: lineOf(offset + l.at), text }));
    });
  if (file.endsWith(".js")) return fromScript(code, 0);
  const out: Hit[] = [];
  for (const m of code.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)) out.push(...fromScript(m[2], m.index! + m[1].length));
  const page = code.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--(?! copy-ok)[\s\S]*?-->/g, (x) => x.replace(/[^\n]/g, " "));
  for (const m of page.matchAll(/>([^<]+)</g)) out.push({ file, line: lineOf(m.index! + 1), text: entities(m[1]) });
  for (const m of page.matchAll(SHOWN_ATTRS)) out.push({ file, line: lineOf(m.index!), text: entities(m[1]) });
  return out;
}

type Broken = { file: string; line: number; rule: string; text: string };

/** Strings that break a copy rule: where, the rule, and the string (trimmed, its first 100 characters). */
export function brokenRules(file: string, code: string): Broken[] {
  const lines = code.split("\n");
  const marked = (n: number, re: RegExp) => re.test(lines[n - 1] ?? "") || re.test(lines[n - 2] ?? "");
  const ok = (n: number, r: (typeof RULES)[number]) => marked(n, /copy-ok: \S/) || (r.re === TWO_SENTENCES && marked(n, /copy-ok-sentences: \S/));
  return strings(file, code).flatMap((s) => RULES.filter((r) => r.re.test(s.text) && !ok(s.line, r)).map((r) => ({ file, line: s.line, rule: r.name, text: s.text.trim().slice(0, 100) })));
}
/** The first sentence of an operation description, as Info shows it (kit.js summaryOf, #652). */
const FIRST_SENTENCE = /^[\s\S]+?(?<!\b(?:e\.g|i\.e|etc|vs|cf|incl))[.!?](?=\s|$)/i;

/**
 * What Hewn shows from an Official App beside its page: in Info, the purpose, the first sentence of each operation
 * description and the version notes. On the shelf, the install sheet and the Allow sheet: the listing line, what it
 * keeps and reaches with each finding, the secret card, and each secret description, step and after-save line. And
 * what an app says when it refuses a call: the text of each error its src/ throws, which a page shows under a field or
 * in a toast. Each is checked whole, as one string (an error in a template, piece by piece).
 */
export function seedInfoStrings(root: string): Hit[] {
  return readdirSync(join(root, "seeds")).flatMap((id) => {
    const dir = join(root, "seeds", id);
    const out: Hit[] = [];
    try {
      const file = `seeds/${id}/capability.json`;
      const m = JSON.parse(readFileSync(join(dir, "capability.json"), "utf8")) as {
        purpose?: string;
        operations?: { description?: string }[];
        requires?: { secrets?: { description?: string; steps?: { text?: string }[]; afterSave?: string }[] };
      };
      if (m.purpose) out.push({ file, line: 0, text: m.purpose });
      for (const x of m.requires?.secrets ?? [])
        // A button on the service's own page, in bold in a step, keeps the service's words ("**Authorize hewntools**").
        for (const text of [x.description, ...(x.steps ?? []).map((st) => st.text?.replace(/\*\*[^*]+\*\*/g, "")), x.afterSave]) if (text) out.push({ file, line: 0, text });
      for (const o of m.operations ?? []) if (o.description) out.push({ file, line: 0, text: FIRST_SENTENCE.exec(o.description.trim())?.[0] ?? o.description });
    } catch {}
    try {
      const file = `seeds/${id}/.hub/listing.json`;
      const l = JSON.parse(readFileSync(join(dir, ".hub", "listing.json"), "utf8")) as {
        line?: string;
        versions?: { line?: string }[];
        summary?: { keeps?: string; reaches?: string; findings?: { title?: string; detail?: string }[] };
        secret?: { title?: string; kind?: string; note?: string; where?: unknown; can?: { what?: string }[] };
      };
      const texts = [
        l.line,
        ...(l.versions ?? []).map((v) => v.line),
        l.summary?.keeps,
        l.summary?.reaches,
        ...(l.summary?.findings ?? []).flatMap((f) => [f.title, f.detail]),
        l.secret?.title,
        l.secret?.kind,
        l.secret?.note,
        typeof l.secret?.where === "string" ? l.secret.where : undefined,
        ...(l.secret?.can ?? []).map((c) => c.what),
      ];
      for (const text of texts) if (text) out.push({ file, line: 0, text });
    } catch {}
    for (const name of existsSync(join(dir, "src")) ? readdirSync(join(dir, "src")) : []) {
      if (!/\.(ts|js)$/.test(name) || /\.test\./.test(name)) continue;
      const file = `seeds/${id}/src/${name}`;
      const code = readFileSync(join(dir, "src", name), "utf8");
      for (const m of code.matchAll(THROWN)) {
        const line = code.slice(0, m.index).split("\n").length;
        const body = m[1].slice(1, -1);
        for (const text of m[1][0] === "`" ? body.split(/\$\{[^}]*\}/) : [body]) if (/\p{L}/u.test(text)) out.push({ file, line, text });
      }
    }
    return out;
  });
}
/** An error an app throws, with its text as the first argument, or the second after a status: `new GhostError(401, "…")`. */
const THROWN = /new \w*Error\(\s*(?:[\w.]+,\s*)?("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)/g;
const brokenInfo = (root: string): Broken[] =>
  seedInfoStrings(root).flatMap((s) => RULES.filter((r) => r.re.test(s.text)).map((r) => ({ file: s.file, line: 0, rule: r.name, text: s.text.trim().slice(0, 100) })));

const broken = (file: string, code: string) => brokenRules(file, code).map((b) => `${b.file}:${b.line} ${b.rule} in ${JSON.stringify(b.text)}`);

/**
 * An operation's id where Info shows the owner its description (the first sentence): "How many habits remove_sample_data
 * would delete". Any Official App's ids, as snake_case words: an agent reads the rest, where an id is how it calls one.
 * A one-word id (health, refresh, brief) is an English word too, so only an id with an underscore is looked for.
 */
export function opIdsShown(root: string): string[] {
  const apps = readdirSync(join(root, "seeds"))
    .filter((id) => existsSync(join(root, "seeds", id, "capability.json")))
    .map((id) => ({ id, m: JSON.parse(readFileSync(join(root, "seeds", id, "capability.json"), "utf8")) as { operations?: { name: string; description?: string }[] } }));
  const ids = new Set(apps.flatMap(({ m }) => (m.operations ?? []).map((o) => o.name)));
  return apps.flatMap(({ id, m }) =>
    (m.operations ?? []).flatMap((o) => {
      const first = FIRST_SENTENCE.exec((o.description ?? "").trim())?.[0] ?? o.description ?? "";
      return (first.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []).filter((w) => ids.has(w)).map((w) => `seeds/${id} ${o.name}: ${w}`);
    }),
  );
}

test("Info names no Official App operation by its id: what it does, in words (a button by its label)", () => {
  assert.deepEqual(opIdsShown(ROOT), []);
  const root = mkdtempSync(join(tmpdir(), "copy-ids-"));
  try {
    mkdirSync(join(root, "seeds", "x"), { recursive: true });
    writeFileSync(
      join(root, "seeds", "x", "capability.json"),
      JSON.stringify({ operations: [{ name: "remove_sample_data" }, { name: "sample_rows", description: "How many rows remove_sample_data would delete. The rest names remove_sample_data for agents." }, { name: "list_rows", description: "List rows, as other_app reads them." }] }),
    );
    mkdirSync(join(root, "seeds", "y"));
    writeFileSync(join(root, "seeds", "y", "capability.json"), JSON.stringify({ operations: [{ name: "post", description: "Post one, through list_rows of the other app." }] }));
    assert.deepEqual(opIdsShown(root), ["seeds/x sample_rows: remove_sample_data", "seeds/y post: list_rows"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * What the web client said when the check came in, before the rest of its copy pass (#650), and what the web client
 * and the Official Apps said when the rules of no possessive on a thing and one sentence per line came
 * in: each a file and a string, once for each
 * rule it breaks. A string fixed can come off the list (until it does, the check notes it), and a new one never goes on
 * it. The web client's copy pass (#650) and the Official Apps' sweep empty it, and then #654 is done.
 */
const KNOWN: [file: string, text: string][] = JSON.parse(readFileSync(join(import.meta.dirname, "copy-rules-known.json"), "utf8"));

test("the web client's and the Official Apps' words keep the copy rules", (t) => {
  assert.ok(FILES.length > 60, `the files are read (${FILES.length})`);
  assert.ok(seedInfoStrings(ROOT).length > 400, "what Info shows from the Official Apps is read");
  const found = [...FILES.flatMap((f) => brokenRules(relative(ROOT, f), readFileSync(f, "utf8"))), ...brokenInfo(ROOT)];
  const left = [...KNOWN.map(([file, text]) => `${file} ${JSON.stringify(text)}`)];
  const unknown: string[] = [];
  for (const b of found) {
    const i = left.indexOf(`${b.file} ${JSON.stringify(b.text)}`);
    if (i >= 0) left.splice(i, 1);
    else unknown.push(`${b.file}:${b.line} ${b.rule} in ${JSON.stringify(b.text)}`);
  }
  assert.deepEqual(
    unknown,
    [],
    "copy that breaks a rule. Rewrite it by the rules (design/hewn/DESIGN-SYSTEM.md, Content fundamentals). Where the pattern is right (code, a prompt to a model, mono text), " +
      "say why with `// copy-ok: <why>` on the string's own line or the line just above it (in a page, `<!-- copy-ok: <why> -->`). " +
      "Never add to test/copy-rules-known.json. A listed string that changes must keep none of the rules it broke: changed, it isn't the listed one.",
  );
  // A fixed string's entry is a note, not a failure: pull requests that fix copy would each fail on their next merge of
  // the release. The copy pass that empties the list takes out what's stale.
  // Except a lone separator ("·", ";"): any span of it in that file matches the entry, so one left over lets a new dot
  // through (Info's "· uses ◇ GitHub" went unseen that way, #653). The fix that removes the separator takes the entry off.
  const bare = left.filter((e) => !/[\p{L}\p{N}]/u.test(e.slice(e.indexOf(" "))));
  assert.deepEqual(bare, [], "a lone separator fixed: take its entry off test/copy-rules-known.json, or a new one in that file goes unseen");
  for (const e of left) t.diagnostic(`fixed, can come off test/copy-rules-known.json: ${e}`);
});

test("the check catches each rule in a string or a page, and lets code, markup and a marked line be", () => {
  const caught = (code: string, file = "x.js") => broken(file, code).map((f) => f.replace(/^x\.(js|html):\d+ /, ""));
  for (const [code, rule] of [
    [`h("p", {}, "Added to Home · 21 of 21 tests passed")`, "a dot separator"],
    [`h("span", {}, "·")`, "a dot separator"],
    [`toast("Saved; it runs tomorrow.")`, "a semicolon"],
    ['h("p", {}, `${a}; ${b}`)', "a semicolon"],
    [`h("button", {}, "Authorize")`, "Authorize"],
    [`toast("Authorized")`, "Authorize"],
    [`h("p", {}, "It connects to Hewn's address")`, "Hewn's"],
    [`h("p", {}, "Open its screen")`, "screen"],
    [`h("p", {}, "Secrets go to your Keychain only.")`, "only."],
    [`h("p", {}, "It reads your runs and nothing else.")`, "nothing else"],
    ['h("p", {}, `Last run: null`)', "null"],
    [`h("p", {}, "schedule:sch-ac8d6aa2")`, "an id"],
    [`h("p", {}, "Runs at 09:30 UTC")`, "UTC"],
    [`h("p", {}, "Open its page")`, "a possessive"],
    [`h("p", {}, "Its data is kept.")`, "a possessive"],
    [`h("p", {}, "Its 3 notes are kept.")`, "a possessive"],
    ['h("p", {}, `Its ${n} notes are kept.`)', "a possessive"],
    [`h("p", {}, "Your apps' lines")`, "a possessive"],
    [`h("p", {}, "Paste the bot's secret")`, "a possessive"],
    [`h("p", {}, "Your site’s address")`, "a possessive"],
    [`h("p", {}, "Your apps’ lines")`, "a possessive"],
    [`h("p", {}, "Open the re-run's log")`, "a possessive"],
    [`toast("Couldn't connect. Try again.")`, "two sentences"],
    [`h("p", {}, "Delete it? It can't be undone.")`, "two sentences"],
    [`h("p", {}, "Saved! It runs tomorrow.")`, "two sentences"],
    ['h("p", {}, `${n} apps. Open one`)', "two sentences"],
    [`h("p", {}, "Upgrade to 0.5.0. Then restart")`, "two sentences"],
    [`h("p", {}, "Open “Settings.” Then go")`, "two sentences"],
  ] as const) assert.match(caught(code).join("\n"), new RegExp(`^${rule}`), code);
  // Words that only look like CSS, escapes, entities and a "<" that isn't markup are still read.
  assert.match(caught(`toast("Size: up to 5 MB; an app's file")`).join(), /^a semicolon/);
  assert.match(caught(`h("p", {}, "It runs daily;\\nit stops")`).join(), /^a semicolon/);
  assert.match(caught(`h("p", {}, "Times in UTC\\nfor now")`).join(), /^UTC/);
  assert.match(caught(`h("p", {}, "Done today \\u00b7 2")`).join(), /^a dot separator/);
  assert.match(caught(`h("p", {}, "Up to <5 MB · a zip")`).join(), /^a dot separator/);
  assert.match(caught(`h("p", {}, "Needs your authorization.")`).join(), /^Authorize/);
  assert.match(caught(`<p>Done&middot;2</p>`, "x.html").join(), /^a dot separator/);
  assert.match(caught(`<p>Done today · 2</p>`, "x.html").join(), /^a dot separator/);
  assert.match(caught(`<p>Done. Next</p>`, "x.html").join(), /^two sentences/);
  assert.match(caught(`<button title="Saved. Open it">OK</button>`, "x.html").join(), /^two sentences/);
  assert.match(caught(`<button aria-label="Authorize it">OK</button>`, "x.html").join(), /^Authorize/);
  assert.match(caught(`<script>el.textContent = "Open the screen";</script>`, "x.html").join(), /^screen/);
  // Code: compared, one-word strings handed to code, markup, entities, CSS, data URLs, a page's own script and style.
  for (const code of [
    `if (zone === "UTC") x();`,
    `new Date(d).toLocaleDateString("en", { timeZone: "UTC" })`,
    `JSON.parse(s ?? "null")`,
    `document.getElementById("screen")`,
    `import { a } from "./screen-gate.js";`,
    "const esc = (s) => s.replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\");",
    `el.innerHTML = '<span class="skeleton" style="height: 28px; width: 50%"></span>'`,
    'el.style.cssText = `width:${w}px;--hue:${hue}`',
    'img.src = `data:image/png;base64,${b}`',
    `h("p", {}, "Done today")`,
    'h("div", { style: `height: ${h}px; width: ${w}px` })',
    `h("p", {}, "Add it to your Home Screen, and a screen reader reads it.")`,
    `h("p", {}, "Face ID or the screen lock")`,
    `h("p", {}, "Follow Ghost's guide, so today's brief is sent and it's done, and that's all.")`,
    `h("p", {}, "The owner's note, and someone else's work, kept since yesterday's run")`,
    `h("p", {}, "It’s here, so let’s see what's there and here's why: Claude Code's guide, the iPhone's lock, users' notes, in two weeks' time.")`,
    `h("p", {}, "Open 'Settings' and then Apps")`,
    `h("p", {}, "Pick a style, e.g. Brief, or i.e. Plain, etc. Then more")`,
    `h("p", {}, "1. Open it, then press Done")`,
    `h("p", {}, "Saving… Done, so ask Dr. Lee at 9 a.m. Then go")`,
    `h("p", {}, "Saving... Done")`,
    `h("p", {}, "No brief sent yet, so send one from Daily Brief.")`,
    `// copy-ok: an example of the old words\nh("p", {}, "Open its screen")`,
  ]) assert.deepEqual(caught(code), [], code);
  assert.deepEqual(caught(`<style>a { color: red; }</style><script>if (a === null) b();</script><p>Done&nbsp;today</p>`, "x.html"), []);
  assert.deepEqual(caught(`<!-- copy-ok: an example of the old words -->\n<p>Done · 2</p>`, "x.html"), []);
  // copy-ok-sentences lifts the one-sentence rule alone: a fold body with a semicolon still fails.
  assert.deepEqual(caught(`// copy-ok-sentences: a fold body\nh("p", {}, "It runs at night. It stops at dawn.")`), []);
  assert.deepEqual(caught(`<!-- copy-ok-sentences: a tooltip -->\n<span title="Since May. Added in April."></span>`, "x.html"), []);
  assert.match(caught(`// copy-ok-sentences: a fold body\nh("p", {}, "It runs at night; it stops at dawn. Then more.")`).join("\n"), /^a semicolon/);
});

test("what Hewn shows from an Official App beside its page is checked: Info, the listing, the secret and the errors", () => {
  const root = mkdtempSync(join(tmpdir(), "copy-info-"));
  try {
    mkdirSync(join(root, "seeds", "x", ".hub"), { recursive: true });
    mkdirSync(join(root, "seeds", "x", "src"));
    writeFileSync(
      join(root, "seeds", "x", "src", "index.ts"),
      [
        'if (!name) throw new Error("The plant\'s name is empty.");',
        "if (r.status === 401) throw new XError(401, `${id} keeps its ${n} notes`);",
        'throw new Error("Pick a plant first.");',
      ].join("\n"),
    );
    writeFileSync(
      join(root, "seeds", "x", "capability.json"),
      JSON.stringify({
        purpose: "Keep plants and its notes",
        operations: [{ description: "List a plant's waterings. Its rest, for agents, isn't read." }],
        requires: { secrets: [{ description: "The bot's secret", steps: [{ text: "Copy Ghost's key" }, { text: "Choose **Authorize Ghost** there." }] }] },
      }),
    );
    writeFileSync(join(root, "seeds", "x", ".hub", "listing.json"), JSON.stringify({ versions: [{ line: "Your apps' lines" }, { line: "Find a place by name" }], summary: { findings: [{ title: "A task's text", detail: "Kept" }] }, secret: { kind: "From BotFather · in Telegram" } }));
    assert.deepEqual(
      brokenInfo(root).map((b) => `${b.file} ${b.text}`),
      [
        "seeds/x/capability.json Keep plants and its notes",
        "seeds/x/capability.json The bot's secret",
        "seeds/x/capability.json List a plant's waterings.",
        "seeds/x/.hub/listing.json Your apps' lines",
        "seeds/x/.hub/listing.json A task's text",
        "seeds/x/.hub/listing.json From BotFather · in Telegram",
        "seeds/x/src/index.ts The plant's name is empty.",
        "seeds/x/src/index.ts keeps its",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
