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
// the signed-out page asks Hewn whether this browser is signed in after all. If it is, it goes on with a load of its
// own: Home, since the site that opened the page doesn't choose where you land. After a passkey sign-in it goes on to
// the page that was asked for (#114).

/** Whether this browser is signed in to Hewn (asked by the page itself, so the cookie goes along). */
async function hasSession() {
  try {
    const res = await fetch("/api/session", { headers: { "x-hewn-ui": "1" }, cache: "no-store" });
    return res.ok && (await res.json()).signedIn === true;
  } catch {
    return false;
  }
}

/** On a load `goOn` started: the signed-out page back on it means the browser held the cookie back on Hewn's own load too. */
const WENT_ON = "signed-in";

/**
 * Signed in: on to `to`; from an agent's approval, to Agents (its request waits in the Inbox, and nothing on Agents
 * approves it in one click).
 * Not a reload, which may be sent as the load it repeats: a load of its own, marked with WENT_ON, which also makes
 * the address differ from this one (one that differs only after # would just scroll). Whether it went.
 */
function goOn(to, note) {
  if (new URLSearchParams(location.search).has(WENT_ON)) {
    note("You're signed in, but this browser held Hewn's cookie back when it opened the page. Open Hewn from the address bar or a bookmark.");
    return false;
  }
  const url = new URL(location.pathname === "/approve" ? "/#/agents" : to, location.href);
  url.search = url.search ? `${url.search}&${WENT_ON}` : `?${WENT_ON}`;
  location.replace(url.href);
  return true;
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
  // A load another site started, signed in: Home.
  hasSession().then((yes) => yes && goOn("/", note));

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
      // The page asked for (#114): the web client at its #/… address; from an address that isn't a page, Home.
      if (!(await hasSession())) show("Signed in, but this browser didn't keep Hewn's cookie. Allow cookies for this site, then try again.");
      else if (goOn(location.pathname === "/" ? `/${location.search}${location.hash}` : "/", note)) return;
    } catch (e) {
      show(passkeyError(e));
    }
    button.disabled = false;
  });
}
