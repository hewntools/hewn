// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings: General · AI · Remote access · Data · About.
import { ago, api, appIcon, BRAND, caps, CHANGELOG_URL, capRef, changelogAt, CLI, commandBlock, confirmDialog, dependencyRef, DOCS_URL, docsAt, enc, REPO_URL, fail, formSheet, h, invalidateDeleted, modal, setWallpaper, sheetActions, skeleton, toast, localStore } from "../kit.js";
import { btnGlyph } from "./glyphs.js";
import { docsButtonShown, onDocsButton, showDocsButton } from "./docs-button.js";
import { installFromFileOrLink } from "./install.js";
import { addPasskey, knownPasskeys, passkeyError, passkeysSupported } from "../passkey.js";
import { deviceName } from "./add-passkey.js";
import { addSheet, agentModelsSheet, logoTile, agentTileOf, buildJobs, builderFetchButton, jobPicker, modelSheet, providerTile, watchBuilder } from "./agents.js";
import { applyTheme, THEME_KEY } from "./appearance.js";
import { brandTile, go, browserLocale, browserZone, hewnMachine, hues, onLeave, routeAgain, sandboxNotice, setSettings, settings, shortcutsDialog, stillHere, topBar, view, zoneWords } from "./frame.js";
import { buildsChosen, jobModelOf, modelWords } from "./home.js";
import { allowanceWords, creditWords, modelsPage, PROVIDERS, usd } from "./models.js";
import { instructionsSheet, openCapability } from "./tool-actions.js";
import { addressSheet, backupFolderSheet } from "./setup-sheets.js";
import { segmented } from "./widgets.js";

export { SECTIONS, settingsFrame, settingsPage, usageAsk, usageQuestion };

// ---------- Settings: General · AI · Remote access · Data · About ----------

const SECTIONS = [
  ["general", "General"],
  ["ai", "AI"],
  ["remote", "Remote access"],
  ["data", "Data"],
  ["about", "About"],
];

/** A settings page: the left list of sections, then this one. */
function settingsFrame(section, ...content) {
  view(
    topBar("settings"),
    sandboxNotice(),
    h(
      "main",
      { class: "settings-layout" },
      h("nav", { class: "side-list", "aria-label": "Settings" }, h("div", { class: "eyebrow" }, "Settings"), SECTIONS.map(([k, label]) => h("a", { class: "side-item", href: `#/settings/${k}`, "aria-current": k === section ? "page" : undefined }, label))),
      h("div", { class: "settings-main" }, content),
    ),
  );
}
const setting = (title, sub, ...control) => h("div", { class: "setting" }, h("div", { class: "grow" }, h("span", {}, title), sub && h("span", { class: "sub" }, sub)), control);
const settingsCard = (...rows) => h("div", { class: "card settings-card" }, rows);

async function settingsPage(section = "general", sub) {
  const here = stillHere();
  settingsFrame(section, skeleton());
  setWallpaper(await hues([200, 125]));
  // Each section, started now while this page is still the one shown, keeps its own check.
  if (!here()) return;
  if (section === "ai" && sub === "models") return modelsPage();
  if (section === "ai") return aiSection();
  if (section === "remote") return remoteSection();
  if (section === "data") return dataSection();
  if (section === "about") return aboutSection();
  return generalSection();
}

/** Saves a change, then draws the page again (`again`: taken where the action started, when that's before a wait). */
const saveSettings = async (change, message, again = routeAgain({ once: true })) => {
  try {
    setSettings(await api("/settings", { method: "PUT", body: change }));
    toast(message);
  } catch (e) {
    fail(e);
  }
  again();
};

