// SPDX-License-Identifier: AGPL-3.0-or-later
// The command palette (⌘K, "/"): tools, places and actions in one search.
import { api, appIcon, caps, enc, fail, h, modal, toast, localStore } from "../kit.js";
import { installFromFileOrLink } from "./install.js";
import { addConnectionSheet } from "./accounts.js";
import { jobPicker } from "./agents.js";
import { applyTheme, isDark, THEME_KEY } from "./appearance.js";
import { connectDialog } from "./connect.js";
import { go, HEWNS_TOOLS, keyHandlers, put, settings, shortcutsDialog } from "./frame.js";
import { btnGlyph, glyphTile, PALETTE_GLYPHS } from "./glyphs.js";
import { closeInbox, toggleInbox } from "./inbox.js";
import { openDocs } from "./docs-button.js";
import { SECTIONS } from "./settings.js";
import { openCapability, openChange } from "./tool-actions.js";
import { addWidgetSheet } from "./widgets.js";

export { commandPalette };

// ---------- the command palette (⌘K, "/"): tools, places and actions in one search ----------

/**
 * Everything the palette offers: tools (open; Change… and Info when you type), connections, places
 * (pages and Settings sections) and actions. Each: [label, group, run, icon?, words?, more?].
 */
async function paletteItems() {
  const [capsMap, hub, { folders, hidden }] = await Promise.all([caps().catch(() => new Map()), api("/hub").catch(() => ({ tools: [] })), api("/home/folders").catch(() => ({ folders: [], hidden: [] }))]);
  // Home's folders (#271): a folder's name finds the tools in it, and each of those rows says the folder at its end.
  // The folder itself is never a row. Only the folders are asked for: Home's whole layout carries every placed
  // widget's last view.
  const folderOf = new Map(folders.flatMap((f) => f.ids.map((id) => [id, f.name])));
  const inFolder = (c) => (folderOf.has(c.id) ? h("span", { class: "small faint palette-folder" }, folderOf.get(c.id)) : null);
  // A tool taken off Home with Edit Home's × says so: search is where it is found then, and its menu puts it back.
  const offHome = new Set(hidden);
  const notOnHome = (c) => offHome.has(c.id) && h("span", { class: "pill" }, "Hidden");
  // A new tool held for the owner too: opening it shows its review card.
  const all = [...capsMap.values()].filter((c) => c.version || c.building || c.held);
  const tools = all.filter((c) => c.kind !== "connection");
  const tile = (key) => glyphTile(PALETTE_GLYPHS[key], 24);
  const place = (label, href, words = "", glyph = "settings") => [label, "Go to", () => go(href), tile(glyph), words];
  const act = (label, fn, words = "", glyph = "plus") => [label, "Do", fn, tile(glyph), words];
  return [
    ...tools.map((c) => [c.name, "Apps", () => openCapability(c).catch(fail), appIcon(c, { size: 24 }), `${c.purpose ?? ""} ${c.id} open ${folderOf.get(c.id) ?? ""}${offHome.has(c.id) ? " hidden" : ""}`, false, notOnHome(c) || inFolder(c)]),
    ...tools.map((c) => [`Change ${c.name}…`, "Apps", () => openChange(c), appIcon(c, { size: 24 }), `${c.id} modify edit`, true]),
    ...tools.map((c) => [`Info for ${c.name}`, "Apps", () => go(`#/c/${enc(c.id)}`), appIcon(c, { size: 24 }), `${c.id} details grants schedules widgets versions`, true]),
    ...all.filter((c) => c.kind === "connection").map((c) => [c.name, "Connections", () => go(`#/c/${enc(c.id)}`), appIcon(c, { size: 24 }), `${c.id} account sign in`]),
    act("New app", () => go("#/new"), "make create build", "plus"),
    act("Install from a file or link…", () => installFromFileOrLink().catch(fail), "install share zip bundle import tool app link url", "install"),
    act("Add a widget", () => addWidgetSheet(), "home", "widget"),
    act("Edit Home", () => (location.hash === "" || location.hash === "#/" ? keyHandlers.get("e")?.() : (go("#/"), setTimeout(() => keyHandlers.get("e")?.(), 600))), "layout arrange widgets", "edit"),
    act("Connect an agent", () => connectDialog(), "claude codex opencode chatgpt mcp", "agent"),
    act("Add a connection", () => addConnectionSheet(), "account service", "link"),
    // Hosted: the host builds; the model is under Settings › AI.
    !settings?.hosted && act("Who builds apps…", () => jobPicker({ thenModel: true }), "builder intake job model", "hammer"),
    act("Back up now", () => api("/backups", { method: "POST" }).then((b) => toast(`Backed up, ${Math.round(b.bytes / 1024)} KB`), fail), "backup", "backup"),
    act(`Switch to ${isDark() ? "light" : "dark"} appearance`, () => {
      const t = isDark() ? "light" : "dark";
      localStore.set(THEME_KEY, t);
      applyTheme(t);
    }, "theme dark light mode", "appearance"),
    act("Keyboard shortcuts", () => shortcutsDialog(), "keys help", "keys"),
    place("Home", "#/", "", "home"),
    place("Inbox", location.hash, "needs you", "bell"),
    place("Activity", "#/activity", "log calls history", "activity"),
    place("Builds", "#/activity?view=builds", "", "hammer"),
    place("Agents", "#/agents", "", "agent"),
    place("Connections", "#/connections", "accounts", "key"),
    ...SECTIONS.map(([k, label]) => place(`Settings › ${label}`, `#/settings/${k}`)),
    place("Settings › AI › Models", "#/settings/ai/models", "provider key budget spend tier", "chip"),
    // The docs, on the docs site in a new tab: the same as the ? by the Inbox, there or not.
    ["Documentation ↗", "Go to", openDocs, tile("book"), "docs help guide how"],
    // Official Tools come last: the ones you don't have yet, each with Install (to its page; nothing installs at once).
    place("Official Apps", HEWNS_TOOLS, "official install tools apps shelf", "plus"),
    ...hub.tools.filter((t) => !t.installed).map((t) => [t.name, "Official Apps", () => go(`${HEWNS_TOOLS}/${enc(t.id)}`), appIcon({ id: t.id, name: t.name, hue: t.icon?.hue ?? undefined, saturation: t.icon?.saturation ?? undefined }, { size: 24 }), `${t.line} ${t.tags.join(" ")} official install`, true, h("span", { class: "btn sm palette-tail" }, btnGlyph("install"), h("span", {}, "Install"))]),
  ]
    .filter(Boolean)
    .map(([label, group, run, icon, words = "", more = false, tail = null]) => ({ label, group, run: label === "Inbox" ? () => toggleInbox() : run, icon, words: `${label} ${words}`.toLowerCase(), more, tail }));
}

