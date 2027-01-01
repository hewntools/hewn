// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool's actions: its menu, Change…, rename, delete, icon, versions and instructions.
import {
  actorLabel,
  api,
  appIcon,
  bumpIcons,
  capRef,
  caps,
  enc,
  fail,
  glyphCells,
  h,
  hueOf,
  invalidateCaps,
  invalidateDeleted,
  lineAside,
  menuFrom,
  modal,
  opWords,
  pixelGlyph,
  rowCells,
  sheetActions,
  sheetHead,
  switchLine,
  toast,
  verChip,
} from "../kit.js";
import { go, goAfter, goWith, put, routeAgain } from "./frame.js";
import { grantsSheet } from "./grants.js";
import { shareSheet } from "./share.js";
import { toolWidgetsSheet } from "./widgets.js";

export { askFix, askFixLatest, capabilityMenu, changeHref, download, fixButton, iconDialog, inlineRename, instructionsSheet, memoryNotice, menuTitle, moreMenu, openCapability, openChange, fixSuspended, resumeSuspended, rollbackTo, suspendedText, toolActions, wideOnly };

// ---------- tool actions (menu, change, rename, delete, icon, versions) ----------

async function openCapability(c, { guide } = {}) {
  // The tool opens once its sheets are answered, only while the owner is still where they asked for it (hewn #346).
  const goOn = goAfter();
  if (c.building && !c.version) return go(`#/b/${c.building.buildId}`);
  // A change waiting for the owner comes up first, as what a tool asks for does (Later on it opens the tool as it is).
  if (c.held) return go(`#/b/${enc(c.held)}`);
  // Suspended by Hewn: why, and Resume (it opens once resumed), as its Info page says it.
  if (c.suspended) {
    if (!(await suspendedSheet(c))) return;
    c = (await caps(true)).get(c.id) ?? c;
  }
  if (!c.ready && !(await grantsSheet(c.id))) return;
  // `guide`: the guide it was opened from (Get started's ways in, #679), so its back button goes there. Not `from`,
  // which the Change drawer reads as the build to continue from.
  const q = guide ? `?guide=${enc(guide)}` : "";
  goOn(c.ui ? `#/app/${enc(c.id)}${q}` : `#/run/${enc(c.id)}${q}`);
}

// ---------- a tool Hewn suspended (it kept Hewn's tools from responding) ----------

/** What a suspension says, on the tool's Info page and when it's opened. */
const suspendedText = (reason) => `Suspended: ${reason}, and calls, schedules and widgets are refused until you resume it.`;

/** Ask builder to fix: a Change with what happened in the box. */
// copy-ok: a message to the builder, put in the Change box
const fixSuspended = (c) => openChange(c, { m: "It worked for more than 10 seconds without a pause, 3 times within an hour, so it was suspended. Find the code that runs that long without a pause (an endless loop?) and split the work across calls." });

/** Resume: it runs again. Resolves whether it did. */
const resumeSuspended = (c) =>
  api(`/capabilities/${enc(c.id)}/resume`, { method: "POST" }).then(
    () => (invalidateCaps(), toast([capRef(c, c.id), " resumed"]), true),
    (e) => (fail(e), false),
  );

/** Opening a suspended tool: the suspension, with Ask builder to fix and Resume. Resolves true once it's resumed. */
const suspendedSheet = (c) =>
  modal((close) => {
    const resume = h("button", { class: "primary" }, "Resume");
    resume.onclick = async () => {
      resume.disabled = true;
      if (await resumeSuspended(c)) close(true);
      else resume.disabled = false;
    };
    return [sheetHead(appIcon(c, { size: 40 }), c.name, "Suspended"), h("p", { class: "notice danger" }, suspendedText(c.suspended)), sheetActions(h("button", { onclick: () => (close(false), fixSuspended(c)) }, "Ask builder to fix"), resume)];
  }, { width: 480 });

/**
 * Change… always opens the tool with the change drawer beside it (P1): its own UI, or the Run view
 * for a tool without one (P5). `from`: the build whose conversation the intake continues from; `held`:
 * a held change the change is made to; `failed`: a failed build it carries on from; `guide`: the guide it was opened
 * from (Get started), so its back button goes there.
 */
