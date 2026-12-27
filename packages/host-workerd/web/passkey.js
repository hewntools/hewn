// SPDX-License-Identifier: AGPL-3.0-or-later
// Passkeys in the browser (public URL only). Served without a session: the signed-out page uses
// it to sign in (and to go on when this browser is signed in after all), and the web client imports
// addPasskey() to enrol this device.

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s) => {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-hewn-ui": "1" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || res.statusText);
  return data;
}

export const passkeysSupported = () => !!window.PublicKeyCredential && !!navigator.credentials?.create;

/** What a WebAuthn failure means to the owner. */
export function passkeyError(e) {
  if (e?.name === "NotAllowedError") return "Cancelled, or this device has no passkey for Hewn.";
  if (e?.name === "InvalidStateError") return "This device already has a passkey for Hewn.";
  if (e?.name === "SecurityError") return "Passkeys need the public URL over HTTPS.";
  return e?.message ?? String(e);
}

// The passkeys this browser has made or signed in with (credential ids), so Remote access doesn't
// offer to add another one here. Only a hint: the browser can't be asked which passkeys it holds.
const KNOWN = "hewn-passkeys";
export const knownPasskeys = () => {
  try {
    const ids = JSON.parse(localStorage.getItem(KNOWN) ?? "[]");
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
};
const remember = (id) => {
  try {
    localStorage.setItem(KNOWN, JSON.stringify([...new Set([...knownPasskeys(), id])]));
  } catch {
    // No storage (a private window): Remote access just keeps offering to add one.
  }
};

/** Make a passkey on this device and add it to Hewn (signed in). */
export async function addPasskey(name) {
  const o = await post("/api/passkeys/options");
  const cred = await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: fromB64(o.challenge),
      user: { ...o.user, id: fromB64(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((c) => ({ ...c, id: fromB64(c.id) })),
    },
  });
  const added = await post("/api/passkeys", {
    challenge: o.challenge,
    name,
    response: { id: cred.id, clientDataJSON: toB64(cred.response.clientDataJSON), attestationObject: toB64(cred.response.attestationObject) },
  });
  remember(cred.id);
  return added;
}

/** Sign in with this device's passkey (signed out). */
export async function signIn() {
  const o = await post("/passkey/options");
  const cred = await navigator.credentials.get({ publicKey: { challenge: fromB64(o.challenge), rpId: o.rpId, userVerification: o.userVerification, timeout: o.timeout, allowCredentials: [] } });
  const r = cred.response;
  await post("/passkey/signin", { challenge: o.challenge, response: { id: cred.id, clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature) } });
  remember(cred.id);
}

// ---------- the signed-out page ----------
//
// The session cookie is SameSite=Strict, so a browser holds it back on a load another site started (a link on another
// website), and Firefox on the page's own reload of such a load too; Hewn answers one from a site under the same domain
// as signed out too (web.ts). The page's own requests carry the cookie: the signed-out page asks Hewn whether this
// browser is signed in after all. If it is, it goes on with a load of its own: Home, since the site that opened the
// page doesn't choose where you land. After a passkey sign-in it goes on to the page that was asked for (#114).

/** Whether this browser is signed in to Hewn (asked by the page itself, so the cookie goes along). */
async function hasSession() {
  try {
    const res = await fetch("/api/session", { headers: { "x-hewn-ui": "1" }, cache: "no-store" });
    return res.ok && (await res.json()).signedIn === true;
  } catch {
    return false;
  }
}

/**
 * On a load `goOn` started, with a value of its own each time (so the address differs from the one on screen, even
 * one that has it already). The signed-out page back on it, signed in, means the browser held the cookie back on
 * Hewn's own load too (or a link carried it).
 */
const WENT_ON = "signed-in";

/**
 * Signed in: on to `to`; from an agent's approval, to Agents (its request waits in the Inbox, and nothing on Agents
 * approves it in one click). Not a reload, which may be sent as the load it repeats: a load of its own, marked
 * WENT_ON (one that differed only after # would just scroll).
 */
function goOn(to) {
  const url = new URL(location.pathname === "/approve" ? "/#/agents" : to, location.href);
  url.searchParams.set(WENT_ON, Date.now().toString(36));
  location.replace(url.href);
}

/** The web client is open, signed in: the mark `goOn` added leaves the address. */
export function opened() {
  const q = new URLSearchParams(location.search);
  if (!q.has(WENT_ON)) return;
  q.delete(WENT_ON);
  const rest = String(q);
  history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
}

// The ASCII H behind it (a moment screen), and the passkey button.
const ascii = document.getElementById("ascii");
if (ascii) addEventListener("DOMContentLoaded", () => window.hewnAscii?.(ascii, { cols: 64, rows: 40 }));

const signedOut = document.getElementById("signed-out");
if (signedOut) {
  const noteBox = document.getElementById("signed-out-note");
  const note = (text) => ((noteBox.textContent = text), (noteBox.hidden = false));
  // A load another site started, signed in: Home, unless this load is one goOn started. Then it stops, and takes the
  // address (which a link may have chosen) off the bar, so a reload opens Home.
  hasSession().then((yes) => {
    if (!yes) return;
    if (!new URLSearchParams(location.search).has(WENT_ON)) return goOn("/");
    history.replaceState(null, "", "/");
    note("You're signed in, but this page came from a link Hewn doesn't follow or the browser held the Hewn cookie back, so reload to open Hewn, and if this comes back, allow cookies for this site.");
  });

  const button = document.getElementById("passkey");
  const error = document.getElementById("passkey-error");
  const show = (text) => ((error.textContent = text), (error.hidden = false));
  if (button && !passkeysSupported()) {
    button.disabled = true;
    show("This browser can't use passkeys, so sign in with a link instead.");
  }
  button?.addEventListener("click", async () => {
    button.disabled = true;
    error.hidden = true;
    try {
      await signIn();
      // The page asked for (#114): the web client at its #/… address; from an address that isn't a page, Home. Each try
      // is a click, so no guard here.
      if (await hasSession()) return goOn(location.pathname === "/" ? `/${location.search}${location.hash}` : "/");
      show("Signed in, but this browser didn't keep the Hewn cookie, so allow cookies for this site and try again.");
    } catch (e) {
      show(passkeyError(e));
    }
    button.disabled = false;
  });
}
