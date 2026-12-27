// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's own sheets for steps that aren't a setting to flip: a public address, a passkey, a model key, the backup
// folder. Settings opens them on its pages, and Get started asks for them over its screen (tool.js answerAsk). Each
// resolves when the owner closes it; what was set is set here, by the owner, and the caller reads the outcome from Hewn.
import { api, CLI, commandBlock, fail, formSheet, h, modal, sheetActions, sheetHead, toast } from "../kit.js";
import { addPasskey, knownPasskeys, passkeyError, passkeysSupported } from "../passkey.js";
import { deviceName } from "./add-passkey.js";
import { providerTile } from "./agents.js";
import { settings } from "./frame.js";
import { keySheet, PROVIDERS } from "./models.js";

export { addressSheet, backupFolderSheet, modelKeySheet, passkeySheet };

/**
 * The public address: set from a terminal on the machine (only a terminal can), so the sheet shows the command; once
 * set, the DNS record and the reverse proxy to finish it. `remote` is /remote.
 */
function addressSheet(remote) {
  return formSheet({
    title: "Public address",
    sub: remote?.url ?? "Not set",
    width: 520,
    build: (close) => [
      remote?.url
        ? [
            h("div", { class: "small" }, "1. DNS: an A record at your DNS provider."),
            remote.records.map((r) => commandBlock(`${r.name}  ${r.type}  ${r.value}`, "Record")),
            h("div", { class: "small" }, `2. HTTPS: a reverse proxy for ${new URL(remote.url).host}, forwarding to the Hewn public listener (keep the Host header, and ${CLI} url prints the exact address), for example with Caddy:`),
            commandBlock(`${new URL(remote.url).host} {\n  reverse_proxy ${remote.proxyTo}\n}`, "Caddy block"),
            h("div", { class: "small" }, "3. Sign in on your phone or laptop with a link from the server, then add a passkey there:"),
            commandBlock(`${CLI} open --print`),
          ]
        : [h("div", { class: "small" }, "Give Hewn an address you own, on the machine it runs on (only a terminal can):"), commandBlock(`${CLI} url https://hewn.example.com`), h("div", { class: "small faint" }, "It then prints the DNS record and the reverse proxy setup.")],
      sheetActions(h("button", { class: "primary", onclick: () => close() }, "Done")),
    ],
  });
}

/**
 * A passkey for this device, as Settings › Remote access adds one: only on the public address, in a browser that can.
 * Elsewhere it says where one is added, in Settings' words. Resolves true once one was added here.
 */
async function passkeySheet() {
  const remote = await api("/remote").catch(() => null);
  const here = remote?.here === "public" && passkeysSupported() && !remote.passkeys.some((p) => p.works && knownPasskeys().includes(p.id));
  const where = settings?.hosted
    ? "Passkeys are added on the device that uses them: sign in there from your account, then add one."
    : remote?.url
      ? `Passkeys are added on the device that uses them: sign in there with ${CLI} open --print, then add one.`
      : "Passkeys work on the public address, so set one up first.";
  return modal(
    (close) => {
      const add = h("button", { class: "primary" }, "Add passkey");
      add.addEventListener("click", async () => {
        add.disabled = true;
        try {
          await addPasskey(deviceName(navigator.userAgent));
          toast("Passkey added");
          close(true);
        } catch (e) {
          add.disabled = false;
          fail(new Error(passkeyError(e)));
        }
      });
      // No public address yet: the way forward is that sheet, opened from here.
      const toAddress = !here && !settings?.hosted && !remote?.url && h("button", { class: "primary", onclick: () => close("address") }, "Set up the public address");
      return [
        sheetHead(null, "A passkey", here ? "On this device: it signs in with Face ID, a fingerprint or the screen lock." : where),
        // On the machine Hewn runs on, with an address: the command that signs another device in, to copy.
        !here && !settings?.hosted && remote?.url && commandBlock(`${CLI} open --print`),
        sheetActions(h("button", { onclick: () => close(false) }, here ? "Cancel" : "Close"), here ? add : toAddress),
      ];
    },
    { width: 440 },
  ).then(async (out) => {
    // The address set up from here doesn't add a passkey: that's done on the public address, so the step stays open.
    if (out === "address") await addressSheet(remote);
    return out === true;
  });
}

/**
 * A model provider's key, as Settings › AI › Models adds one: pick the provider, then its key sheet (checked before
 * it's kept). With no provider in use yet, the first key's provider becomes the one in use. Resolves true once a key
 * was kept.
 */
async function modelKeySheet() {
  const m = await api("/models");
  const picked = await modal(
    (close) => [
      sheetHead(null, "A model secret", "Apps that think use it, metered."),
      h(
        "ul",
        { class: "list" },
        m.providers.map((p) =>
          h(
            "li",
            { class: "link", tabindex: 0, onclick: () => close(p.id), onkeydown: (e) => e.key === "Enter" && close(p.id) },
            providerTile(p.id, 32),
            h("div", { class: "grow" }, h("span", {}, PROVIDERS[p.id].label), h("span", { class: "sub" }, p.keySet ? "Key saved" : "No key")),
            h("span", { class: "faint", "aria-hidden": "true" }, "›"),
          ),
        ),
      ),
      sheetActions(h("button", { onclick: () => close(null) }, "Cancel")),
    ],
    { width: 440 },
  );
  if (!picked) return false;
  return !!(await keySheet(m, picked, { use: !m.provider }));
}

/**
 * The backup folder: an absolute path, or the default. Resolves the change to save ({ backupDir }), or null when
 * closed; the caller saves it.
 */
function backupFolderSheet(s, backups) {
  return formSheet({
    title: "Backup folder",
    build: (close) => {
      const input = h("input", { type: "text", class: "code", value: s.backupDir ?? "", placeholder: backups?.dir ?? "", "aria-label": "Backup folder" });
      return [
        h("label", { class: "field" }, h("span", { class: "label" }, "Folder"), input, h("span", { class: "hint" }, "Use an absolute path or one that starts with ~/, on another disk if you can.")),
        h(
          "div",
          { class: "actions flush between" },
          s.backupDir ? h("button", { class: "ghost", onclick: () => close({ backupDir: null }) }, "Use default") : h("span", {}),
          h("span", { class: "row tight" }, h("button", { onclick: () => close(null) }, "Cancel"), h("button", { class: "primary", onclick: () => close({ backupDir: input.value.trim() || null }) }, "Save")),
        ),
      ];
    },
  });
}
