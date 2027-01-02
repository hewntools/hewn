// SPDX-License-Identifier: AGPL-3.0-or-later
// Review of an agent's change: what's new, and what else changes.
import { hitlTag, actorLabel, ago, andList, api, builderLabel, capRef, dependencyRef, h, oneStop, opWords, pixelGlyph, requestRows, restOf, rowCells, summaryOf, withCode } from "../kit.js";
import { put } from "./frame.js";
import { grantRow, grantText, hostOf, inSentence, perCall, providerKeyBlock, secretLabel, settingLabel, settingRow, tierModel, wontRun } from "./grants.js";
import { privateHost } from "./hosts.js";
import { titleCase, usd } from "./models.js";
import { glyphTile, PALETTE_GLYPHS } from "./glyphs.js";
import { connectionReason, hitlOffParts, hitlReasonParts } from "./review-words.js";

export { changeList, reviewAllow, reviewAsks, reviewChanges, reviewOp, reviewReading, reviewRequest, reviewTitle, reviewWarnings, warnedWords, warningsAsk };

// ---------- review of agents' changes ----------

const EFFECT = { read: ["Reads", "read", "accent"], write: ["Changes", "change", "warn"], destructive: ["Deletes", "delete", "danger"] };
/** "export_all@1" → "export all"; later versions say so. */
const opLabel = (key) => {
  const [name, v] = key.split("@");
  return `${name.replace(/_/g, " ")}${v && v !== "1" ? ` (v${v})` : ""}`;
};

/** "Claude Code wants to add “export all” to <Reading Log>" (the tool as a cap-ref). */
function reviewTitle(b, all) {
  const who = actorLabel(b.requestedBy, all);
  const ref = capRef(all.get(b.capabilityId), b.capabilityId);
  // A fix you asked for of a held change's warnings: held again, for you to allow.
  if (b.request?.fixOf) return h("span", { class: "title-ref" }, b.kind === "create" ? "The builder fixed the warnings in a new app, " : "The builder fixed the warnings in ", ref);
  // A review of all of a tool (#845, `whole`) lists every operation as new: the title stays a change's, naming none.
  const ops = b.review.whole ? [] : b.review.newOperations.map((o) => `“${opLabel(o.key)}”`);
  // A new tool: everything in it is new.
  if (b.kind === "create") return h("span", { class: "title-ref" }, b.builder === "submitted" ? `${who} wrote a new app, ` : `${who} asked for a new app, `, ref);
  // A change the agent wrote itself (submitted) says so; else it asked Hewn's builder for it.
  if (b.builder === "submitted") return h("span", { class: "title-ref" }, ops.length ? [`${who} wrote a change that adds ${andList(ops)} to `, ref] : [`${who} wrote a change to `, ref]);
  // The owner's own change, held (#845): "You asked for a change to ◎ X".
  if (who === "You") return h("span", { class: "title-ref" }, ops.length ? [`You asked to add ${andList(ops)} to `, ref] : ["You asked for a change to ", ref]);
  return h("span", { class: "title-ref" }, ops.length ? [`${who} wants to add ${andList(ops)} to `, ref] : [`${who} wants to change `, ref]);
}

/** One new operation: what agents can do with it, what it takes and (full view) what it returned in its tests. */
function reviewOp(o, { full }) {
  const [pill, kindVerb, tone] = EFFECT[o.sideEffect] ?? EFFECT.write;
  // A hitl operation (ABI 2.9) runs for an agent only once the owner says yes: its tag follows the kind.
  const verb = o.hitl ? "ask you to run" : kindVerb;
  const takes = o.inputs ? (o.inputs.length ? `takes ${o.inputs.join(", ")}` : "no input") : null;
  return h(
    "div",
    { class: "stack-sm" },
    h("div", { class: "row tight wrap" }, h("span", { class: `pill ${tone}` }, pill), o.hitl && hitlTag({ start: true }), h("span", { class: "strong" }, `Agents can then ${verb}: `, h("span", { class: "muted" }, withCode(summaryOf(o.description))))),
    // Descriptions are written for agents, often a long paragraph: the first sentence above, the rest folded.
    restOf(o.description) && h("details", { class: "small review-more" }, h("summary", {}, "Full description"), h("p", { class: "muted pre-line" }, withCode(restOf(o.description)))),
    h("div", { class: "small faint" }, h("span", { class: "mono" }, o.key), takes && `, ${takes}`),
    full && (o.example ? [h("div", { class: "eyebrow" }, "What it returned in the tests"), h("pre", { class: "small review-example" }, o.example)] : o.inputs && h("div", { class: "small muted" }, "No test shows what it returns.")),
  );
}