/** N1 General: appearance, the owner's time zone, how long an untouched Home updates, the sandbox, the Docs button, the usage counts. */
async function generalSection() {
  const here = stillHere();
  const s = setSettings(await api("/settings"));
  const sandbox = h("input", { type: "checkbox", class: "switch danger", checked: s.sandbox, "aria-label": "Sandbox" });
  sandbox.addEventListener("change", async () => {
    // Taken before the confirm: its answer comes a task after the dialog closes, when the owner may have gone on.
    const again = routeAgain({ once: true });
    if (sandbox.checked) return saveSettings({ sandbox: true }, "Sandbox is on", again);
    const ok = await confirmDialog({ title: "Turn off the sandbox?", body: "App code and builders then run with your full access, network included, until you turn it back on.", confirm: "Turn off", danger: true });
    if (ok) saveSettings({ sandbox: false }, "Sandbox is off", again);
    else sandbox.checked = true;
  });
  const theme = localStore.get(THEME_KEY) ?? "system";
  const appearance = segmented([["system", "System"], ["dark", "Dark"], ["light", "Light"]], theme, (v) => (v === "system" ? localStore.remove(THEME_KEY) : localStore.set(THEME_KEY, v), applyTheme(v)), { label: "Appearance" });
  const zone = s.timeZone ?? browserZone();
  const locale = s.locale ?? browserLocale() ?? "en-US";
  // How long an open Home nobody touches keeps asking for changes (home.js). Hosted: the host's, not shown.
  const idleOptions = [[0, "Always"], [10, "10 minutes"], [30, "30 minutes"], [60, "1 hour"]];
  const idle = h("select", { class: "setting-select", "aria-label": "Home keeps updating" }, idleOptions.map(([v, l]) => h("option", { value: v, selected: v === (s.homeIdleMinutes ?? 0) }, l)));
  idle.addEventListener("change", () => saveSettings({ homeIdleMinutes: Number(idle.value) }, Number(idle.value) ? `An untouched Home stops updating after ${idleOptions.find(([v]) => v === Number(idle.value))[1]}` : "Home keeps updating while it's open"));
  // The ? by the Inbox, kept in this browser as the appearance is.
  const docsButton = h("input", { type: "checkbox", class: "switch", checked: docsButtonShown(), "aria-label": "Docs button" });
  docsButton.addEventListener("change", () => showDocsButton(docsButton.checked));
  // Off until the owner says yes: not answered sends nothing either.
  const usageCounts = h("input", { type: "checkbox", class: "switch", checked: s.usageCounts === true, "aria-label": "Send anonymous usage counts" });
  usageCounts.addEventListener("change", () => saveSettings({ usageCounts: usageCounts.checked }, usageCounts.checked ? "Anonymous usage counts are on" : "Anonymous usage counts are off"));
  if (!here()) return;
  // Hidden from its own menu (whose note sends the owner here), or in another tab: the switch follows, until the
  // owner leaves the page.
  onLeave(onDocsButton((shown) => (docsButton.checked = shown)));
  settingsFrame(
    "general",
    h("h1", { class: "flush" }, "General"),
    settingsCard(
      // Under its word on a phone: beside it, the choice cuts "Appearance" off on a narrow one.
      h("div", { class: "setting stack-narrow" }, h("div", { class: "grow" }, h("span", {}, "Appearance")), appearance),
      setting("Time zone", `New schedules use ${zoneWords(zone)}.`, h("button", { class: "sm", onclick: () => timeZoneSheet(zone) }, "Change…")),
      setting("Dates", dateExample(locale), h("button", { class: "sm", onclick: () => datesSheet(locale) }, "Change…")),
      !s.hosted && setting("Home keeps updating", "How long an open Home nobody touches keeps showing changes", idle),
      // Hosted: the host runs the sandbox.
      !s.hosted && setting("Sandbox", "Confines app code and the network access of apps", sandbox),
      setting("Docs button", "The ? by the Inbox opens the docs.", docsButton),
      // Hosted: never asked, never sent.
      !s.hosted && setting("Send anonymous usage counts", usageWhy(), usageCounts),
    ),
  );
}

function timeZoneSheet(current) {
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [current];
  return formSheet({
    title: "Time zone",
    sub: [h("div", {}, "New schedules run in this time zone."), h("div", {}, "Schedules you already have keep their own time zone.")],
    build: (close) => {
      const select = h("select", { "aria-label": "Time zone" }, zones.map((z) => [z, zoneWords(z)]).sort(([, a], [, b]) => a.localeCompare(b)).map(([z, w]) => h("option", { value: z, selected: z === current }, w)));
      return [
        h("label", { class: "field" }, h("span", { class: "label" }, "Time zone"), select),
        h("button", { class: "link self-start zone-use", onclick: () => (select.value = browserZone()) }, `Use the browser time zone: ${zoneWords(browserZone())}`),
        sheetActions(h("button", { onclick: () => close() }, "Cancel"), h("button", { class: "primary", onclick: () => (close(), saveSettings({ timeZone: select.value }, `Time zone: ${zoneWords(select.value)}`)) }, "Save")),
      ];
    },
  });
}

/** A date and a time as `locale` writes them: today at 18:00 ("27 Dec 2026, 18:00", "Dec 27, 2026, 6:00 PM"). */
function dateExample(locale) {
  const at = new Date();
  at.setHours(18, 0, 0, 0);
  const h24 = /^h2[34]$/.test(new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle ?? "");
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: h24 ? "2-digit" : "numeric", minute: "2-digit" }).format(at);
}

/** Common ways to write dates, after the one set now and the browser's own. */
const COMMON_LOCALES = ["en-US", "en-GB", "en-AU", "en-CA", "en-IN", "sv-SE", "da-DK", "nb-NO", "fi-FI", "de-DE", "nl-NL", "fr-FR", "es-ES", "es-MX", "it-IT", "pt-PT", "pt-BR", "pl-PL", "cs-CZ", "ja-JP", "ko-KR", "zh-CN"];

/**
 * The languages to pick from, each once: the one set now, English for this browser's region (the default), the
 * browser's own languages, and the common ones. Hewn's words are English: a date in another language makes mixed
 * sentences, which is the owner's pick to make.
 */
function dateLocales(current) {
  const tags = [current, browserLocale(), ...(navigator.languages ?? []), ...COMMON_LOCALES].filter(Boolean).flatMap((t) => {
    try {
      return Intl.getCanonicalLocales(t);
    } catch {
      return [];
    }
  });
  return [...new Set(tags)];
}

