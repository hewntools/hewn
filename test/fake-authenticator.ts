// SPDX-License-Identifier: AGPL-3.0-or-later
// A software authenticator (ES256, like a phone's passkey), for the passkey tests and the browser's.
import { sha256 } from "@hewntools/core/sha256.ts";
import { b64url, fromB64url } from "@hewntools/core/webauthn.ts";

const concat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
};

function cbor(v: unknown): Uint8Array {
  const head = (major: number, n: number) => (n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === "string") {
    const b = new TextEncoder().encode(v);
    return concat(head(3, b.length), b);
  }
  if (v instanceof Uint8Array) return concat(head(2, v.length), v);
  if (v instanceof Map) return concat(head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)]));
  throw new Error("cbor: unsupported");
}

/** WebCrypto signs ECDSA as r || s; authenticators send DER. */
function rawToDer(raw: Uint8Array) {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    b = b.slice(i);
    return b[0] & 0x80 ? concat([2, b.length + 1, 0], b) : concat([2, b.length], b);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32));
  return concat([0x30, r.length + s.length], r, s);
}

const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((x) => parseInt(x, 16)));
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

export class FakeAuthenticator {
  id = crypto.getRandomValues(new Uint8Array(16));
  counter = 0;
  flags = 0x05; // user present + verified
  private keys!: CryptoKeyPair;

  static async make() {
    const a = new FakeAuthenticator();
    a.keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    return a;
  }

  private counterBytes() {
    const n = this.counter;
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  }

  async create(o: { challenge: string; rp: { id: string } }, origin: string) {
    const jwk = await crypto.subtle.exportKey("jwk", this.keys.publicKey);
    const cose = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, fromB64url(jwk.x!)], [-3, fromB64url(jwk.y!)]]);
    const authData = concat(hexBytes(sha256(o.rp.id)), [this.flags | 0x40], this.counterBytes(), new Uint8Array(16), [this.id.length >> 8, this.id.length & 255], this.id, cbor(cose));
    const attestation = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return { id: b64url(this.id), clientDataJSON: b64url(json({ type: "webauthn.create", challenge: o.challenge, origin })), attestationObject: b64url(attestation) };
  }

  async get(challenge: string, rpId: string, origin: string) {
    if (this.counter) this.counter++;
    const clientData = json({ type: "webauthn.get", challenge, origin });
    const authData = concat(hexBytes(sha256(rpId)), [this.flags], this.counterBytes());
    const signed = concat(authData, new Uint8Array(await crypto.subtle.digest("SHA-256", clientData)));
    const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, signed));
    return { id: b64url(this.id), clientDataJSON: b64url(clientData), authenticatorData: b64url(authData), signature: b64url(rawToDer(raw)) };
  }
}