function changeHref(c, { widget, from, held, failed, guide } = {}) {
  const q = new URLSearchParams({ change: "1", ...(widget ? { widget } : {}), ...(from ? { from } : {}), ...(held ? { held } : {}), ...(failed ? { failed } : {}), ...(guide ? { guide } : {}) });
  return `#/${c.ui ? "app" : "run"}/${enc(c.id)}?${q}`;
}
/** Change… from the page itself: `m`, text for the box, and `send`, the owner's own Send, go to the drawer it opens (never in the address). */
const openChange = (c, { m, send, ...o } = {}) => goWith(changeHref(c, o), { target: `change:${c.id}`, text: m, send });

/**
 * "Ask builder to fix this" (V4): a Change to the tool with the failure as text in the box (what
 * ran it, the operation, the error, its input and last log lines), then "Fix it so this works." The
 * owner can edit or cut it; nothing goes until Send.
 */
const fixText = (f) => {
  const label = actorLabel(f.caller);
  const who = /^widget:/.test(f.caller ?? "") ? "A widget" : /^schedule:/.test(f.caller ?? "") ? "A schedule" : /^(user|web|ui:)/.test(f.caller ?? "user") ? "I" : label && label !== f.caller ? label : "An agent";
  const input = f.input && f.input !== "{}" ? `\n\nInput: ${f.input}` : "";
  const logs = f.logs?.length ? `\n\nLast log lines:\n${f.logs.join("\n")}` : "";
  return `${who} ran ${f.operation} and it failed:\n${f.error}${input}${logs}`;
};
const askFix = (c, f) => openChange(c, { m: `${fixText(f)}\n\nFix it so this works.` });
/** The newest recorded failure that matches (Hewn keeps the last ten per tool), else what's known here. */
const askFixLatest = async (c, match, fallback) => askFix(c, (await api(`/capabilities/${enc(c.id)}/failures`).catch(() => [])).find(match) ?? fallback);
const fixButton = (onclick, cls = "sm") => h("button", { class: cls, type: "button", onclick }, "Ask builder to fix this");

/** A tool's actions in a top bar (Info, a version's page): Change…, then `extra` (Share…), and •••. */
function toolActions(c, { rename, extra, version } = {}) {
  // `version`: the version on screen (a version's page), which •••'s Share… opens on, as the bar's own Share… does.
  const more = h("button", { "aria-label": "More", onclick: () => moreMenu(more, c, { rename, version }) }, "•••");
  // On a phone ••• alone, with Change… and Share… inside it, as on the app page (D8).
  return h("div", { class: "glass-bar tool-actions" }, wideOnly(h("a", { href: changeHref(c) }, "Change…")), extra && wideOnly(extra), more);
}

/** A menu beside its button that its new words made wider, back inside the window (a phone's sheet is the window's width). */
const inView = (menu) => {
  const over = menu.getBoundingClientRect().right - (innerWidth - 8);
  if (over > 0 && !menu.classList.contains("sheet")) menu.style.left = `${Math.max(8, parseFloat(menu.style.left) - over)}px`;
};

/**
 * A tool's ••• menu away from Home, opened at once. Show on Home has its line from the start, doing nothing until Home's
 * answer comes; then it is filled in where it is, so nothing in the menu moves or is drawn again under a pointer, a
 * thumb or a screen reader. Its state is kept on the line's own entry, so the menu drawn again (a phone's sheet back from
 * Manage) draws it as it stands. A tool Home has no switch for (one in a folder), or Home not read, leaves the line doing
 * nothing, saying why.
 */