const MOVED = "The app was rolled back, changed or deleted while this was built, so it waits for you.";

/**
 * Held in Auto Mode: what it asks for that waits for you (new access, new or changed settings), that the tool changed
 * under it, that the tool acts in your name (#845: it has HITL operations, or can use another app's), or that it's a
 * connection. Nothing otherwise.
 */
function reviewAsks(r, b, all) {
  // A change that takes HITL off an operation names it first, in the danger colour (#1015).
  const off = hitlOffParts(r);
  // One child in the notice (a flex row): its lines stack beside the notice's mark.
  const offBlock = off && h("div", { class: "notice danger review-hitl-off" }, h("div", {}, h("div", {}, off.line.map((p) => (typeof p === "string" ? p : h("strong", {}, opWords(p.op))))), off.list && h("ul", { class: "sub-list" }, off.list.map((op) => h("li", {}, h("strong", {}, opWords(op)))))));
  const why = reviewReasons(r, b, all);
  return offBlock ? [offBlock, why] : why;
}

/** Why it waits: `reviewAsks` without the lines on HITL taken off. */
function reviewReasons(r, b, all) {
  const a = r.asks;
  // With One Allow, the rows below name them: here only why it waits.
  const named = (list) => (r.allow ? "" : ` (${list.join(", ")})`);
  const what = a && [a.grants.length && `new access${named(a.grants)}`, a.settings.length && `${a.settings.length === 1 ? "a new or changed setting" : "new or changed settings"}${named(a.settings)}`].filter(Boolean);
  const lines = [what?.length && `It asks for ${andList(what)}, which waits for you${r.allow ? ": they're below" : ""}.`, r.moved && MOVED].filter(Boolean);
  // The app named as everywhere, with its glyph; a connection as "the ◎ GitHub connection".
  const c = b && all?.get(b.capabilityId);
  const appNamed = (the = "the ") => (c?.kind === "connection" ? [the, capRef(c, b.capabilityId), " connection"] : [capRef(c, b.capabilityId)]);
  const parts = b && hitlReasonParts(r, b.kind);
  const hitlLine = parts && h("div", { class: "small muted" }, ...parts.flatMap((p) => (typeof p === "string" ? [p] : appNamed(`${p.app} `))));
  // All of it waits (#845, `whole`): that line in place of the others (what it asks for is in the rows below), with the
  // one that the app moved under it.
  if (r.whole && hitlLine) return r.moved ? [hitlLine, h("div", { class: "small muted" }, MOVED)] : hitlLine;
  // A connection's change always waits: that line in place of the HITL one, which it covers.
  const conn = b && connectionReason(r, b.kind);
  const hitl = conn ? h("div", { class: "small muted" }, conn) : hitlLine;
  if (!lines.length) return hitl || null;
  const rest = h("div", { class: "small muted" }, lines.join(" "));
  return hitl ? [hitl, rest] : rest;
}

/**
 * One Allow (`review.allow`), as the Authorize sheet asks it, with its rows (the same components and words): a field
 * per setting (its suggested value in it), then a row per host, other tool's operation and model it asks for, each
 * with its switch (on; off is a no, as on the sheet), then a row per key (a field when it isn't stored). A host that
 * comes from a setting reads as its value gives it, as it's typed. `values()`: what Allow sends (the settings, the keys,
 * what's switched off); `missing()`: the fields still empty; `before()`: runs before it's sent (a model budget typed
 * in). Nothing when the review has none of it (from before 0.4.14, or it asks for nothing and needs no values).
 */