/** Settings › General › Dates: the language apps write dates and times in (ctx.locale). */
function datesSheet(current) {
  // In English, as every option: "English for Sweden", "Swedish for Sweden", "German" (a language with no region).
  const name = (tag) => {
    try {
      const l = new Intl.Locale(tag);
      const language = new Intl.DisplayNames(["en"], { type: "language" }).of(l.language) ?? l.language;
      return l.region ? `${language} for ${new Intl.DisplayNames(["en"], { type: "region" }).of(l.region) ?? l.region}` : language;
    } catch {
      return tag;
    }
  };
  return formSheet({
    title: "Dates",
    sub: "Dates and times in apps, and in what they send, follow this format.",
    build: (close) => {
      const select = h("select", { "aria-label": "Dates" }, dateLocales(current).map((t) => h("option", { value: t, selected: t === current }, `${dateExample(t)}, ${name(t)}`)));
      const here = browserLocale();
      // With a language other than English picked, a line under the list says the rest stays English (owner, #749).
      const english = (t) => { try { return new Intl.Locale(t).language === "en"; } catch { return true; } };
      const only = h("span", { class: "hint", "aria-live": "polite" });
      const say = () => {
        only.hidden = english(select.value);
        only.textContent = only.hidden ? "" : "Only dates change, and the words stay in English.";
      };
      select.addEventListener("change", say);
      say();
      return [
        // The sheet's title names it: the select carries the name for a screen reader alone.
        h("label", { class: "field" }, select, only),
        // Only while another language is set: with the default set, it would offer what's already picked.
        here && here !== current && h("button", { class: "link self-start", onclick: () => ((select.value = here), say()) }, `Use ${name(here)} (${dateExample(here)})`),
        sheetActions(h("button", { onclick: () => close() }, "Cancel"), h("button", { class: "primary", onclick: () => (close(), saveSettings({ locale: select.value }, `Dates set: ${dateExample(select.value)}`)) }, "Save")),
      ];
    },
  });
}

/** Which login Hewn starts Claude Code with, for every build and talk on this machine: its sign-in, or your Anthropic key from Models. */
async function runsOnSheet(current, keySet) {
  const machine = await hewnMachine();
  const CHOICES = [
    ["sign-in", "Your sign-in", `The Claude account that Claude Code uses on ${machine.word}.`],
    ["key", "Your Anthropic secret", keySet ? ["Use it for builds that agents start while you're away.", "Anthropic bills each build."] : "Add an Anthropic secret under Models first."],
  ];
  return formSheet({
    title: "Runs on",
    sub: "The login Claude Code uses, for your builds and your agents'",
    build: (close) => {
      const radios = CHOICES.map(([value, text, sub]) => {
        const r = h("input", { type: "radio", name: "runs-on", value, checked: value === current, disabled: value === "key" && !keySet && current !== "key", "aria-label": text });
        return { value, r, row: h("label", { class: `setting compact${r.disabled ? " faint" : ""}` }, h("div", { class: "grow stack-xs" }, h("span", {}, text), [sub].flat().map((line) => h("span", { class: "small faint" }, line))), r) };
      });
      const save = h("button", { class: "primary" }, "Save");
      save.addEventListener("click", () => {
        const chosen = radios.find((x) => x.r.checked);
        close();
        if (chosen && chosen.value !== current) saveSettings({ claudeRunsOn: chosen.value }, `Claude Code runs on ${chosen.value === "key" ? "your Anthropic secret" : "your sign-in"}`);
      });
      return [h("div", { class: "stack-xs" }, radios.map((x) => x.row)), sheetActions(h("button", { onclick: () => close() }, "Cancel"), save)];
    },
  });
}

/**
 * O1 Settings › AI: what Hewn runs AI for. Building tools (talking a request through, then building
 * it) runs one agent, on this machine and its own account, or the host's builder. Thinking inside
 * tools is a metered API call with your key.
 */
