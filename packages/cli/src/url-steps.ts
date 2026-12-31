// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * `hewn url`'s steps 2 and 3 for a public URL: the reverse proxy (its Caddy block, to copy as it is) and signing in.
 * In Hewn's Docker image (`docker`) the proxy reaches the port the compose file publishes on the machine Docker runs on,
 * and commands run through `docker compose exec`.
 */
export function proxySteps(url: string, port: number, o: { docker: boolean; network?: string }): string {
  const network = o.docker ? undefined : o.network;
  const listener = network ? `${network}:${port + 1}` : `127.0.0.1:${port + 1}`;
  const host = new URL(url).host;
  const hewn = o.docker ? "docker compose exec hewn hewn" : "hewn";
  return [
    `2. HTTPS: a reverse proxy for ${host}, forwarding to ${listener}${o.docker ? " (the port the compose file publishes on this machine)" : ""} (keep the Host header). Caddy:\n`,
    `     ${host} {\n       reverse_proxy ${listener}\n     }\n`,
    ...(!network && !o.docker ? ["   Caddy on another machine? hewn url --listen <this machine's LAN address>, then restart Hewn.\n"] : []),
    "   (Or a named cloudflared tunnel for this name. See docs/remote-access.md.)\n",
    `3. Sign in from your phone or laptop: ${hewn} open --print (${o.docker ? "on this machine" : "here, over SSH"}), then add a passkey there.`,
  ].join("\n");
}