function moreMenu(btn, c, opts) {
  const title = menuTitle(c);
  if (c.kind === "connection") return void menuFrom(btn, capabilityMenu(c, opts), { title });
  let known = null;
  const items = capabilityMenu(c, { ...opts, onHome: false, setOnHome: () => known?.setOnHome(!known.onHome) });
  const entry = items.find((it) => Array.isArray(it) && it[0] === "Show on Home");
  if (!entry) return void menuFrom(btn, items, { title });
  // Changed in place: the line drawn from it reads it when pressed, and a menu drawn again draws it as it now stands.
  const state = entry[2];
  delete state.checked;
  state.disabled = true;
  const menu = menuFrom(btn, items, { title });
  // Pressed again while open: menuFrom closed it.
  if (!menu) return;
  void homeSwitch(c).then((onHome) => {
    const drawn = [...menu.querySelectorAll(".menu-item")].find((b) => b.querySelector("span")?.textContent === "Show on Home");
    // No switch for it (a tool in a folder, or Home not read): the line says why, and goes on doing nothing.
    if (!onHome.setOnHome) return void ((state.aside = onHome.aside), drawn && (lineAside(drawn, onHome.aside), inView(menu)));
    known = onHome;
    delete state.disabled;
    state.checked = onHome.onHome;
    if (drawn) switchLine(drawn, onHome.onHome);
  });
}

/** `el`, shown only where a tool's bar has room for it (not on a phone, where ••• holds it). */
const wideOnly = (el) => (el.classList.add("wide-only"), el);

/**
 * Whether a tool is on Home (Edit Home's × takes it off), and a way to put it back or take it off, for its menu away
 * from Home, where its tile isn't to be seen. Read from Home's folders and hidden tools alone (GET /home carries
 * every widget's last view). Nothing for a connection (never on Home); for a tool in a folder (Edit Home has no × for
 * it), or when Home can't be read, no switch but the words that say so (`aside`).
 */
async function homeSwitch(c) {
  if (c.kind === "connection") return {};
  const read = await api("/home/folders").catch(() => null);
  if (!read?.hidden) return { aside: "Home couldn't be read" };
  if (read.folders.some((f) => f.ids.includes(c.id))) return { aside: "In a folder" };
  return { onHome: !read.hidden.includes(c.id), setOnHome: (on) => setOnHome(c, on).catch(fail) };
}
/**
 * The tool's icon on Home shown or hidden; Hewn keeps the rest of Home, every tool in its place (`showOnHome`). Its
 * toast, when it is taken off, has Undo (the owner's smoke pass, 2026-12-19), which puts it back and says so. The
 * toast outlives the page: if Home is shown when Undo is pressed, it is drawn again once it's done, if the owner is
 * still there, so a Home drawn while the tool was off shows it, and its next save doesn't take it off again. Another
 * page isn't drawn again: a tool's own page would start the running tool anew.
 */
async function setOnHome(c, on, undo = true) {
  await api(`/home/icons/${enc(c.id)}`, { method: "PUT", body: { shown: on } });
  invalidateCaps();
  const back = () => {
    const again = location.hash === "" || location.hash === "#/" ? routeAgain({ once: true }) : () => {};
    return setOnHome(c, true, false).then(() => again());
  };
  toast([capRef(c, c.id), on ? " is on Home again" : " is off Home."], undo && !on ? { undo: back } : {});
}

/**
 * The tool menu (#389, way D), the same on Home, Info and opened tools: the four most used as a row of glyphs; then
 * what arranges Home, where the menu opens on Home; then the least used in one submenu, Manage, in two headed
 * sections; Delete… apart at the end.
 * `change`: what Change does where it isn't a new page (an opened tool's drawer, which keeps the tool where it is).
 * On Home: `moves`, its Earlier and Later (a pair, or nothing); `intoFolder()`, the lines of its Move to folder
 * submenu; `outOfFolder`; `editHome`. `onHome` and `setOnHome`: Show on Home, a switch, with what arranges Home: on
 * while the tool is on Home; away from Home (its page, Info) it is how a hidden tool comes back, as it has no tile there.
 * `version`: the version on screen (a version's page), which Share… opens on; the live one elsewhere.
 */