async function aiSection() {
  const here = stillHere();
  const again = routeAgain();
  const [{ tools, settings: s, ready }, m, machine] = await Promise.all([buildJobs(), api("/models").catch(() => null), hewnMachine()]);
  const tile = (t) => agentTileOf(t, 20);
  const builder = tools.find((x) => x.name === s.builder);
  const catalogs = new Map([[s.builder, await api(`/tools/${enc(s.builder)}/models`).catch(() => null)]]);
  // Hewn's Docker image: a builder picked but not there yet (none downloading, none failed) isn't downloaded.
  const notYet = (t) => t.fetchable && !t.fetching && !t.fetchFailed;
  const agentWords = (t) => (t.remote && ready(t) ? t.label : `${t.label}${t.remote ? "" : ` on ${machine.word}`}, ${ready(t) ? "signed in" : notYet(t) ? "Not downloaded" : t.fix ?? "not ready"}`);
  // Hewn's Docker image: the server says so in every state (`image`). The rest are for a Hewn from before #900.
  const inDocker = (t) => !!(t.image || t.fetchable || t.fetching || t.fetchFailed || t.signInWaits);
  const who = (t) => `${t.label}${t.remote ? "" : inDocker(t) ? " in Docker" : ` on ${machine.word}`}`;
  /**
   * Builds apps, in one sentence: who builds on which model, or the state that keeps it from building, as the command
   * block under the row says what to run. The model comes back once it's ready.
   */
  const buildsWords = (t) =>
    t.loggedIn === false
      ? `${who(t)} is not signed in.`
      : t.fetching
        ? `${who(t)} is downloading…`
        : t.fetchFailed
          ? `${who(t)} didn't download.`
          : notYet(t)
            ? `${who(t)} is not downloaded.`
            : !t.found
              ? `${who(t)} is not installed.`
              : ready(t)
                ? `${who(t)} with ${modelWords(jobModelOf(s, "builder"), catalogs.get(t.name), { inSentence: true })}.`
                : `${agentWords(t)}, ${modelWords(jobModelOf(s, "builder"), catalogs.get(t.name))}`;
  /** Who builds tools, on which model; Change picks the agent, Model… the model and effort. */
  const buildsRow = () => {
    const chosen = buildsChosen(s);
    return h(
      "div",
      { class: "setting" },
      h(
        "div",
        { class: "grow" },
        h("span", { class: "strong" }, "Builds apps"),
        h("span", { class: "sub row tight" }, chosen && builder ? [tile(builder), buildsWords(builder)] : "Not chosen"),
      ),
      // Hewn's Docker image: download it (again) when it isn't there and isn't downloading.
      chosen && builderFetchButton(builder, again),
      chosen && builder && !builder.fetchable && h("button", { class: "sm", onclick: () => modelSheet(builder).then((saved) => saved && again()) }, "Model…"),
      // Hosted: the host builds; only the model and effort are the owner's.
      !s.hosted && h("button", { class: "sm", onclick: () => jobPicker({ thenModel: true }).then(again) }, chosen ? "Change…" : "Choose…"),
    );
  };
  const n = s.maxBuildAttempts;
  const attempts = h(
    "span",
    { class: "stepper" },
    h("button", { "aria-label": "Fewer attempts", disabled: n <= 1, onclick: () => saveSettings({ maxBuildAttempts: n - 1 }, `Build attempts: ${n - 1}`) }, "−"),
    h("output", { title: "Build attempts" }, String(n)),
    h("button", { "aria-label": "More attempts", disabled: n >= 5, onclick: () => saveSettings({ maxBuildAttempts: n + 1 }, `Build attempts: ${n + 1}`) }, "+"),
  );
  const builds = buildsRow();
  // Claude Code on this machine, building or talking requests through: which login it starts with. Codex and OpenCode
  // run on your own sign-in.
  const anthropicKey = !!m?.providers?.find((p) => p.id === "anthropic")?.keySet;
  const onKey = (s.claudeRunsOn ?? "sign-in") === "key";
  const runsOn =
    !s.hosted &&
    (s.builder === "claude" || s.intake === "claude") &&
    h(
      "div",
      { class: "setting" },
      h("div", { class: "grow" }, h("span", { class: "strong" }, "Runs on"), h("span", { class: "sub" }, onKey ? (anthropicKey ? "Your Anthropic secret" : "Your sign-in, with no Anthropic secret in Models") : "Your sign-in")),
      h("button", { class: "sm", onclick: () => runsOnSheet(s.claudeRunsOn ?? "sign-in", anthropicKey) }, "Change…"),
    );
  // As the server has it (the owner's ticks, else its default for this agent).
  const allowed = catalogs.get(s.builder)?.agentModels ?? ["default"];
  const asks =
    builder &&
    h(
      "div",
      { class: "setting" },
      h("div", { class: "grow" }, h("span", { class: "strong" }, "Agents may ask for"), // How many, not their names in a row: Change… lists each one.
        h("span", { class: "sub" }, `${allowed.length} ${allowed.length === 1 ? "model" : "models"}`)),
      h("button", { class: "sm", onclick: () => agentModelsSheet(builder).then((saved) => saved && again()) }, "Change…"),
    );
  const prov = m?.provider && m.providers.find((p) => p.id === m.provider);
  // The owner's standing rules for building: the intake remembers them, the builder reads them on every build.
  const rules = await api("/instructions").then((r) => r.lines).catch(() => []);
  const instructions = h(
    "div",
    { class: "setting" },
    h("div", { class: "grow" }, h("span", { class: "strong" }, "Instructions for building", rules.length > 0 && h("span", { class: "count" }, String(rules.length))), h("span", { class: "sub clip-1" }, rules.length ? rules[0] : "None yet")),
    h("button", { class: "sm", onclick: () => instructionsSheet().then((saved) => saved && again()) }, "Edit…"),
  );
  // When your builder reads code by itself (an agent's tool, a file or a link you install) or only when you ask: each read is a model call.
  const reading = h(
    "div",
    { class: "setting stack-narrow" },
    h("div", { class: "grow" }, h("span", { class: "strong" }, "Reading code"), h("span", { class: "sub" }, "Your builder says what an app from an agent, a file or a link does with your data before you allow or install it")),
    segmented([["always", "Every time"], ["asked", "When I ask"]], s.codeReading ?? "always", (v) => saveSettings({ codeReading: v }, v === "asked" ? "Code is read when you ask" : "Code is read every time"), { label: "Reading code" }),
  );
  // The second look at a new tool's screen (the passes after its checks): each is another run of your builder.
  // As a set (the host takes them in any order, and twice). The craft alone (set elsewhere) shows as itself until another is chosen.
  const on = new Set(s.buildPasses ?? ["critique", "craft"]);
  const secondLook = on.has("critique") ? (on.has("craft") ? "both" : "critique") : on.has("craft") ? "craft" : "off";
  const looking = h(
    "div",
    { class: "setting stack-narrow" },
    h("div", { class: "grow" }, h("span", { class: "strong" }, "Second look for new apps"), h("span", { class: "sub" }, "A critique of the design of a new app against what you asked for, then a pass on the details, each as another run.")),
    segmented(
      [["both", "Critique and craft"], ["critique", "Critique only"], ...(secondLook === "craft" ? [["craft", "Craft only"]] : []), ["off", "Off"]],
      secondLook,
      (v) => saveSettings({ buildPasses: v === "both" ? ["critique", "craft"] : v === "critique" ? ["critique"] : v === "craft" ? ["craft"] : [] }, v === "both" ? "A new app gets a critique and the craft" : v === "critique" ? "A new app gets a critique" : v === "craft" ? "A new app gets the craft" : "A new app gets no second look"),
      { label: "Second look for new apps" },
    ),
  );
  if (!here()) return;
  // Hewn's Docker image, downloading, or waiting for the sign-in in the terminal: look again, so the row changes once it's done.
  watchBuilder("settings-ai", buildsChosen(s) ? builder : undefined, () => here() && again());
  settingsFrame(
    "ai",
    h("div", { class: "row between" }, h("h1", { class: "flush" }, "AI"), h("button", { onclick: () => addSheet().then(again) }, "Add…")),
    settingsCard(
      h(
        "div",
        { class: "setting-with-extra" },
        builds,
        // Only a terminal can sign Claude Code in: the command, to copy, the row's width.
        // What readies it (its install or its sign-in), under the row's one sentence.
        buildsChosen(s) && builder && !ready(builder) && builder.command && h("div", { class: "setting-command" }, commandBlock(builder.command)),
        // Why a download failed, under the row as its own sentence: Try again on the row does it again.
        buildsChosen(s) && builder?.fetchFailed && h("p", { class: "small muted setting-command" }, `${builder.fetchFailed[0].toUpperCase()}${builder.fetchFailed.slice(1)}${/[.!?…]$/.test(builder.fetchFailed) ? "" : "."}`),
        h("div", { class: "row tight attempts" }, h("span", { class: "small faint" }, "Build attempts"), attempts),
      ),
      runsOn,
      asks,
      instructions,
      reading,
      looking,
      h(
        "div",
        { class: "setting" },
        h(
          "div",
          { class: "grow" },
          // Hosted: one allowance covers building, the talks before it and tools that think.
          h("span", { class: "strong" }, m?.host ? (m.host.allowance?.unit ?? m.host.charges.totals[0]?.unit ?? "Credits") : "Thinks inside apps"),
          h(
            "span",
            { class: "sub row tight" },
            // Hosted: included; what was used this month (it's implied who runs them).
            m?.host
              ? m.host.allowance
                ? `For builds, talks and apps that think. ${allowanceWords(m.host.allowance)}`
                : m.host.charges.totals.length ? `${m.host.charges.totals.map(creditWords).join(", ")} used this month` : "Included"
              : prov
                ? [providerTile(prov.id, 20), `${PROVIDERS[prov.id].label}, on your secret, ${usd(m.spend.totalUsd)} of ${usd(m.spend.capUsd)} this month`]
                : "No provider yet",
          ),
        ),
        h("a", { class: "btn sm", href: "#/settings/ai/models" }, "Models ›"),
      ),
    ),
  );
}

