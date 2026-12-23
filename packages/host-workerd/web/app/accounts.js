// SPDX-License-Identifier: AGPL-3.0-or-later
// Accounts: the connections, and adding one.
import { api, appIcon, capRef, caps, enc, formSheet, h, requiredGrants, setWallpaper, sheetActions, skeleton } from "../kit.js";
import { go, goWith, hues, onLeave, page, routeAgain, stillHere } from "./frame.js";
import { grantsSheet, signInDialog } from "./grants.js";
import { buildingLabel } from "./home.js";

export { accountsPage, addConnectionSheet, HEALTH };

// ---------- I: Accounts and connections ----------

const HEALTH = {
  connected: ["ok", "Connected"],
  expired: ["warn", "Expired"],
  broken: ["danger", "Not working"],
  needs_setup: ["warn", "Needs setup"],
};

/** I1 Connections (Accounts until 0.5.0): one row per connection; a button only when it needs you. */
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
    const [dot, word] = b ? ["live", `building · ${buildingLabel(b).toLowerCase()}`] : held ? ["warn", "waits for your approval"] : (HEALTH[x.health?.status] ?? ["warn", x.health?.status ?? "needs setup"]);
    const needsGrants = !b && !held && (requiredGrants(x.status).length > 0 || x.status?.missingConfig.length > 0);
    const action = b || held
      ? null
      : needsGrants
        ? h("button", { class: "primary sm", onclick: (e) => (e.stopPropagation(), grantsSheet(x.id).then(again)) }, "Set up")
        : x.signIn && x.health?.status !== "connected"
          ? h("button", { class: "primary sm", onclick: (e) => (e.stopPropagation(), signInDialog(x.id).then((ok) => ok && again())) }, "Sign in")
          : x.health?.status === "needs_setup"
            ? h("button", { class: "primary sm", onclick: (e) => (e.stopPropagation(), grantsSheet(x.id).then(again)) }, "Set up")
            : null;
    const lit = b?.step === "tests" && b.tests?.total ? b.tests.passed / b.tests.total : b ? 0 : undefined;
    const href = b && !c.version ? `#/b/${enc(b.buildId)}` : held ? `#/b/${enc(held)}` : `#/c/${enc(x.id)}`;
    return h(
      "li",
      { class: "link account-row", tabindex: 0, "data-id": x.id, ...(x.id === focus ? { "aria-current": "true" } : {}), onclick: () => go(href), onkeydown: (e) => e.key === "Enter" && go(href) },
      appIcon(c, { size: 40, progress: lit, waiting: b && !lit }),
      h(
        "div",
        { class: "grow" },
        h("span", { class: "strong" }, x.name),
        h(
          "span",
          { class: "sub row tight wrap" },
          h("span", { class: `dot ${dot}` }),
          word.toLowerCase(),
          // What health@1 says about it ("The session ended on 12 October"), when it says more than the word. Each "·"
          // stays with the part after it: a line that wraps never ends in one.
          !b && !held && x.health?.detail && h("span", { class: "row tight sep-part" }, h("span", { class: "faint" }, "·"), h("span", { class: "clip-1 health-detail" }, x.health.detail)),
          // The tools that use it may wrap among themselves; "· used by" stays together.
          !b && !held && h("span", { class: "row tight" }, h("span", { class: "row tight sep-part" }, h("span", { class: "faint" }, "·"), "used by"), x.usedBy?.length ? x.usedBy.map((u) => capRef(all.get(u.id), u.id, { size: 18 })) : h("span", {}, "nothing yet")),
        ),
      ),
      action,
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

const SERVICES = ["Todoist", "Notion", "Ghost", "Strava", "Garmin"];

/** I3 Add a connection: name the service; the intake takes it from there, in connection mode. */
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
        h("div", { class: "row tight wrap" }, SERVICES.map((s) => h("button", { type: "button", class: "chip plain", onclick: () => ((input.value = s), (next.disabled = false), input.focus()) }, s))),
        h("div", { class: "small faint" }, "It's built like a tool. You approve what it needs."),
        sheetActions(h("button", { type: "button", onclick: () => close() }, "Cancel"), next),
      );
    },
  });
}