/** Whether the palette is on its way (its items being read): a second ⌘K meanwhile opens no second one. */
let opening = false;
/** ⌘K: one search over tools, places and actions. Arrows move, Enter runs, Esc closes. */
async function commandPalette() {
  if (opening) return;
  closeInbox();
  opening = true;
  const items = await paletteItems().finally(() => (opening = false));
  return modal(
    (close) => {
      const input = h("input", { type: "search", class: "palette-input", placeholder: "Search apps, pages and actions", "aria-label": "Search", autofocus: true, autocomplete: "off" });
      const list = h("ul", { class: "palette-list", role: "listbox" });
      let shown = [];
      let at = 0;
      const run = (it) => (close(), setTimeout(() => it.run()));
      const render = () => {
        const q = input.value.trim().toLowerCase();
        const words = q.split(/\s+/).filter(Boolean);
        // Names first ("run" finds Running Log before a tool whose purpose mentions a long run), then the rest;
        // yours first, Official Tools last, however well they match.
        const named = (it) => words.every((w) => it.label.toLowerCase().includes(w));
        const hits = items.filter((it) => (q ? words.every((w) => it.words.includes(w)) : !it.more));
        const ranked = q ? [...hits.filter(named), ...hits.filter((it) => !named(it))] : hits;
        shown = [...ranked.filter((it) => it.group !== "Official Apps"), ...ranked.filter((it) => it.group === "Official Apps")].slice(0, 40);
        at = Math.min(at, Math.max(0, shown.length - 1));
        let group = null;
        put(
          list,
          shown.flatMap((it, i) => [
            it.group !== group && ((group = it.group), h("li", { class: "eyebrow palette-group", role: "presentation" }, it.group)),
            h("li", { class: `palette-item ${i === at ? "active" : ""}`, role: "option", "aria-selected": String(i === at), onclick: () => run(it), onmousemove: () => i !== at && ((at = i), render()) }, it.icon ?? h("span", { class: "palette-dot" }), h("span", { class: "grow" }, it.label), it.tail),
          ]),
          !shown.length && h("li", { class: "muted small palette-empty" }, "Nothing matches."),
        );
        list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
      };
      input.addEventListener("input", () => ((at = 0), render()));
      input.addEventListener("keydown", (e) => {
        // Both arrows wrap (Up on the first goes to the last), as Hewn's menus do; nothing shown, nothing moves.
        if (e.key === "ArrowDown") (e.preventDefault(), shown.length && ((at = (at + 1) % shown.length), render()));
        else if (e.key === "ArrowUp") (e.preventDefault(), shown.length && ((at = (at - 1 + shown.length) % shown.length), render()));
        else if (e.key === "Enter" && shown[at]) (e.preventDefault(), run(shown[at]));
        // At once, typed or not (a search field's own Escape only clears it); not one that cancels an IME composition.
        else if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) (e.preventDefault(), close());
      });
      render();
      return [input, list];
    },
    { width: 560, cls: "palette" },
  );
}
