// SPDX-License-Identifier: AGPL-3.0-or-later
// Agents: the ones that use your tools, and the ones that work for Hewn (who builds tools, on
// which model).
import { scopeLines,
  ago,
  api,
  appIcon,
  callerOf,
  capRef,
  caps,
  chip,
  commandBlock,
  confirmDialog,
  enc,
  fail,
  formSheet,
  h,
  kindTag,
  hitlTag,
  modal,
  opWords,
  pickerSheet,
  rememberAgents,
  requestRows,
  requestSheet,
  sentWords,
  setWallpaper,
  sheetActions,
  sheetHead,
  skeleton,
  toast,
  cadenceWords,
} from "../kit.js";
import { mmss } from "./build.js";
import { nextLook } from "./builder-watch.js";
import { connectDialog } from "./connect.js";
import { brandTile, go, hewnMachine, hues, page, put, routeAgain, setSettings, settings, stillHere } from "./frame.js";
import { glyphTile, PALETTE_GLYPHS } from "./glyphs.js";
import { opSummary } from "./grants.js";
import { buildsChosen, jobModelOf, modelWords, saveBuildModel } from "./home.js";
import { pollInbox } from "./inbox.js";
import { PROVIDERS } from "./models.js";

export {
  scopeSentence,
  addSheet,
  AGENT_CATALOG,
  agentModelsSheet,
  agentRequestSheet,
  agentsPage,
  agentTile,
  agentTileOf,
  ALL_JOBS,
  buildJobs,
  builderFetchButton,
  catalogOf,
  fetchBuilder,
  confirmationSheet,
  jobPicker,
  modelSheet,
  providerTile,
  setJobs,
  watchBuilder,
};

// ---------- L: Agents (agents that use your tools), O: who works for Hewn ----------

const SCOPES = [
  ["discover", "See your apps", "see your apps"],
  ["invoke", "Use them", "use apps"],
  ["create", "Make new ones", "make apps"],
  ["modify", "Change existing ones", "change apps"],
  // Apart from the rest: the Inbox names other agents and what they asked for.
  ["inbox", "Read your inbox", "read your inbox"],
];
/** What happens to an agent's new tools and changes once they pass the checks (its approval mode): its name, and a line under it. */
const APPROVAL = [
  ["wait", "Checking required", ["Everything waits for your approval."]],
  ["live", "Auto Mode", ["Goes live once the automated checks pass.", "New access, new settings and changes to apps with HITL still wait for you."]],
];
/** Scopes as a sentence's end, for Activity: "see your apps, use apps and read your inbox". */
const scopeSentence = (scopes) => {
  const parts = SCOPES.filter(([k]) => scopes.includes(k)).map(([, , words]) => words);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
};
/**
 * Its apps in words, for the agent sheet and a reconnect: "only Running Log", "only 3 apps", "every app except Gift Ideas",
 * "every app except 2 apps", or "" for every tool. Deleted tools aren't counted. The Agents row says it in scopeLines.
 */
const toolWords = (a, all) => {
  const names = (a.capabilities === "*" ? a.except ?? [] : a.capabilities).map((id) => all.get(id)).filter((c) => c?.version).map((c) => c.name);
  const said = names.length > 1 ? `${names.length} apps` : names[0] ?? "";
  if (a.capabilities === "*") return said && `every app except ${said}`;
  return said ? `only ${said}` : "no apps";
};

/**
 * Agents Hewn knows about. `where`: local (a CLI or app on this computer), cloud, or any (another MCP
 * client). `connect`: how to connect it (a harness id, "cloud", "other"), absent = coming soon.
 * `tool`: the CLI Hewn runs for its jobs (local agents only); `buildSoon`: could, later.
 * `apps`: it draws widgets in the chat (MCP Apps). `soon`: named in the connect sheet's Coming soon line, in this order.
 */
const AGENT_CATALOG = [
  { id: "claude-code", label: "Claude Code", where: "local", connect: "claude-code", tool: "claude" },
  { id: "codex", label: "Codex", where: "local", connect: "codex", tool: "codex" },
  { id: "codex-desktop", label: "Codex Desktop", where: "local", connect: "codex-desktop", shares: "codex", apps: true },
  { id: "opencode", label: "OpenCode", where: "local", connect: "opencode", tool: "opencode" },
  { id: "claude-desktop", label: "Claude Desktop", where: "local", connect: "cloud-desktop", shares: "claude", match: /^claude(-ai)?$/, apps: true },
  { id: "gemini-cli", label: "Gemini CLI", where: "local", buildSoon: true },
  { id: "antigravity", label: "Antigravity", where: "local", soon: true },
  { id: "pi-harness", label: "Pi Harness", where: "local", soon: true },
  { id: "cursor", label: "Cursor", where: "local", apps: true, soon: true },
  { id: "vscode", label: "VS Code (Copilot)", where: "local", apps: true },
  { id: "claude", label: "claude.ai", where: "cloud", connect: "cloud", match: /^claude(-ai)?$/, apps: true },
  { id: "chatgpt", label: "ChatGPT", where: "cloud", connect: "cloud", apps: true },
  { id: "gemini", label: "Gemini", where: "cloud" },
];
/**
 * Agents' tiles: [hue, logo, saturation %] (web/logos/, Simple Icons and LobeHub; see SOURCES.md).
 * Saturation 0 for the black-and-white brands: their logo black or white on grey.
 */
