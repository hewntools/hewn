// SPDX-License-Identifier: AGPL-3.0-or-later
// Requests that carry the admin or the control token: sent only to what shows it holds that token.
import { proofNonce, tokenProof } from "@hewntools/core/token-proof.ts";

/** Each token's channel, by its header: where what answers shows it holds the token, and what its proof signs. */
const PROOF = { "x-hewn-admin": { path: "/_admin/proof", channel: "admin" }, "x-hewn-control": { path: "/control/proof", channel: "control" } } as const;
type TokenHeader = keyof typeof PROOF;

/** How long what answers has to show it holds the token. */
const PROOF_MS = 5000;

/**
 * `fetch(url, init)` with `token` in `header`, once what answers at `url`'s origin has shown it holds that token: it
 * signs a fresh nonce with it, for that channel (tokenProof). Anything else holding the port (after a Hewn stopped and
 * left its supervisor.json, or while workerd restarts) is sent neither the token nor the request, and nothing it says
 * is read. Asked again for each request, the port may change hands between two; neither follows a redirect.
 */
export async function tokenFetch(url: string, header: TokenHeader, token: string, init: Omit<RequestInit, "headers" | "redirect"> & { headers?: Record<string, string> } = {}): Promise<Response> {
  const origin = new URL(url).origin;
  const shown = await holds(origin, header, token, init.signal ?? undefined);
  if (shown === "late") throw new Error(`what answers at ${origin} didn't show in time that it's this home's Hewn, so nothing was sent to it: run this again in a moment`);
  if (shown === "no") throw new NotThisHewn(origin);
  return fetch(url, { ...init, redirect: "error", headers: { ...init.headers, [header]: token } });
}

/**
 * Whether what answers at `origin` holds `token` (tokenFetch): "no" when nothing answers or it can't show it, "late"
 * when it didn't within PROOF_MS. A `signal` that aborts stops it, as it would the request.
 */
export async function holds(origin: string, header: TokenHeader, token: string, signal?: AbortSignal): Promise<"yes" | "no" | "late"> {
  const nonce = proofNonce();
  const late = AbortSignal.timeout(PROOF_MS);
  try {
    const res = await fetch(`${origin}${PROOF[header].path}?nonce=${nonce}`, { redirect: "error", signal: signal ? AbortSignal.any([signal, late]) : late });
    const { proof } = (await res.json()) as { proof?: unknown };
    return typeof proof === "string" && proof === (await tokenProof(token, nonce, PROOF[header].channel)) ? "yes" : "no";
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    return late.aborted ? "late" : "no";
  }
}

/** What answers at `origin` didn't show it holds the token, so it was sent nothing. */
export class NotThisHewn extends Error {
  constructor(origin: string) {
    super(`what answers at ${origin} didn't show it's this home's Hewn, so nothing was sent to it: if Hewn is starting or was just upgraded, run this again in a moment (or hewn service restart); else stop what holds the port`);
  }
}
