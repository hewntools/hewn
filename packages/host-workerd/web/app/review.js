// SPDX-License-Identifier: AGPL-3.0-or-later
// Review of an agent's change: what's new, and what else changes.
import { actorLabel, ago, andList, api, builderLabel, capRef, h, pixelGlyph, rowCells } from "../kit.js";
import { perCall, tierModel } from "./grants.js";
import { usd } from "./models.js";
import { glyphTile, PALETTE_GLYPHS } from "./glyphs.js";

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
  if (b.request?.fixOf) return h("span", { class: "title-ref" }, b.kind === "create" ? "The builder fixed the warnings in a new tool, " : "The builder fixed the warnings in ", ref);
  const ops = b.review.newOperations.map((o) => `“${opLabel(o.key)}”`);
  // A new tool: everything in it is new.
  if (b.kind === "create") return h("span", { class: "title-ref" }, b.builder === "submitted" ? `${who} wrote a new tool, ` : `${who} asked for a new tool, `, ref);
  // A change the agent wrote itself (submitted) says so; else it asked Hewn's builder for it.
  if (b.builder === "submitted") return h("span", { class: "title-ref" }, ops.length ? [`${who} wrote a change that adds ${andList(ops)} to `, ref] : [`${who} wrote a change to `, ref]);
  return h("span", { class: "title-ref" }, ops.length ? [`${who} wants to add ${andList(ops)} to `, ref] : [`${who} wants to change `, ref]);
}

/** A description's first sentence (cut at 200 characters), and the rest. */
const summaryOf = (d = "") => {
  const first = /^[\s\S]+?[.!?](?=\s|$)/.exec(d.trim())?.[0] ?? d.trim();
  return first.length > 200 ? `${first.slice(0, 199).replace(/\s+\S*$/, "")}…` : first;
};
const restOf = (d = "") => {
  const t = d.trim();
  const first = /^[\s\S]+?[.!?](?=\s|$)/.exec(t)?.[0] ?? t;
  return first.length > 200 ? t : t.slice(first.length).trim();
};

/** One new operation: what agents can do with it, what it takes and (full view) what it returned in its tests. */
function reviewOp(o, { full }) {
  const [pill, verb, tone] = EFFECT[o.sideEffect] ?? EFFECT.write;
  const takes = o.inputs ? (o.inputs.length ? `takes ${o.inputs.join(", ")}` : "no input") : null;
  return h(
    "div",
    { class: "stack-sm" },
    h("div", { class: "row tight wrap" }, h("span", { class: `pill ${tone}` }, pill), h("span", { class: "strong" }, `Agents can then ${verb}: `, h("span", { class: "muted" }, summaryOf(o.description)))),
    // Descriptions are written for agents, often a long paragraph: the first sentence above, the rest folded.
    restOf(o.description) && h("details", { class: "small review-more" }, h("summary", {}, "Full description"), h("p", { class: "muted pre-line" }, restOf(o.description))),
    h("div", { class: "small faint mono" }, [o.key, takes].filter(Boolean).join(" · ")),
    full && (o.example ? [h("div", { class: "eyebrow" }, "What it returned in its tests"), h("pre", { class: "small review-example" }, o.example)] : o.inputs && h("div", { class: "small muted" }, "No test shows what it returns.")),
  );
}

/** Held on Full auto: what it asks for that waits for you (new access, new or changed settings), or that the tool changed under it. Nothing otherwise. */
function reviewAsks(r) {
  const a = r.asks;
  const what = a && [a.grants.length && `new access (${a.grants.join(", ")})`, a.settings.length && `${a.settings.length === 1 ? "a new or changed setting" : "new or changed settings"} (${a.settings.join(", ")})`].filter(Boolean);
  const lines = [what?.length && `It asks for ${andList(what)}, which waits for you.`, r.moved && "The tool changed while this was built (a rollback or another change), so it waits for you."].filter(Boolean);
  return lines.length ? h("div", { class: "small muted" }, lines.join(" ")) : null;
}