const TILES = { "claude-code": [30, "claude"], claude: [30, "claude"], "claude-desktop": [30, "claude"], codex: [200, "openai", 0], "codex-desktop": [200, "openai", 0], opencode: [90, "opencode", 0], chatgpt: [160, "openai", 0], "gemini-cli": [250, "googlegemini"], gemini: [250, "googlegemini"], cursor: [0, "cursor", 0], vscode: [220, "githubcopilot", 0] };
/** A tile with a brand's logo as a mask (it takes the tile's glyph colour), or the monogram. */
const logoTile = (hue, logo, letters, size, saturation = 100) =>
  h("span", { class: "app-icon", style: { "--size": `${size}px`, "--hue": hue, "--s": saturation / 100 }, "aria-hidden": "true" }, logo ? h("span", { class: "icon-mask logo", style: { "mask-image": `url(/logos/${logo}.svg)`, "-webkit-mask-image": `url(/logos/${logo}.svg)` } }) : letters);
/** A name as an agent id: "Claude Code (hewn)" → claude-code (a client's name may carry a note in parentheses). */
const agentKey = (name) =>
  String(name ?? "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
/**
 * The catalog entry an id or a client's name belongs to: claude-code, claude-code-2, "Claude Code (hewn)", "Codex".
 * A name made an id is matched against the ids; a label only as it is ("VS Code (Copilot)", not "VS Code (Cline)").
 */
const catalogEntry = (id, label) => {
  const keys = [String(id), agentKey(id), agentKey(label)];
  return AGENT_CATALOG.find((c) => keys.some((k) => k === c.id || k.startsWith(`${c.id}-`) || c.match?.test(k)) || c.label === label || c.label === id);
};
/** An agent's tile, by id (claude-code-2 → claude-code) or by its name ("Claude Code (hewn)"). */
const agentTile = (id, label = id, size = 44) => {
  if (id === "remote") return brandTile(size);
  const entry = catalogEntry(id, label);
  const [hue, logo, saturation] = TILES[entry?.id ?? id] ?? [260, null];
  return logoTile(hue, logo, String(label).replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase() || "AG", size, saturation);
};
/** A model provider's tile. */
const providerTile = (id, size = 28) => logoTile({ anthropic: 30, openai: 160, openrouter: 250 }[id] ?? 200, id, PROVIDERS[id]?.label[0] ?? "?", size, { openai: 0, openrouter: 0 }[id]);
/** The catalog entry an MCP connection belongs to (for its tile), by id: claude-code, claude-code-2 … */
const catalogOf = (a) => AGENT_CATALOG.find((c) => a.id === c.id || a.id.startsWith(`${c.id}-`) || c.match?.test(a.id));
/** The local CLI an agent identity runs as, when Hewn can give it jobs (claude-code → claude). */
const toolOf = (a) => catalogOf(a)?.tool;

/** Hewn's jobs: who does them, and the CLIs that can (installed, signed in). */
async function buildJobs() {
  const [tools, s] = await Promise.all([api("/tools").catch(() => []), api("/settings")]);
  for (const t of tools) if (t.remote) rememberAgents([{ id: t.name, name: t.label }]);
  const ready = (t) => !!t?.found && t.loggedIn !== false;
  const label = (name) => tools.find((t) => t.name === name)?.label ?? name;
  // The command that readies it when its words don't name it (Claude Code's sign-in on this Hewn): shown beside them, to copy.
  const fixCommand = (t) => (!ready(t) && t?.command && !t.fix?.includes(t.command) ? t.command : undefined);
  return { tools, settings: s, ready, label, fixCommand };
}

/** Hewn's Docker image: download a builder that isn't there (`fetchable`), unless it's downloading now. */
async function fetchBuilder(t) {
  if (!t?.fetchable || t.fetching) return;
  await api(`/tools/${enc(t.name)}/fetch`, { method: "POST" });
  toast(`Downloading ${t.label}…`);
}

/**
 * Hewn's Docker image: the button that downloads the chosen builder when it isn't there, or after a download that
 * failed ("Download", "Try again"), then calls `then` (a redraw); null otherwise. Settings › AI, Home's first run and
 * Get started's builder step show it.
 */
function builderFetchButton(t, then) {
  return t?.fetchable && !t.fetching ? h("button", { class: "sm", onclick: () => fetchBuilder(t).then(then) }, t.fetchFailed ? "Try again" : "Download") : null;
}

/** The look-again timers of the views that show a builder's row, by view: one each, with what it waits for and since when. */
const builderWatches = new Map();

/**
 * Hewn's Docker image: while the builder `t` downloads, or waits for its sign-in in the terminal, call `redraw` again
 * later, so the row changes once it's done (how often: nextLook). Not while the page is hidden: it looks once it shows
 * again. One timer per view (`key`): a redraw for another reason replaces it.
 */
function watchBuilder(key, t, redraw) {
  const was = builderWatches.get(key);
  clearTimeout(was?.timer);
  const next = nextLook(was, t?.fetching ? "fetching" : t?.signInWaits ? "sign-in" : null, Date.now());
  if (!next) return void builderWatches.delete(key);
  const look = () => (document.hidden ? document.addEventListener("visibilitychange", look, { once: true }) : redraw());
  builderWatches.set(key, { ...next.state, timer: setTimeout(look, next.delay) });
}

/** Save who does these jobs (and that the owner chose them). */
async function setJobs(keys, tool) {
  const s = await api("/settings");
  setSettings(await api("/settings", { method: "PUT", body: { ...Object.fromEntries(keys.map((k) => [k, tool])), jobsChosen: [...new Set([...(s.jobsChosen ?? []), ...keys])] } }));
  return settings;
}

const ALL_JOBS = ["intake", "builder"];
const agentTileOf = (t, size) => agentTile(t.harnessId ?? t.name, t.label, size);

/**
 * O2 Who builds tools: the signed-in agents on this machine (and the host's builder, if it runs
 * one); the agent talks requests through and builds them. `thenModel`: open the model sheet next
 * (switching agent means choosing its model; it remembers the last one).
 */
async function jobPicker({ thenModel = false } = {}) {
  const [{ tools, settings: s, ready, fixCommand }, machine] = await Promise.all([buildJobs(), hewnMachine()]);
  const options = [
    ...tools.map((t) => ({
      value: t.name,
      label: t.label,
      tile: agentTileOf(t, 28),
      // Hewn's Docker image downloads one that isn't there when it's picked: its words say so.
      disabled: !ready(t) && !t.fetchable,
      // A fix that is a whole sentence ("Claude Code in Docker is not signed in.") has the command on a line of its own.
      sub: !ready(t) ? (fixCommand(t) ? (/[.!?]$/.test(t.fix ?? "") ? h("span", { class: "stack-sm" }, h("span", {}, t.fix), h("code", {}, fixCommand(t))) : [`${t.fix}: `, h("code", {}, fixCommand(t))]) : t.fix ?? "Not installed") : t.remote ? "" : `On ${machine.word}, signed in`,
    })),
    ...AGENT_CATALOG.filter((c) => c.buildSoon).map((c) => ({ value: c.id, label: c.label, tile: agentTile(c.id, c.label, 28), disabled: true, sub: "Coming soon" })),
  ];
  const chosen = buildsChosen(s) ? s.builder : null;
  const pick = await pickerSheet({ title: "Who builds apps?", options, value: chosen, note: "It talks each request through with you, then builds it.", confirm: (v) => `Use ${tools.find((t) => t.name === v)?.label ?? "it"}`, unchanged: false });
  if (!pick) return null;
  await setJobs(ALL_JOBS, pick);
  const t = tools.find((x) => x.name === pick);
  if (t?.fetchable) return (await fetchBuilder(t), pick);
  toast(`${t?.label ?? pick} builds apps`);
  if (thenModel && pick !== chosen) await modelSheet(t ?? { name: pick, label: pick });
  return pick;
}

/**
 * O3 The model and effort for building tools on one agent, from the agent's own list: Default
 * lets the CLI decide, a family (Fable) follows the newest, a pinned model stays put (once it's
 * gone, builds fail saying so until another is picked). Other… takes a full name.
 */
async function modelSheet(t) {
  // Read afresh: a provider signed in to since the last look shows at once.
  const [catalog, s] = await Promise.all([api(`/tools/${enc(t.name)}/models?fresh=1`), api("/settings")]);
  const cur = jobModelOf(s, "builder", t.name);
  const kindWords = { default: "lets it decide", family: "follows the newest", pinned: "stays on this one" };
  return formSheet({
    icon: agentTileOf(t, 44),
    title: "Model for building apps",
    sub: t.label,
    width: 520,
    build: (close) => {
      let chosen = cur.model ?? "default";
      const listed = catalog.models.some((m) => m.id === chosen);
      const name = `model-${Math.random().toString(36).slice(2)}`;
      const other = h("input", { type: "text", placeholder: catalog.otherHint ?? "model name", "aria-label": "Model name", value: listed ? "" : chosen, class: "mono" });
      const effort = h("select", { "aria-label": "Effort" });
      const efforts = () => (chosen === "" ? catalog.models[0]?.efforts ?? [] : catalog.models.find((m) => m.id === chosen)?.efforts ?? catalog.models[0]?.efforts ?? []);
      const effortField = h("label", { class: "field" }, h("span", { class: "label" }, "Effort"), effort);
      // The effort field shows for a model with levels; a model without has nothing to pick.
      const fillEffort = (keep) => {
        const list = efforts();
        const def = catalog.models.find((m) => m.id === chosen)?.defaultEffort;
        put(effort, h("option", { value: "" }, def ? `Default (${def})` : "Default"), list.map((e) => h("option", { value: e, selected: e === keep }, e[0].toUpperCase() + e.slice(1))));
        effortField.hidden = !list.length;
      };
      const rows = catalog.models.map((m) => {
        const radio = h("input", { type: "radio", name, checked: m.id === chosen });
        radio.addEventListener("change", () => ((chosen = m.id), fillEffort(effort.value)));
        // The model's own description (a family's or the default's says what it does), its successor, and whether it failed lately.
        const sub = [m.description ?? kindWords[m.kind], m.upgrade && `${m.upgrade} replaces it`, m.failed && `didn't run ${ago(m.failed.at)}`].filter(Boolean).map((x) => { const t = x.charAt(0).toUpperCase() + x.slice(1); return /[.!?]$/.test(t) ? t : `${t}.`; }).join(" ");
        return h("label", { class: "job-option" }, radio, h("span", { class: "grow col" }, h("span", {}, m.label), sub && h("span", { class: "sub" }, sub)));
      });
      if (catalog.other) {
        const radio = h("input", { type: "radio", name, checked: !listed });
        const pickOther = () => ((radio.checked = true), (chosen = other.value.trim()), fillEffort(effort.value));
        radio.addEventListener("change", pickOther);
        other.addEventListener("input", pickOther);
        rows.push(h("label", { class: "job-option" }, radio, h("span", { class: "grow col" }, h("span", {}, "Other…"), h("span", { class: "sub" }, catalog.otherHint ? `By the full name (${catalog.otherHint})` : "By the full name"), other)));
      }
      fillEffort(cur.effort);
      const save = h("button", { class: "primary" }, "Save");
      save.addEventListener("click", async () => {
        const model = chosen && chosen !== "default" ? chosen : undefined;
        try {
          await saveBuildModel(s, t.name, { model, effort: effort.value || undefined });
          // As the Builds apps row says it, in one sentence.
          toast(`${t.label} builds apps with ${modelWords({ model, effort: effort.value || undefined }, catalog, { inSentence: true })}.`);
          close(true);
        } catch (e) {
          fail(e);
        }
      });
      return [
        h("fieldset", { class: "job" }, rows),
        h("label", { class: "field" }, h("span", { class: "label" }, "Effort"), effort),
        h("div", { class: "small faint" }, "Agents that ask for a build can pick a model too, from the ones you allow (Settings › AI)."),
        sheetActions(h("button", { onclick: () => close() }, "Cancel"), save),
      ];
    },
  });
}

/** O4 The models agents may ask a build to use, for the agent that builds (Default always). */
async function agentModelsSheet(t) {
  const [catalog, s] = await Promise.all([api(`/tools/${enc(t.name)}/models`), api("/settings")]);
  const allowed = new Set(catalog.agentModels ?? ["default"]);
  const extra = [...allowed].filter((id) => !catalog.models.some((m) => m.id === id)).map((id) => ({ id, label: id, kind: "pinned" }));
  return formSheet({
    icon: agentTileOf(t, 44),
    title: "Models agents may ask for",
    sub: `When an agent asks ${t.label} for a build`,
    width: 520,
    build: (close) => {
      const boxes = [...catalog.models, ...extra].map((m) => ({ m, box: h("input", { type: "checkbox", checked: m.id === "default" || allowed.has(m.id), disabled: m.id === "default" }) }));
      const save = h("button", { class: "primary" }, "Save");
      save.addEventListener("click", async () => {
        const list = boxes.filter((b) => b.box.checked).map((b) => b.m.id);
        try {
          setSettings(await api("/settings", { method: "PUT", body: { agentModels: { ...(s.agentModels ?? {}), [t.name]: list } } }));
          toast(`Agents may ask for ${list.length === 1 ? "the default only" : `${list.length} models`}`);
          close(true);
        } catch (e) {
          fail(e);
        }
      });
      return [
        h("div", { class: "stack-xs" }, boxes.map(({ m, box }) => h("label", { class: "check" }, box, h("span", { class: "col" }, h("span", {}, m.label), m.description && h("span", { class: "sub" }, m.description))))),
        h("div", { class: "small faint" }, "An agent that asks for another model is told which it may use."),
        sheetActions(h("button", { onclick: () => close() }, "Cancel"), save),
      ];
    },
  });
}

/** Where Hewn runs, in words ("this Mac"), once the Agents page has asked: an agent's sheet says where a local one is. */
let machineWord = "this machine";

/** L1 Agents: one row per agent identity, with the parts it plays (role chips). */
async function agentsPage() {
  const here = stillHere();
  page("agents", 720, skeleton());
  const [agents, all, jobs, machine] = await Promise.all([api("/agents"), caps().catch(() => new Map()), buildJobs(), hewnMachine()]);
  machineWord = machine.word;
  if (!here()) return;
  rememberAgents(agents);
  setWallpaper(await hues([300, 125]));
  if (!here()) return;
  const { settings: s } = jobs;
  // After a sheet, the page again, while it's the page shown (hewn #327).
  const again = routeAgain();
  const from = (a) => (a.via === "local" ? `On ${machine.word}` : a.via === "tunnel" ? `Through ${a.address ?? "the public address"}` : "Connected");
  const roleChips = (a) => {
    const tool = toolOf(a);
    const jobChip = a.via === "local" && tool && s.builder === tool && buildsChosen(s) && h("a", { class: "pill", href: "#/settings/ai", onclick: (e) => e.stopPropagation() }, "builds apps");
    // Only the builder's job is a chip: what an agent may do is in its lines above (the steward on round 2).
    return jobChip && h("div", { class: "role-chips" }, jobChip);
  };
  const recent = (a) => a.lastUsedAt && Date.now() - Date.parse(a.lastUsedAt) < 5 * 60000;
  const row = (a) =>
    h(
      "li",
      { class: "link agent-row", tabindex: 0, onclick: () => agentSheet(a, all).then(again), onkeydown: (e) => e.key === "Enter" && agentSheet(a, all).then(again) },
      agentTile(catalogOf(a)?.id ?? a.id, a.name),
      h(
        "div",
        { class: "grow stack-xs" },
        h("span", { class: "row tight strong" }, h("span", { class: `dot ${recent(a) ? "ok" : ""}` }), a.name),
        // One sentence a line (the owner's rule): where it connects from, what it may do, and when it was last used, muted.
        h("span", { class: "sub" }, [a.via === "local" || a.via === "tunnel" ? `${from(a)}.` : "", ...scopeLines(a, all)].filter(Boolean).map((l) => h("div", {}, ...[l].flat())), h("div", { class: "muted" }, a.lastUsedAt ? `Used ${ago(a.lastUsedAt)}` : "Not used yet")),
        roleChips(a),
      ),
    );
  page(
    "agents",
    720,
    h("div", { class: "row between" }, h("h1", { class: "flush" }, "Agents"), h("button", { class: "primary", onclick: () => addSheet().then(again) }, "Add…")),
    h("div", { class: "card list-card" }, h("ul", { class: "list" }, agents.length ? agents.map(row) : h("li", {}, h("span", { class: "grow muted" }, "No agents connected yet."), h("button", { class: "sm", onclick: () => connectDialog().then(again) }, "Connect an agent")))),
  );
}

/**
 * L2 An agent: its scopes as switches (each saves at once, with Undo), "only some tools" as a tool
 * picker, and Disconnect. Replaces the inline Edit.
 */
function agentSheet(a, all) {
  const max = new Set(a.maxScopes ?? SCOPES.map(([s]) => s));
  return modal(
    (close) => {
      const switches = h("div", { class: "settings-list" });
      const save = async (body, message, undo) => {
        const next = await api(`/agents/${enc(a.id)}`, { method: "PUT", body });
        Object.assign(a, body.scopes ? { scopes: body.scopes } : {}, body.capabilities ? { capabilities: body.capabilities } : {}, body.approvalMode ? { approvalMode: body.approvalMode } : {}, next?.scopes ? { scopes: next.scopes } : {});
        render();
        toast(message, { undo });
      };
      const render = () => {
        put(
          switches,
          SCOPES.filter(([scope]) => max.has(scope)).map(([scope, text, verb]) => {
            const sw = h("input", { type: "checkbox", class: "switch", checked: a.scopes.includes(scope), "aria-label": text });
            sw.addEventListener("change", () => {
              const before = [...a.scopes];
              const scopes = sw.checked ? [...new Set([...before, scope])] : before.filter((x) => x !== scope);
              save({ scopes }, sw.checked ? `${a.name} can now ${verb}` : `${a.name} can no longer ${verb}`, () => save({ scopes: before }, `Undone: ${a.name} settings restored`)).catch((e) => ((sw.checked = !sw.checked), fail(e)));
            });
            return h("label", { class: "setting compact" }, h("div", { class: "grow" }, h("span", {}, text)), sw);
          }),
          (() => {
            const some = a.capabilities !== "*";
            const sw = h("input", { type: "checkbox", class: "switch", checked: some, "aria-label": "Only some apps" });
            sw.addEventListener("change", () => {
              // Either way it starts afresh: no tool stays switched off (the server forgets them too).
              const except = a.except;
              a.except = [];
              save({ capabilities: sw.checked ? [] : "*" }, sw.checked ? `${a.name} sees no apps until you pick some` : `${a.name} sees all your apps`).catch((e) => ((a.except = except), fail(e)));
            });
            return [
              h("label", { class: "setting compact" }, h("div", { class: "grow" }, h("span", {}, "Only some apps")), sw),
              some &&
                h(
                  "div",
                  { class: "row tight wrap cap-pick" },
                  [...all.values()]
                    .filter((c) => c.version)
                    .map((c) => {
                      const on = a.capabilities.includes(c.id);
                      return chip(c, undefined, {
                        class: `chip ${on ? "selected" : ""}`,
                        "aria-pressed": String(on),
                        onclick: () => {
                          const next = on ? a.capabilities.filter((x) => x !== c.id) : [...a.capabilities, c.id];
                          save({ capabilities: next }, on ? `${a.name} no longer sees ${c.name}` : `${a.name} sees ${c.name}`).catch(fail);
                        },
                      });
                    }),
                ),
              !some && toolWords(a, all) && h("div", { class: "small faint" }, `Sees ${toolWords(a, all)}, which you change in Info on each app.`),
            ];
          })(),
          // Its approval mode: what happens to its new tools and its changes to yours once they pass the checks.
          (max.has("create") || max.has("modify")) && [
            h("div", { class: "eyebrow", style: { "margin-top": "var(--s4)" } }, "New apps and changes"),
            // Two modes, so a switch, as on the sheet where the agent was approved: the line under it says what the chosen one does.
            (() => {
              let mode = a.approvalMode ?? "wait";
              const toggle = h("div", { class: "segmented self-start", role: "group", "aria-label": "New apps and changes" });
              const line = h("div", { class: "small muted" });
              const draw = () => {
                put(toggle, APPROVAL.map(([m, text]) => h("button", { type: "button", "aria-pressed": String(mode === m), onclick: () => m !== mode && ((mode = m), draw(), save({ approvalMode: m }, `${a.name}: ${text}`).catch(fail)) }, text)));
                put(line, ...APPROVAL.find(([m]) => m === mode)[2].map((l) => h("div", {}, l)));
              };
              draw();
              return h("div", { class: "stack-xs" }, toggle, line);
            })(),
          ],
        );
      };
      render();
      const disconnect = h("button", { class: "ghost danger" }, "Disconnect");
      disconnect.addEventListener("click", async () => {
        if (!(await confirmDialog({ title: `Disconnect ${a.name}?`, body: "It loses all access from the next call on, and it can ask to connect again for you to approve.", confirm: "Disconnect", danger: true }))) return;
        try {
          await api(`/agents/${enc(a.id)}`, { method: "DELETE" });
          toast(`Disconnected ${a.name}`);
          close();
        } catch (e) {
          fail(e);
        }
      });
      return [
        sheetHead(agentTile(catalogOf(a)?.id ?? a.id, a.name, 44), a.name, a.via === "local" || a.via === "tunnel" ? `${a.via === "local" ? `On ${machineWord}` : `Through ${a.address ?? "the public address"}`}${a.createdAt ? `, connected ${ago(a.createdAt)}` : ""}` : a.createdAt ? `Connected ${ago(a.createdAt)}` : "Connected"),
        switches,
        h("div", { class: "actions flush between" }, disconnect, h("button", { class: "primary", onclick: () => close() }, "Done")),
      ];
    },
    { width: 480 },
  );
}

/**
 * An agent asking to connect, as a Request: who it is (its name is self-asserted, so where it
 * returns to is shown too), the code its browser shows, and what it may do. Unticking narrows;
 * nothing can be added beyond what it asked for.
 */
async function agentRequestSheet(p, { inline } = {}) {
  const [all, s] = await Promise.all([caps().catch(() => new Map()), api("/settings").catch(() => null)]);
  // Once a style in Get started set how agents work (#506), the sheet asks what happens to this agent's new tools and
  // changes, starting from that answer; a reconnect starts from its own. Nothing is set until Approve.
  const asksMode = !!s?.agentApprovalMode && (p.requested.includes("create") || p.requested.includes("modify"));
  let mode = p.current?.approvalMode ?? s?.agentApprovalMode;
  const picked = new Set(p.suggested);
  const name = h("input", { type: "text", value: p.suggestedName, "aria-label": "Agent name", maxlength: 40 });
  const currentCaps = Array.isArray(p.current?.capabilities) ? p.current.capabilities : null;
  const onlySome = h("input", { type: "checkbox", class: "switch", checked: !!currentCaps, "aria-label": "Only some apps" });
  const capList = h("div", { class: "cap-pick row tight wrap", hidden: !currentCaps }, [...all.values()].filter((c) => c.version).map((c) => h("label", { class: "chip plain" }, h("input", { type: "checkbox", value: c.id, checked: !!currentCaps?.includes(c.id) }), appIcon(c, { size: 20 }), c.name)));
  onlySome.addEventListener("change", () => (capList.hidden = !onlySome.checked));
  // On a reconnect: the tools it was switched off for stay off, unless you pick some.
  const off = p.current?.capabilities === "*" && toolWords(p.current, all);
  const keeps = off && h("div", { class: "small faint" }, `As now: ${off}.`);
  if (keeps) onlySome.addEventListener("change", () => (keeps.hidden = onlySome.checked));
  const decide = async (approve) => {
    const body = approve ? { approve: true, name: name.value.trim() || p.suggestedName, scopes: [...picked], capabilities: onlySome.checked ? [...capList.querySelectorAll("input:checked")].map((x) => x.value) : "*", ...(asksMode ? { approvalMode: mode } : {}) } : { approve: false };
    const r = await api(`/agents/pending/${enc(p.id)}`, { method: "POST", body });
    toast(approve ? `${name.value.trim() || p.suggestedName} is connected` : `Declined ${p.clientName}`);
    pollInbox();
    return approve ? r.agentId ?? true : null;
  };
  const rows = SCOPES.filter(([scope]) => p.requested.includes(scope)).map(([scope, text]) => {
    const sw = h("input", { type: "checkbox", class: "switch", checked: picked.has(scope), "aria-label": text });
    sw.addEventListener("change", () => (sw.checked ? picked.add(scope) : picked.delete(scope)));
    const added = p.current && !p.current.scopes.includes(scope);
    // "Change existing ones" stays amber on purpose: an agent that can change tools can change what
    // the code behind your data does (owner, 2026-10-19).
    return { pill: kindTag(scope === "discover" || scope === "invoke" || scope === "inbox" ? "use" : "make", scope === "modify" ? "warn" : ""), main: h("span", {}, text), sub: added ? "New: it doesn't have this now" : null, control: sw };
  });
  const extra = h(
    "div",
    { class: "stack-sm" },
    h("label", { class: "setting compact" }, h("div", { class: "grow" }, h("span", {}, "Only some apps")), onlySome),
    keeps,
    capList,
    asksMode &&
      h(
        "div",
        { class: "stack-xs" },
        h("div", { class: "eyebrow" }, "New apps and changes"),
        (() => {
          // Two modes, so a switch: the line under it says what the chosen one does.
          const toggle = h("div", { class: "segmented self-start", role: "group", "aria-label": "New apps and changes" });
          const line = h("div", { class: "small muted" });
          const draw = () => {
            put(toggle, APPROVAL.map(([m, text]) => h("button", { type: "button", "aria-pressed": String(mode === m), onclick: () => ((mode = m), draw()) }, text)));
            put(line, ...APPROVAL.find(([m]) => m === mode)[2].map((l) => h("div", {}, l)));
          };
          draw();
          return [toggle, line];
        })(),
      ),
    h("label", { class: "field" }, h("span", { class: "label" }, p.reconnects ? `Name (replaces “${p.reconnects}”)` : "Name"), name),
    h("div", { class: "small faint row tight" }, "Check the code matches the one in the browser window the agent opened:", h("code", { class: "user-code" }, p.userCode)),
  );
  const opts = {
    icon: agentTile(p.clientName, p.clientName, 48),
    title: `${p.clientName} wants to connect`,
    sub: `${p.via === "local" ? `On ${(await hewnMachine()).word}` : `Through ${p.address ?? "the public address"}`}, returns to ${p.redirectHost}, ${ago(p.createdAt)}`,
    rows,
    extra,
    decline: "Decline",
    accept: "Approve",
    onAccept: async (close) => close(await decide(true)),
    onDecline: async (close) => close(await decide(false)),
  };
  if (!inline) return requestSheet(opts);
  // Inside the Connect sheet: the same Request, in place.
  const el = h("div", { class: "card pending-card stack-md" }, sheetHead(opts.icon, opts.title, opts.sub), requestRows(rows), extra, sheetActions(h("button", { onclick: () => decide(false).then(inline, fail) }, "Decline"), h("button", { class: "primary", onclick: () => decide(true).then(inline, fail) }, "Approve")));
  return el;
}

/**
 * L3 An agent's destructive call, as a Request: what it wants to delete, on which tool and with
 * what input, its note, and a timer; Stop or Allow once. The agent is blocked until you decide.
 * With two or more of that agent's destructive calls of that operation waiting, Allow all N allows them all (never hitl calls: one each)
 * (each stays its own call in Activity); never across agents or operations.
 */
async function confirmationSheet(c) {
  const [all, waiting] = await Promise.all([caps().catch(() => new Map()), api("/confirmations").catch(() => [])]);
  const hitl = !!c.hitl;
  // A destructive hitl call waits once, as hitl, and reads as danger with both tags.
  const destructive = c.sideEffect === "destructive";
  // A hitl call (ABI 2.9) is allowed one at a time: one yes covers that call, its input seen, and the hitl calls after it
  // in the same agent's call (#845). No Allow all for it.
  const alike = hitl ? [] : waiting.filter((x) => x.id !== c.id && x.agentId === c.agentId && x.capabilityId === c.capabilityId && x.operation === c.operation);
  const cap = all.get(c.capabilityId) ?? { id: c.capabilityId, name: c.capabilityId };
  // A hitl call is named for where it came from (an agent or a schedule), never "You": the owner hasn't said yes to it
  // yet. The title names an app with its glyph, a toast in words.
  const caller = callerOf(c, all, { size: 20, words: cadenceWords });
  const who = caller.text;
  const asker = caller.agent;
  const [op] = c.operation.split("@");
  const ids = sentWords(c.input);
  // What it wants, in the words of the operation (its confirm title, "Add one to the count?", the owner's ruling for
  // 0.5.0): "Claude Code wants to add one to the count". An operation with no words of its own (its title is only its
  // name) says which app: "Claude Code wants to use ◎ Hitl Counter". The mono row under it names the operation.
  const own = c.confirm?.title && c.confirm.title !== `${opWords(op)}?` ? c.confirm.title.replace(/[?.]$/, "") : null;
  const wants = own ? (/^[A-Z][a-z]/.test(own) ? own[0].toLowerCase() + own.slice(1) : own) : null;
  const timer = h("span", {});
  const tick = () => (timer.textContent = `Waiting ${mmss(Date.now() - Date.parse(c.createdAt))}`);
  tick();
  const t = setInterval(tick, 1000);
  const decide = (approve) => async (close) => {
    const r = await api(`/confirmations/${enc(c.id)}`, { method: "POST", body: { approve } });
    // A hitl call whose caller stopped waiting ran on this allow: how it went, as Activity has it.
    if (r?.ran) {
      // It stopped at a destructive call of its own that waits for the owner: what waits now, named as its Inbox row is, with Review.
      const w = r.ran.waiting;
      if (w) {
        const wCap = (await caps().catch(() => new Map())).get(w.capabilityId) ?? { id: w.capabilityId, name: w.capabilityId };
        const review = async () => {
          const next = (await api("/confirmations")).find((x) => x.id === w.id);
          if (next) await confirmationSheet(next);
        };
        toast([opWords(w.operation.split("@")[0]), " in ", capRef(wCap, w.capabilityId), " waits for you"], { dot: "warn", ms: Infinity, dismiss: true, action: ["Review", review] });
      } else if (r.ran.error) toast([opWords(op), " on ", capRef(cap, c.capabilityId), ` failed: ${r.ran.error.message}`], { dot: "danger", ms: Infinity, dismiss: true });
      else {
        // What ran: the call allowed, or the agent's call it was in, when the run didn't reach it.
        const ran = r.ran.call && (r.ran.call.capabilityId !== c.capabilityId || r.ran.call.operation !== c.operation) ? r.ran.call : null;
        const ranCap = ran ? (all.get(ran.capabilityId) ?? { id: ran.capabilityId, name: ran.capabilityId }) : cap;
        toast([opWords((ran?.operation ?? c.operation).split("@")[0]), " in ", capRef(ranCap, ran?.capabilityId ?? c.capabilityId), " ran"]);
      }
    } else {
      // The call named as the "ran" toast names it: "Claude Code may run Increment in ◎ Hitl Counter now".
      const call = [opWords(op), " in ", capRef(cap, c.capabilityId)];
      toast(approve ? (asker ? [`${who} may run `, ...call, " now"] : [...call, " runs now"]) : ["Stopped ", ...call]);
    }
    pollInbox();
    close(approve);
  };
  const allowAll = async (close) => {
    await api("/confirmations/all", { method: "POST", body: { ids: [c.id, ...alike.map((x) => x.id)] } });
    toast(asker ? `${who} may run all ${alike.length + 1} calls now` : `The ${alike.length + 1} calls run now`);
    pollInbox();
    close(true);
  };
  return requestSheet({
    icon: agentTile(c.agentId, who, 48),
    title: asker ? (wants ? `${who} wants to ${wants}` : [`${who} wants to use `, capRef(cap, c.capabilityId)]) : [`${opWords(op)} `, ...caller.from, " waits for you"],
    sub: timer,
    // With no words of its own in the title, the row says what it does: the first sentence of its description, as Info
    // has it (the steward's ruling), never a verb made from its name.
    rows: [{ pill: [destructive && kindTag("destructive", "danger"), hitl && hitlTag({ start: true })], main: [h("span", { class: "row tight wrap" }, h("span", { class: "mono" }, op), "on", capRef(cap, c.capabilityId)), !wants && opSummary(c) && h("span", { class: "sub" }, opSummary(c))], sub: ids || "no input", mono: true }],
    // A hitl call shows the words of the operation (confirm, from the record): what the owner says yes to.
    // (Its title is the sheet title already: under the row only the summary, when it has one.)
    extra: hitl && c.confirm ? !!c.confirm.summary && h("div", { class: "dialog-body muted" }, c.confirm.summary) : alike.length > 0 && h("div", { class: "small muted" }, `${alike.length} more ${alike.length === 1 ? "call" : "calls"} like it waiting:`, alike.map((x) => h("div", { class: "mono" }, sentWords(x.input) || "no input"))),
    quote: c.note,
    decline: "Stop",
    accept: "Allow once",
    alsoAccept: alike.length > 0 && `Allow all ${alike.length + 1}`,
    onAlsoAccept: allowAll,
    danger: destructive,
    onAccept: decide(true),
    onDecline: decide(false),
  }).finally(() => clearInterval(t));
}

/**
 * O5 Add…: the three ways AI touches Hewn, so adding something also teaches the model: an agent
 * that uses your tools, an agent that works for Hewn, a model provider.
 */
/** Resolves once the chosen flow (if any) is done. */
async function addSheet() {
  const next = await modal(
    (close) => {
      // Hewn's own choices: the palette's glyphs for the same places, ink on grey (colour is for tools and brands).
      const choice = (glyph, title, sub, fn) =>
        h("li", { class: "link add-choice", tabindex: 0, onclick: () => close(fn), onkeydown: (e) => e.key === "Enter" && close(fn) }, glyphTile(PALETTE_GLYPHS[glyph], 44), h("div", { class: "grow" }, h("span", { class: "strong" }, title), h("span", { class: "sub" }, sub)));
      return [
        h("h2", { class: "flush" }, "Add"),
        h(
          "ul",
          { class: "list" },
          choice("agent", "An agent that uses your apps", "Claude Code, Codex, OpenCode, claude.ai, ChatGPT, any MCP client", () => connectDialog()),
          // Hosted: the host builds; there are no agents on the machine to work for Hewn.
          !settings?.hosted && choice("hammer", "An agent that works for Hewn", "Builds apps on this machine", () => hewnAgentsSheet()),
          // Hosted: tools that think run on the host's models.
          !settings?.hosted && choice("chip", "A model provider", "Anthropic, OpenAI or OpenRouter, for apps that think", () => go("#/settings/ai/models")),
        ),
        sheetActions(h("button", { onclick: () => close() }, "Close")),
      ];
    },
    { width: 520 },
  );
  // After the sheet has closed: a route() in between would close the next sheet as it opens.
  if (typeof next === "function") await next();
}

/**
 * O7 Agents for Hewn's jobs: the CLIs on this machine (installed, signed in, or coming soon). "How"
 * shows the one sign-in command; "Use" opens the job picker. Look again after installing.
 */
function hewnAgentsSheet() {
  return modal(
    (close) => {
      const list = h("ul", { class: "list" }, h("li", {}, skeleton("60%")));
      const detail = h("div", {});
      const render = async () => {
        const [{ tools, ready, settings: s }, machine] = await Promise.all([buildJobs(), hewnMachine()]);
        const does = (t) => (s.builder === t.name && buildsChosen(s) ? ["builds apps"] : []);
        put(
          list,
          tools.map((t) =>
            h(
              "li",
              {},
              agentTile(t.harnessId ?? t.name, t.label),
              h("div", { class: "grow" }, h("span", {}, t.label), h("span", { class: "sub" }, t.fetchable ? t.fix : !t.found ? "Not installed" : ready(t) ? ["Installed, signed in", ...does(t)].join(", ") : "Installed, not signed in")),
              // Hewn's Docker image: Download (or Try again) only downloads it, and doesn't change who does which job;
              // nothing to do while it downloads.
              ready(t)
                ? h("button", { class: "primary sm", onclick: () => pickJob(t) }, "Use")
                : t.fetchable && !t.fetching
                ? h("button", { class: "primary sm", onclick: () => fetchBuilder(t).then(render) }, t.fetchFailed ? "Try again" : "Download")
                : t.fetching
                ? null
                : h("button", { class: "sm", onclick: () => put(detail, h("div", { class: "stack-sm" }, h("div", { class: "small" }, `${t.label}, in a terminal on ${machine.word}:`), commandBlock(t.command ?? t.fix?.replace(/^(Install it|Sign in): (run )?/, "") ?? t.name)) ) }, "How"),
            ),
          ),
          AGENT_CATALOG.filter((c) => c.buildSoon).map((c) => h("li", { class: "soon" }, agentTile(c.id, c.label), h("div", { class: "grow" }, h("span", {}, c.label), h("span", { class: "sub" }, "Coming soon")))),
        );
        // A download started here: its row changes once it's done.
        watchBuilder("agents-sheet", tools.find((t) => t.fetching), () => list.isConnected && render());
      };
      const pickJob = async (t) => {
        await setJobs(ALL_JOBS, t.name);
        toast(`${t.label} builds apps`);
        render();
      };
      render();
      return [h("h2", { class: "flush" }, `Agents on this machine`), list, detail, h("div", { class: "actions flush between" }, h("button", { class: "ghost", onclick: render }, "Look again"), h("button", { class: "primary", onclick: () => close() }, "Done"))];
    },
    { width: 520 },
  );
}