function reviewAllow(b, all, onInput = () => {}, name = b.capabilityId) {
  const empty = { block: null, warning: null, values: () => ({}), missing: () => [], before: async () => {} };
  const a = b.review.allow;
  if (!a) return empty;
  const picks = new Map();
  const fields = new Map();
  // A change to a tool that works now: what it waits for stops it (a tool not ready takes no calls).
  const isChange = b.kind !== "create";
  // Another tool's operations it works with but doesn't need: marked optional, and a no to one stops nothing.
  const optional = new Set(a.optional ?? []);
  const value = (name) => fields.get(name)?.input.value ?? "";
  // A host from a setting: the one its stored value gives, else what's typed in its field.
  const hostIn = (name) => a.hosts?.[name] ?? (hostOf(value(name)) || null);
  const item = (g) => {
    const [kind, ...rest] = g.split(":");
    const x = rest.join(":");
    // A host from a setting carries the setting's description: its row says "Reach your Ghost site", not the variable.
    if (kind === "host") return { grant: g, kind, host: x.startsWith("config:") ? hostIn(x.slice(7)) : x, ...(x.startsWith("config:") ? { description: a.settings.find((s) => s.name === x.slice(7))?.description ?? null } : {}) };
    if (kind === "capability") return { grant: g, kind, sideEffect: a.ops?.[g] ?? "missing", target: x.split("/")[0], ...(optional.has(g) ? { optional: true } : {}) };
    return { grant: g, kind };
  };
  // What won't work, in the build card's warning style, next to Allow (`warning`): a switch off, a field still empty, no
  // model set up. A row switched off says so too.
  const warning = h("div", { class: "notice warn review-warning", hidden: true });
  const offLines = new Map();
  const modelSlot = h("div", {});
  const fromSettings = [];
  let modelReady = !a.modelProblem;
  // Every secret it asks for, set or not: one of two or more is named so the owner can tell them apart.
  const keyNames = [...new Set([...a.grants.filter((g) => g.startsWith("secret:")).map((g) => g.slice(7)), ...a.keys.map((k) => k.name)])];
  // Two or more among all the version declares (`secretNames`), so a second one asked for alone is still named in words.
  const allSecrets = a.secretNames ?? keyNames;
  // What's still empty, by the words the rows use: a setting by its label, a secret as Hewn names it ("the Tally
  // secret"; one of two or more says which, "the Tally secret (Webhook token)").
  const words = (n) => {
    const s = a.settings.find((x) => x.name === n);
    return s ? inSentence(settingLabel(s.description, n), name) : `the ${secretLabel(n, name, allSecrets)}`;
  };
  const unset = () => [...fields].filter(([, { input }]) => !input.value.trim()).map(([n]) => words(n));
  const refresh = () => {
    // The host a setting gives, as it's typed: its row says it (an address on the owner's own network says so).
    for (const r of fromSettings) {
      const it = item(r.grant);
      const main = grantText(it, all);
      r.parts.main.replaceWith(main);
      r.parts.main = main;
      // A name, not an address: where it points is looked up only when the tool calls it.
      r.note.textContent = it.host && !privateHost(it.host) && !/^\d+\.\d+\.\d+\.\d+$/.test(it.host) ? "Where a name points isn't looked up, so it may lead to your own network too." : "";
    }
    const off = [...picks].filter(([, sw]) => !sw.checked).map(([g]) => g);
    for (const [g, line] of offLines) line.hidden = !off.includes(g);
    // A model switched off needs no model set up for it.
    modelSlot.hidden = picks.get(a.grants.find((g) => g.startsWith("model:")))?.checked === false;
    const empty = unset();
    const stops = wontRun(name, { wants: off.filter((g) => !optional.has(g)).map(item), model: !modelSlot.hidden && !!a.model && !modelReady, change: isChange }, all);
    const lines = [
      ...stops,
      // Allow waits for a value it can't run without: the warning says why the button is off, in one sentence.
      ...(empty.length
        ? [
            isChange
              ? `Allow waits until ${andList(empty)} ${empty.length === 1 ? "is" : "are"} filled in.`
              : `${wontRun(name, { unset: empty }, all)[0].replace(/\.$/, "")}, so Allow waits until ${empty.length === 1 ? "it is" : "they are"}.`,
          ]
        : []),
    ];
    warning.hidden = !lines.length;
    put(warning, h("span", { class: "stack-sm" }, lines.map((l) => h("span", {}, l))));
  };
  const change = () => (refresh(), onInput());
  const settingRows = a.settings.map((x) => {
    const { row, input } = settingRow(x, change);
    fields.set(x.name, { input, key: false });
    return row;
  });
  let m = null;
  let modelSub = null;
  const keyField = (key) => {
    if (a.signIn || !a.keys.some((k) => k.name === key)) return null;
    const input = h("input", { type: "password", autocomplete: "off", placeholder: "Paste value", "aria-label": secretLabel(key, name, allSecrets), oninput: change });
    fields.set(key, { input, key: true });
    return input;
  };
  const ctx = { all, picks, onChange: change, keyField, model: a.model, m, modelSwitch: true, tool: name, secrets: allSecrets };
  const grantRows = a.grants
    .filter((g) => !g.startsWith("secret:"))
    .map((g) => {
      // One for an app that isn't installed can't be allowed yet (`waiting`): no switch, and its line says why, as on Info.
      if (a.waiting?.includes(g)) {
        const t = (a.notInstalled ?? []).find((n) => n.id === g.slice("capability:".length).split("/")[0]);
        // Named as Official Apps name it ("Telegram connection", #653), never by its id, as on the Allow sheet.
        const refOf = (x) => (t?.name ? dependencyRef(t, 20) : capRef(all.get(x), x));
        return { ...grantRow({ ...item(g), approved: true }, { ...ctx, refOf }), extra: h("span", { class: "small muted" }, `The ${t?.connection ? "connection" : "app"} isn't installed.`) };
      }
      const parts = grantRow({ ...item(g), approved: false }, ctx);
      if (picks.has(g) && !optional.has(g)) {
        // Inline, so the dot stays beside its words on a phone.
        const line = h("span", { class: "small muted", hidden: true }, h("span", { class: "dot warn" }), ` Switched off: ${name} ${isChange ? "stops working" : "won't run"} without it.`);
        offLines.set(g, line);
        parts.extra = line;
      }
      if (g.startsWith("host:config:")) {
        parts.sub = h("span", {});
        fromSettings.push({ grant: g, parts, note: parts.sub });
      }
      if (g.startsWith("model:")) parts.sub = modelSub = h("span", {}, parts.sub);
      return parts;
    });
  // Its keys: the ones it needs a value for have a field (under Fill in); the others it asks to use are stored already,
  // or, for a connection that signs in, come from signing in after Allow.
  const keyFill = [];
  const keyUse = [];
  for (const key of keyNames) {
    const k = a.keys.find((x) => x.name === key);
    if (k && !a.signIn) keyFill.push(grantRow({ grant: `secret:${key}`, kind: "secret", approved: false, description: k.description }, ctx));
    else {
      const parts = grantRow({ grant: `secret:${key}`, kind: "secret", approved: false, description: a.signIn ? "You sign in to the service after Allow, and the secret it sends back is kept." : "Already stored" }, ctx);
      parts.main = h("span", {}, `Use the ${secretLabel(key, name, allSecrets)}`);
      keyUse.push(parts);
    }
  }
  // What to fill in (settings, keys), under its own heading; what it wants to do, with its switches, under another.
  const fillRows = [...settingRows, ...keyFill];
  const wantRows = [...grantRows, ...keyUse];
  if (!fillRows.length && !wantRows.length && !a.signIn && !a.modelProblem) return empty;
  // A model: its tier's cost once the models are known; no provider yet, its key right here, as on the sheet.
  let keyBlock = null;
  if (a.model)
    api("/models")
      .then((models) => {
        m = models;
        if (modelSub && a.model.tier) {
          const cost = perCall(tierModel(m, a.model.tier)?.price);
          modelSub.textContent = `Asked for ${titleCase(a.model.tier)}${cost ? `, about ${usd(cost)} a call` : ""}`;
        }
        const needsKey = !m.host && (!m.provider || !m.providers.find((p) => p.id === m.provider)?.keySet);
        modelReady = !needsKey && !a.modelProblem;
        if (needsKey) keyBlock = providerKeyBlock(m, (ok) => ((modelReady = ok), ok && put(modelSlot, h("div", { class: "small muted" }, "The model is set up.")), refresh()));
        refresh();
        // No provider yet: its key right here. Any other reason a model can't run is the warning's (beside Allow).
        put(modelSlot, keyBlock);
      })
      .catch(() => {});
  refresh();
  return {
    block: h(
      "div",
      { class: "stack-sm review-allow" },
      fillRows.length > 0 && [h("div", { class: "eyebrow" }, "Fill in"), requestRows(fillRows)],
      wantRows.length > 0 && [h("div", { class: "eyebrow" }, "It wants to"), requestRows(wantRows)],
      modelSlot,
    ),
    warning,
    values: () => {
      const settings = {};
      const keys = {};
      for (const [name, { input, key }] of fields) if (input.value.trim()) (key ? keys : settings)[name] = input.value.trim();
      // What it drew as waiting goes back, so Allow gives only what the card showed (changed since: it asks again).
      return { settings, keys, declined: [...picks].filter(([, sw]) => !sw.checked).map(([g]) => g), waiting: a.waiting ?? [] };
    },
    missing: unset,
    before: async () => !modelSlot.hidden && keyBlock?.saveBudget(),
  };
}

