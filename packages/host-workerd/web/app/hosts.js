// SPDX-License-Identifier: AGPL-3.0-or-later
// A host as Hewn reads it, for what the owner types on a card: the host a setting's value gives (as core's hostOf),
// and whether it's on this machine or the owner's own network (as core's privateHost, which a link fetch refuses).
// Copies of packages/core/src/platform/grants.ts hostOf and packages/core/src/hosts.ts; test/web-hosts.test.ts holds them
// to the same answers.

/** The host name in a URL or bare host ("https://example.com/blog" → "example.com"), if valid; "" if not. */
export function hostOf(value) {
  const v = String(value ?? "").trim();
  if (!v) return "";
  let host;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase();
  } catch {
    return "";
  }
  return /^[a-z0-9.-]+$/.test(host) && host.includes(".") ? host : "";
}

/** Names and IP addresses that aren't on the public internet: internal names (one word, or one only a private network resolves) too. */
export function privateHost(hostname) {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || /\.(localhost|local|internal|flycast|home\.arpa)$/.test(h) || (!h.includes(".") && !h.startsWith("["))) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) return privateV4(v4.slice(1).map(Number));
  if (!h.startsWith("[")) return false;
  const g = v6Groups(h.slice(1, -1));
  if (!g) return true;
  const v4of = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const zeros = (from, to) => g.slice(from, to).every((x) => x === 0);
  // An IPv4 address inside: mapped (::ffff:a.b.c.d), compatible (::a.b.c.d, :: and ::1 among them), SIIT (::ffff:0:a.b.c.d), NAT64 (64:ff9b::a.b.c.d), 6to4 (2002:aabb:ccdd::).
  if (zeros(0, 5) && (g[5] === 0xffff || g[5] === 0)) return privateV4(v4of(g[6], g[7]));
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return privateV4(v4of(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return privateV4(v4of(g[6], g[7]));
  if (g[0] === 0x2002) return privateV4(v4of(g[1], g[2]));
  // Local-use NAT64, Teredo (its IPv4 hidden), unique local, link-local, site-local and multicast.
  return (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) || (g[0] === 0x2001 && g[1] === 0) || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00;
}

/** An IPv6 address's eight 16-bit groups (a dotted IPv4 tail read as two), or null if it doesn't read as one. */
function v6Groups(v6) {
  const halves = v6.split("::");
  if (halves.length > 2) return null;
  const groups = (s) => {
    if (!s) return [];
    const parts = s.split(":");
    const dotted = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(parts.at(-1));
    const tail = dotted ? dotted.slice(1).map(Number) : null;
    const hex = (dotted ? parts.slice(0, -1) : parts).map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
    return tail ? [...hex, (tail[0] << 8) | tail[1], (tail[2] << 8) | tail[3]] : hex;
  };
  const head = groups(halves[0]);
  const rest = halves.length === 2 ? groups(halves[1]) : [];
  const fill = 8 - head.length - rest.length;
  const all = halves.length === 2 ? (fill >= 1 ? [...head, ...Array(fill).fill(0), ...rest] : null) : head;
  return all && all.length === 8 && all.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? all : null;
}

const privateV4 = ([a, b]) => a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