/** M1 Remote access: the public address (DNS and Caddy behind Set up…), passkeys, signed-in browsers. */
async function remoteSection() {
  const here = stillHere();
  const again = routeAgain();
  const [remote, sessions] = await Promise.all([api("/remote").catch(() => null), api("/sessions").catch(() => [])]);
  const removePasskey = (p) => async () => {
    if (!(await confirmDialog({ title: `Remove “${p.name}”?`, body: settings?.hosted ? "That device then signs in from your account again." : "That device then needs a sign-in link from the server again.", confirm: "Remove", danger: true }))) return;
    try {
      await api(`/passkeys/${enc(p.id)}`, { method: "DELETE" });
      toast("Passkey removed");
      again();
    } catch (e) {
      fail(e);
    }
  };
  const addHere = async () => {
    try {
      await addPasskey(deviceName(navigator.userAgent));
      toast("Passkey added");
      again();
    } catch (e) {
      fail(new Error(passkeyError(e)));
    }
  };
  const revoke = (x) => async () => {
    try {
      await api(`/sessions/${enc(x.id)}`, { method: "DELETE" });
      toast("Signed out that browser");
      again();
    } catch (e) {
      fail(e);
    }
  };
  const signOut = async () => {
    await api("/sessions/signout", { method: "POST" }).catch(() => {});
    location.reload();
  };
  const setUp = () => addressSheet(remote);
  if (!here()) return;
  settingsFrame(
    "remote",
    h("h1", { class: "flush" }, "Remote access"),
    // Hosted: the address is the host's; nothing to set up.
    settingsCard(setting("Public address", remote?.url ? remote.url : settings?.hosted ? "Not set up yet" : "Not set", !settings?.hosted && h("button", { class: "sm", onclick: setUp }, "Set up…"))),
    remote &&
      h(
        "div",
        { class: "card settings-card" },
        h("div", { class: "eyebrow card-eyebrow" }, "Passkeys"),
        remote.passkeys.map((p) => setting(p.name, `${p.works ? "Passkey" : `For ${p.host}, not the current address`}, added ${ago(p.createdAt)}, last used ${p.lastUsedAt ? ago(p.lastUsedAt) : "never"}`, h("button", { class: "sm ghost danger", onclick: removePasskey(p) }, "Remove"))),
        !remote.passkeys.length && setting("None yet", settings?.hosted ? "Added on the device that uses them: sign in there from your account, then add one." : remote.url ? `Added on the device that uses them: sign in there with ${CLI} open --print, then add one.` : "Passkeys work on the public address."),
        // Not once this browser has one for this address (made here, or signed in with).
        remote.here === "public" && passkeysSupported() && !remote.passkeys.some((p) => p.works && knownPasskeys().includes(p.id)) && setting("Add a passkey", "On this device, you sign in with Face ID, a fingerprint or the screen lock", h("button", { class: "sm", onclick: addHere }, "Add passkey")),
      ),
    h(
      "div",
      { class: "card settings-card" },
      h("div", { class: "eyebrow card-eyebrow" }, "Signed-in browsers"),
      sessions.map((x) => setting(deviceName(x.userAgent), `${x.current ? "This browser, last used" : "Last used"} ${x.lastSeenAt ? ago(x.lastSeenAt) : "never"}, signed in ${x.createdAt ? ago(x.createdAt) : "earlier"}`, h("button", { class: "sm ghost danger", onclick: x.current ? signOut : revoke(x) }, "Sign out"))),
    ),
  );
}