/** Everything else about the change, from the diff with the live version: [ok, text]. Null for reviews from before this was recorded. */
function reviewChanges(r) {
  const c = r.changes;
  if (!c) return null;
  return [
    r.connection && [false, "It's a connection: this code holds your sign-in for that service"],
    c.ui ? [false, "The page changes"] : [true, "Page unchanged"],
    c.migrations.length ? [false, `How data is stored changes (${c.migrations.join(", ")})`] : [true, "No change to how data is stored"],
    // With One Allow, the rows below name the new access, each with its switch: not again here.
    c.newGrants.length ? !r.allow && [false, `Asks for new access: ${c.newGrants.join(", ")} (you approve that separately)`] : [true, "No new access"],
    // Not beside the red line of a change that takes HITL off an operation: the owner's pick, "Drop" (#1015).
    c.changedOperations.length ? [false, `Updates ${andList(c.changedOperations.map(opLabel))} (compatibly)`] : !r.hitlRemoved?.length && [true, "Existing operations unchanged"],
    c.removedOperations.length && [false, `Removes ${andList(c.removedOperations.map(opLabel))} (unused)`],
  ].filter(Boolean);
}
/**
 * What its checks found that didn't fail it, each a notice: the sentence, then the check and where.
 * `openAt(w)`: where it is opens in the card's files, at its line. Nothing when there's none.
 */