function capabilityMenu(c, { rename, editHome, onHome, setOnHome, change, moves, intoFolder, outOfFolder, version } = {}) {
  const id = enc(c.id);
  const connection = c.kind === "connection";
  const home = [
    moves,
    intoFolder && { sub: "Move to folder", icon: "folder", items: intoFolder() },
    outOfFolder && ["Move out of folder", outOfFolder, { icon: "folder" }],
    editHome && ["Edit Home", editHome, { icon: "change" }],
    onHome !== undefined && setOnHome && ["Show on Home", () => setOnHome(!onHome), { icon: "home", checked: onHome }],
  ].filter(Boolean);
  const build = [
    !connection && ["Widgets…", () => toolWidgetsSheet(c).catch(fail), { icon: "widgets" }],
    ["Versions", () => go(`#/c/${id}/versions`), { icon: "versions" }],
  ];
  const nameAndShare = [
    rename && ["Rename", rename, { icon: "rename" }],
    ["Set icon…", () => iconDialog(c).catch(fail), { icon: "seticon" }],
    ["Share…", () => shareSheet(c, { version }).catch(fail), { icon: "share" }],
    ["Export data", () => download(`/api/capabilities/${id}/export`), { icon: "export" }],
  ];
  return [
    {
      label: c.name,
      icons: [
        ["open", "Open", () => openCapability(c).catch(fail)],
        ["change", "Change", change ?? (() => openChange(c))],
        ["info", "Info", () => go(`#/c/${id}`)],
        ["activity", "Activity", () => go(`#/activity?app=${id}`)],
      ],
    },
    ...(home.length ? ["-", ...home] : []),
    "-",
    { sub: "Manage", icon: "manage", items: [{ group: "Build", items: build }, { group: "Name and share", items: nameAndShare }] },
    "--",
    ["Delete…", () => deleteDialog(c), { danger: true, icon: "delete" }],
  ];
}

/** What a tool's menu is for, on top of a phone's sheet: its icon and its name. */
const menuTitle = (c) => [appIcon(c, { size: 36 }), h("span", {}, c.name)];

/** Download a file from the API (the session cookie goes along; nothing is opened). */
const download = (href) => {
  const a = h("a", { href, download: "" });
  document.body.append(a);
  a.click();
  a.remove();
};

/** #784 Each reason core gives (`details.reasons`, once each) in plain words. */
const REFUSED = {
  "not-null": "a newer version added something every new entry needs, which older code doesn't fill in",
  rename: "a newer version renamed something, and older code looks for the old name",
  unique: "a newer version allows no duplicates, which older code may write",
};
/**
 * Why a rollback to `version` (its chip, the number the owner sees: an installed app's, or its fork's, #731) was
 * refused, with none of the app's own numbers a fork's chips stand in for: a line that says so, then a list with each
 * reason a newer migration gives, once (REFUSED: "A newer version renamed something, and older code looks for the old
 * name."), and each tool that uses this one with the operations it calls that the version lacks ("◎ Gift Ideas uses
 * Check in, which that version doesn't have.", the steward, #784). Two operations or more are a list of their own
 * under their tool, not a line that runs on. Null when the server gave no reasons apart.
 */
const refusedWords = (c, version, details, all = new Map()) => {
  const reasons = Array.isArray(details?.reasons) ? details.reasons.filter((r) => REFUSED[r]) : [];
  const missing = Array.isArray(details?.missing) ? details.missing : [];
  if (!reasons.length && !missing.length) return null;
  const sentence = (w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}.`;
  const uses = (u) => {
    const ref = capRef(all.get(u.capabilityId) ?? { id: u.capabilityId, name: u.name }, u.capabilityId, { size: 18 });
    const ops = u.operations.map(opWords);
    return ops.length < 2 ? [ref, ` uses ${ops.join("")}, which that version doesn't have.`] : [ref, " uses operations that version doesn't have:", h("ul", { class: "sub-list" }, ops.map((o) => h("li", {}, o)))];
  };
  const items = [...reasons.map((r) => sentence(REFUSED[r])), ...missing.map(uses)];
  return h("div", { class: "refused-words" }, h("div", {}, capRef(c, c.id), " can't go back to ", verChip(version, { of: c }), ":"), h("ul", { class: "sub-list" }, items.map((i) => h("li", {}, i))));
};

