// SPDX-License-Identifier: AGPL-3.0-or-later
// The Docs button: a ? by the Inbox in the top bar. Its first press opens a small menu (Go to Docs, Hide this button);
// once Go to Docs was chosen, a press opens the docs at once. Settings › About shows or hides it. Both are kept in
// this browser, as the appearance is.

import { DOCS_URL, h, menuFrom, pixelGlyph, rowCells } from "../kit.js";
import { PALETTE_GLYPHS } from "./glyphs.js";
import { inboxBtn } from "./inbox.js";

export { docsBtn, docsButtonShown, onDocsButton, openDocs, showDocsButton };

/** "hidden" once the owner hid the button (its menu's Hide this button, or the switch in Settings › About). */
const HIDDEN_KEY = "hewn.docsButton";
/** "1" once Go to Docs was chosen from its menu: the menu has done its work, and a press goes to the docs. */
const USED_KEY = "hewn.docsButtonUsed";

/** The docs, in a new tab. */
const openDocs = () => window.open(DOCS_URL, "_blank", "noopener");

const used = () => localStorage.getItem(USED_KEY) === "1";
const docsButtonShown = () => localStorage.getItem(HIDDEN_KEY) !== "hidden";

const docsBtn = h("button", { type: "button", class: "docs-btn", "aria-label": "Docs", title: "Docs" }, pixelGlyph(rowCells(PALETTE_GLYPHS.question)));

/** What else shows the button's state (the switch in Settings › About): told each time it's drawn. */
const watchers = new Set();
/** Calls `fn(shown)` each time the button is drawn again (shown, hidden, or used once), here or in another tab; returns the way to stop. */
const onDocsButton = (fn) => (watchers.add(fn), () => watchers.delete(fn));

/** The button as it should be: shown or not, and a menu behind it until Go to Docs was chosen once. */
function paint() {
  docsBtn.hidden = !docsButtonShown();
  if (used()) docsBtn.removeAttribute("aria-haspopup");
  else docsBtn.setAttribute("aria-haspopup", "menu");
  for (const fn of watchers) fn(!docsBtn.hidden);
}

/** Shows or hides the button (Settings › About, and the menu's Hide this button). */
function showDocsButton(on) {
  if (on) localStorage.removeItem(HIDDEN_KEY);
  else localStorage.setItem(HIDDEN_KEY, "hidden");
  paint();
}

docsBtn.addEventListener("click", () => {
  if (used()) return openDocs();
  menuFrom(docsBtn, [
    [
      "Go to Docs ↗",
      () => {
        localStorage.setItem(USED_KEY, "1");
        paint();
        openDocs();
      },
      { icon: "docs" },
    ],
    // Hidden, the button can't keep the focus: it goes to the Inbox beside it.
    ["Hide this button", () => (showDocsButton(false), inboxBtn.focus()), { icon: "blank" }],
    { note: "Settings › About shows it again." },
  ]);
});
// Another tab of this Hewn showed or hid it.
window.addEventListener("storage", (e) => (e.key === HIDDEN_KEY || e.key === USED_KEY) && paint());
paint();
