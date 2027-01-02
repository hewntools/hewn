// SPDX-License-Identifier: AGPL-3.0-or-later
// Text that an agent, an app or another program wrote, as the terminal shows it.

/** Every line break: CR LF, LF, CR, vertical tab, form feed, NEL and the Unicode line and paragraph separators. */
const BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;
/** Control characters (C0, DEL, C1) and format characters (bidi controls, zero-width ones), except a kept "\n" or tab. */
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/**
 * `s` with nothing in it that the terminal would act on: no control characters (escape, carriage return, bell and the
 * rest) and no format characters (bidi controls, zero-width ones). A line break becomes one space, so the text stays on
 * the line Hewn put it on; `lines` keeps it as "\n", for text that is lines by design (an error, a build's
 * transcript). A tab becomes one space too, unless `tabs` keeps it (an app's log lines).
 */
export function printable(s: unknown, keep: { lines?: boolean; tabs?: boolean } = {}): string {
  let out = String(s).replace(BREAK, keep.lines ? "\n" : " ");
  if (!keep.tabs) out = out.replace(/\t/g, " ");
  return out.replace(HIDDEN, "");
}
