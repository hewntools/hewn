// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings › AI › Models: providers and keys, tiers, prices, this month's spend and its cap.
import { api, appIcon, capRef, caps, fail, formSheet, h, kindTag, modal, sheetActions, sheetHead, toast } from "../kit.js";
import { providerTile } from "./agents.js";
import { backLink, browserZone, put, routeAgain, settings, stillHere } from "./frame.js";
import { pollInbox } from "./inbox.js";
import { settingsFrame } from "./settings.js";
import { toolModelSheet } from "./tool-model.js";

export { allowanceWords, creditWords, hostUnits, keySheet, modelPicker, modelsPage, PROVIDERS, TIER_TEXT, titleCase, usd };

// ---------- J1 Settings › AI › Models ----------

const PROVIDERS = {
  anthropic: { label: "Anthropic", sub: "Claude models", keys: "https://console.anthropic.com/settings/keys" },
  openai: { label: "OpenAI", sub: "GPT models", keys: "https://platform.openai.com/api-keys" },
  openrouter: { label: "OpenRouter", sub: "Many vendors with one secret", keys: "https://openrouter.ai/keys" },
};
const TIER_TEXT = { light: "Quick, cheap work: tags, short explanations", standard: "Most work", strong: "Harder reasoning", max: "The most capable" };
const usd = (n) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toFixed(4)}` : "$0");
/**
 * A sum in a hosted Hewn's unit, as Activity and the app's model card both say it (#1025): to two decimals, and a sum
 * that would round to 0 as "under 0.01 Credits". "0 Credits" is only a sum of exactly zero.
 */
const hostUnits = (n, unit) => (n > 0 && n < 0.005 ? `under 0.01 ${unit}` : `${Math.round(n * 100) / 100} ${unit}`);
const perM = (p) => `${usd(p.input * 1e6)} / ${usd(p.output * 1e6)}`;
const titleCase = (t) => t[0].toUpperCase() + t.slice(1);
const modelLabel = (prov, id) => prov.models.find((x) => x.id === id)?.name ?? id;
/** "2027-01-31" → "31 Jan 2027". */
const dayText = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * O8 A provider's key: a Form that checks it (no tokens spent), with an optional date it stops working (providers don't
 * say; a reminder shows in the Inbox a week before). With a key set, it replaces it: the new one is stored only once it passes, else
 * the old one stays; left empty, only the date changes. Resolves the new /models, or null.
 */
function keySheet(m, providerId, { use = false } = {}) {
  const prov = m.providers.find((p) => p.id === providerId);
  const replace = !!prov?.keySet;
  return formSheet({
    title: `${replace ? "Replace the " : ""}${PROVIDERS[providerId].label} secret`,
    sub: replace ? null : "Apps call models with it, metered.",
    build: (close) => {
      const key = h("input", { type: "password", autocomplete: "off", placeholder: replace ? "Paste the new secret" : "Paste the secret", "aria-label": "Secret" });
      const expires = h("input", { type: "date", value: prov?.expiresOn ?? "", "aria-label": "Expires on" });
      const save = h("button", { class: "primary" }, replace ? "Check and replace" : "Check and save");
      const submit = async () => {
        const dateOnly = replace && !key.value.trim();
        if (!key.value.trim() && !dateOnly) return key.focus();
        if (dateOnly && expires.value === (prov.expiresOn ?? "")) return key.focus();
        save.disabled = true;
        try {
          let next = await api(`/models/keys/${providerId}`, { method: "PUT", body: dateOnly ? { expiresOn: expires.value || null } : { key: key.value.trim(), expiresOn: expires.value || null } });
          if (use && next.provider !== providerId) next = await api("/models", { method: "PUT", body: { provider: providerId } });
          toast(dateOnly ? (expires.value ? `${PROVIDERS[providerId].label} secret: expires on ${dayText(expires.value)}` : `${PROVIDERS[providerId].label} secret: no expiry date`) : `${PROVIDERS[providerId].label} secret works`);
          close(next);
        } catch (e) {
          save.disabled = false;
          fail(e);
        }
      };
      save.addEventListener("click", submit);
      key.addEventListener("keydown", (e) => e.key === "Enter" && submit());
      expires.addEventListener("keydown", (e) => e.key === "Enter" && submit());
      setTimeout(() => key.focus());
      return [
        h("label", { class: "field" }, h("span", { class: "label" }, replace ? "New secret" : "Secret"), key, h("span", { class: "hint" }, "Create an API key at ", h("a", { href: PROVIDERS[providerId].keys, target: "_blank", rel: "noopener noreferrer" }, PROVIDERS[providerId].keys.replace(/^https:\/\//, "")))),
        h("label", { class: "field" }, h("span", { class: "label" }, "Expires on"), expires),
        sheetActions(h("button", { onclick: () => close(null) }, "Cancel"), save),
      ];
    },
  });
}

/** Pick one of a provider's models (search, price, images, the suggested one marked). Resolves the id or null. */
function modelPicker({ title, sub, prov, current, suggested }) {
  const search = h("input", { type: "search", placeholder: "Search models", "aria-label": "Search models" });
  const list = h("div", { class: "model-list" });
  return modal(
    (close) => {
      const render = () => {
        const q = search.value.trim().toLowerCase();
        const rows = prov.models.filter((x) => !q || x.id.toLowerCase().includes(q) || (x.name ?? "").toLowerCase().includes(q));
        put(
          list,
          rows.slice(0, 200).map((x) =>
            h(
              "button",
              { class: `model-row ${x.id === current ? "current" : ""}`, onclick: () => close(x.id) },
              h("span", { class: "grow col" }, h("span", {}, x.name ?? x.id, x.id === suggested && h("span", { class: "pill accent model-badge" }, "suggested")), h("span", { class: "sub mono" }, x.id)),
              h("span", { class: "col model-meta" }, h("span", { class: "small" }, x.price ? perM(x.price) : "no price"), h("span", { class: "sub" }, x.images ? "text and images" : x.images === false ? "text only" : "")),
            ),
          ),
          !rows.length && h("div", { class: "muted small" }, "No models match."),
        );
      };
      search.addEventListener("input", render);
      render();
      setTimeout(() => search.focus());
      return [sheetHead(null, title, sub), search, list, sheetActions(h("button", { onclick: () => close(null) }, "Cancel"))];
    },
    { width: 520 },
  );
}

/** Choose the model for one tier from what the active provider's key can use. */
async function tierPicker(m, tier) {
  const prov = m.providers.find((p) => p.id === m.provider);
  const id = await modelPicker({ title: `${titleCase(tier)} tier`, sub: `Prices per million tokens in / out, for ${TIER_TEXT[tier].replace(/^./, (x) => x.toLowerCase())}.`, prov, current: prov.tiers[tier], suggested: prov.suggested.tiers[tier] });
  if (!id) return null;
  try {
    const next = await api("/models", { method: "PUT", body: { tiers: { [prov.id]: { [tier]: id } } } });
    toast(`${titleCase(tier)}: ${modelLabel(prov, id)}`);
    return next;
  } catch (e) {
    fail(e);
    return null;
  }
}

/** An owner-set price for a model the catalog doesn't price. */
function priceDialog(m, model) {
  const cur = m.prices[model];
  const input = h("input", { type: "number", min: 0, step: "0.01", value: cur ? cur.input * 1e6 : "", "aria-label": "Input price" });
  const output = h("input", { type: "number", min: 0, step: "0.01", value: cur ? cur.output * 1e6 : "", "aria-label": "Output price" });
  return formSheet({
    title: "Set a price",
    sub: model,
    build: (close) => [
      h("label", { class: "field" }, h("span", { class: "label" }, "Input, USD per million tokens"), input),
      h("label", { class: "field" }, h("span", { class: "label" }, "Output, USD per million tokens"), output),
      sheetActions(
        h("button", { onclick: () => close(null) }, "Cancel"),
        h(
          "button",
          {
            class: "primary",
            onclick: async () => {
              try {
                const prices = Object.fromEntries(Object.entries(m.prices).map(([k, v]) => [k, { input: v.input * 1e6, output: v.output * 1e6 }]));
                prices[model] = { input: Number(input.value), output: Number(output.value) };
                close(await api("/models", { method: "PUT", body: { prices } }));
                toast("Price saved");
              } catch (e) {
                fail(e);
              }
            },
          },
          "Save",
        ),
      ),
    ],
  });
}

/** The monthly cap for all tools that use a model. */
function capSheet(m) {
  return formSheet({
    title: "Monthly cap",
    sub: "Calls that could go over it are refused before they're made.",
    build: (close) => {
      const input = h("input", { type: "number", min: 0, step: 1, value: m.monthlyCapUsd, "aria-label": "Monthly cap in USD" });
      setTimeout(() => input.focus());
      return [
        h("label", { class: "field" }, h("span", { class: "label" }, "USD a month"), input),
        sheetActions(
          h("button", { onclick: () => close(null) }, "Cancel"),
          h("button", { class: "primary", onclick: () => api("/models", { method: "PUT", body: { monthlyCapUsd: Number(input.value) } }).then((next) => (toast(`Monthly cap: $${Number(input.value)}`), pollInbox(), close(next)), fail) }, "Save"),
        ),
      ];
    },
  });
}

/** A meter of blocks: `on` of `n` lit (warn once it passes 80%). */
const meter = (n, on, warn) => h("div", { class: `blocks ${warn ? "warn" : ""}`, style: { "--cols": n }, role: "meter", "aria-valuemin": 0, "aria-valuemax": n, "aria-valuenow": on }, Array.from({ length: n }, (_, i) => h("i", { class: i < on ? "on" : "" })));

/**
 * J1 Models: this month's spend first (you check it monthly), then the providers (in use, key
 * saved, no key), then the tiers. Pinned models only when a tool has one; caps per tool are on each
 * tool's model sheet (J3).
 */
/** "12.37 Credits": a host's charge as given (2 decimals at most). */
const creditWords = (t) => `${Math.round(t.amount * 100) / 100} ${t.unit}`;
/** When the allowance renews, in the owner's time zone (Settings › Time zone, as the Inbox says it): "1 Dec". */
const renewsOn = (a) => a.resetsAt && new Date(a.resetsAt).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: settings?.timeZone ?? browserZone() });
/** Hosted: the allowance as stated, for Settings › AI's row: "2014 of 2500 Credits used. They renew on 1 Dec." */
const allowanceWords = (a) => {
  const on = renewsOn(a);
  return a.of === null ? `${a.used} ${a.unit} used, included.` : `${a.used} of ${a.of} ${a.unit} used.${on ? ` They renew on ${on}.` : ""}`;
};
const CHARGE_KINDS = { build: "builds", intake: "talking requests through", model: "apps that think" };

/**
 * Hosted: tools' model calls run on the host's models and count in its unit (Credits). No
 * providers, keys or USD caps: what each tier runs on, and what was used this month.
 */
async function hostedModelsPage(m, all) {
  const here = stillHere();
  const catalog = await api(`/tools/remote/models`).catch(() => null);
  const back = backLink("AI", "#/settings/ai", { class: "link back-inline" });
  const { totals, rows } = m.host.charges;
  const a = m.host.allowance;
  const on = a && renewsOn(a);
  // What each kind took this month, in Hewn's own records (not reconciled with the allowance's count).
  const byKind = rows.length > 0 && h("div", { class: "small muted" }, `This month: ${rows.map((r) => `${creditWords(r)} on ${CHARGE_KINDS[r.kind] ?? r.kind}`).join(", ")}`);
  const tierRow = (tier) => {
    const users = m.usage[tier] ?? [];
    return h(
      "div",
      { class: "setting tier-row" },
      h("div", { class: "tier-name strong" }, titleCase(tier)),
      h("div", { class: "grow" }, h("span", {}, catalog?.tiers?.[tier] ?? "Picked for you"), h("span", { class: "sub" }, [TIER_TEXT[tier], users.length ? `used by ${users.map((u) => u.name).join(", ")}` : null].filter(Boolean).join(", "))),
    );
  };
  if (!here()) return;
  settingsFrame(
    "ai",
    h("div", { class: "row tight baseline" }, back, h("h1", { class: "flush" }, "Models")),
    a
      ? h(
          "div",
          { class: "card stack-sm month-card" },
          // As stated: the count may differ by a few from what each build and call shows (it's rounded up there).
          h("span", { class: "eyebrow" }, a.unit),
          h("div", { class: "row tight baseline" }, h("span", { class: "big-figure" }, String(a.used)), h("span", { class: "muted" }, a.of === null ? "used, included" : `of ${a.of} used`)),
          a.of !== null && meter(40, Math.round(Math.min(1, a.used / a.of) * 40), a.used >= 0.8 * a.of),
          h("div", { class: "small muted" }, [on ? `They renew on ${on}.` : a.of !== null && "They don't renew.", a.perBuild !== null && `A build pauses at ${a.perBuild} ${a.unit} and asks before going on.`].filter(Boolean).join(" ")),
          byKind,
          // Checked again here, as it goes into an href.
          a.of !== null && (a.more?.startsWith("https://") ? h("a", { class: "link", href: a.more, target: "_blank", rel: "noopener noreferrer" }, `More ${a.unit} ›`) : h("div", { class: "small faint" }, "The allowance is fixed.")),
        )
      : h(
          "div",
          { class: "card stack-sm month-card" },
          h("span", { class: "eyebrow" }, "This month"),
          totals.length ? totals.map((t) => h("div", { class: "row tight baseline" }, h("span", { class: "big-figure" }, creditWords(t)), h("span", { class: "muted" }, "used"))) : h("div", { class: "muted" }, "Nothing used yet"),
          rows.length > 0 && h("div", { class: "small muted" }, rows.map((r) => `${creditWords(r)} on ${CHARGE_KINDS[r.kind] ?? r.kind}`).join(", ")),
        ),
    h("div", { class: "card settings-card" }, h("div", { class: "eyebrow card-eyebrow" }, "Tiers"), m.tierNames.map(tierRow)),
    m.pinned.length > 0 &&
      h(
        "div",
        { class: "card settings-card" },
        h("div", { class: "eyebrow card-eyebrow" }, "Pinned models"),
        m.pinned.map((c) => h("div", { class: "setting" }, appIcon(all.get(c.id) ?? c, { size: 28 }), h("div", { class: "grow" }, h("span", {}, c.name), h("span", { class: "sub mono" }, c.model)))),
      ),
  );
}

async function modelsPage() {
  const here = stillHere();
  const again = routeAgain();
  // Hosted: the allowance read now, not the last 10 minutes'.
  const [m, all] = await Promise.all([api("/models?fresh=1"), caps().catch(() => new Map())]);
  if (!here()) return;
  if (m.host) return hostedModelsPage(m, all);
  const reload = (next) => next && again();
  const back = backLink("AI", "#/settings/ai", { class: "link back-inline" });
  const spend = m.spend;
  const pct = spend.capUsd > 0 ? Math.min(1, spend.totalUsd / spend.capUsd) : 1;
  const prov = m.providers.find((p) => p.id === m.provider);
  const providerRow = (p) => {
    const inUse = p.id === m.provider;
    // A status shows only when it needs you: no key, a key that fails, or one that expired or expires within the
    // reminder's week (the pill says which is in use).
    const left = p.keySet && p.expiresOn ? Date.parse(`${p.expiresOn}T00:00:00Z`) - Date.now() : Infinity;
    const expiry = left < 0 ? `Expired on ${dayText(p.expiresOn)}` : left < 7 * 86_400_000 ? `Expires ${dayText(p.expiresOn)}` : "";
    const state = !p.keySet ? "No secret" : p.check?.ok ? "" : (p.check?.error ?? "Secret saved");
    const status = [state, expiry && (state ? expiry.toLowerCase() : expiry)].filter(Boolean).join(", ");
    const checkBtn = p.keySet && p.check && !p.check.ok && h("button", { class: "sm ghost", onclick: () => api(`/models/check/${p.id}`, { method: "POST" }).then(again, fail) }, "Check again");
    return h(
      "div",
      { class: "setting" },
      providerTile(p.id, 32),
      h("div", { class: "grow" }, h("span", { class: inUse ? "strong" : "" }, PROVIDERS[p.id].label), status && h("span", { class: `sub ${(p.keySet && p.check && !p.check.ok) || left < 0 ? "danger-text" : ""}` }, status)),
      checkBtn,
      p.keySet && h("button", { class: "sm ghost", onclick: () => keySheet(m, p.id).then(reload) }, "Replace…"),
      inUse
        ? kindTag("in use", "ok")
        : p.keySet
          ? h("button", { class: "sm", onclick: () => api("/models", { method: "PUT", body: { provider: p.id } }).then(() => (toast(`Now using ${PROVIDERS[p.id].label}`), again()), fail) }, "Use")
          : h("button", { class: "sm", onclick: () => keySheet(m, p.id, { use: !m.provider }).then(reload) }, "Add secret"),
    );
  };
  const tierRow = (tier) => {
    const id = prov?.tiers[tier];
    const x = id && prov.models.find((y) => y.id === id);
    const price = x?.price ?? (id && m.prices[`${prov.id}/${id}`]);
    const users = m.usage[tier] ?? [];
    return h(
      "div",
      { class: "setting tier-row" },
      h("div", { class: "tier-name strong" }, titleCase(tier)),
      h(
        "div",
        { class: "grow" },
        h("span", {}, id ? modelLabel(prov, id) : "Not set"),
        h("span", { class: "sub row tight wrap" }, [price ? `${perM(price)} per M` : id ? "no price known" : TIER_TEXT[tier], users.length ? `used by ${users.length}` : null].filter(Boolean).join(", "), users.length > 0 && users.slice(0, 3).map((u) => capRef(all.get(u.id), u.id, { size: 16 }))),
        id && !price && h("button", { class: "link sm self-start", onclick: () => priceDialog(m, `${prov.id}/${id}`).then(reload) }, "Set price…"),
      ),
      prov && h("button", { class: "ghost sm", onclick: () => tierPicker(m, tier).then(reload) }, "Change…"),
    );
  };
  const differs = prov && Object.keys(prov.suggested.tiers).length && m.tierNames.some((t) => (prov.tiers[t] ?? null) !== (prov.suggested.tiers[t] ?? null));
  const reset = () =>
    api("/models", { method: "PUT", body: { tiers: { [prov.id]: Object.fromEntries(m.tierNames.map((t) => [t, prov.suggested.tiers[t] ?? null])) } } }).then(() => (toast("Tiers reset to the suggestion"), again()), fail);
  const refreshBtn = h("button", { class: "link sm" }, "Refresh prices");
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.disabled = true;
    const r = await api("/models/catalog", { method: "POST" }).catch((e) => ({ error: e.message }));
    if (r.error) fail(new Error(r.error));
    again();
  });
  settingsFrame(
    "ai",
    h("div", { class: "row tight baseline" }, back, h("h1", { class: "flush" }, "Models")),
    h(
      "div",
      { class: "card stack-sm month-card" },
      h("div", { class: "row between" }, h("span", { class: "eyebrow" }, "This month"), h("button", { class: "link sm", onclick: () => capSheet(m).then(reload) }, "Change cap")),
      h("div", { class: "row tight baseline" }, h("span", { class: "big-figure" }, usd(spend.totalUsd)), h("span", { class: "muted" }, `of ${usd(spend.capUsd)}`)),
      meter(40, Math.round(pct * 40), pct >= 0.8),
    ),
    h("div", { class: "card settings-card" }, m.providers.map(providerRow)),
    prov &&
      h(
        "div",
        { class: "card settings-card" },
        h("div", { class: "row between card-eyebrow" }, h("span", { class: "eyebrow" }, "Tiers"), differs ? h("button", { class: "link sm", onclick: reset }, "Use suggested") : null),
        m.tierNames.map(tierRow),
      ),
    m.pinned.length > 0 &&
      h(
        "div",
        { class: "card settings-card" },
        h("div", { class: "eyebrow card-eyebrow" }, "Pinned models"),
        m.pinned.map((c) => h("div", { class: "setting" }, appIcon(all.get(c.id) ?? c, { size: 28 }), h("div", { class: "grow" }, h("span", {}, c.name), h("span", { class: `sub ${c.retired ? "danger-text" : ""}` }, c.retired ? `${c.model} is no longer available` : `${c.model}${c.problem ? `, ${c.problem}` : ""}`)), h("button", { class: c.retired ? "sm primary" : "sm", onclick: () => toolModelSheet(all.get(c.id) ?? c, { replace: !!c.retired }) }, c.retired ? "Replace…" : "Change…"))),
      ),
    h("div", { class: "small faint row tight" }, h("span", {}, m.catalog.error ?? (m.catalog.fetchedAt ? "" : "Prices not loaded yet")), refreshBtn),
  );
}