/** Roll a tool back to `version` (Undo rolls forward again). A refusal says why in words (refusedWords). */
async function rollbackTo(c, version) {
  const id = enc(c.id);
  const r = await api(`/capabilities/${id}/rollback`, { method: "POST", body: { version } }).catch(async (e) => {
    // The refusal in words, shown by fail (`words`), the tools in it with their glyphs; its message stays the server's.
    const said = refusedWords(c, version, e.data?.details, e.data?.details?.missing?.length ? await caps().catch(() => new Map()) : undefined);
    throw said ? Object.assign(e, { words: said }) : e;
  });
  invalidateCaps();
  toast([capRef(c, c.id), " is back on ", verChip(r.to, { of: c })], {
    // The page shown when Undo is pressed, drawn again once it's done, if the owner is still there: its path, as a tool's
    // page rewrites its query when the drawer opens or closes (replaceState).
    undo: () => {
      const again = routeAgain({ once: true, ignoreQuery: true });
      return api(`/capabilities/${id}/rollback`, { method: "POST", body: { version: r.from } }).then(() => (invalidateCaps(), again()));
    },
  });
  return r;
}

/**
 * The owner's standing rules for building, one per line: for every tool (no `c`), or for one tool.
 * The intake adds to them when the owner states a rule; the builder reads them on every build.
 * Resolves true when saved.
 */
async function instructionsSheet(c) {
  const path = c ? `/capabilities/${enc(c.id)}/instructions` : "/instructions";
  const { lines } = await api(path);
  return modal(
    (close) => {
      const text = h("textarea", { rows: 8, class: "instructions", "aria-label": "Instructions", placeholder: c ? "e.g. Keep it to one page" : "e.g. Swedish copy on every page" }, lines.join("\n"));
      const save = h("button", { type: "button", class: "primary" }, "Save");
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          await api(path, { method: "PUT", body: { text: text.value } });
          toast("Instructions saved");
          close(true);
        } catch (e) {
          save.disabled = false;
          fail(e);
        }
      });
      const hint = c
        ? h("div", { class: "small faint stack-xs" }, h("div", {}, "Write one rule per line for this app."), h("div", {}, "Rules for every app are in ", h("a", { href: "#/settings/ai", onclick: () => close(false) }, "Settings › AI"), "."))
        : h("div", { class: "small faint" }, "One rule per line, for every app you build.");
      setTimeout(() => text.focus());
      return [sheetHead(c ? appIcon(c, { size: 44 }) : null, c ? "Instructions" : "Instructions for building"), h("div", { class: "stack-md" }, text, hint), sheetActions(h("button", { type: "button", onclick: () => close(false) }, "Cancel"), save)];
    },
    { width: 560 },
  );
}

/**
 * A rule the intake proposes, to remember or to drop (rule-proposals.ts): saved only when the owner presses Keep (or
 * Remove, for a rule to drop), once, from this conversation (`session`); Not now saves nothing. Once kept, it's shown
 * as saved, with Undo.
 */
function memoryNotice(what, { scope, text, id }, cap, session) {
  const tool = scope === "tool" ? cap : null;
  const path = tool ? `/capabilities/${enc(tool.id)}/instructions` : "/instructions";
  // A tool is named with its glyph (capRef).
  const ref = tool ? capRef(tool, tool.id, { size: 18 }) : null;
  const where = tool ? [" for ", ref] : [" for every app"];
  const keep = h("button", { type: "button", class: "sm" }, what === "remember" ? "Keep" : "Remove");
  const notNow = h("button", { type: "button", class: "sm ghost" }, "Not now");
  const el = h(
    "div",
    { class: "notice memory-notice" },
    h("span", { class: "grow memory-text" }, what === "remember" ? ["Keep as a rule", ...where, ": "] : ["Remove this rule", ...where, ": "], text),
    h("div", { class: "memory-actions" }, notNow, keep),
  );
  const answer = async (arg) => {
    keep.disabled = notNow.disabled = true;
    try {
      await api(`/instructions/proposals/${enc(id)}/${arg}`, { method: "POST", body: { session } });
    } catch (e) {
      keep.disabled = notNow.disabled = false;
      return fail(e);
    }
    if (arg === "not-now") return dismissed();
    el.classList.add("ok");
    put(el, h("span", { class: "grow memory-text" }, what === "remember" ? ["Saved as a rule", ...(tool ? [" for ", capRef(tool, tool.id, { size: 18 })] : []), ": "] : ["Removed the rule", ...(tool ? [" for ", capRef(tool, tool.id, { size: 18 })] : []), ": "], text), h("div", { class: "memory-actions" }, undo));
  };
  /** Not kept (Not now, or Undo after Keep): neutral, the rule as it is now, nothing to press. */
  const dismissed = () => {
    el.classList.remove("ok");
    el.classList.add("dismissed");
    put(el, h("span", { class: "grow memory-text" }, what === "remember" ? `Not saved: ${text}` : `Kept: ${text}`));
  };
  keep.addEventListener("click", () => answer("keep"));
  notNow.addEventListener("click", () => answer("not-now"));
  const undo = h("button", { type: "button", class: "sm ghost" }, "Undo");
  undo.addEventListener("click", async () => {
    undo.disabled = true;
    try {
      const { lines } = await api(path);
      const next = what === "remember" ? lines.filter((l) => l !== text) : lines.includes(text) ? lines : [...lines, text];
      await api(path, { method: "PUT", body: { text: next.join("\n") } });
      dismissed();
    } catch (e) {
      undo.disabled = false;
      fail(e);
    }
  });
  return el;
}

