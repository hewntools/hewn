// SPDX-License-Identifier: AGPL-3.0-or-later
// Text that an agent, an app or another program wrote, as the terminal shows it.

/** Every line break: CR LF, LF, CR, vertical tab, form feed, NEL and the Unicode line and paragraph separators. */
const BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;
/**
 * Control characters (C0, DEL, C1) and format characters (bidi controls, zero-width spaces, tag characters), except a
 * kept "\n" or tab, and the zero-width non-joiner and joiner (U+200C, U+200D): they move no cursor and reorder nothing,
 * and emoji sequences and Persian and Indic words need them.
 */
const HIDDEN = /(?![\n\t\u200C\u200D])[\p{Cc}\p{Cf}]/gu;

/**
 * `s` with nothing in it that the terminal would act on: no control characters (escape, carriage return, bell and the
 * rest) and no format characters (bidi controls, zero-width spaces) but the two joiners. A line break becomes one space, so the text stays on
 * the line Hewn put it on; `lines` keeps it as "\n", for text that is lines by design (an error, a build's
 * transcript). A tab becomes one space too, unless `tabs` keeps it (an app's log lines).
 */
export function printable(s: unknown, keep: { lines?: boolean; tabs?: boolean } = {}): string {
  let out = String(s).replace(BREAK, keep.lines ? "\n" : " ");
  if (!keep.tabs) out = out.replace(/\t/g, " ");
  return out.replace(HIDDEN, "");
}

/**
 * Bytes read as they grow (a build's transcript in `hewn watch`), as the terminal may show them: lines and tabs kept.
 * A character or a CR LF cut between two reads comes out whole; `end` gives what was held back.
 */
export function printableStream(): { write(chunk: Uint8Array): string; end(): string } {
  const text = new TextDecoder();
  let held = "";
  const show = (s: string, last: boolean) => {
    const all = held + s;
    held = !last && all.endsWith("\r") ? "\r" : "";
    return printable(held ? all.slice(0, -1) : all, { lines: true, tabs: true });
  };
  return { write: (chunk) => show(text.decode(chunk, { stream: true }), false), end: () => show(text.decode(), true) };
}