/** A host on the owner's own network or machine (private, loopback, link-local): worth saying in words. */
const ownNetwork = (host) => {
  const h = String(host).replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || /\.(localhost|local|internal|lan|home)$/.test(h)) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return h === "::" || h === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h);
};
/** The host a setting's value gives ("https://feeds.example.com/rss" → "feeds.example.com"), as Hewn reads it; "" for none. */
const hostFrom = (v) => {
  const t = String(v ?? "").trim();
  if (!t) return "";
  try {
    return new URL(t.includes("://") ? t : `http://${t}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
};
/** A host as the card says it: on the owner's own network, it says so. */
const hostWords = (host) => (ownNetwork(host) ? `${host}, an address on your own network` : host);
const EFFECT_WORDS = { read: "reads there", write: "changes things there", destructive: "can delete there", missing: "it doesn't offer now" };
/**
 * A grant the card names, as the owner reads it: what Allow lets the tool do. `field(name)`: the setting's field on
 * the card, for a host that comes from it; `model`: the model's words (tier, cost), filled in once known.
 */
const allowText = (g, all, a, field) => {
  const [kind, ...rest] = g.split(":");
  const x = rest.join(":");
  if (kind === "host" && x.startsWith("config:")) {
    const name = x.slice(7);
    const host = a.hosts?.[name] ?? hostFrom(field(name)?.value);
    return host ? `reach ${hostWords(host)} (the host in ${name})` : `reach the host you put in ${name}`;
  }
  if (kind === "host") return `reach ${x.startsWith("*.") ? `any site ending in ${x.slice(1)}` : hostWords(x)}`;
  if (kind === "capability") {
    const [tool, op] = x.split("/");
    return `use ${all.get(tool)?.name ?? tool}'s ${op.split("@")[0].replace(/_/g, " ")} (${EFFECT_WORDS[a.ops?.[g]] ?? "on that tool"})`;
  }
  if (kind === "model") return a.modelWords ?? `use a model (${x}), which costs per call`;
  // A key it asks for again that's still stored: Allow lets it use it (one not stored has its field below).
  if (kind === "secret" && !a.keys.some((k) => k.name === x)) return `use your stored ${x}`;
  return null;
};
/**
 * One Allow (`review.allow`): what it also lets the tool do, named, and a field for each value it goes live with (a
 * setting, its suggested value in it; a key, never prefilled). `values()`: what's filled in; `missing()`: what isn't.
 * Nothing when the review has none of it (from before 0.4.14, or it asks for nothing and needs no values).
 */
function reviewAllow(b, all, onInput = () => {}) {
  const a = { ...b.review.allow };
  const fields = new Map();
  const empty = { block: null, values: () => ({}), missing: () => [] };
  if (!b.review.allow) return empty;
  const field = (name) => fields.get(name)?.input;
  const lets = h("div", {});
  const draw = () => {
    const words = a.grants.map((g) => allowText(g, all, a, field)).filter(Boolean);
    lets.textContent = words.length ? `Lets it ${andList(words)}.` : "";
    lets.hidden = !words.length;
  };
  const row = (x, key) => {
    const input = h("input", { type: key ? "password" : "text", autocomplete: "off", value: key ? "" : x.suggested ?? "", placeholder: key ? "Paste the key" : x.description, "aria-label": x.name, oninput: () => (draw(), onInput()) });
    fields.set(x.name, { input, key });
    return h("label", { class: "field" }, h("span", { class: "label" }, h("span", { class: "mono" }, x.name), key && h("span", { class: "faint" }, " · key")), x.description && h("span", { class: "small muted" }, x.description), input);
  };
  const rows = [...a.settings.map((x) => row(x, false)), ...a.keys.map((x) => row(x, true))];
  draw();
  // A model: its tier and about what a call costs, as the Authorize sheet says (once the models are known).
  const modelGrant = a.grants.find((g) => g.startsWith("model:"));
  if (modelGrant && a.model?.tier)
    api("/models")
      .then((m) => {
        const asked = tierModel(m, a.model.tier);
        const cost = perCall(asked?.price);
        a.modelWords = `use a model (the ${a.model.tier} tier${asked ? `, ${asked.name}` : ""}${cost ? `, about ${usd(cost)} a call` : ""}), which costs per call`;
        draw();
      })
      .catch(() => {});
  if (!a.grants.length && !rows.length && !a.signIn && !a.modelProblem) return empty;
  return {
    block: h(
      "div",
      { class: "stack-sm review-allow" },
      h("div", { class: "eyebrow" }, "Allowing it also"),
      lets,
      rows.length > 0 && [h("div", { class: "small muted" }, rows.length === 1 ? "It goes live with this set:" : "It goes live with these set:"), ...rows],
      a.keys.length > 0 && h("div", { class: "small faint" }, "Keys are kept encrypted with your other secrets, and agents never see them."),
      a.signIn && h("div", { class: "small muted" }, "Then you sign in to the service, in Hewn."),
      a.modelProblem && h("div", { class: "notice warn" }, h("span", {}, `It needs a model to run: ${a.modelProblem.replace(/\s*\(Settings › AI › Models\)$/, "")}. Set one up under `, h("a", { href: "#/settings/ai/models" }, "Settings › AI › Models"), ".")),
      h("div", { class: "small faint" }, "You can take access back on the tool's Info page."),
    ),
    values: () => {
      const settings = {};
      const keys = {};
      for (const [name, { input, key }] of fields) if (input.value.trim()) (key ? keys : settings)[name] = input.value.trim();
      return { settings, keys };
    },
    missing: () => [...fields].filter(([, { input }]) => !input.value.trim()).map(([name]) => name),
  };
}

/** Everything else about the change, from the diff with the live version: [ok, text]. Null for reviews from before this was recorded. */
function reviewChanges(r) {
  const c = r.changes;
  if (!c) return null;
  return [
    r.connection && [false, "It's a connection: this code holds your sign-in for that service"],
    c.ui ? [false, "The screen changes"] : [true, "Screen unchanged"],
    c.migrations.length ? [false, `How data is stored changes (${c.migrations.join(", ")})`] : [true, "No change to how data is stored"],
    c.newGrants.length ? [false, `Asks for new access: ${c.newGrants.join(", ")}${r.allow ? " (Allow gives it too)" : " (you approve that separately)"}`] : [true, "No new access"],
    c.changedOperations.length ? [false, `Updates ${andList(c.changedOperations.map(opLabel))} (compatibly)`] : [true, "Existing operations unchanged"],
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
        return h("div", { class: "notice warn review-warning" }, h("span", { class: "stack-sm" }, h("span", {}, w.message), h("span", { class: "small faint mono" }, w.check, at && [" · ", at])));
      }),
    ),
  ];
