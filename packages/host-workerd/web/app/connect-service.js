// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started's Connect path (#489): a service's connection from Official Tools, its key, then the Official tool made
// for it, each in Hewn's own sheet over Get started. The key goes into Hewn's sheet only: Get started hears "done" or
// "not-now", never a value.
import { andList, api, appIcon, buttonWaits, capRef, caps, enc, fail, failFold, h, invalidateCaps, modal, sheetActions, sheetHead, sheetSteps, toast } from "../kit.js";
import { go } from "./frame.js";
import { grantsSheet, keychainLine, keyLink, pasteStep, secretLabel, secretStepItems, signInNames } from "./grants.js";
import { installSheet, toolRef } from "./install.js";
import { installOnItsWay, OPEN_WAIT_MS, settled } from "./install-wait.js";
import { openCapability, openChange } from "./tool-actions.js";

export { changeReady, connectService, installReady, keySheet, openReady, readyMadeFor };

/** The Official tool made for a connection: one on the shelf that needs it, and nothing else that isn't installed. */
const readyMadeFor = (tools, service) =>
  tools.find((t) => t.kind !== "connection" && t.needs.tools.includes(service) && t.needs.tools.every((x) => x === service || tools.find((y) => y.id === x)?.installed)) ?? null;

/**
 * One of the Official Tools, installed and live: the one already there (under whatever name), or installed from its
 * sheet now. Its id, or null when the sheet closed or it didn't go live (then its build's page shows why).
 */
async function fromShelf(id, steps = null) {
  const t = await api(`/hub/${enc(id)}`);
  if (t.installedAs) return t.installedAs;
  const p = await api(`/hub/${enc(id)}/stage`, { method: "POST" });
  const live = await installSheet(p, { from: "From Official Apps", stay: true, steps, guide: true });
  invalidateCaps();
  return live?.capabilityId ?? null;
}

/** A link in a key's description ("… (github.com/settings/personal-access-tokens/new)"): its address, or null. */
const linkIn = (text) => {
  const m = /\b((?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s)]*[^\s).,;])/i.exec(text ?? "");
  return m ? `https://${m[1]}` : null;
};

/**
 * A connection's key, in one sheet: how to make it (its steps), and the field, named as the Allow sheet names it.
 * Save keeps it and approves the connection's grants, then asks the service: a key it refuses (health "expired", a
 * 401 or 403 there) says why under the field, which is empty for the next paste. When the service can't be reached
 * (another answer, a 5xx, a timeout, offline), the key stays in the field and saved, and Save asks again. The sheet
 * stays either way. When something else waits first (health "needs_setup": a site to allow, another secret), the
 * service isn't asked: a replaced secret's sheet closes, saved, and a first set-up's says so. True once the service
 * takes it, or a replaced secret is saved. `steps`: the path's steps over the sheet, this one marked.
 * `secret`: the one to set by its name (a connection's page, Replace…, #674); else the first missing, or the first.
 */