const reviewWarnings = (ws = [], { openAt } = {}) =>
  ws.length > 0 && [
    h("div", { class: "eyebrow" }, ws.length === 1 ? "Warning" : "Warnings"),
    h(
      "div",
      { class: "stack-sm" },
      ws.map((w) => {
        const where = w.file && `${w.file}${w.line ? `:${w.line}` : ""}`;
        const at = where && openAt ? h("button", { class: "link mono review-warning-at", type: "button", title: `Open ${w.file}${w.line ? ` at line ${w.line}` : ""}`, onclick: () => openAt(w) }, where) : where;
        return h("div", { class: "notice warn review-warning" }, h("span", { class: "stack-sm" }, h("span", {}, w.message), h("span", { class: "small faint mono" }, w.check, at && [" at ", at])));
      }),
    ),
  ];
/** The read panel's glyph inside a button ("Run a scan"). */
const readGlyph = () => {
  const g = pixelGlyph(rowCells(PALETTE_GLYPHS.read));
  g.classList.add("btn-glyph");
  return g;
};
/** A reading's `unread`, as the platform words it (builds.ts: NO_READER_SET_UP, readCode, readSubmission). */
const NO_READER = "no builder is set up to read it (Settings › AI)";
const ONLY_ASKED = "Hewn reads code only when you ask (Settings › AI)";
const DIDNT_FINISH = "the read didn't finish: ";
/** Why the code wasn't read, as the read panel says it, and its button's words. */
const unreadWords = (why) =>
  why === NO_READER
    ? { text: ["The code can't be read because no builder is set up to read it, so choose one in ", h("a", { href: "#/settings/ai" }, "Settings › AI"), "."], again: "Run a scan" }
    : why.startsWith(DIDNT_FINISH)
      ? { text: ["The read didn't finish."], again: "Read it again" }
      : { text: [oneStop(`The code wasn't read: ${why}`)], again: "Run a scan" };
