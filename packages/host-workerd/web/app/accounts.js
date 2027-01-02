// SPDX-License-Identifier: AGPL-3.0-or-later
// Accounts: the connections, and adding one.
import { ago, api, appIcon, bundleTile, caps, enc, formSheet, h, setWallpaper, sheetActions, signsIn, skeleton } from "../kit.js";
import { go, goWith, HEWNS_TOOLS, hues, onLeave, page, put, routeAgain, stillHere } from "./frame.js";
import { buildingLabel } from "./home.js";

export { accountsPage, addConnectionSheet, HEALTH, healthWords };

// ---------- I: Accounts and connections ----------

const HEALTH = {
  connected: ["ok", "Connected"],
  expired: ["warn", "Expired"],
  broken: ["danger", "Not working"],
  needs_setup: ["warn", "Needs setup"],
};
/**
 * A connection's health in words, its tone first. "expired" from one that uses a secret is the service refusing it:
 * Refused, in red (the steward's ruling on #674). One that signs in for every secret has a sign-in that ran out:
 * Expired (kit.js signsIn).
 */
const healthWords = (status, { signIn = false } = {}) => (status === "expired" && !signIn ? ["danger", "Refused"] : (HEALTH[status] ?? null));

/**
 * The status pixel of a connection on Connections (#846, the steward's D3): a dot in the colour of its status, pulsing
 * while it builds, and on hover the line from the top of its Info (what it reaches, or when it was checked), with the
 * detail of a failed check under it (a "\n" in it starts a new line, #1017). A phone has no hover, and a tap opens the
 * page, which says it all. A screen reader hears the line as the pixel's label.
 */
function statusPixel(x, { building, held, signIn }) {
  const hl = x.health;
  const [tone, word] = building ? ["live", buildingLabel(building)] : held ? ["warn", "Waits for your approval"] : (healthWords(hl?.status, { signIn }) ?? ["warn", "Needs setup"]);
  const checked = hl && !building && !held && hl.status !== "connected" && hl.status !== "needs_setup" && hl.checkedAt;
  const line = checked ? `${word}, checked ${ago(hl.checkedAt)}` : hl?.detail && !building && !held && (hl.status === "connected" || hl.status === "needs_setup") ? `${word}, ${hl.detail}` : word;
  const detail = checked && hl.detail;
  return h(
    "span",
    { class: "tip-anchor account-px" },
    h("span", { class: "account-px-hit", role: "img", "aria-label": detail ? `${line}. ${detail}` : line }, h("span", { class: `dot ${tone}` })),
    h("span", { class: "tip account-px-tip", "aria-hidden": "true" }, h("span", { class: "row tight" }, h("span", { class: `dot ${tone}` }), line), detail && h("span", { class: "faint" }, detail.includes("\n") ? detail.split("\n").map((l) => h("span", { style: { display: "block" } }, l)) : detail)),
  );
}