/** Inline rename: the label becomes an input. Enter saves, Esc cancels. */
function inlineRename(c, labelEl, { onSaved } = {}) {
  const input = h("input", { type: "text", class: "rename", value: c.name, maxLength: 60, "aria-label": `Rename ${c.name}` });
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    input.replaceWith(labelEl);
    if (!save || !name || name === c.name) return;
    try {
      await api(`/capabilities/${enc(c.id)}/rename`, { method: "POST", body: { name } });
      invalidateCaps();
      labelEl.textContent = name;
      c.name = name;
      toast(["Renamed to ", capRef({ ...c, name }, c.id)]);
      onSaved?.(name);
    } catch (e) {
      fail(e);
    }
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  for (const ev of ["click", "pointerdown", "contextmenu"]) input.addEventListener(ev, (e) => e.stopPropagation());
  input.addEventListener("blur", () => finish(true));
  labelEl.replaceWith(input);
  input.focus();
  input.select();
}

async function deleteDialog(c) {
  const goOn = goAfter({ ignoreQuery: true });
  const [detail, all] = await Promise.all([api(`/capabilities/${enc(c.id)}`).catch(() => ({ usedBy: [] })), caps()]);
  const usedBy = detail.usedBy ?? [];
  // The id typed to confirm, as Start over and Delete forever ask.
  const ok = await modal(
    (close) => {
      const typed = h("input", { type: "text", autocomplete: "off", placeholder: c.id, "aria-label": `Type ${c.id} to confirm` });
      const yes = h("button", { class: "danger solid", disabled: true, onclick: () => close(true) }, "Delete");
      typed.addEventListener("input", () => (yes.disabled = typed.value.trim() !== c.id));
      typed.addEventListener("keydown", (e) => e.key === "Enter" && !yes.disabled && close(true));
      setTimeout(() => typed.focus());
      return [
        h("h2", {}, h("span", { class: "title-ref" }, "Delete", h("span", { class: "ref-end" }, capRef(all.get(c.id) ?? c, c.id, { size: 24 }), "?"))),
        h(
          "div",
          { class: "muted dialog-body" },
          usedBy.length
            ? // One sentence a line: who stops working, then that the data is kept.
              [h("div", {}, usedBy.map((u, i) => [i ? ", " : "", capRef(all.get(u.id), u.id)]), usedBy.length > 1 ? " use it and will stop working." : " uses it and will stop working."), h("div", {}, "The data is kept, so you can restore it later.")]
            : "The data is kept, so you can restore it later.",
        ),
        h("label", { class: "field flush" }, h("span", { class: "label" }, "Type ", h("b", {}, c.id), " to confirm"), typed),
        h("div", { class: "actions" }, h("button", { onclick: () => close(false) }, "Cancel"), yes),
      ];
    },
    { width: 440 },
  ).then(Boolean);
  if (!ok) return;
  try {
    await api(`/capabilities/${enc(c.id)}`, { method: "DELETE", body: { confirm: c.id } });
    invalidateDeleted();
    toast(["Deleted ", capRef(c, c.id)], {
      dot: "",
      undo: async () => {
        const again = routeAgain({ once: true, ignoreQuery: true });
        await api(`/capabilities/${enc(c.id)}/restore`, { method: "POST" });
        invalidateDeleted();
        toast(["Restored ", capRef(c, c.id)]);
        again();
      },
    });
    goOn(c.kind === "connection" ? "#/connections" : "#/");
  } catch (e) {
    fail(e);
  }
}