/** N2 Data: backups (with a warning when they share a disk with the data), call logs, deleted tools. */
async function dataSection() {
  const here = stillHere();
  const again = routeAgain();
  const [s, backups, deleted] = await Promise.all([api("/settings"), api("/backups").catch(() => null), api("/capabilities?archived=1").catch(() => [])]);
  setSettings(s);
  const restore = (d) => async () => {
    try {
      await api(`/capabilities/${enc(d.id)}/restore`, { method: "POST" });
      invalidateDeleted();
      toast(`Restored ${d.name}`);
      again();
    } catch (e) {
      fail(e);
    }
  };
  // Delete forever has the id typed, as Start over (the owner's ruling, 2026-12-28): it can't be undone.
  const purge = (d) => async () => {
    const typed = h("input", { type: "text", placeholder: d.id, autocomplete: "off", "aria-label": `Type ${d.id} to confirm` });
    const ok = await modal(
      (close) => {
        const yes = h("button", { class: "danger solid", disabled: true, onclick: () => close(true) }, "Delete forever");
        typed.addEventListener("input", () => (yes.disabled = typed.value.trim() !== d.id));
        return [
          h("h2", { class: "title-ref" }, "Delete ", capRef(d, d.id, { size: 24 }), " forever?"),
          h("div", { class: "muted dialog-body" }, "Only a backup brings back the code, versions, data, logs and secrets."),
          h("label", { class: "field" }, h("span", { class: "label" }, "Type ", h("b", {}, d.id), " to confirm"), typed),
          sheetActions(h("button", { onclick: () => close(false) }, "Cancel"), yes),
        ];
      },
      { width: 440 },
    );
    if (!ok) return;
    try {
      await api(`/capabilities/${enc(d.id)}/purge`, { method: "POST", body: { confirm: d.id } });
      toast([capRef(d, d.id), " permanently deleted"], { dot: "" });
      // Pages name a deleted app from the cached list: this one is gone from it.
      invalidateDeleted();
      again();
    } catch (e) {
      fail(e);
    }
  };
  const backupBtn = h("button", { class: "sm" }, "Back up now");
  backupBtn.addEventListener("click", async () => {
    backupBtn.disabled = true;
    try {
      const b = await api("/backups", { method: "POST" });
      toast(`Backed up, ${Math.round(b.bytes / 1024)} KB`);
      again();
    } catch (e) {
      backupBtn.disabled = false;
      fail(e);
    }
  });
  const folderSheet = () => backupFolderSheet(s, backups).then((change) => change && saveSettings(change, change.backupDir ? "Backup folder saved" : "Backup folder reset to the default"));
  const options = [[7, "1 week"], [14, "2 weeks"], [30, "1 month"], [90, "3 months"], [365, "1 year"], [0, "Forever"]];
  if (!options.some(([v]) => v === s.logRetentionDays)) options.push([s.logRetentionDays, `${s.logRetentionDays} days`]);
  const keep = h("select", { class: "setting-select", "aria-label": "Keep call logs" }, options.map(([v, l]) => h("option", { value: v, selected: v === s.logRetentionDays }, l)));
  keep.addEventListener("change", () => saveSettings({ logRetentionDays: Number(keep.value) }, `Call logs: ${options.find(([v]) => v === Number(keep.value))[1].toLowerCase()}`));
  const sizes = [[50, "50 MB"], [100, "100 MB"], [250, "250 MB"], [500, "500 MB"], [1024, "1 GB"], [5120, "5 GB"]];
  if (!sizes.some(([v]) => v === s.appDataLimitMB)) sizes.push([s.appDataLimitMB, `${s.appDataLimitMB} MB`]);
  const limit = h("select", { class: "setting-select", "aria-label": "Data per app" }, sizes.map(([v, l]) => h("option", { value: v, selected: v === s.appDataLimitMB }, l)));
  limit.addEventListener("change", () => saveSettings({ appDataLimitMB: Number(limit.value) }, `Data per app: up to ${sizes.find(([v]) => v === Number(limit.value))[1]}`));
  const last = backups?.backups?.[0];
  if (!here()) return;
  settingsFrame(
    "data",
    h("h1", { class: "flush" }, "Data"),
    // Hosted: the host keeps backups off the machine; the folder is its business.
    !s.hosted && backups?.sameDisk && h("div", { class: "notice" }, h("span", {}, "Backups are on the same disk as the data.")),
    settingsCard(
      backups && setting("Backups", last ? [h("div", {}, "Every night, keeping 7 daily and 4 weekly."), h("div", {}, `The last one (${Math.round(last.bytes / 1024)} KB) ran ${ago(last.at)}.`)] : "Every night, keeping 7 daily and 4 weekly.", backupBtn),
      !s.hosted && backups && h("div", { class: "setting" }, h("div", { class: "grow" }, h("span", {}, "Folder"), h("span", { class: "sub mono" }, backups.dir)), h("button", { class: "sm", onclick: folderSheet }, "Change…")),
      setting("Keep call logs", "Builds, grants and access changes are always kept", keep),
      setting("Data per app", null, limit),
      setting("Install from a file or link", "An app someone shared with you, as a .hewn.zip or a link to one", h("button", { class: "sm", onclick: () => installFromFileOrLink().catch(fail) }, btnGlyph("install"), h("span", {}, "Install…"))),
    ),
    deleted.length > 0 &&
      h(
        "div",
        { class: "card settings-card" },
        h("div", { class: "eyebrow card-eyebrow" }, "Deleted apps"),
        deleted.map((d) => h("div", { class: "setting" }, appIcon(d, { size: 32 }), h("div", { class: "grow" }, h("span", {}, d.name), h("span", { class: "sub" }, `Deleted ${ago(d.archivedAt)} with the data kept`)), h("span", { class: "row-buttons" }, h("button", { class: "ghost sm danger", onclick: purge(d) }, "Delete forever…"), h("button", { class: "sm", onclick: restore(d) }, "Restore")))),
      ),
  );
}

