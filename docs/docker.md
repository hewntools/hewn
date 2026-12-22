# Hewn in Docker

Hewn as a container, on a machine that stays on: a Linux server, a NAS, a VM. The image, `ghcr.io/hewntools/hewn`, is built for amd64 and arm64 with each release. It carries Hewn, its sandbox and the browser for the [visual check](building-tools.md). Hewn runs as a normal user in the container (uid 10001), with no capabilities, and with its sandbox on. `hewn doctor` says so.

**It has no builder yet.** So, in a container:
- **What works:** an agent you run elsewhere ([Claude Code, Codex, claude.ai and others](agents.md)) connects through your public URL's `/mcp`, [writes tools itself](building-tools.md#tools-an-agent-writes-itself), and uses them; you approve them in the web client.
- **What doesn't:** asking Hewn's own builder for a tool or a change in the web client: `hewn doctor` says Claude Code isn't on PATH. A tool an agent writes still goes live, and its card says its code wasn't read, as [when the reading fails](building-tools.md#what-the-code-does).
- **The `builders` volume** is where a builder's sign-ins will be kept, so they live through upgrades.

## Start it

In a folder of its own, put the compose file below in `compose.yaml`, then make the secrets key and start Hewn:

```sh
(umask 077; head -c 32 /dev/urandom | base64 > hewn.key)
docker compose up -d
docker compose logs -f
```

`hewn.key` is the [secrets key](data.md#the-secrets-key) for your stored secrets (a connection's keys and sign-ins). Hewn reads it at each start and keeps no copy, and no volume holds it. Keep it safe, with a copy somewhere else (a password manager): without it, the secrets in your backups can't be read.

Then give Hewn its public URL and sign in, as in [Using Hewn from anywhere](remote-access.md). Your reverse proxy or tunnel on this machine forwards to `127.0.0.1:7718`:

```sh
docker compose exec hewn hewn url https://hewn.example.com
docker compose exec hewn hewn open --print
```

The compose file:

```yaml
# SPDX-License-Identifier: AGPL-3.0-or-later
# Hewn in Docker (docs/docker.md). Beside this file, hewn.key: the secrets key, made once with
#   (umask 077; head -c 32 /dev/urandom | base64 > hewn.key)
# Keep it safe and keep a copy elsewhere: Hewn keeps none, and your backups' secrets need it.
services:
  hewn:
    image: ghcr.io/hewntools/hewn:latest
    restart: unless-stopped
    # The sandbox Hewn runs tools and builders in needs these two, for this container only (docs/docker.md).
    security_opt:
      - seccomp=unconfined
      - systempaths=unconfined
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

secrets:
  hewn_key:
    file: ./hewn.key

volumes:
  home:
  backups:
  builders:
```

To stay on one version, name it in place of `latest`, as in `ghcr.io/hewntools/hewn:0.5.0`. To upgrade: `docker compose pull`, then `docker compose up -d`.

## What the compose file sets

- **The two security options.** Hewn runs your tools and its builders in a sandbox (bubblewrap), which makes namespaces and mounts `/proc` inside the container. Docker's defaults stop both, so the compose file turns them off for this one container:
  - `seccomp=unconfined` drops Docker's filter of system calls. The kernel's own checks stay, and Hewn runs without root or capabilities.
  - `systempaths=unconfined` stops Docker hiding parts of `/proc` and `/sys`. Their own permissions still apply, and a normal user can't change them.

  Hewn's sandbox then puts its own, narrower limits on what runs in it.
- **The key,** as a Docker secret: the file is never copied into a volume. At start the image hands it to Hewn in `/run/hewn`, which is in memory.
- **Three volumes:**
  - `home`: Hewn's data;
  - `backups`: its backups, [made each day](data.md);
  - `builders`: a builder's sign-ins (above).
- **The port:** the public listener, on this machine only. Hewn's local port and admin stay inside the container.

## Commands

While Hewn runs, run a command in its container:

```sh
docker compose exec hewn hewn doctor
docker compose exec hewn hewn backup now
```

While it's stopped, run one in a container of its own: `docker compose run --rm hewn <command>`. While Hewn runs, a command from another container (or a second Hewn) is refused, so two never share a home.

## The key

Hewn checks the key it's handed: one that isn't the home's (it opens none of the home's stored secrets, or the home started with another) doesn't start.

- **You changed `hewn.key`:** Compose doesn't notice by itself. Start again with `docker compose up -d --force-recreate`.
- **The key is lost, or a new one is to be the home's:** stop Hewn (`docker compose stop`: a refused start keeps trying again), put the new key in `hewn.key`, then `docker compose run --rm hewn secrets-key new --yes` and `docker compose up -d --force-recreate`. The secrets the new key can't open count as not set, and their tools ask for their keys again.

## Moving your Hewn here

To bring a Hewn you already run (on a Mac, or a server without Docker), with its stored secrets:

1. **Before the first start,** put that Hewn's secrets key in `hewn.key` (mode 600). [Moving to a new machine](data.md#moving-to-a-new-machine) says how to get it out of the Keychain, a keyring or `master.key`.
2. Make a backup there (`hewn backup now`), and copy it beside the compose file.
3. Restore it, then start:

   ```sh
   docker compose run --rm -v "$PWD/hewn-backup-2026-12-22.zip:/in/backup.zip:ro" hewn backup restore /in/backup.zip
   docker compose up -d
   ```

Started first with a new key, the home takes that one as its own, and a restore with the old key is then refused as another key. Then: `docker compose down -v` (it removes this home's volumes, so only while there's nothing in it to keep) and begin again at 1.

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

With the key of the Hewn that made the backup, its secrets work. With a new key, Hewn doesn't start until you say the new key is this home's, with `docker compose run --rm hewn secrets-key new --yes`. The backup's secrets then count as not set.

## When it doesn't start

`docker compose logs hewn` says why:

- **"Hewn's sandbox can't run in this container":** the security options are missing; it names which.
- **"no secrets key is handed in":** make `hewn.key` beside the compose file (above).
- **"others can read the secrets key's file on the host":** `chmod 600 hewn.key`. On Windows, keep the compose folder on WSL's own disk, where that works.
- **"the secrets key handed in isn't this home's":** see [The key](#the-key).
- **"another Hewn runs on this home":** stop it first (`docker compose stop`), or run your command in it with `docker compose exec`.
- **"/hewn/… isn't the hewn user's (uid 10001)":** a folder of the host in place of a volume. Give it to that user: `sudo chown -R 10001:10001 <folder>`.
