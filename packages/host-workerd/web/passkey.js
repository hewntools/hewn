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
// The session cookie is SameSite=Strict, so a browser holds it back on a load another site started (a link in mail,
// chat or another site), and Firefox on the page's own reload of such a load too. The page's own requests carry it:
// the signed-out page asks Hewn whether this browser is signed in after all, and goes on to the page if it is, with
// a load of its own. A guard stops that going round when the browser holds the cookie back on every load.

/** Whether this browser is signed in to Hewn (asked by the page itself, so the cookie goes along). */
async function hasSession() {
  try {
    return (await fetch("/api/session", { headers: { "x-hewn-ui": "1" }, cache: "no-store" })).ok;
  } catch {
    return false;
  }
}

/** When the signed-out page last went on: the same page back signed out within GUARD_MS is a browser holding the cookie back. */
const WENT_ON = "hewn-went-on";
const GUARD_MS = 10_000;
const store = (f) => {
  try {
    return f(sessionStorage);
  } catch {
    // No storage: no guard (a private window has it)
  }
};

/**
 * Signed in: on to the page that asked, an agent's approval or the web client at the page a link went to (`/#/c/…`);
 * from an address that isn't a page, Home. Not a reload, which may be sent as the load it repeats: a load of an
 * address that differs (an empty query, or one more `&`), since one that differs only after # would just scroll.
 */
function goOn(note) {
  if (Date.now() - Number(store((s) => s.getItem(WENT_ON)) ?? 0) < GUARD_MS) {
    note("You're signed in, but this browser held Hewn's cookie back when it opened the page. Open Hewn from the address bar or a bookmark.");
    return;
  }
  store((s) => s.setItem(WENT_ON, String(Date.now())));
  const page = location.pathname === "/" || location.pathname === "/approve";
  location.replace(page ? `${location.pathname}${location.search ? `${location.search}&` : "?"}${location.hash}` : "/");
}

/** The web client is open, signed in: the guard is done, and the empty query `goOn` added leaves the address. */
export function opened() {
  store((s) => s.removeItem(WENT_ON));
  if (location.href.slice(0, location.href.length - location.hash.length).endsWith("?")) history.replaceState(history.state, "", `${location.pathname}${location.hash}`);
}

// The ASCII H behind it (a moment screen), and the passkey button.
const ascii = document.getElementById("ascii");
if (ascii) addEventListener("DOMContentLoaded", () => window.hewnAscii?.(ascii, { cols: 64, rows: 40 }));

const signedOut = document.getElementById("signed-out");
if (signedOut) {
  const noteBox = document.getElementById("signed-out-note");
  const note = (text) => ((noteBox.textContent = text), (noteBox.hidden = false));
  hasSession().then((yes) => yes && goOn(note));

  const button = document.getElementById("passkey");
  const error = document.getElementById("passkey-error");
  const show = (text) => ((error.textContent = text), (error.hidden = false));
  if (button && !passkeysSupported()) {
    button.disabled = true;
    show("This browser can't use passkeys. Sign in with a link instead.");
  }
  button?.addEventListener("click", async () => {
    button.disabled = true;
    error.hidden = true;
    try {
      await signIn();
      if (await hasSession()) return goOn(note);
      show("Signed in, but this browser didn't keep Hewn's cookie. Allow cookies for this site, then try again.");
    } catch (e) {
      show(passkeyError(e));
    }
    button.disabled = false;
  });
}
