# Hewn in Docker

Hewn as a container, on a machine that stays on ([which box](which-box.md)): a Linux server, a NAS, a VM. The image, `ghcr.io/hewntools/hewn`, is built for amd64 and arm64 with each release. It carries Hewn, its sandbox and the browser for the [visual check](building-apps.md). Hewn runs as a normal user in the container (uid 10001), with no capabilities, and with its sandbox on. `hewn doctor` says so. Once it has started, nothing in the container runs as root.

**Its builder comes when you pick it.** The image carries none. When you pick one in the web client (Settings › AI › Builds apps), it's downloaded from its publisher (Claude Code, Codex or OpenCode, from npm) into the `builders` volume, and kept current. Then you sign it in once, from the terminal (below). Until then:
- **What works:** an agent you run elsewhere ([Claude Code, Codex, claude.ai and others](agents.md)) connects through your public URL's `/mcp`, [writes apps itself](building-apps.md#apps-an-agent-writes-itself), and uses them, once you approve them in the web client.
- **What doesn't:** asking Hewn's builder for an app or a change in the web client. An app an agent writes still goes live, and its card says its code wasn't read, as [when the reading fails](building-apps.md#what-the-code-does).

<a id="start-it"></a>

## Setup

It needs Docker with Compose v2 (`docker compose`). Debian 12's own `docker.io` package comes with Compose v1 only: install [Docker's packages](https://docs.docker.com/engine/install/debian/) there.

**In two commands.** The first makes a folder, `hewn`, with what the steps below put in it by hand: the compose file of the image's own release, the seccomp profile from the image and the secrets key. On Ubuntu or Debian it also loads Hewn's AppArmor profile, with sudo. The second starts Hewn:

```sh
curl -fsSL https://hewn.tools/docker.sh | sh
cd hewn && docker compose up -d
```

- To update, run the first again inside the folder, then `docker compose up -d`. It keeps the key, and keeps a compose file changed there, with the release's file beside it as `compose.yaml.new`.
- The Hewn folder and its files must be yours, and only you may write to them (`chmod go-w`).
- It reads the image that `compose.yaml` names, or `HEWN_IMAGE` when it is set. `HEWN_DOCKER_DIR` names another folder than `hewn`, and `HEWN_NO_SUDO=1` makes it print the AppArmor commands instead of running them.
- Its source is [`scripts/docker-install.sh`](https://github.com/hewntools/hewn/blob/main/scripts/docker-install.sh).
- Then give Hewn its public URL and sign in, with the two commands that come right after the secrets key below.

**By hand,** the same steps:

**On Ubuntu or Debian,** load Hewn's AppArmor profile on the machine first, once. Docker's own profile there stops Hewn's sandbox. Hewn's lets it run in this container only, and changes nothing else on the machine. It loads again at each boot:

```sh
docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null
sudo apparmor_parser -r -W /etc/apparmor.d/hewn
```

On a machine without AppArmor (Docker Desktop, OrbStack, Fedora), skip this.

In a folder of its own, put the compose file below in `compose.yaml`. Beside it, fetch Hewn's seccomp profile from the image and make the secrets key, then start Hewn:

```sh
docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json
(umask 077; head -c 32 /dev/urandom | base64 > hewn.key)
docker compose up -d
docker compose logs -f --no-log-prefix hewn
```

`hewn.key` is the [secrets key](data.md#the-secrets-key) for your stored secrets (a connection's secrets and sign-ins). Hewn reads it at each start and keeps no copy, and no volume holds it. Keep it safe, with a copy somewhere else (a password manager): without it, the secrets in your backups can't be read.

Then give Hewn its public URL and sign in, as in [Using Hewn from anywhere](remote-access.md). Your reverse proxy or tunnel on this machine forwards to `127.0.0.1:7718`, or the compose file's own [Cloudflare tunnel](#a-cloudflare-tunnel) carries it:

```sh
docker compose exec hewn hewn url https://hewn.example.com
docker compose exec hewn hewn open --print
```

The compose file:

```yaml
# SPDX-License-Identifier: AGPL-3.0-or-later
# Hewn in Docker (docs/docker.md). Beside this file, hewn.key: the secrets key, made once with
#   (umask 077; head -c 32 /dev/urandom | base64 > hewn.key)
# Keep it safe and keep a copy elsewhere: Hewn keeps none, and your backups' secrets need it. And seccomp.json, from
# the image you run (again after an update):
#   docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json
services:
  hewn:
    image: ghcr.io/hewntools/hewn:latest
    restart: unless-stopped
    # The sandbox Hewn runs tools and builders in needs these, for this container only (docs/docker.md). On a host
    # with AppArmor (Ubuntu, Debian), load Hewn's profile once first, as the docs say; where AppArmor is off, Docker
    # leaves the third one aside.
    security_opt:
      - seccomp=./seccomp.json
      - systempaths=unconfined
      - apparmor=hewn
    secrets:
      - hewn_key
    # The key and workerd's secret files, in memory only.
    tmpfs:
      - /run/hewn:mode=0700,uid=10001,gid=10001
    volumes:
      - home:/hewn/home
      - backups:/hewn/home-backups
      - builders:/hewn/builders
    # The public listener, for a reverse proxy or tunnel on this machine (docs/remote-access.md).
    ports:
      - "127.0.0.1:7718:7718"

  # Optional: a named Cloudflare tunnel to Hewn's public listener, for agents in the cloud (docs/docker.md). Off until
  # you turn it on: its token in tunnel.token beside this file, and COMPOSE_PROFILES=tunnel in .env beside it.
  tunnel:
    image: cloudflare/cloudflared:2026.12.2
    profiles:
      - tunnel
    restart: unless-stopped
    command: tunnel --no-autoupdate run --token-file /run/secrets/tunnel_token
    secrets:
      - tunnel_token
    depends_on:
      - hewn
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true

secrets:
  hewn_key:
    file: ./hewn.key
  tunnel_token:
    file: ./tunnel.token

volumes:
  home:
  backups:
  builders:
```

To upgrade, run `curl -fsSL https://hewn.tools/docker.sh | sh` inside the folder, then `docker compose up -d`. By hand: fetch `seccomp.json` again from the new image, between the pull and the start, and on Ubuntu or Debian the AppArmor profile too:

```sh
docker compose pull
docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/seccomp.json > seccomp.json.new && mv seccomp.json.new seccomp.json
# On Ubuntu or Debian:
docker run --rm --entrypoint cat ghcr.io/hewntools/hewn /usr/local/share/hewn/apparmor | sudo tee /etc/apparmor.d/hewn >/dev/null
sudo apparmor_parser -r -W /etc/apparmor.d/hewn
docker compose up -d
```

To stay on one version, name it in place of `latest` in the compose file, as in `ghcr.io/hewntools/hewn:0.5.0`, and in these commands too. An auto-updater (Watchtower) or a NAS's "pull and recreate" fetches the image, not `seccomp.json` or Hewn's AppArmor profile: after one, fetch `seccomp.json` and, on Ubuntu or Debian, load the profile again, as above. A `seccomp.json` older than the image can lack a call it makes. When that call is the sandbox's, Hewn's refusal at start names this command. Another "Operation not permitted" after an upgrade can mean the same: fetch `seccomp.json` again. Hewn's AppArmor profile, a file's permissions and the sandbox can also refuse with it: `docker compose logs --no-log-prefix hewn` shows which call was refused, and on Ubuntu or Debian, `sudo journalctl -k | grep DENIED` on the host shows whether AppArmor refused it (or `/var/log/audit/audit.log`, where auditd runs).

<a id="what-the-compose-file-sets"></a>

## Compose file

- **The three security options.** Hewn runs your apps and its builders in a sandbox (bubblewrap), which makes namespaces and mounts `/proc` inside the container. Docker's defaults stop both, so the compose file changes them for this one container:
  - `seccomp=./seccomp.json`, Hewn's filter of system calls: Docker's own default, with the calls the sandbox makes its namespaces and mounts with allowed (Docker allows them only with a capability Hewn doesn't have). Nothing else differs, and the file's `comment` says so. It's refreshed from Docker's newest default at each release.
  - `systempaths=unconfined` stops Docker hiding parts of `/proc` and `/sys`, and making `/proc/sys` read-only. Their own permissions still apply: a normal user can't change them, but root in the container could change some of the kernel's settings (`/proc/sys`). So nothing in the container runs as root once Hewn has started, its health check included.
  - `apparmor=hewn`, on a machine with AppArmor: Docker's own profile, with what the sandbox needs, and with all of `/proc/sys` out of reach, for root in the container too. Where AppArmor is off, Docker leaves it aside.

  Hewn's sandbox then puts its own, narrower limits on what runs in it. On Docker Desktop and OrbStack, the kernel's settings are those of the Linux VM they run, not the Mac's or Windows's.
- **The key,** as a Docker secret: the file is never copied into a volume. At start the image hands it to Hewn in `/run/hewn`, which is in memory.
- **Three volumes:**
  - `home`: Hewn's data
  - `backups`: its backups, [made each day](data.md)
  - `builders`: the downloaded builder, and its sign-ins ([Builder](#builder))
- **The port:** the public listener, on this machine only. Hewn's local port and admin stay inside the container.
- **A tunnel, off until you turn it on** with `COMPOSE_PROFILES=tunnel` in `.env`, its token in `tunnel.token` ([A Cloudflare tunnel](#a-cloudflare-tunnel)). Turned on without the token, `docker compose up` reports the missing `tunnel.token`, and Hewn runs on.

## A Cloudflare tunnel

Agents in the cloud (claude.ai, ChatGPT) reach Hewn only at a public address. With no reverse proxy on this machine, or no port you can open, the compose file's `tunnel` service can carry it: a named Cloudflare tunnel from this container to your hostname. Nothing listens on the machine for it, and it starts only once you turn it on. You need a Cloudflare account, with your domain on it.

1. In Cloudflare's dashboard, create a tunnel (of type Cloudflared) and copy its token: the long string after `--token` in the command it shows. You don't run that command.
2. Give the tunnel a public hostname, `hewn.example.com`, with the service `http://hewn:7718`. Its DNS record is made with it.
3. Beside the compose file, put the token in `tunnel.token` (paste it, then press Ctrl-D), turn the tunnel on in `.env`, and start it:
   ```sh
   (umask 077; cat > tunnel.token)
   echo COMPOSE_PROFILES=tunnel >> .env
   docker compose up -d
   ```
   On Linux, the tunnel runs as its image's own user (uid 65532), which has to read the token: `sudo chown 65532 tunnel.token`. Docker Desktop and OrbStack don't need this.
4. Give Hewn the address, then sign in:
   ```sh
   docker compose exec hewn hewn url https://hewn.example.com
   docker compose exec hewn hewn open --print
   ```

`docker compose logs tunnel` shows whether it's connected. With the tunnel, don't set [`HEWN_PROXY_SECRET`](remote-access.md#only-through-your-proxy-hewn_proxy_secret): a tunnel doesn't send it. To turn the tunnel off, remove the `COMPOSE_PROFILES` line from `.env`, then run `docker compose rm -sf tunnel`.

## Commands

While Hewn runs, run a command in its container:

```sh
docker compose exec hewn hewn doctor
docker compose exec hewn hewn backup now
```

While it's stopped, run one in a container of its own: `docker compose run --rm hewn <command>`. While Hewn runs, a command from another container (or a second Hewn) is refused, so two never share a home.

A command run this way starts as root and runs as the hewn user. `docker compose exec hewn sh` gives a root shell in the container, as with any image: whoever can run Docker commands on this machine has its root anyway.

<a id="its-builder"></a>

## Builder

Pick the one that builds your apps in Settings › AI › Builds apps. It's downloaded into the `builders` volume: the row says "Claude Code in Docker is downloading…", then "Claude Code in Docker is not signed in." with the command to sign it in under it. When a download fails, the row says "Claude Code in Docker didn't download." (most often, the container can't reach the npm registry), with **Try again**. From the terminal, `docker compose exec hewn hewn builder fetch codex` (or `claude`, `opencode`) does the same.

Sign it in once, on the machine that runs Docker. The command for the one you picked is in Settings, and the row names the model once it is:
- **Claude Code:** `docker compose exec hewn hewn builder sign-in claude`
- **Codex:** `docker compose exec -u hewn hewn /hewn/builders/cli/bin/codex login --device-auth` (it shows a code to enter in any browser)
- **OpenCode:** `docker compose exec -u hewn hewn /hewn/builders/cli/bin/opencode auth login`. Without a sign-in, OpenCode runs on its free models, or with a provider's API key set in the container's environment.

The builder and its sign-in are in the `builders` volume, so a new image or a container made again keeps both. The builder is updated 2 minutes after Hewn starts, then once a day. An update never runs while a build, or a request for an app, is running: it's tried again 10 minutes later. `docker compose logs hewn` says which version each download or update installed. A download or an update is made beside the builder first, and takes its place only once it worked: one that fails leaves the builder as it was. A build or a request for an app waits only for its own builder's download or update, and says which builder it waits for. Another builder's download or update doesn't hold it up. Downloads use the npm registry and proxy set for the container (`npm_config_registry`, `HTTPS_PROXY`), if any.

Claude Code and OpenCode run an install script of their publisher's, which fetches the program for this machine. It runs in a sandbox of its own, with the network: it can write only its own package's folder, and can't see the secrets key, your Hewn's data or the builders' sign-ins. Builds run the builder in Hewn's sandbox. To ask whether it's signed in and which models it has, it runs as Hewn's user, outside a sandbox: picking a builder trusts its publisher, as installing it on your own machine does. Codex has no install script. The builders' folder is on PATH for Hewn's user only, never for root, which is why the sign-in commands above name it in full. It holds the three builders' commands and nothing else.

## The key

Hewn checks the key it's handed: one that isn't the home's (it opens none of the home's stored secrets, or the home started with another) doesn't start.

- **You changed `hewn.key`:** Compose doesn't notice by itself. Start again with `docker compose up -d --force-recreate`.
- **The key is lost, or a new one is to be the home's:** stop Hewn (`docker compose stop`: a refused start keeps trying again), put the new key in `hewn.key`, then `docker compose run --rm hewn secrets-key new --yes` and `docker compose up -d --force-recreate`. The secrets the new key can't open count as not set, and their apps ask for them again.

<a id="moving-your-hewn-here"></a>

## Moving here

To bring a Hewn you already run (on a Mac, or a server without Docker), with its stored secrets:

1. **Before the first start,** put that Hewn's secrets key in `hewn.key` (mode 600). How to get it out of the Keychain, a keyring or `master.key` is in [Moving to a new machine](data.md#moving-to-a-new-machine).
2. Make a backup there (`hewn backup now`), and copy it beside the compose file.
3. Restore it, then start:

   ```sh
   docker compose run --rm -v "$PWD/hewn-backup-2026-12-22.zip:/in/backup.zip:ro" hewn backup restore /in/backup.zip
   docker compose up -d
   ```

Started first with a new key, the home takes that one as its own, and a restore with the old key is then refused as another key. Then:

1. `docker compose stop`, and put the old key in `hewn.key`.
2. Make it the home's: `docker compose run --rm hewn secrets-key new --yes`.
3. Restore, then start, as in 3 above.

## Backups

They go to the `backups` volume. To copy one out:

```sh
docker compose cp hewn:/hewn/home-backups/hewn-backup-2026-12-22.zip .
```

**To try one in a new container**, make a folder with the compose file and a key, then restore before the first start:

```sh
docker compose run --rm -v "$PWD/hewn-backup-2026-12-22.zip:/in/backup.zip:ro" hewn backup restore /in/backup.zip
docker compose up -d
```

The backup file may stay yours alone (mode 600): a file handed in like this, on its own, is read for Hewn as it starts. A path inside a volume is read only as Hewn's user.

With the key of the Hewn that made the backup, its secrets work. With a new key, Hewn doesn't start until you say the new key is this home's, with `docker compose run --rm hewn secrets-key new --yes`. The backup's secrets then count as not set.

<a id="when-it-doesnt-start"></a>

## Startup errors

`docker compose logs --no-log-prefix hewn` says why, each command it gives on a line of its own, to copy:

- **Docker says "opening seccomp profile (./seccomp.json) failed"** before Hewn starts: `seccomp.json` isn't beside the compose file. Fetch it as in [Setup](#setup). A stack manager (Portainer, a NAS's container app) keeps its own copy of the compose file elsewhere: there, name the file by its full path, as in `seccomp=/volume1/docker/hewn/seccomp.json`.
- **Docker says "unable to apply apparmor profile"** before Hewn starts: Hewn's AppArmor profile isn't loaded on this machine. Load it as in [Setup](#setup).
- **"Hewn's sandbox can't run in this container":** the security options are missing, and it names which. Without Hewn's seccomp profile, it names the command that fetches it, and on Ubuntu or Debian, the step that loads Hewn's AppArmor profile, too (above). The message also says when this machine's kernel allows no user namespaces, or keeps them to root, and gives the commands that allow them, now and after each restart. The sandbox needs them, and only the host can change the setting.
  - The setting is the whole machine's: every program on it can then make user namespaces, not just Hewn's container. Where they were turned off on purpose (a hardening guide, a security policy), the choice is between that and Hewn's sandbox.
  - If the message comes back after the machine restarts, a file read later sets 0 again: `grep -rsE 'user_namespaces|userns_clone' /etc/sysctl.conf /etc/sysctl.d /run/sysctl.d /usr/local/lib/sysctl.d /usr/lib/sysctl.d /lib/sysctl.d` shows which. Remove that line, or set it to the value the message gives, then run `sudo sysctl --system`.
- **"no secrets key is handed in":** make `hewn.key` beside the compose file (above).
- **"others can read the secrets key's file on the host":** `chmod 600 hewn.key`. On Windows, keep the compose folder on WSL's own disk, where that works.
- **"the secrets key handed in isn't this home's":** see [The key](#the-key).
- **"another Hewn runs on this home":** stop it first (`docker compose stop`), or run your command in it with `docker compose exec`.
- **"/hewn/… isn't the hewn user's (uid 10001)":** a folder of the host in place of a volume. Give it to that user: `sudo chown -R 10001:10001 <folder>`.
