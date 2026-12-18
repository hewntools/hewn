// SPDX-License-Identifier: AGPL-3.0-or-later
// That whoever answers holds a token, shown without the token being sent: an HMAC over a nonce the asker chose.

const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

/** HMAC-SHA256 of `channel` and `nonce` keyed with `token`, in hex: one channel's proof is never another's. */
export async function tokenProof(token: string, nonce: string, channel: "admin" | "control"): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${channel} ${nonce}`)));
}

/** A nonce to ask with: 128 random bits, in hex. */
export const proofNonce = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/** Whether `nonce` is one to answer (proofNonce's shape). */
export const isProofNonce = (nonce: string) => /^[0-9a-f]{32}$/.test(nonce);
