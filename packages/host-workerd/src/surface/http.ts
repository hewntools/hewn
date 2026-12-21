// SPDX-License-Identifier: AGPL-3.0-or-later
// Small web-standard helpers shared by the surface handlers.
import { PlatformError } from "@hewntools/core/errors.ts";

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export async function readJson(req: Request): Promise<any> {
  const raw = await req.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Never echo the body: it may hold a password (a sign-in step's input).
    throw new PlatformError("invalid_request", "the request body is not valid JSON");
  }
}

export const STATUS: Record<string, number> = { not_found: 404, forbidden: 403, not_ready: 409, conflict: 409, unauthenticated: 401, awaiting_confirmation: 409 };

export const errorBody = (e: unknown) =>
  e instanceof PlatformError ? { error: e.code, message: e.message, details: e.details } : { error: "internal", message: (e as Error).message };

/**
 * Server-sent events as a Response. `run` writes events; the stream ends when it settles.
 * `signal` aborts when the client goes away, and nothing more is written then (a write to a stream the client closed
 * is an error line in workerd's log). `closed` settles once the stream has ended on this side.
 */
export function sse(headers: Record<string, string>, run: (event: (name: string, data: unknown) => void, signal: AbortSignal) => Promise<void>, clientSignal?: AbortSignal, closed?: () => void): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const abort = new AbortController();
  let open = true;
  const gone = () => ((open = false), abort.abort());
  if (clientSignal?.aborted) gone();
  else clientSignal?.addEventListener("abort", gone, { once: true });
  const event = (name: string, data: unknown) => {
    if (!open) return;
    writer.write(enc.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => {
      open = false;
      abort.abort();
    });
  };
  run(event, abort.signal)
    .catch((e) => event("error", { message: (e as Error).message }))
    .finally(() => {
      open = false;
      writer.close().catch(() => {}).finally(() => closed?.());
    });
  return new Response(readable, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-store", ...headers } });
}

export const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  webmanifest: "application/manifest+json",
};
export const typeOf = (path: string) => TYPES[path.split(".").at(-1)!.toLowerCase()] ?? "application/octet-stream";

export const cookieValue = (req: Request, name: string) => new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.get("cookie") ?? "")?.[1];

/** Bytes as a Response body (TS's DOM typings don't accept every Uint8Array buffer kind). */
/** HTML-escape text for the server-rendered pages. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const body = (b: Uint8Array | string): BodyInit => b as unknown as BodyInit;

/** The first `bytes` bytes of data's SHA-256, in hex. */
export const hexDigest = async (data: Uint8Array, bytes: number) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource)).slice(0, bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * An answer a browser can ask about again: it carries an ETag of its bytes, and a request that names that ETag
 * (If-None-Match) is answered 304, with the same headers and no body, which the browser fills in from its own copy.
 * How long the copy may be used unasked is the caller's `cache-control`: with `no-cache` the browser asks every
 * time, so what changed shows on the next load.
 */
export async function validated(req: Request, data: Uint8Array, headers: Record<string, string>): Promise<Response> {
  // WebCrypto's digest: the core's sync sha256 makes several times the body in garbage, at every request.
  const etag = `"${await hexDigest(data, 16)}"`;
  // Weak comparison (RFC 9110): a proxy that compresses the answer may hand the browser W/"…".
  if (!req.headers.get("if-none-match")?.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) return new Response(body(data), { status: 200, headers: { ...headers, etag } });
  const { "content-type": _, ...same } = headers;
  return new Response(null, { status: 304, headers: { ...same, etag } });
}
