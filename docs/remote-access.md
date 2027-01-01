# Using Hewn from anywhere

This guide is for a Hewn on a machine that stays on ([which box](which-box.md): a Mac mini, a Pi, a NAS, a VM), for agents in the cloud and for you on your phone and other computers. You give Hewn an address you own (the **public URL**), carry it there with a named tunnel or your own reverse proxy, sign each device in once with a link from the server, and from then on with a **passkey**. Hewn in Docker does the same: see [Hewn in Docker](docker.md).

It's a self-hosting setup, on a domain of yours. **The self-hosted way is a named Cloudflare tunnel:** no port to open and no certificate to keep, and it works behind a home router. A reverse proxy is the other way, for a machine with its own public address or a proxy you already run. For access from anywhere without running a server, [Hewn Cloud](https://hewn.tools/?source=docs-remote-access#cloud), the hosted version, is the easy path. It's an invite-only alpha: invites go out in small waves, to people on the waitlist, and the price isn't set yet.

Without a public URL, the web client is only on the machine Hewn runs on (`hewn open`).

![How the pieces connect: your phone and laptop, in a browser with a passkey, and cloud agents (claude.ai, Claude Desktop, ChatGPT) over MCP with OAuth reach https://hewn.example.com. Your reverse proxy (Caddy, nginx) serves HTTPS for your domain and forwards to Hewn's public listener, 127.0.0.1:7718, with the Host header; or a tunnel: a quick tunnel or Tailscale Funnel, for agents only; a named cloudflared tunnel can carry the public URL. On your always-on machine, the public listener serves the web client, apps, MCP and sign-in on your public URL, rate limited and logged, and admin never answers there. The local port, 7717, is for this machine only: the web client at hewn.localhost and agents running there. A new device signs in once with a link from hewn open --print on the server, then with a passkey.](images/diagrams/remote.png)

Ways to reach Hewn from elsewhere:

| | Stable address | What answers | Needs |
| --- | --- | --- | --- |
| **Public URL** on a [named cloudflared tunnel](#2-a-named-cloudflared-tunnel) | yes | the web client, app UIs, MCP | a Cloudflare account and a domain |
| **Public URL** behind a [reverse proxy](#3-or-a-reverse-proxy) | yes | the web client, app UIs, MCP | a domain, DNS and HTTPS |
| [Named cloudflared tunnel](agents.md#without-a-public-url-a-tunnel), no public URL | yes | MCP only | a Cloudflare account and a domain |
| [Tailscale Funnel](agents.md#without-a-public-url-a-tunnel) | yes | MCP only | Funnel enabled for your tailnet (not yet tested) |
| [Quick tunnel](agents.md#without-a-public-url-a-tunnel) (`--quick`) | no: a new one on every start | MCP only | `cloudflared` |

Admin never answers on any of them. "MCP only" also means the agents' sign-in pages, share links and a pack's download link ([what the public address exposes](#what-the-public-address-exposes)).

## 0. Hewn and a builder on the server

What the server needs:

- **Linux:** Ubuntu 22.04 or newer (24.04 is what Hewn is tested on), or another distribution with glibc 2.28 or newer. Older ones can't run Node 24 or Claude Code (`GLIBC_2.28' not found`).
- **2 GB of memory or more**, 20 GB of disk. Hewn takes a few hundred MB while busy and gives most of it back when idle. Each app holds memory for its current version only: a changed one lets go of the old version's a few seconds later.
- **A VM on Proxmox (or another hypervisor):** set the CPU type to `host` (or `x86-64-v3`), then stop and start the VM. The default type (`kvm64`, `x86-64-v2-AES`) hides CPU features such as AVX2 that some apps' binaries need.

Install Hewn on the server with the [quickstart](quickstart.md) (`hewn service install` keeps it running after you log out and across reboots).

The agent that [builds your apps](concepts.md#hewns-two-jobs) runs **on the machine Hewn runs on**, so the server needs Claude Code, Codex or OpenCode installed and signed in, as the user that runs Hewn. Over SSH:

```sh
npm install -g @anthropic-ai/claude-code && claude   # follow the sign-in link on any device
# or
npm install -g @openai/codex && codex login --device-auth
```

`hewn doctor` checks it.

Each time workerd starts, it reads the secrets key and its tokens from short-lived files, removed once it answers. Where they're written:

- **On Linux:** your runtime folder (`$XDG_RUNTIME_DIR`, usually `/run/user/<uid>`, kept in memory), when it's there and only you can open it.
- **Otherwise, and on macOS:** Hewn's data folder, unless the secrets key is [handed in at start](data.md#the-secrets-key). Then they never go there, and Hewn doesn't start until `HEWN_SECRETS_DIR` names a folder for them.
- **A runtime folder that's gone by a later start** (Linux removes it when you log out, unless lingering is on: `sudo loginctl enable-linger $USER`), or one that doesn't pass the checks below: that start uses the data folder, and `hewn.log` says so.

`hewn doctor` shows where they go, and why a start failed if one did.

To choose where (on macOS too), set `HEWN_SECRETS_DIR` in `hewn serve`'s environment to an absolute path. On Linux, a folder of yours in memory (tmpfs) is a good choice. (macOS has no tmpfs, and a RAM disk there usually ignores ownership, so Hewn won't use one.) Hewn writes into a folder of its own inside it, which only you can open, and the builders can't read it. It won't start if others can open that folder, or change one above it (a folder others can write in needs the sticky bit, as `/tmp` has).

## 1. Set the public URL

On the server:

```sh
hewn url https://hewn.example.com
```

It must be `https://` and a domain name (passkeys can't be made for an IP address). Everything is on that one name: the web client, sign-in, MCP, and apps' pages under `https://hewn.example.com/apps/<id>/`.

`hewn url` prints the DNS record, the reverse proxy's block and the sign-in command for your address. Run it again at any time to see them. With a tunnel (below), skip its DNS and reverse proxy lines: the tunnel makes its own DNS record, and `cloudflared tunnel route dns` fails if the name already has one.

## 2. A named cloudflared tunnel

For a server behind a home router, or any you can't open ports on, with no reverse proxy. You need a Cloudflare account with your domain on it, and `cloudflared` on the server. Once:

```sh
cloudflared tunnel login
cloudflared tunnel create hewn
cloudflared tunnel route dns hewn hewn.example.com
hewn tunnel start --cloudflared hewn --hostname hewn.example.com
```

The tunnel's DNS record is the only one you need. The tunnel runs with Hewn and comes back when Hewn restarts, and `hewn tunnel status` shows it. Then go on with [step 4](#4-sign-in-then-add-a-passkey).

In Docker, the compose file has a tunnel of its own, turned on with `COMPOSE_PROFILES=tunnel` in `.env` and its token in `tunnel.token`: see [A Cloudflare tunnel](docker.md#a-cloudflare-tunnel).

Quick tunnels (`--quick`) and Tailscale Funnel stay MCP-only: a quick tunnel changes address on every start ([Connecting agents](agents.md#without-a-public-url-a-tunnel)).

## 3. Or a reverse proxy

For a machine with its own public address, or a proxy you already run.

### DNS

One record at your DNS provider, pointing at the address the internet reaches your reverse proxy on:

```
hewn.example.com    A    <your public IP>
```

### HTTPS in front of Hewn

Your reverse proxy serves `hewn.example.com` over HTTPS and forwards to Hewn's **public listener**, `127.0.0.1:7718` (the local port + 1, or `HEWN_PUBLIC_PORT`), keeping the `Host` header. On the public URL it serves the web client, apps' pages, passkey sign-in, MCP and OAuth. Admin never answers there, and requests are rate limited per address.

### Caddy

```
hewn.example.com {
	reverse_proxy 127.0.0.1:7718
}
```

Caddy gets the certificate itself. If it already serves other sites, add this block next to theirs and run `caddy reload`.

### Caddy (or any proxy) on another machine

Let the public listener answer on the network too:

```sh
hewn url --listen 192.168.1.50     # this machine's LAN address
hewn service restart
```

In a container, or to answer on every interface, use `hewn url --listen 0.0.0.0`.

Then point the proxy at `192.168.1.50:7718`. Only the public listener goes on the network. The web client's local port and admin stay on `127.0.0.1`. To allow only the proxy: `sudo ufw allow from <proxy's address> to any port 7718 proto tcp` (with the firewall on). `hewn url --listen off` goes back to this machine only.

<a id="only-through-your-proxy-hewn_proxy_secret"></a>

### Proxy secret (`HEWN_PROXY_SECRET`)

If the public listener can be reached without your proxy (a host with its own public address), put a secret in a file only you can read and name it in `HEWN_PROXY_SECRET_FILE` in `hewn serve`'s environment (or set `HEWN_PROXY_SECRET` itself, which any program running as you can read from `hewn serve`'s environment), and have the proxy send it as the `x-hewn-proxy-secret` header. Requests without it get 403, and `X-Forwarded-*` headers count only on requests that had it. A tunnel doesn't send the header, so don't combine the two. The local port isn't affected.

To rate limit per visitor rather than per proxy:

1. Have the proxy set the visitor's address as `x-hewn-proxy-client-ip`, overwriting any a client sent.
   - Caddy: `header_up x-hewn-proxy-client-ip {remote_host}`
   - nginx: `proxy_set_header x-hewn-proxy-client-ip $remote_addr;`
2. Set `HEWN_PROXY_CLIENT_IP=1`.

Only with a proxy that overwrites it: otherwise a visitor could choose their own address. Hewn reads it only on requests with the right secret. Without it, it uses the last `X-Forwarded-For` hop. IPv6 visitors count by /64.

### Other reverse proxies

Anything that serves `hewn.example.com` over HTTPS and forwards to the public listener with the original `Host` works (nginx: `proxy_set_header Host $host;`, and turn off buffering for `text/event-stream`).

## 4. Sign in, then add a passkey

On the server, over SSH:

```sh
hewn open --print
```

It prints a one-time link on the public URL and a QR code. Scan it with your phone (or open the link on your laptop). The link works once, for two minutes.

You're signed in, and you can **add a passkey** on the device right then: Face ID, a fingerprint or the screen lock. From then on, open `https://hewn.example.com` and tap **Sign in with a passkey**.

A link to one of Hewn's pages (a bookmark, an app's Info) asks for it too when the browser isn't signed in, and then opens that page. A link on another website (a webmail too, or a site under the same domain as Hewn) opens Hewn at Home when this browser is already signed in, whichever page it points to. An agent's link to approve it opens Agents, and its request waits in your Inbox. A link in an app (a mail or chat app on your computer or phone) opens in the browser like an address you typed, so it opens the page it points to, even when it goes through a redirect first.

![The sign-in page on the public URL, on a phone: Sign in with a passkey, and for a new device, hewn open --print on the server](images/passkey-sign-in.png)

Passkeys sync through iCloud Keychain or Google Password Manager, so a passkey added on your phone often works on your other devices too. Your passkeys (remove one there) and the browsers that are signed in are in Settings › **Remote access**.

New device, or lost the passkey? `hewn open --print` again.

## Settings on the server

For a Hewn reached through a tunnel or a proxy alike.

### Settings for `hewn serve`

For a public listener that others can reach, or a Hewn you run for someone else. Set these in `hewn serve`'s environment:

| Variable | What it does |
| --- | --- |
| `HEWN_PUBLIC_PORT` | the public listener's port (default: the local port + 1) |
| `HEWN_PUBLIC_LISTEN` | where the public listener answers too, in place of `hewn url --listen` while set ([Hewn in Docker](docker.md) sets `0.0.0.0`) |
| [`HEWN_SECRETS_KEY_FILE`](data.md#the-secrets-key) | the file the secrets key is handed in by, at each start |
| [`HEWN_SECRETS_DIR`](#0-hewn-and-a-builder-on-the-server) | where workerd's short-lived secret files go |
| [`HEWN_PROXY_SECRET_FILE`](#only-through-your-proxy-hewn_proxy_secret) (or `HEWN_PROXY_SECRET`) | refuses requests that didn't come through your proxy |
| [`HEWN_PROXY_CLIENT_IP=1`](#only-through-your-proxy-hewn_proxy_secret) | rate limits per visitor, from the address your proxy sends |
| [`HEWN_HOSTED=1`](#running-hewn-for-someone-else-hewn_hosted) | runs Hewn for an owner with no terminal on the machine |
| [`HEWN_BUILD_URL`](#running-hewn-for-someone-else-hewn_hosted) | your builder's service, for a hosted Hewn |
| [`HEWN_HOST_SIGNIN_URL`](#running-hewn-for-someone-else-hewn_hosted) | where you sign the owner in, for a hosted Hewn (optional) |
| [`HEWN_METRICS_PORT`](#metrics-hewn_metrics_port) | serves Prometheus metrics and the idle report on that port |

<a id="running-hewn-for-someone-else-hewn_hosted"></a>

### Hosting (`HEWN_HOSTED`)

If you run Hewn for its owner and they have no terminal on the machine (a hosting service), set these in `hewn serve`'s environment:

- `HEWN_HOSTED=1`
- `HEWN_BUILD_URL`: your builder. There are no agents on the machine to build with.
- `HEWN_HOST_SIGNIN_URL` (optional): an https link where you sign the owner in and send them back with a sign-in link.

Each build goes to your builder's service as `POST /v1/builds` ([the request](internal/remote-builder.md)). A retry says which build it retries (`retryOf`, the first of the chain), so you can count the chain as one build.

Then the owner is never sent to a command:

- Signed out, they get **Sign in** (to `HEWN_HOST_SIGNIN_URL`) or a passkey.
- Get started shows only what applies: its agents are the ones in the cloud, and **In Settings** lists no builder, public address, backups or usage counts. The usage counts' question isn't asked, and none are sent.
- What you manage (address, sandbox, backup folder, upgrades, builder) isn't in Settings, nor is how long an untouched Home keeps updating: on a hosted Hewn it's always 10 minutes, and a change to it is refused.
- Agents connect through the public address only.
- Agents get no standing stream (MCP's GET on a session is answered with 405), since Hewn may be suspended when idle and an agent asking for its stream again would wake it. An agent hears of a changed tool list the next time it lists the tools or connects, not by a push.

Apps that think run on your models through your builder's service (`/v1/generate`), so the owner needs no secret of their own. If the service answers `GET /v1/allowance`, the owner's allowance is in Settings › AI › Models, with Inbox notices at 80% and when it's used up.

#### Suspending Hewn when idle

If you run Hewn on a machine you can suspend and wake (a VM that sleeps when unused), Hewn tells you when it's safe to: `GET /status` on the [metrics port](#metrics-hewn_metrics_port) answers with JSON, and `hewn status --json` gives the same under `idle`. Hewn never suspends itself.

```json
{ "idle": false, "since": null, "busy": ["build"], "nextAlarmAt": "2026-11-10T05:00:00.000Z",
  "backup": { "lastAt": "2026-11-09T03:12:44.000Z", "changedSince": true },
  "lastRequestAt": "2026-11-09T14:02:10.000Z", "lastCallAt": "2026-11-09T14:02:11.000Z" }
```

- **`idle`** is true when every reason is clear. **`busy`** names each one that isn't (table below).
- **`since`** is when the last activity ended (a request, a call, a stream's last write, a build or reply finishing, the start or a wake), so you can apply your own idle time, or ask with `?after=<seconds>` instead of the 10 minutes. It's null while a reason that isn't a clock holds (`build`, `intake`, `backup`, `alarm-soon`).
- **`nextAlarmAt`** is when the next schedule runs, or null: wake Hewn before it. The daily backup isn't an alarm: **`backup`** says when the newest [backup](data.md#backups) was made (any backup: the nightly one or `hewn backup now`) and whether anything changed since, and you choose whether to wake Hewn for one.
- What counts as activity: a request from you or an agent, a tool call, a build, a reply on its way, and an open stream writing something (a reply, a build's progress, a changed tool list sent to an agent). An agent that stays connected and asks nothing doesn't count: the keep-alive its connection gets every 15 seconds is Hewn's own. When it reconnects (after a wake, say), that request counts once, and its new connection replaces the old one (one Hewn turns away leaves the old one as it was). With [`HEWN_HOSTED=1`](#running-hewn-for-someone-else-hewn_hosted) agents keep no connection open at all, so there's nothing to reconnect.
- What doesn't count as activity: `/status`, `/metrics`, the `hewn` commands, health checks, an open page's own refreshes (Home redrawing itself after a change included), refused requests, and what anyone may fetch (the sign-in page's files, the [Agent Skill](building-apps.md#the-skill), OAuth endpoints, `robots.txt`), so a scanner doesn't keep Hewn awake. A [share link](sharing.md#links)'s download does count.
- An open Home asks Hewn every few seconds whether an app's data changed, while its tab is visible. That doesn't count as activity, so Hewn still says it's idle, but on a machine that wakes Hewn on any request, a visible Home wakes it within seconds. Set **Home keeps updating** (Settings › General) to a time, and a Home nobody touches stops asking after it. Or close or hide the tab.
- After a wake (more than 30 seconds between two of Hewn's looks at the clock, every 5 seconds), Hewn catches up: every schedule that came due runs once, and the day's backup if due. Later schedules run on time. `hewn.log` says what it caught up on.
- `hewn status` shows the same in a line: `Idle since 14:02 · next alarm 06:00`.

| `busy` reason | Holds while |
| --- | --- |
| `starting` | Hewn started or woke less than 10 minutes ago, whatever quiet time you ask for, so a Hewn you just woke isn't put back to sleep at once |
| `request` | you or an agent used Hewn in the last 10 minutes |
| `call` | a tool call runs, a schedule's run too |
| `build` | one is queued or running (one paused for the owner isn't) |
| `intake` | a reply is on its way |
| `stream` | an open stream wrote in the last 10 minutes (not a keep-alive) |
| `backup` | something changed since the newest backup, and none was made today |
| `alarm-soon` | a schedule is due within 2 minutes |

### Metrics (`HEWN_METRICS_PORT`)

Set `HEWN_METRICS_PORT` in `hewn serve`'s environment to serve Prometheus text at `GET /metrics` on that port, for whoever runs Hewn to scrape. It listens on all interfaces, so let only your scraper reach it. Off unless set, and pulled only: Hewn sends it nowhere. On a machine without IPv6 it listens on IPv4 alone, and `hewn.log` says so. If the port can't be opened (another program has it, say), `hewn.log` says the metrics port is off and why, and Hewn keeps running without it: set a free port and restart.

It has counts and sums, never what's in your apps, and its labels are fixed categories: no app, widget or agent is ever named. What it has:

- `hewn_info` (the version), `hewn_apps` by state, `hewn_builds` by status, `hewn_builds_caught` (builds stopped by their checks on a copy for the app's data), and the time of builds promoted in the last 7 days.
- `hewn_calls`: app calls in the last 24 hours and 7 days, by the kind of caller that called them directly (`caller`): `user` (you), `agent` (any connected agent), `ui` (an app's own page), `widget`, `schedule`, or `capability` (another app), and how they went (`outcome`: `ok` or `error`).
- `hewn_apps_used`: how many different apps were called in the last 24 hours, by the same kinds of caller. An app called many times counts once.
- Model spend, tokens and calls this month, connected agents (and those active in the last 7 days), and schedules by status, with those failing.
- The idle report ([below](#suspending-hewn-when-idle)): `hewn_idle` (1 when idle), `hewn_busy` (1 for each reason it isn't, by `reason`), `hewn_next_alarm_seconds` (when the next schedule runs, in epoch seconds, 0 if none) and `hewn_backup_changed_since` (1 when something changed since the newest backup).

Until 0.6.0, `hewn_apps` and `hewn_apps_used` are also sent under their old names, `hewn_tools` and `hewn_tools_used`, with the same values.

`/status` on the same port is the one place with times rather than counts: when Hewn was last used (`lastRequestAt`, `lastCallAt`) and when its next schedule runs. Keep the port private.

Calls come from the call logs, so they reach back only as far as those are kept ([Call logs](data.md#call-logs)). An unknown build or schedule status shows as `other`. For calls per app or per agent, look in [Activity](using-hewn.md#activity), which filters by both.

## What the public address exposes

On the public URL itself: the web client, apps' pages, passkey sign-in, MCP and the OAuth sign-in agents use. On any other name that reaches the public listener (a tunnel's, say), only MCP, OAuth, the [Agent Skill](building-apps.md#apps-an-agent-writes-itself), a pack's download link, share links and `robots.txt`. Admin never answers there. Everything is rate limited per address, and logged.

Behind two proxies (Cloudflare in front of a Caddy of your own, say), every visitor comes from the outer proxy's address, so all of them share one limit. To count each visitor, set up the [proxy secret](#proxy-secret-hewn_proxy_secret) with `HEWN_PROXY_CLIENT_IP=1`, and have the proxy in front of Hewn send the address the outer proxy saw. The inner proxy takes that address only from requests that come from the outer proxy's address ranges (Cloudflare lists its own at [cloudflare.com/ips](https://www.cloudflare.com/ips/)), and reads the address the outer proxy added, never one a visitor wrote:

- Caddy 2.8 or later: in the `servers` global option, list the ranges with `trusted_proxies static <ranges>` and add `trusted_proxies_strict`, so the address is read from the right of `X-Forwarded-For`. Then send `{client_ip}` in place of `{remote_host}`.
- nginx: list the ranges with `set_real_ip_from`, and add `real_ip_header X-Forwarded-For;` without `real_ip_recursive`, so nginx takes the last address. `$remote_addr` is then the visitor's.

`hewn doctor` asks your public address (your URL, or the tunnel's when it's up) for MCP's sign-in metadata, the first thing an agent asks for there, to say whether agents in the cloud can reach this Hewn, and when it checked. It asks from the server itself, so it sees what this machine sees: a name that resolves only on your network, or a router that doesn't loop back to itself, can make its answer differ from what an agent in the cloud gets. With no public address set, it says this Hewn is reachable from this machine only.

Two things there serve something of yours without a sign-in:

- **A pack's download link** (`/_platform/pack/~<code>`), made for an agent inside its signed-in call to [write an app itself](building-apps.md#apps-an-agent-writes-itself). It works once, for 10 minutes.
- **Share links** (`/share/<code>`, [Sharing apps](sharing.md#links)): one version of one app, to whoever has the link, until it expires or you revoke it. The code is 192 random bits, never written to the log. A dead code gets the same 404 as one that never existed. Links are rate limited per address and per link, and `X-Robots-Tag` and `robots.txt` keep search engines out.

## How it's protected

- **Only a shell on the server can let a device in without a passkey.** The sign-in page offers passkeys and nothing else: no passwords, no "email me a link". A passkey is added only from a signed-in session.
- **Passkeys are bound to the address.** A passkey made for `hewn.example.com` can't be used anywhere else, which makes phishing pages useless. It also means that changing the public URL means adding passkeys again (`hewn url` tells you how many no longer work).
- **Apps' pages are sandboxed.** Each app page gets an origin of its own from the browser (an opaque one): it can't read the web client, your session, its cookies or storage, or another app. It reaches only its own app's operations, with a token of its own.
- **Cookies** on the public URL are `__Host-`, `Secure`, `HttpOnly`, `SameSite=Strict`, and the web client refuses requests from any other origin, apps' pages included. A page another website opens arrives without the cookie, and Hewn answers one from a site under the same domain as signed out too (if the browser says where a page load came from: Safari before 16.4 doesn't, nor does a proxy that drops the `Sec-Fetch-` headers, and there a site under the same domain can still open Hewn signed in at a page it chose), so another site can't open Hewn, signed in, at a page of its choosing: the sign-in page asks Hewn with a request of its own whether this browser is signed in (Hewn answers only its own pages), and if it is, opens Home. The other site can't move Hewn's window afterwards either: Hewn's pages keep no link back to the page that opened them (`Cross-Origin-Opener-Policy`).
- **App names stay private.** The certificate (and the public Certificate Transparency logs) name only `hewn.example.com`, and app paths aren't in DNS or certificates.
- Hewn requires user verification for every passkey (the device checks it's you) and refuses an authenticator whose signature counter goes backwards.

See also [the threat model](threat-model.md).