/** N5 About: version, data format and ABI; up to date or the upgrade command; docs, GitHub, Hewn Feedback, shortcuts, licence. */
/** Every field the usage counts send, and the release check's requests. */
const SENDS_URL = docsAt("what-hewn-sends.md");
const sendsLink = () => h("a", { href: SENDS_URL, target: "_blank", rel: "noopener" }, "What Hewn sends ›");
/** Why the usage counts are asked for: one sentence a line, then What Hewn sends, as Get started words it too. */
const usageLines = () => [h("span", { style: { display: "block" } }, "The counts help decide what to build and fix."), h("span", { style: { display: "block" } }, "They're sent once a day as numbers alone."), h("span", { style: { display: "block" } }, sendsLink())];
/** The usage counts' setting, as Settings › General words it (#522; in About until 0.5.1). */
const usageWhy = usageLines;
/** The usage counts' question, in its dialog and under the Inbox's notice. */
const usageAsk = usageLines;

/**
 * The usage counts' question, in Hewn's own dialog (#492): asked once by Get started and once after an update. Send
 * them turns them on; Not now leaves them unanswered, and an unanswered question sends nothing. Resolves whether
 * they're on.
 */
async function usageQuestion() {
  const yes = await confirmDialog({ title: "Send anonymous usage counts?", body: usageAsk(), confirm: "Send them", cancel: "Not now" });
  if (yes) {
    setSettings(await api("/settings", { method: "PUT", body: { usageCounts: true } }));
    toast("Anonymous usage counts are on");
  }
  // Asked, and answered or not (no answer is a no): Hewn keeps it, so an update's notice doesn't ask again. A yes that
  // wasn't saved threw above, and isn't kept as asked.
  await api("/settings/usage-asked", { method: "POST" }).catch(() => {});
  return yes;
}