function keySheet(cap, { steps, tile, secret: named } = {}) {
  const secret = (named && cap.requires?.secrets?.find((s) => s.name === named)) || (cap.requires?.secrets?.find((s) => cap.status.missingSecrets.includes(s.name)) ?? cap.requires?.secrets?.[0]);
  const hosts = (cap.requires?.hosts ?? []).filter((x) => !x.startsWith("config:"));
  const word = /token/i.test(secret.name) ? "token" : "key";
  const href = linkIn(secret.description);
  return modal(
    (close) => {
      // Headed and boxed as the Allow sheet does it: "Todoist secret" (the service's own word is in the steps), "Paste
      // value" in its box, no label.
      // One with a name of its own (ABI 2.9 `label`) is called that, and the others are named without it.
      const label = secret.label ?? secretLabel(secret.name, cap.name, (cap.requires?.secrets ?? []).filter((s) => !s.label).map((s) => s.name));
      const input = h("input", { type: "password", autocomplete: "off", spellcheck: false, placeholder: "Paste value", "aria-label": label });
      const said = h("div", { class: "small error", role: "alert" });
      // Saved, nothing wrong: said quietly, not as an alert.
      const saved = h("div", { class: "small muted" });
      // What Save allows, on a first set-up only (Replace… allows the secret alone); gone once the secret is saved.
      const reach = !named && hosts.length > 0 ? h("div", { class: "small faint" }, "After Save, the ", capRef(tile ?? cap, cap.id, { size: 14 }), ` connection can reach ${andList(hosts)}.`) : null;
      const save = h("button", { class: "primary", disabled: true }, "Save");
      input.addEventListener("input", () => ((save.disabled = !input.value.trim()), (said.textContent = ""), (saved.textContent = "")));
      const id = enc(cap.id);
      save.addEventListener("click", async () => {
        const waited = buttonWaits(save, "Checking…");
        try {
          await api(`/capabilities/${id}/secrets/${enc(secret.name)}`, { method: "PUT", body: { value: input.value.trim() } });
          // Setting it up approves what the connection asks for. Replacing its key (#674, a secret named) approves that key
          // only, when it waits: a site the owner said no to, or hasn't answered, stays as it is.
          if (named) {
            const grant = `secret:${secret.name}`;
            if (cap.status.pendingGrants?.includes(grant)) await api(`/capabilities/${id}/grants/approve`, { method: "POST", body: { grant } });
          } else if (cap.status.pendingGrants?.length) await api(`/capabilities/${id}/grants/approve`, { method: "POST" });
          invalidateCaps();
          // No answer at all (offline, a timeout) is one that couldn't reach the service: nothing more to say than that.
          const health = await api(`/capabilities/${id}/health`).catch(() => ({ status: "unreached" }));
          if (health.status === "connected") {
            waited(false);
            toast([capRef(tile ?? cap, cap.id), " is connected"], { dot: "ok" });
            return close(true);
          }
          // Saved, but not asked: something else waits first (a site to allow, another secret), which its page shows. A
          // replaced secret's sheet is done; a first set-up's says so and stays.
          if (health.status === "needs_setup" && named) {
            waited(false);
            toast(`${label} saved`, { dot: "" });
            return close(true);
          }
          waited();
          if (health.status === "needs_setup") (saved.textContent = `${label} saved, and the ${cap.name} page in Connections shows what's left.`), reach?.remove();
          else if (health.status === "expired") {
            // Refused: what the service said, and the field ready for the next paste.
            said.textContent = health.detail ?? `${cap.name} didn't take it.`;
            input.value = "";
            save.disabled = true;
          } else said.replaceChildren(failFold(`${cap.name} couldn't be reached, so the secret is saved without a check, and Save tries the check again.`, health.detail));
          input.focus();
        } catch (e) {
          waited();
          fail(e);
        }
      });
      setTimeout(() => input.focus());
      return [
        steps,
        sheetHead(appIcon(tile ?? cap, { size: 44 }), label, ["For the ", capRef(tile ?? cap, cap.id, { size: 16 }), " connection"]),
        // Its own steps when it has them (ABI 2.9), else its description and the link in it; the paste box is the last step.
        h(
          "ol",
          { class: "numbered-steps" },
          secret.steps?.length ? secretStepItems(secret.steps) : h("li", {}, h("div", {}, h("span", {}, secret.description || `Make a ${word} on ${cap.name}.`), href && keyLink(href))),
          h("li", {}, h("div", {}, h("span", {}, pasteStep(secret.name)), input, said, saved, secret.afterSave && h("span", { class: "small faint" }, secret.afterSave))),
        ),
        // On a first set-up, where Save approves what the connection asks for: Replace… approves the secret only (#743).
        reach,
        keychainLine(),
        sheetActions(h("button", { onclick: () => close(false) }, "Not now"), save),
      ];
    },
    { width: 520 },
  ).then(Boolean);
}

/** The connection set up: its grants and key, in the key sheet when that's all it needs, else Hewn's usual sheet. */
async function setUp(capId, steps) {
  const health = await api(`/capabilities/${enc(capId)}/health`).catch(() => null);
  if (health?.status === "connected") return true;
  const cap = await api(`/capabilities/${enc(capId)}`);
  // A secret it needs that its sign-in fills (an optional one, ABI 2.9, isn't needed): Hewn's usual sheet, then Sign in.
  const fills = signInNames(cap);
  const signIn = cap.status.missingSecrets.some((n) => fills.has(n));
  const keyOnly = !signIn && !cap.status.missingConfig.length && (cap.requires?.secrets?.length ?? 0) > 0 && !cap.requires?.model;
  return keyOnly ? keySheet(cap, { steps, tile: (await caps(true)).get(capId) }) : grantsSheet(capId);
}

/**
 * Get started's ask "connect" (tool.js): the service's connection from Official Tools, its key, then the tool made for
 * it, each step skipped when it's done already. "done" once all are; "not-now" when the owner stopped at one (what's
 * done stays done); "refused" for a service whose connection isn't one of the Official Tools.
 */
async function connectService(service) {
  const { tools } = await api("/hub");
  const conn = tools.find((t) => t.id === service && t.kind === "connection");
  if (!conn) return "refused";
  const tool = readyMadeFor(tools, service);
  // In a pill: the glyph small, no "The" (the design steward, #642).
  const ref = (id) => toolRef(id, { shelf: tools }, { size: 14 });
  const labels = [() => [ref(conn.id), " connection"], "Secret", tool && (() => ref(tool.id))].filter(Boolean);
  const connId = await fromShelf(conn.id, sheetSteps(labels, 0));
  if (!connId) return "not-now";
  if (!(await setUp(connId, sheetSteps(labels, 1)))) return "not-now";
  if (tool) {
    const toolId = await fromShelf(tool.id, sheetSteps(labels, 2));
    if (!toolId) return "not-now";
    const cap = await api(`/capabilities/${enc(toolId)}`);
    if (!cap.status.ready && !(await grantsSheet(toolId))) return "not-now";
  }
  invalidateCaps();
  return "done";
}

