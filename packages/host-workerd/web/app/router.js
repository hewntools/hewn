// SPDX-License-Identifier: AGPL-3.0-or-later
// The router: the address (#/…) to a page. It imports the pages, and starts the client.
import { empty, errorBox, h, setWallpaper } from "../kit.js";
// No module reads another's binding as it loads, so the order below is free; the client starts at the end of this module.
import "./appearance.js";
import { forgetHanded, holdDraws, hues, leaving, loadSettings, moved, newAddressInPlace, opensAt, page, pageTrail, releaseHeld } from "./frame.js";
import { pageOf } from "./trail.js";
import { accountsPage } from "./accounts.js";
import { activityPage } from "./activity.js";
import { passkeyPage } from "./add-passkey.js";
import { agentsPage } from "./agents.js";
import { buildPage, tryPage } from "./build.js";
import { home } from "./home.js";
import { pollInbox } from "./inbox.js";
import { infoPage } from "./info.js";
import { intakePage } from "./intake.js";
import { settingsPage } from "./settings.js";
import { appPage, runPage } from "./tool.js";
import { samplePage } from "./share.js";
import { versionPage, versionsPage } from "./versions.js";
import { hubPage, hubToolPage } from "./hub.js";
import { opened } from "../passkey.js";

export { route };

// ---------- router ----------

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  return { page: parts[0] ?? "", id: parts[1], sub: parts[2], arg: parts[3], q: new URLSearchParams(qs ?? "") };
}

let routing = 0;
/**
 * Hashchanges so far, and how many there had been when the page on screen was drawn. The same count is a refresh: this
 * page drawn again, whatever it has since done to its own address with replaceState (a query, a tab).
 */
let hops = 0;
let shownAt = -1;
/** The page (its address without a query) last routed to: another one opens at its top. */
let shownPage = "";
/**
 * How long a page that's loading keeps the one before it on screen: most pages are ready sooner,
 * so they replace it in one step; a slower one shows its loading state after this. While it waits,
 * a thin bar moves along the top, so the click is seen to have done something.
 */
const HOLD_MS = 600;
const BAR_MS = 120;
/** `back`: where the page was scrolled to, when this goes back to it in the trail (trail.js scrollBack). */
async function route(back = null) {
  for (const fn of leaving.splice(0)) fn();
  forgetHanded();
  const refresh = hops === shownAt;
  // Going somewhere closes what's open. A refresh (this page drawn again, after one of its actions) keeps a sheet the
  // owner has opened since: it's theirs, and it's still over the page it belongs to (hewn #345).
  if (!refresh) for (const d of document.querySelectorAll("dialog[open]")) d.close();
  if (!refresh && pageOf(location.hash) !== shownPage) opensAt(typeof back === "number" ? back : 0);
  shownPage = pageOf(location.hash);
  const n = ++routing;
  const { page: p, id, sub, arg, q } = parseHash();
  document.body.classList.remove("app-mode");
  if (p !== "" && !refresh) setWallpaper(await hues(), { dim: true });
  if (n !== routing) return;
  // Any page (a new one, or this one again) keeps the one on screen until it's ready: no skeleton
  // flashed in between. A refresh waits for its content however long it takes. The hold is this
  // route's: a later one takes it over, and only this one's timer or end lets it go.
  holdDraws(n);
  const bar = setTimeout(() => n === routing && document.body.classList.add("routing"), BAR_MS);
  if (!refresh) setTimeout(() => releaseHeld(n), HOLD_MS);
  try {
    if (p === "") return await home();
    if (p === "app") return await appPage(id, q);
    if (p === "run") return await runPage(id, q);
    if (p === "c" && sub === "versions") return await versionsPage(id);
    if (p === "c" && sub === "sample") return await samplePage(id);
    if (p === "c" && sub === "v") return await versionPage(id, Number(arg), q);
    if (p === "c") return await infoPage(id, { at: q.get("at") });
    if (p === "new" && id === "apps" && sub) return await hubToolPage(sub, q);
    if (p === "new" && id === "apps") return await hubPage(q);
    if (p === "new") return await intakePage(q);
    if (p === "b" && sub === "try") return await tryPage(id, q);
    if (p === "b") return await buildPage(id, q);
    if (p === "activity") return await activityPage(q);
    if (p === "agents") return await agentsPage();
    if (p === "connections") return await accountsPage({ focus: q.get("c") ?? "" });
    // The page was called Accounts until 0.5.0: an old link opens it under its new address. REMOVED IN 0.6.0, with the line below.
    if (p === "accounts") return location.replace(location.hash.replace(/^#\/accounts/, "#/connections"));
    if (p === "settings") return await settingsPage(id, sub);
    if (p === "passkey") return await passkeyPage(q);
    page("", 680, empty("Not found", "That page doesn't exist."), h("a", { class: "btn self-center", href: "#/" }, "Home"));
  } catch (e) {
    // A request that got no answer in time (kit.js) is asked again by loading the page again. ‹ Home goes nowhere on
    // Home itself, so it's left off there.
    const again = e?.timedOut ? h("button", { class: "btn primary", onclick: () => location.reload() }, "Try again") : null;
    const back = p === "" ? null : h("a", { class: "btn", href: "#/" }, "‹ Home");
    // Beside Try again, the message doesn't say it too.
    const shown = again ? { message: String(e.message).replace(/: try again\.$/, ".") } : e;
    if (n === routing) page("", 680, errorBox(shown), (again || back) && h("div", { class: "row tight self-start" }, again, back));
  } finally {
    clearTimeout(bar);
    if (n === routing) (releaseHeld(n), document.body.classList.remove("routing"), (shownAt = hops), forgetHanded(true));
  }
}

// The trail first: the page drawn next names its Back from it.
// The page left is still on screen here: how far down it was scrolled goes into the trail with it.
window.addEventListener("hashchange", () => (newAddressInPlace(), hops++, moved(), route(pageTrail.moved(location.hash, scrollY)), pollInbox()));
// Here signed in: the signed-out page that sent this browser on is done with it.
opened();
// Until the first screen is drawn the page is empty: boot.js, the page's first module, shows the loader there.
newAddressInPlace();
pageTrail.moved(location.hash);
loadSettings().then(() => (route(), pollInbox()));