async function aboutSection() {
  const here = stillHere();
  // Hewn Feedback: its Official Apps card says whether it's installed, and as which app.
  const [status, machine, s, feedback, all] = await Promise.all([api("/status").catch(() => ({})), hewnMachine(), api("/settings").then(setSettings), api(`/hub/${FEEDBACK}`).catch(() => null), caps().catch(() => new Map())]);
  const newer = status.latest && status.version && cmpVersion(status.latest, status.version) > 0;
  // A bigger update (0.5 on 0.4): never installed by a plain upgrade, so it gets its own card with the steps. Hosted: the host moves it.
  const bigger = !s.hosted && status.newerLine && status.version && cmpVersion(status.newerLine, status.version) > 0 ? status.newerLine : null;
  const minor = (v) => String(v).split(".").slice(0, 2).join(".");
  const checking = s.releaseCheck !== false;
  const releaseCheck = h("input", { type: "checkbox", class: "switch", checked: checking, "aria-label": "Check for new versions" });
  releaseCheck.addEventListener("change", () => saveSettings({ releaseCheck: releaseCheck.checked }, releaseCheck.checked ? "Checking for new versions is on" : "Checking for new versions is off"));
  if (!here()) return;
  settingsFrame(
    "about",
    h("h1", { class: "flush" }, "About"),
    h(
      "div",
      { class: "card about-card" },
      brandTile(56),
      h("div", { class: "grow col" }, h("span", { class: "about-name" }, `${BRAND} ${status.version ?? ""}`), h("span", { class: "small muted" }, [status.dataFormat && `Data format ${status.dataFormat}`, status.abi && `ABI ${status.abi}`, !settings?.hosted && `on ${machine.word}`].filter(Boolean).join(", "))),
      newer || bigger ? h("span", { class: "pill warn with-dot" }, "update") : status.latest ? h("span", { class: "pill ok with-dot" }, "up to date") : h("span", { class: "pill" }, checking ? "can't check now" : "not checked"),
    ),
    newer &&
      h(
        "div",
        { class: "card stack-sm upgrade-card" },
        h("span", { class: "strong" }, `${status.latest} is out`),
        (status.notes ?? []).map((r) => releaseNotes(r, status.notes.length > 1)),
        // Hosted: the host moves this Hewn to new releases.
        settings?.hosted
          ? h("div", { class: "small muted" }, "Upgrades happen for you.")
          : [h("div", { class: "small muted" }, "Upgrade from a terminal, and a backup runs first."), commandBlock(`${CLI} upgrade`)],
        h("a", { class: "small", href: CHANGELOG_URL, target: "_blank", rel: "noopener" }, "What's new ›"),
      ),
    bigger &&
      h(
        "div",
        { class: "card upgrade-card bigger-update" },
        h(
          "div",
          { class: "col" },
          h("div", { class: "row tight" }, h("span", { class: "strong grow" }, `${BRAND} ${bigger} is out`), h("span", { class: "pill info" }, "Bigger update")),
          h("span", { class: "small muted" }, "Some things may work differently after it, so it waits until you choose to update."),
        ),
        h(
          "ol",
          { class: "numbered-steps" },
          h("li", {}, h("div", {}, h("span", { class: "strong" }, "See what changes"), h("a", { class: "small", href: changelogAt(bigger), target: "_blank", rel: "noopener" }, `What's new in ${bigger} ›`))),
          h("li", {}, h("div", {}, h("span", { class: "strong" }, "Run this in a terminal"), commandBlock(`${CLI} upgrade --to ${bigger}`))),
          h("li", {}, h("div", {}, h("span", { class: "strong" }, "That's it"), h("span", { class: "small muted" }, "A backup runs first, then the update and a restart."))),
        ),
        h("div", { class: "small muted upgrade-foot" }, `Until you update, you keep getting ${minor(status.version)} updates.`),
      ),
    settingsCard(
      setting("Docs", "How every part of Hewn works.", h("a", { class: "btn sm", href: DOCS_URL, target: "_blank", rel: "noopener" }, "Open ↗")),
      setting(githubName(), "The code, issues and releases.", h("a", { class: "btn sm", href: REPO_URL, target: "_blank", rel: "noopener" }, "Open ↗")),
      feedback && feedbackRow(feedback, all),
      setting("Keyboard shortcuts", null, h("button", { class: "sm", onclick: shortcutsDialog }, "Show")),
      // Hosted: the host moves this Hewn to new releases.
      !s.hosted && setting("Check for new versions", "Asks npm and GitHub at most twice a day.", releaseCheck),
      setting("License", "AGPL-3.0-or-later, with the spec and UI kit under Apache-2.0."),
    ),
  );
}

/**
 * "GitHub" with its mark on a grey tile, as the agents' tiles draw a brand (the owner asked for the mark, #1012), the size
 * of the Hewn Feedback glyph and laid out as it is (a cap-ref), at the weight of the other titles (.title-ref).
 */
const githubName = () => h("span", { class: "title-ref" }, h("span", { class: "cap-ref" }, logoTile(200, "github", "GH", 20, 0), h("span", {}, "GitHub")));

/** Hewn Feedback, from Official Apps. */
const FEEDBACK = "hewn-feedback";

/**
 * About's row for Hewn Feedback (`t`: its Official Apps card): Open opens the app, under whatever name it was installed
 * as. Not installed, Install it goes to its page in Official Apps (the owner's word, #1012), as a missing app's does.
 */
function feedbackRow(t, all) {
  // Installed or not is Official Apps' word: an installed one is never offered again when the list of apps didn't load.
  const id = t.installedAs;
  const mine = id ? all.get(id) : null;
  const name = mine ? capRef(mine, mine.id) : dependencyRef(t, 20);
  // Opened as Home opens it (its sheets first); not in the list, the list is read again, then its page.
  const open = async () => {
    const c = mine ?? (await caps(true).catch(() => new Map())).get(id);
    return c ? openCapability(c) : go(`#/app/${enc(id)}`);
  };
  const action = id ? h("button", { class: "sm", onclick: () => open().catch(fail) }, "Open") : h("a", { class: "btn sm", href: `#/new/apps/${enc(t.id)}` }, "Install it");
  return setting(name, t.purpose, action);
}

/**
 * One release's notes, as the changelog has them: "**Title.** The rest" bullets, the title in bold. A bullet with a list
 * under it ({ text, sub }) shows that list's bullets as items of their own under it.
 */
function releaseNotes(r, labelled) {
  const line = (text) => {
    const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text);
    const plain = (t) => t.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    return m ? [h("span", { class: "strong" }, plain(m[1])), " ", plain(m[2])] : plain(text);
  };
  const item = (it) => (typeof it === "string" ? h("li", {}, line(it)) : h("li", {}, line(it.text), h("ul", {}, it.sub.map((s) => h("li", {}, line(s))))));
  return h("div", { class: "stack-xs release-notes" }, labelled && h("span", { class: "eyebrow" }, r.version), h("ul", { class: "small" }, r.items.map(item)));
}

/** "0.3.4" vs "0.3.3": >0 when a is newer. Pre-releases sort before their release. */
function cmpVersion(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).replace(/^v/, "").split("-");
    return [...core.split(".").map(Number), pre ? 0 : 1];
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