const SEEDS = [".....", ".....", ".....", ".....", "....."];

/** Set icon (N3), a Picker: draw a 5×5 glyph or use an image, pick its hue and saturation, or go back to the default. */
async function iconDialog(c) {
  const id = enc(c.id);
  const cells = await (c.iconKind === "glyph" ? glyphCells(c) : Promise.resolve([]));
  const grid = SEEDS.map((r) => [...r].map(() => false));
  const setGrid = (lit) => {
    for (const r of grid) r.fill(false);
    for (const { x, y } of lit) if (grid[y]?.[x] !== undefined) grid[y][x] = true;
  };
  setGrid(cells);
  let hue = hueOf(c);
  let saturation = Number.isInteger(c.saturation) ? c.saturation : 100;
  let mode = c.iconKind === "image" ? "image" : "glyph";
  // What the owner changed ("icon", "hue", "saturation"): Save stores only those, so a builder's
  // later colour still shows where the owner left it alone. After Use default (`defaulted`), Save
  // first clears the owner's icon, colour and saturation.
  const touched = new Set();
  let defaulted = false;
  const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/svg+xml" });
  file.addEventListener("change", () => touched.add("icon"));
  const status = h("p", { class: "small error" });
  // V3: the icon at the sizes it's seen at (Info, a row, a cap-ref), drawn as you go.
  const previews = [64, 28, 20].map(() => h("span", { class: "icon-preview" }));
  const litCount = h("span", {});
  const satLabel = h("span", {});
  const rows = () => grid.map((r) => r.map((on) => (on ? "#" : ".")).join(""));

  const tileAt = (size) => {
    const tile = h("span", { class: "app-icon", style: { "--size": `${size}px`, "--hue": hue, "--s": saturation / 100 } });
    // The default without a builder's glyph is the monogram.
    if (mode === "glyph" && defaulted && !touched.has("icon") && !grid.flat().some(Boolean)) tile.append(appIcon({ name: c.name }, { size }).firstChild);
    else if (mode === "glyph") tile.append(pixelGlyph(rowCells(rows())));
    else tile.append(appIcon({ ...c, hue, saturation }, { size }).firstChild ?? "");
    return tile;
  };
  const drawPreview = () => {
    [64, 28, 20].forEach((size, i) => put(previews[i], tileAt(size)));
    litCount.textContent = `${grid.flat().filter(Boolean).length} lit.`;
    satLabel.textContent = `Saturation ${saturation}%`;
  };
  const cellButtons = grid.map((r, y) =>
    r.map((_, x) => {
      const b = h("button", { type: "button", "aria-label": `Cell ${x + 1}, ${y + 1}`, "aria-pressed": String(grid[y][x]) });
      b.addEventListener("click", () => ((grid[y][x] = !grid[y][x]), b.setAttribute("aria-pressed", String(grid[y][x])), touched.add("icon"), drawPreview()));
      return b;
    }),
  );
  const editor = h("div", { class: "glyph-editor", role: "group", "aria-label": "Glyph, 5 by 5" }, cellButtons);
  const hueInput = h("input", { type: "range", min: 0, max: 359, value: hue, class: "hue-range", "aria-label": "Colour" });
  hueInput.addEventListener("input", () => ((hue = Number(hueInput.value)), touched.add("hue"), drawPreview()));
  // 0: black or white on grey (a black-and-white brand); 100 is the default; capped at 150 (more turns neon in dark mode).
  const satInput = h("input", { type: "range", min: 0, max: 150, step: 5, value: saturation, class: "hue-range", "aria-label": "Saturation" });
  satInput.addEventListener("input", () => ((saturation = Number(satInput.value)), touched.add("saturation"), drawPreview()));
  const panes = {
    glyph: h("div", { class: "stack-sm icon-draw" }, editor, h("span", { class: "small faint" }, litCount, " 7–17 cells, one simple idea.")),
    image: h("label", { class: "field" }, h("span", { class: "label" }, "Image"), file),
  };
  const body = h("div", {});
  const seg = h("div", { class: "segmented self-center", role: "group", "aria-label": "Icon type" });
  const show = () => {
    put(seg, ...[["glyph", "Draw"], ["image", "Image"]].map(([k, l]) => h("button", { type: "button", "aria-pressed": String(k === mode), onclick: () => ((mode = k), touched.add("icon"), show()) }, l)));
    put(body, panes[mode]);
    drawPreview();
  };
  /** Use default: the builder's glyph, colour and saturation in the preview; Save applies them. */
  const useDefault = async () => {
    try {
      const [m, lit] = await Promise.all([api(`/capabilities/${id}`), glyphCells({ id: c.id, iconUrl: `/api/capabilities/${id}/icon?default=1` })]);
      setGrid(lit);
      cellButtons.forEach((r, y) => r.forEach((b, x) => b.setAttribute("aria-pressed", String(grid[y][x]))));
      hue = hueOf({ id: c.id, hue: m.hue });
      saturation = Number.isInteger(m.saturation) ? m.saturation : 100;
      hueInput.value = hue;
      satInput.value = saturation;
      mode = "glyph";
      defaulted = true;
      touched.clear();
      status.textContent = "";
      show();
    } catch (e) {
      status.textContent = e.message;
    }
  };
  // The tool's page again after Save, while the owner is still on it: Save waits for the icon's requests first.
  const done = (close, again) => (bumpIcons(), invalidateCaps(), close(), again());
  return modal((close) => {
    const save = async () => {
      const again = routeAgain({ once: true });
      try {
        const icon = touched.has("icon");
        if (icon && mode === "glyph" && !grid.flat().some(Boolean)) return (status.textContent = "Light at least one cell.");
        if (icon && mode === "image" && !file.files[0]) return (status.textContent = "Choose an image.");
        const body = {
          ...(touched.has("hue") ? { hue } : {}),
          ...(touched.has("saturation") ? { saturation } : {}),
          ...(icon && mode === "glyph" ? { glyph: rows() } : {}),
          ...(icon && mode === "image"
            ? {
                dataUrl: await new Promise((res, rej) => {
                  const r = new FileReader();
                  r.onload = () => res(r.result);
                  r.onerror = rej;
                  r.readAsDataURL(file.files[0]);
                }),
              }
            : {}),
        };
        if (defaulted) await api(`/capabilities/${id}/icon`, { method: "DELETE" });
        if (Object.keys(body).length) await api(`/capabilities/${id}/icon`, { method: "PUT", body });
        done(close, again);
      } catch (e) {
        status.textContent = e.message;
      }
    };
    show();
    return [
      h("div", { class: "row sheet-head icon-head" }, previews[0], h("div", { class: "grow sheet-title" }, `Icon for ${c.name}`), previews[1], previews[2]),
      seg,
      body,
      // Both sliders the same width: the colour's sits in the same frame, without a mark.
      h("label", { class: "field" }, h("span", { class: "label" }, "Colour"), h("span", { class: "range-mark no-mark" }, hueInput)),
      // The mark under the slider: where the default (100%) is.
      h("label", { class: "field" }, h("span", { class: "label" }, satLabel), h("span", { class: "range-mark", style: { "--at": 100 / 150 }, "data-mark": "100%" }, satInput)),
      status,
      h(
        "div",
        { class: "actions flush between" },
        h("button", { class: "ghost", onclick: useDefault }, "Use default"),
        h("span", { class: "row tight" }, h("button", { onclick: () => close() }, "Cancel"), h("button", { class: "primary", onclick: save }, "Save")),
      ),
    ];
  }, { width: 480 });
}