/**
 * What your builder read in a submission's code, a section of its own on the card (as the screen's is): its head
 * says what it found (warnings, all clear, or read in part: files left out, never all clear) and who read it when,
 * and its edge takes that colour. Then what it does, what it keeps and where data goes, the hosts its checks saw it try (`tried`: what was measured, beside what
 * was read), and each warning with why, opening its file at its line (`openAt`), with `fix` (Ask builder to fix)
 * under them; ok findings stay out. Not read: why, and `read` (reads it now; `busy` while it does, and `onBusy` is
 * told the button that waits, "Reading the code…", for its page to show the wait on). `who`: the
 * builder that reads code now, for a panel not read yet. `onToggle`: a reading folds to its head (what it found,
 * who read it), opened and shut by it; `open` says which.
 */
const reviewReading = (reading, { openAt, read, busy = false, onBusy, who = null, tried = [], fix, open = true, onToggle } = {}) => {
  const s = !busy && reading?.summary;
  const by = reading?.by && reading.by !== "remote" ? builderLabel(reading.by) : null;
  const warns = (s?.findings ?? []).filter((f) => f.kind === "warn");
  const why = !busy && !s && reading?.unread;
  const asked = !busy && !s && (!why || why === ONLY_ASKED);
  // Files it left out or cut short: never All clear then, and the head says how many (folded, it's all there is).
  const cut = (s && reading.cut?.length) || 0;
  const status = s && (warns.length ? h("span", { class: "pill warn with-dot" }, warns.length === 1 ? "1 warning" : `${warns.length} warnings`) : cut ? h("span", { class: "pill info with-dot" }, "Read in part") : h("span", { class: "pill ok with-dot" }, "All clear"));
  const byline = s ? `Read by your builder${by ? `, ${by},` : ""} ${ago(reading.at)}${cut ? `, with ${cut === 1 ? "1 file" : `${cut} files`} not read` : ""}` : busy ? `${who ?? "Your builder"} is reading it…` : asked ? "Not read yet: code is read when you ask" : "Not read";
  const button = (words) => read && h("button", { type: "button", disabled: busy, onclick: () => read() }, readGlyph(), h("span", {}, words));
  const reads = busy && button("Reading the code…");
  if (reads) onBusy?.(reads);
  const body = s
    ? [
        h("div", { class: "pretty" }, s.message),
        s.keeps && h("div", { class: "small muted" }, s.keeps),
        s.reaches && h("div", { class: "small muted" }, s.reaches),
        // What the reading left out or cut short, as the install sheet says it.
        reading.cut?.length > 0 && h("div", { class: "notice info-notice" }, h("span", { class: "grow" }, `Not read: ${reading.cut.slice(0, 5).join(", ")}${reading.cut.length > 5 ? ` and ${reading.cut.length - 5} more` : ""}, so open the files for these.`)),
        tried.length > 0 && h("div", { class: "small muted" }, `During the checks it tried to reach ${andList(tried)}, which it doesn't declare.`),
        warns.map((f) => {
          const where = f.file && `${f.file}${f.line ? `:${f.line}` : ""}`;
          const at = where && openAt ? h("button", { class: "link mono review-warning-at", type: "button", title: `Open ${f.file}${f.line ? ` at line ${f.line}` : ""}`, onclick: () => openAt(f) }, where) : where && h("span", { class: "mono faint" }, where);
          return h("div", { class: "notice warn" }, h("span", { class: "grow stack-sm" }, h("span", {}, h("span", { class: "finding-title" }, f.title), at && [h("span", { class: "faint" }, " at "), at]), f.detail && h("span", { class: "small" }, f.detail)));
        }),
        warns.length > 0 && fix && h("div", { class: "row tight" }, fix),
        // Read, and nothing to warn of: said, so a quiet card isn't mistaken for one nobody read.
        !warns.length && h("div", { class: "notice ok" }, h("span", {}, cut ? `In what it read, ${by ?? "your builder"} found nothing to look at.` : `All clear: ${by ?? "your builder"} found nothing to look at.`)),
      ]
    : busy
      ? [h("div", { class: "row tight wrap" }, reads), h("span", { class: "skeleton", style: { width: "92%" } }), h("span", { class: "skeleton", style: { width: "70%" } })]
      : asked
        ? h("div", { class: "row tight wrap" }, button("Run a scan"), h("span", { class: "small muted" }, `Your builder${who ? `, ${who},` : ""} reads it and tells you what it does with your data.`))
        : (() => {
            const u = unreadWords(why);
            return [h("div", { class: "small muted" }, ...u.text), read && h("div", { class: "row tight wrap" }, button(u.again))];
          })();
  // Folded, the head is the whole panel: a click anywhere on it, or its Show, opens it.
  const folds = !!s && !!onToggle;
  const toggle = folds && h("button", { type: "button", class: "link sm look-toggle", "aria-expanded": String(open), "aria-label": `${open ? "Hide" : "Show"} what the code does` }, open ? "Hide" : "Show");
  return h(
    "section",
    { class: `look${s ? (warns.length ? " warn" : cut ? "" : " ok") : ""}${folds ? " folds" : ""}` },
    h("div", { class: "look-head", ...(folds ? { onclick: () => onToggle(!open) } : {}) }, glyphTile(PALETTE_GLYPHS.read, 32), h("div", { class: "col" }, h("span", { class: "look-title" }, h("span", { class: "strong" }, "What the code does"), status), h("span", { class: "small muted" }, byline)), toggle),
    (!folds || open) && body,
  );
};
/**
 * "Ask builder to fix" on a held change's warnings, Hewn's checks' and the reading's (`findings`): what goes in the
 * Change drawer's box (the owner sends it, and may add to it first).
 */
