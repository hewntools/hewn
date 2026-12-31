# Which box

Agents in the cloud (claude.ai, ChatGPT, an agent you talk to on your phone) call Hewn from their own servers, whenever you ask them, wherever you are. [Schedules](using-hewn.md#schedules) run on the machine Hewn runs on. So Hewn belongs on a machine that stays on. Your laptop is the place to try it.

While the machine Hewn runs on sleeps or is off:
- agents in the cloud get no answer
- schedules wait: when it wakes, what came due runs once, and later ones run on time

Agents on the same machine (Claude Code, Codex, OpenCode) work whenever it's awake.

<a id="what-sleeps-and-what-doesnt"></a>

## What sleeps

| Box | Sleeps | Hewn on it |
| --- | --- | --- |
| A laptop | when you close it, or leave it | to try Hewn, with agents on that laptop |
| A Mac mini | yes, unless you turn on the energy settings below | [installed](quickstart.md), with its energy settings below |
| A Raspberry Pi | no | [installed](quickstart.md), or [in Docker](docker.md) |
| A NAS | no | [in Docker](docker.md) |
| A VM or a VPS | only when its host stops it | [installed](quickstart.md), or [in Docker](docker.md) |

A box that serves agents in the cloud needs a public address: see [Using Hewn from anywhere](remote-access.md).

## A Mac mini

- **Energy:** in System Settings › Energy, turn on **Prevent automatic sleeping when the display is off** and **Start up automatically after a power failure**.
- **After a restart or a power cut:** `hewn service install` starts Hewn when you log in, and the secrets key is in your login Keychain. So Hewn starts again only once someone logs in.
  - **With FileVault on** (the default on a new Mac): log in at the Mac after each restart or power cut: before that, its disk stays locked and nothing on it runs. Until then, agents in the cloud get no answer.
  - **Automatic login** starts it by itself, but needs FileVault off: the Mac's disk is then not encrypted, and whoever has the Mac in hand gets your account, and the data in Hewn with it.

## A Raspberry Pi

- **The Pi:** 2 GB of memory or more (a Pi 4 or 5), with a 64-bit system (Raspberry Pi OS 64-bit).
- **Its disk:** an SSD, rather than an SD card. The databases are written all day, and a backup each night.
- **Hewn:** [installed](quickstart.md) (`hewn service install` keeps it running after you log out and across reboots), or [in Docker](docker.md): the image is built for arm64 too.

## A NAS

One that runs containers with Docker Compose v2: [Hewn in Docker](docker.md). It hasn't been tried on a NAS yet.

## A VM or a VPS

- **The server:** what it needs, and a VM's CPU type on Proxmox: [Hewn and a builder on the server](remote-access.md#0-hewn-and-a-builder-on-the-server).
- **A VPS** has a public address of its own: a [reverse proxy](remote-access.md#3-or-a-reverse-proxy) on it carries Hewn's, or a [named tunnel](remote-access.md#2-a-named-cloudflared-tunnel) does.
- **A VM at home** sits behind your router: a [named tunnel](remote-access.md#2-a-named-cloudflared-tunnel) carries its address.