/** I1 Connections (Accounts until 0.5.0): one line per connection, its state only when it needs you, the apps that use it as glyphs (#673); the rest is on its page. */
/** `auto`: redrawn by the page's own poll (a connection's build moved on), not by the owner: its requests are the page's own. */
async function accountsPage({ auto = false, focus = "" } = {}) {
  const here = stillHere();
  const again = routeAgain();
  page("accounts", 720, h("h1", { class: "flush" }, "Connections"), skeleton("60%", "90%", "70%"));
  const [{ connections }, all] = await Promise.all([api("/accounts", { refresh: auto }), caps(true, { poll: auto })]);
  if (!here()) return;
  setWallpaper(await hues([260, 200]));
  if (!here()) return;
  // Not yet a connection: being built, or an agent's new one that waits for the owner's approval. Each opens its build.
  const unbuilt = [...all.values()].filter((c) => c.kind === "connection" && !c.version && (c.building || c.held));
  const row = (x) => {
    const c = all.get(x.id) ?? { id: x.id, name: x.name };
    const b = c.building;
    // An agent's new connection, built and held: its build page is where it's allowed or denied.
    const held = !b && !c.version && c.held;
    // A state only when it needs you (#673, the maintainer's pick A): building, waiting for approval, or not connected
    // (one that isn't ready, grants or settings missing, isn't "connected": its health says needs_setup).
    const [tone, word] = b ? ["accent", buildingLabel(b)] : held ? ["warn", "Waits for your approval"] : x.health?.status === "connected" ? [null, null] : (healthWords(x.health?.status, { signIn: signsIn(x.secrets) }) ?? ["warn", "Needs setup"]);
    const lit = b?.step === "tests" && b.tests?.total ? b.tests.passed / b.tests.total : b ? 0 : undefined;
    const href = b && !c.version ? `#/b/${enc(b.buildId)}` : held ? `#/b/${enc(held)}` : `#/c/${enc(x.id)}`;
    // The apps that use it, as their glyphs at the right, each named on hover and to a screen reader; nothing when none does.
    const users = (x.usedBy ?? []).map((u) => {
      const app = all.get(u.id) ?? { id: u.id, name: u.name ?? u.id };
      return h("span", { class: "account-user", role: "img", "aria-label": app.name, title: app.name }, appIcon(app, { size: 22 }));
    });
    return h(
      "li",
      { class: "link account-row", tabindex: 0, "data-id": x.id, ...(x.id === focus ? { "aria-current": "true" } : {}), onclick: () => go(href), onkeydown: (e) => e.key === "Enter" && go(href) },
      statusPixel(x, { building: b, held, signIn: signsIn(x.secrets) }),
      appIcon(c, { size: 32, progress: lit, waiting: b && !lit }),
      // Its name, at the start of the row.
      h("span", { class: "grow strong" }, x.name),
      // At the right, before the row's arrow: its state when it needs you, else the apps that use it. The pill has no dot
      // of its own: the pixel at the start of the row is it.
      word ? h("span", { class: `pill ${tone} account-state` }, word) : users.length > 0 && h("span", { class: "row tight account-users", role: "group", "aria-label": "Used by" }, users),
    );
  };
  const newOnes = unbuilt.map((c) => ({ id: c.id, name: c.name, usedBy: [] }));
  page(
    "accounts",
    720,
    h("div", { class: "row between" }, h("h1", { class: "flush" }, "Connections"), h("button", { onclick: () => addConnectionSheet() }, "Add a connection")),
    h("div", { class: "card list-card" }, h("ul", { class: "list" }, [...connections, ...newOnes].length ? [...connections, ...newOnes].map(row) : h("li", {}, h("span", { class: "grow muted" }, "No connections yet")))),
  );
  // Opened from the Inbox at one connection (?c=): its row, marked, in view. Not again on a redraw of the same page.
  if (focus && !auto) requestAnimationFrame(() => document.querySelector(`.account-row[aria-current="true"]`)?.scrollIntoView({ block: "center" }));
  // While a connection builds, or a new one waits for approval (it's allowed or denied somewhere else too: the Inbox,
  // another tab), check every few seconds; redraw when a build starts or ends (a new one's may end held) and when a
  // held one is decided.
  const conns = () => [...all.values()].filter((c) => c.kind === "connection");
  const signature = (cs) => cs.map((c) => `${c.id}:${c.building?.buildId ?? ""}:${c.building?.step ?? ""}:${c.building?.tests?.passed ?? ""}:${c.version}:${c.held ?? ""}`).join("|");
  const last = signature(conns());
  if (!conns().some((c) => c.building || (!c.version && c.held))) return;
  // A build is over in minutes, and its row follows what the list says of it: the list is read on every check. A held
  // one can wait for days: while nothing builds, a check asks Hewn's one number, as Home does (it reads no rows), and
  // reads the list only when that says the list changed. The first check has no place to ask from yet, so it reads the list.
  const building = conns().some((c) => c.building);
  let since = "";
  // A check whose answer comes after the page was left ends there, also when the owner is back on Connections by then:
  // that page has its own.
  const poll = async () => {
    if (!here()) return;
    let read = building;
    if (!read) {
      const changed = await api(`/home/changes?since=${enc(since)}`, { refresh: true }).catch(() => null);
      if (!here()) return;
      if (changed) (since = changed.at), (read = changed.list);
    }
    const now = read && [...(await caps(true, { poll: true }).catch(() => new Map())).values()].filter((c) => c.kind === "connection");
    if (!here()) return;
    if (now && signature(now) !== last) return accountsPage({ auto: true, focus });
    timer = setTimeout(poll, 2500);
  };
  let timer = setTimeout(poll, 2500);
  onLeave(() => clearTimeout(timer));
}

/**
 * I3 Add a connection: an Official connection, picked under the box, opens its page in Official Apps, where it installs
 * without a build (#1014); a service typed by hand goes to the intake, in connection mode. One installed already is
 * listed too: its page there opens it, or installs a copy.
 */
function addConnectionSheet() {
  return formSheet({
    title: "Add a connection",
    build: (close) => {
      const input = h("input", { type: "text", placeholder: "Which service?", "aria-label": "Which service?", autocomplete: "off" });
      const next = h("button", { class: "primary", type: "submit", disabled: true }, "Next");
      input.addEventListener("input", () => (next.disabled = !input.value.trim()));
      const submit = (e) => (e?.preventDefault(), input.value.trim() && (close(), goWith(`#/new?connection=${enc(input.value.trim())}`, { target: `connection:${input.value.trim()}` })));
      setTimeout(() => input.focus());
      return h(
        "form",
        { class: "stack-md", onsubmit: submit },
        h("label", { class: "field" }, h("span", { class: "label" }, "Service"), input),
        officialConnections(close),
        h("div", { class: "small faint" }, "You approve what it needs."),
        sheetActions(h("button", { type: "button", onclick: () => close() }, "Cancel"), next),
      );
    },
  });
}

/** The Official connections as chips, each with its glyph, filled in once Official Apps answer; none if they don't. */
function officialConnections(close) {
  // Left out until there are chips: an empty row would take a gap, and the chips would push the sheet down as they come.
  const row = h("div", { class: "row tight wrap" });
  row.hidden = true;
  api("/hub")
    .then(({ tools }) => {
      const chips = tools.filter((t) => t.kind === "connection").map((t) => h("button", { type: "button", class: "chip plain", onclick: () => (close(), go(`${HEWNS_TOOLS}/${enc(t.id)}`)) }, bundleTile(t, 16), t.name));
      put(row, chips);
      row.hidden = chips.length === 0;
    })
    .catch(() => {});
  return row;
}