const warningsAsk = (b, all, findings = []) => {
  const checks = b.review.warnings ?? [];
  const what = [checks.length > 0 && "the checks", findings.length > 0 && "the reading of the code"].filter(Boolean).join(" and ");
  const at = (x) => (x.file ? ` (${x.file}${x.line ? `:${x.line}` : ""})` : "");
  const lines = [...checks.map((w) => `- ${w.message}${at(w)}`), ...findings.map((f) => `- ${f.title}${f.detail ? `: ${f.detail}` : ""}${at(f)}`)];
  return `Fix what ${what} warned about in ${b.request?.fixOf ? "this" : `${actorLabel(b.requestedBy, all)}'s`} ${b.kind === "create" ? "new app" : "change"}, and leave the rest as it is:\n${lines.join("\n")}`;
};
/** The card's line under its title: "It passed the checks" (with 2 warnings). */
const warnedWords = (ws = []) => `It passed the checks${ws.length ? ` with ${ws.length === 1 ? "a warning" : `${ws.length} warnings`}` : ""} and goes live only if you allow it.`;
const changeList = (items) => h("ul", { class: "small stack-sm change-list" }, items.map(([ok, text]) => h("li", { class: ok ? "muted" : "strong" }, `${ok ? "✓" : "•"} ${text}`)));

/** The agent's own words, folded: written for the builder, so not the first thing to read. */
const reviewRequest = (b, all) => b.request?.request && h("details", { class: "small" }, h("summary", {}, b.request.fixOf ? "What the builder was asked to fix" : b.builder === "submitted" ? `What ${actorLabel(b.submittedBy ?? b.requestedBy, all)} says it changes` : `What ${actorLabel(b.requestedBy, all)} asked for`), h("p", { class: "muted" }, String(b.request.request)));