/** One of the Official apps Get started offers: on the shelf, not a connection. */
const readyApp = async (id) => {
  const t = await api(`/hub/${enc(id)}`).catch(() => null);
  return t && t.kind !== "connection" ? t : null;
};

/** How long Get started's install waits on at most, once it has said the app is still installing. */
const INSTALL_WAIT_MS = 30 * 60_000;

/** Get started's installs being waited for, by app: a second ask for one waits for the same and starts nothing. */
const installing = new Map();

/**
 * Get started's ask "install" (tool.js, #679): one of the Official apps, installed in place with the install sheet's
 * defaults (its name, no sample data, its suggested schedules on). Only the Allow sheet opens over Get started, when the
 * app asks for something. When the defaults can't do it (an app it needs isn't there, its name is taken), the install
 * sheet opens as from the shelf. An install of it already on its way is waited for, never started again. "done" once
 * it's installed; "not-now" when it isn't (a build that didn't go live says why on its page), or when the owner left
 * Get started while it installed; "refused" for anything that isn't an Official app.
 * - `sheet(open)`: opens one of Hewn's sheets through tool.js, which holds Get started's other asks only while it's
 *   open. Undefined when another sheet is open.
 * - `here()`: whether the owner is still on Get started. Once they've left, the wait stops and no sheet opens.
 */
function installReady(id, { sheet = (open) => open(), here = () => true } = {}) {
  const now = installing.get(id);
  if (now) return now;
  const p = installOne(id, sheet, here).finally(() => installing.delete(id));
  installing.set(id, p);
  return p;
}

async function installOne(id, sheet, here) {
  const t = await readyApp(id);
  if (!t) return "refused";
  let capId = t.installedAs;
  if (!capId) {
    // On its way already (started before a reload, or from its page): waited for, not started again.
    const going = installOnItsWay(await api("/builds?n=50&brief=1").catch(() => []), id);
    const p = going ? null : await api(`/hub/${enc(id)}/stage`, { method: "POST" });
    const needs = p?.asks.tools.some((x) => !x.installed && !x.optional);
    const b = going ?? (needs ? null : await api(`/bundles/${enc(p.token)}/install`, { method: "POST", body: { name: p.suggestedName, sample: false, schedules: (p.schedules ?? []).map((x) => x.operation) } }).catch((e) => (e.status === 409 ? null : Promise.reject(e))));
    if (!b) {
      capId = (await sheet(() => installSheet(p, { from: "From Official Apps", stay: true, guide: true })))?.capabilityId ?? null;
    } else {
      const { buildId } = b;
      const look = () => api(`/builds/${enc(buildId)}`);
      let done = await settled(look, OPEN_WAIT_MS, { going: here });
      // Still going after the wait: it may yet go live, so it isn't called a failure, and Get started waits on (#679).
      if (!done && here()) {
        toast([toolRef(id, { shelf: [t] }), " is still installing"], { dot: "warn", action: ["See it", () => go(`#/b/${enc(buildId)}`)] });
        done = await settled(look, INSTALL_WAIT_MS, { every: 2000, going: here });
      }
      if (done && done.status !== "promoted") toast([toolRef(id, { shelf: [t] }), " wasn't installed"], { dot: "warn", ms: Infinity, dismiss: true, action: ["See why", () => go(`#/b/${enc(buildId)}`)] });
      capId = done?.status === "promoted" ? done.capabilityId : null;
    }
  }
  invalidateCaps();
  if (!capId) return "not-now";
  // What it asks for, allowed or not now: it's installed either way, and opening it asks again. Not over another page.
  const cap = await api(`/capabilities/${enc(capId)}`);
  if (!cap.status.ready && cap.status.pendingGrants?.length && here()) await sheet(() => grantsSheet(capId));
  return "done";
}

/**
 * Get started's ask "change" (tool.js, #839): one of the Official apps, opened where it's installed, with `text` in its
 * Change box. The words are only put in the box: nothing is sent. "refused" when it isn't installed.
 */
async function changeReady(id, text) {
  const capId = (await readyApp(id))?.installedAs;
  const cap = capId && (await caps(true)).get(capId);
  if (!cap) return "refused";
  openChange(cap, { m: text, guide: "get-started" });
  return "done";
}

/** Get started's ask "open" (tool.js, #679): one of the Official apps, opened where it's installed. "refused" when it isn't. */
async function openReady(id) {
  const capId = (await readyApp(id))?.installedAs;
  const cap = capId && (await caps(true)).get(capId);
  if (!cap) return "refused";
  await openCapability(cap, { guide: "get-started" });
  return "done";
}
