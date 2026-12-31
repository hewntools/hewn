// SPDX-License-Identifier: AGPL-3.0-or-later
// Stored secrets: what of one a call looks for in what a tool gives back, and the limits on a tool's (abi.ts), which
// bound that looking.
import { SECRET_NEEDLES, SECRETS_TOTAL } from "./abi.ts";

/**
 * What of a stored secret must never leave a capability: the value itself, or for a JSON object (a
 * token set) each long string in it, except an email address alone (EMAIL: who is signed in isn't
 * secret) and the fields that hold public things, when they look so (PUBLIC_FIELDS). Short values
 * would match by accident; real credentials aren't short.
 */
export function secretNeedles(value: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // not JSON
  }
  if (!parsed || typeof parsed !== "object") return value.length >= 8 ? [value] : [];
  const out: string[] = [];
  const walk = (v: unknown, field: string): void => {
    if (typeof v === "string") {
      if (v.length >= 16 && !PUBLIC_FIELDS.get(field)?.(v) && !EMAIL.test(v)) out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, field));
    else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => walk(x, k));
  };
  walk(parsed, "");
  return out;
}

/**
 * An email address alone: nothing before its "@" holds ":" or "/", nothing after it "/", ":", "?" or "#". So a
 * connection string or an address with a password in it (`postgres://user:password@host/db`) is looked for.
 */
const EMAIL = /^[^\s@:/]+@[^\s@/:?#]+\.[^\s@/:?#]+$/;

/**
 * Fields of a secret written as JSON that hold public things, the same in everyone's, each with what its value must look
 * like to be one: a token set's granted scopes and token type, and a Google key file's type and Google's addresses.
 * Looked for, they'd withhold any result naming them, from every tool whose chain may reach the secret's. One that holds
 * more (a key in an address's query, a token for a type) doesn't look so, and is looked for.
 */
const PUBLIC_FIELDS = new Map<string, (v: string) => boolean>([
  ["scope", scopes],
  ["scopes", scopes],
  ["token_type", word],
  ["type", word],
  ["auth_uri", address],
  ["token_uri", address],
  ["auth_provider_x509_cert_url", address],
]);

/** A word of letters, "_" and "-" (a type, such as "service_account"): no digits. */
function word(v: string): boolean {
  return /^[A-Za-z_-]{1,32}$/.test(v);
}

/** Scopes: words or addresses between spaces or commas, of letters, ".", "_", ":", "/" and "-" only (no digits, no query). */
function scopes(v: string): boolean {
  return v.split(/[\s,]+/).every((part) => /^[A-Za-z._:/-]*$/.test(part));
}

/** An address: https, without a user, password, query or fragment, no part of its host or path as long as a value looked for. */
function address(v: string): boolean {
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && !/[?#]/.test(v) && [...url.hostname.split("."), ...url.pathname.split("/")].every((part) => part.length < 16);
}

/**
 * Why a tool's stored secrets can't go from `before` to `after` (its values, each within SECRET_CHARS): over
 * SECRETS_TOTAL together, or over SECRET_NEEDLES values to look for. Undefined if they can, and where they were over a
 * limit already and don't grow past where they were, so secrets stored before the limits keep working.
 */
export function secretsRefusal(before: string[], after: string[]): string | undefined {
  const size = (vs: string[]) => vs.reduce((n, v) => n + v.length, 0);
  const needles = (vs: string[]) => vs.reduce((n, v) => n + secretNeedles(v).length, 0);
  if (size(after) > SECRETS_TOTAL && size(after) > size(before)) return `more than ${SECRETS_TOTAL / 1024} KB in all, the most the stored secrets of an app can be`;
  if (needles(after) > SECRET_NEEDLES && needles(after) > needles(before)) return `more than ${SECRET_NEEDLES} values to hide, the most the stored secrets of an app can hold (each secret of 8 characters or more, or in one written as JSON, each string in it of 16 or more)`;
  return undefined;
}
