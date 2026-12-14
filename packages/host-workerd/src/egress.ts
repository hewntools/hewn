// SPDX-License-Identifier: AGPL-3.0-or-later
// The egress gate's rules, runtime-neutral (the Egress entrypoint in tools-worker.ts applies them).
import { hostReachable } from "@hewntools/core/hosts.ts";

/** Whether `host` is among the approved hosts (a name, or `*.example.com` for any site ending in it): core's rule. */
export const hostAllowed = hostReachable;

const denied = (host: string) => new Response(`egress denied: ${host} is not in this capability's approved hosts`, { status: 403 });

/**
 * What a copy of someone's Hewn lets out (HEWN_NETWORK, for a smoke run or a restore drill): `off`, nothing; `get`,
 * only GET and HEAD to the approved hosts, so a call can read but never post anything. Unset: what the grant allows.
 * A tool's declared sideEffect is only its author's word, and its config (a webhook URL) can still point anywhere.
 */
export type NetworkMode = "off" | "get";

export const networkMode = (raw: string | undefined): NetworkMode | undefined => (raw === "off" || raw === "get" ? raw : undefined);

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 10;

/**
 * Fetch for a capability: every hop, redirects included, must be to an approved host (a followed
 * redirect would otherwise take it anywhere). Redirects are followed here, one checked hop at a
 * time, as fetch would: 303 (and 301/302 after a POST) turn into a GET without a body; credentials
 * aren't carried to another origin. A capability that asked for `redirect: "manual"` gets the
 * redirect itself. `refused` is told each host a fetch was refused, before the refusal is answered, and why: `host`,
 * not among the approved hosts; `redirect`, a redirect named it (the remote server picked it, not the capability's
 * code); `network`, this Hewn's network mode (HEWN_NETWORK) refused it, whatever the host.
 */
export type Refusal = "host" | "redirect" | "network";
export async function gatedFetch(request: Request, hosts: string[], fetchFn: (req: Request) => Promise<Response> = fetch, network?: NetworkMode, refused: (host: string, why: Refusal) => Promise<void> = async () => {}): Promise<Response> {
  const manual = request.redirect === "manual";
  let url = new URL(request.url);
  const refuse = async (host: string, res: Response, why: Refusal) => (await refused(host, why), res);
  // Before anything else: nothing is sent, the body isn't read.
  if (network === "off") return refuse(url.hostname, new Response(`egress denied: the network is off in this Hewn (HEWN_NETWORK=off), so ${url.hostname} wasn't reached`, { status: 403 }), "network");
  if (network === "get" && request.method !== "GET" && request.method !== "HEAD") {
    return refuse(url.hostname, new Response(`egress denied: only GET and HEAD go out from this Hewn (HEWN_NETWORK=get); a ${request.method} to ${url.hostname} wasn't sent`, { status: 403 }), "network");
  }
  // A GET that asks to become a WebSocket would be a channel both ways.
  if (network === "get" && request.headers.has("upgrade")) {
    return refuse(url.hostname, new Response(`egress denied: only GET and HEAD go out from this Hewn (HEWN_NETWORK=get); an upgrade to ${request.headers.get("upgrade")} at ${url.hostname} wasn't sent`, { status: 403 }), "network");
  }
  if (!hostAllowed(url.hostname, hosts)) return refuse(url.hostname, denied(url.hostname), "host");
  let method = request.method;
  const headers = new Headers(request.headers);
  // Buffered, so a 307/308 can send it again.
  let body: ArrayBuffer | undefined = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  for (let hop = 0; ; hop++) {
    const res = await fetchFn(new Request(url, { method, headers, body, redirect: "manual", signal: request.signal }));
    const location = res.headers.get("location");
    if (manual || !REDIRECTS.has(res.status) || !location) return res;
    if (hop >= MAX_HOPS) return new Response("egress: too many redirects", { status: 508 });
    const next = new URL(location, url);
    if (!hostAllowed(next.hostname, hosts)) return refuse(next.hostname, denied(next.hostname), "redirect");
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      if (method !== "HEAD") method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    if (next.origin !== url.origin) for (const h of ["authorization", "cookie", "proxy-authorization"]) headers.delete(h);
    url = next;
  }
}