/** The read panel's glyph inside a button ("Read the code"). */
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
    ? { text: ["The code can't be read: no builder is set up to read it. Choose one in ", h("a", { href: "#/settings/ai" }, "Settings › AI"), "."], again: "Read the code" }
    : why.startsWith(DIDNT_FINISH)
      ? { text: [`The read didn't finish: ${why.slice(DIDNT_FINISH.length)}.`], again: "Read it again" }
      : { text: [`The code wasn't read: ${why}.`], again: "Read the code" };
/**
 * What your builder read in a submission's code, a section of its own on the card (as the screen's is): its head
 * says what it found (warnings, all clear, or read in part: files left out, never all clear) and who read it when,
 * and its edge takes that colour. Then what it does, what it keeps and where data goes, the hosts its checks saw it try (`tried`: what was measured, beside what
 * was read), and each warning with why, opening its file at its line (`openAt`), with `fix` (Ask builder to fix)
 * under them; ok findings stay out. Not read: why, and `read` (reads it now; `busy` while it does). `who`: the
 * builder that reads code now, for a panel not read yet. `onToggle`: a reading folds to its head (what it found,
 * who read it), opened and shut by it; `open` says which.
 */
const reviewReading = (reading, { openAt, read, busy = false, who = null, tried = [], fix, open = true, onToggle } = {}) => {
  const s = !busy && reading?.summary;
  const by = reading?.by && reading.by !== "remote" ? builderLabel(reading.by) : null;
  const warns = (s?.findings ?? []).filter((f) => f.kind === "warn");
  const why = !busy && !s && reading?.unread;
  const asked = !busy && !s && (!why || why === ONLY_ASKED);
  // Files it left out or cut short: never All clear then, and the head says how many (folded, it's all there is).
  const cut = (s && reading.cut?.length) || 0;
  const status = s && (warns.length ? h("span", { class: "pill warn with-dot" }, warns.length === 1 ? "1 warning" : `${warns.length} warnings`) : cut ? h("span", { class: "pill info with-dot" }, "Read in part") : h("span", { class: "pill ok with-dot" }, "All clear"));
  const byline = s ? `Read by your builder${by ? `, ${by}` : ""} · ${ago(reading.at)}${cut ? ` · ${cut === 1 ? "1 file" : `${cut} files`} not read` : ""}` : busy ? `${who ?? "Your builder"} is reading it…` : asked ? "Not read yet: code is read when you ask" : "Not read";
  const button = (words) => read && h("button", { type: "button", disabled: busy, onclick: () => read() }, readGlyph(), h("span", {}, words));
  const body = s
    ? [
        h("div", { class: "pretty" }, s.message),
        s.keeps && h("div", { class: "small muted" }, s.keeps),
        s.reaches && h("div", { class: "small muted" }, s.reaches),
        // What the reading left out or cut short, as the install sheet says it.
        reading.cut?.length > 0 && h("div", { class: "notice info-notice" }, h("span", { class: "grow" }, `Not read: ${reading.cut.slice(0, 5).join(", ")}${reading.cut.length > 5 ? ` and ${reading.cut.length - 5} more` : ""}. The reading covers the rest; open the files for these.`)),
        tried.length > 0 && h("div", { class: "small muted" }, `Its checks saw it try ${tried.join(", ")}, which it doesn't declare.`),
        warns.map((f) => {
          const where = f.file && `${f.file}${f.line ? `:${f.line}` : ""}`;
          const at = where && openAt ? h("button", { class: "link mono review-warning-at", type: "button", title: `Open ${f.file}${f.line ? ` at line ${f.line}` : ""}`, onclick: () => openAt(f) }, where) : where && h("span", { class: "mono faint" }, where);
          return h("div", { class: "notice warn" }, h("span", { class: "grow stack-sm" }, h("span", {}, h("span", { class: "finding-title" }, f.title), at && [h("span", { class: "faint" }, " · "), at]), f.detail && h("span", { class: "small" }, f.detail)));
        }),
        warns.length > 0 && fix && h("div", { class: "row tight" }, fix),
        // Read, and nothing to warn of: said, so a quiet card isn't mistaken for one nobody read.
        !warns.length && h("div", { class: "notice ok" }, h("span", {}, cut ? `In what it read, ${by ?? "your builder"} found nothing to look at.` : `All clear: ${by ?? "your builder"} found nothing to look at.`)),
      ]
    : busy
      ? [h("div", { class: "row tight wrap" }, button("Reading the code…")), h("span", { class: "skeleton", style: { width: "92%" } }), h("span", { class: "skeleton", style: { width: "70%" } })]
      : asked
        ? h("div", { class: "row tight wrap" }, button("Read the code"), h("span", { class: "small muted" }, `Your builder${who ? `, ${who},` : ""} reads it and tells you what it does with your data.`))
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
  const what = [checks.length > 0 && "Hewn's checks", findings.length > 0 && "the reading of its code"].filter(Boolean).join(" and ");
  const at = (x) => (x.file ? ` (${x.file}${x.line ? `:${x.line}` : ""})` : "");
  const lines = [...checks.map((w) => `- ${w.message}${at(w)}`), ...findings.map((f) => `- ${f.title}${f.detail ? `: ${f.detail}` : ""}${at(f)}`)];
  return `Fix what ${what} warned about in ${b.request?.fixOf ? "this" : `${actorLabel(b.requestedBy, all)}'s`} ${b.kind === "create" ? "new tool" : "change"}, and change nothing else:\n${lines.join("\n")}`;
};
/** The card's line under its title: "It passed its checks" (with 2 warnings). */
const warnedWords = (ws = []) => `It passed its checks${ws.length ? ` with ${ws.length === 1 ? "a warning" : `${ws.length} warnings`}` : ""}. It goes live only if you allow it.`;
const changeList = (items) => h("ul", { class: "small stack-sm change-list" }, items.map(([ok, text]) => h("li", { class: ok ? "muted" : "strong" }, `${ok ? "✓" : "•"} ${text}`)));

/** The agent's own words, folded: written for the builder, so not the first thing to read. */
const reviewRequest = (b, all) => b.request?.request && h("details", { class: "small" }, h("summary", {}, b.request.fixOf ? "What the builder was asked to fix" : b.builder === "submitted" ? `What ${actorLabel(b.submittedBy ?? b.requestedBy, all)} says it changes` : `What ${actorLabel(b.requestedBy, all)} asked for`), h("p", { class: "muted" }, String(b.request.request)));
