// SPDX-License-Identifier: AGPL-3.0-or-later
// Get started's Connect path (#489): a service's connection from Official Tools, its key, then the Official tool made
// for it, each in Hewn's own sheet over Get started. The key goes into Hewn's sheet only: Get started hears "done" or
// "not-now", never a value.
import { api, appIcon, buttonWaits, capRef, caps, enc, fail, h, invalidateCaps, modal, sheetActions, sheetHead, sheetSteps, toast } from "../kit.js";
import { grantsSheet, keyLink, secretStepItems } from "./grants.js";
import { installSheet, toolRef } from "./install.js";

export { connectService, readyMadeFor };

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
  const live = await installSheet(p, { from: "From Official Tools", stay: true, steps });
  invalidateCaps();
  return live?.capabilityId ?? null;
}

/** A link in a key's description ("… (github.com/settings/personal-access-tokens/new)"): its address, or null. */
const linkIn = (text) => {
  const m = /\b((?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s)]*[^\s).,;])/i.exec(text ?? "");
  return m ? `https://${m[1]}` : null;
};

/**
 * A connection's key, in one sheet: where to make it, the field, and what Save allows (the hosts it reaches with it).
 * Save keeps it and approves the connection's grants, then asks the service: a key it refuses (health "expired", a
 * 401 or 403 there) says why under the field, which is empty for the next paste. When the service can't be reached
 * (another answer, a 5xx, a timeout, offline), the key stays in the field and saved, and Save asks again. The sheet
 * stays either way. True once the service takes it. `steps`: the path's steps over the sheet, this one marked.
 */
function keySheet(cap, { steps, tile } = {}) {
  const secret = cap.requires?.secrets?.find((s) => cap.status.missingSecrets.includes(s.name)) ?? cap.requires?.secrets?.[0];
  const hosts = (cap.requires?.hosts ?? []).filter((x) => !x.startsWith("config:"));
  const word = /token/i.test(secret.name) ? "token" : "key";
  const href = linkIn(secret.description);
  return modal(
    (close) => {
      const input = h("input", { type: "password", autocomplete: "off", spellcheck: false });
      const said = h("div", { class: "small error", role: "alert" });
      const save = h("button", { class: "primary", disabled: true }, "Save");
      input.addEventListener("input", () => ((save.disabled = !input.value.trim()), (said.textContent = "")));
      const id = enc(cap.id);
      save.addEventListener("click", async () => {
        const waited = buttonWaits(save, "Checking…");
        try {
          await api(`/capabilities/${id}/secrets/${enc(secret.name)}`, { method: "PUT", body: { value: input.value.trim() } });
          if (cap.status.pendingGrants?.length) await api(`/capabilities/${id}/grants/approve`, { method: "POST" });
          invalidateCaps();
          // No answer at all (offline, a timeout) is one that couldn't reach the service: nothing more to say than that.
          const health = await api(`/capabilities/${id}/health`).catch(() => ({ status: "unreached" }));
          if (health.status === "connected") {
            waited(false);
            toast([capRef(tile ?? cap, cap.id), " is connected"], { dot: "ok" });
            return close(true);
          }
          waited();
          if (health.status === "expired") {
            // Refused: what the service said, and the field ready for the next paste.
            said.textContent = health.detail ?? `${cap.name} didn't take it.`;
            input.value = "";
            save.disabled = true;
          } else said.textContent = `${cap.name} couldn't be reached to check the ${word}. It's saved: press Save to check again.${health.detail ? ` ${health.detail}` : ""}`;
          input.focus();
        } catch (e) {
          waited();
          fail(e);
        }
      });
      setTimeout(() => input.focus());
      return [
        steps,
        sheetHead(appIcon(tile ?? cap, { size: 44 }), `${cap.name}'s ${word}`, ["For the ", capRef(tile ?? cap, cap.id, { size: 16 }), " connection"]),
        // Its own steps when it has them (ABI 2.9), else its description and the link in it; the paste box is the last step.
        h(
          "ol",
          { class: "numbered-steps" },
          secret.steps?.length ? secretStepItems(secret.steps) : h("li", {}, h("div", {}, h("span", {}, secret.description || `Make a ${word} on ${cap.name}.`), href && keyLink(href))),
          h("li", {}, h("div", {}, h("span", {}, "Paste it here."), h("label", { class: "field flush" }, h("span", { class: "label" }, word === "token" ? "Token" : "Key"), input), said)),
        ),
        h("div", { class: "notice info" }, h("span", { class: "grow" }, "Only the ", capRef(tile ?? cap, cap.id), ` connection can use it, to reach ${hosts.join(", ") || "its service"}. Your tools and your agents never see it.`)),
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
  const signIn = cap.operations.some((o) => o.name === "connect");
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
  const labels = [() => [ref(conn.id), " connection"], "Its key", tool && (() => ref(tool.id))].filter(Boolean);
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
