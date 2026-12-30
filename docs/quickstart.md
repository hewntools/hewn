# Quickstart

Hewn runs on your own machine: macOS, Linux, or Windows through WSL.

Install it where the agent that [builds your apps](concepts.md#hewns-two-jobs) (Claude Code, Codex or OpenCode) is signed in. To try it, that's the computer you work on. For agents in the cloud and your phone, put it on a machine that stays on ([which box](which-box.md)) and follow [Using Hewn from anywhere](remote-access.md) after this, or run it [in Docker](docker.md).

<a id="before-you-start"></a>

## Requirements

- **Node.js 24 or newer.** `node --version`. If it's older: Use [nvm](https://github.com/nvm-sh/nvm), then `nvm install 24`.
- **A builder:** Claude Code (`claude`), Codex (`codex`) or OpenCode (`opencode`), installed and signed in: with a subscription, an API key, or a cloud provider such as Amazon Bedrock or Google Vertex AI (OpenCode: any provider it supports, a local model server too). It writes and tests your apps.
- **Linux:** Ubuntu 22.04 or newer, or another distribution with glibc 2.28 or newer.
- **A machine that stays on,** for agents in the cloud: they call when you're not there. Your laptop is fine to try Hewn. See [Which box](which-box.md).

Rather not install these, or keep a machine running? [Hewn Cloud](https://hewn.tools/?source=docs-quickstart#cloud), the hosted version, is an invite-only alpha. Invites go out in small waves, to people on the waitlist. The price isn't set yet.

The install script takes care of the rest on Linux and WSL: it installs bubblewrap (the sandbox) if it's missing, and on WSL tells you how to turn on systemd if it's off.

## Install

```sh
curl -fsSL https://hewn.tools/install.sh | sh
```

It checks Node.js, installs Hewn with npm (`@hewntools/cli`) and puts `hewn` on your PATH. If npm's global folder needs `sudo` (common on Linux), it installs into `~/.local` instead, no `sudo` needed. You can also install directly from npm: `npm install -g @hewntools/cli`.

Installed Hewn before? Remove the old installation first: `hewn uninstall` (see [Uninstall](#uninstall)).

Your data lives in `~/.hewn`, and nightly [backups](data.md#backups) in `~/.hewn-backups`. To keep the data somewhere else, answer no when the install script's setup asks to run Hewn in the background, then run the setup again with `HEWN_HOME` set (e.g. `HEWN_HOME=~/Documents/hewn hewn setup`). The background service keeps the folder it was installed with. To put backups somewhere else, e.g. a synced folder: **Settings › Data › Folder** in the web client, or `hewn backup dir <path>`. See [Your data](data.md).

<a id="start-it"></a>

## Setup

In a terminal, the install script goes on to `hewn setup`, which asks three things, each with yes as the answer when you press Enter:
- **Run Hewn in the background:** it starts at login and restarts if it stops.
- **The agents on this machine** (Claude Code, Codex, OpenCode): Hewn is registered with each, and each signs in, for you to approve.
- **Claude Code's sign-in for builds,** when Claude Code is on this machine and not signed in for Hewn yet.

Then it offers to open Home in your browser, where Get started is. Installed with npm, or said no to a step? Run `hewn setup` again: it skips what's done. A script's install, with no terminal, asks nothing and prints the commands. When Hewn already runs in a terminal (`hewn serve`), the background step says so and is skipped: stop that Hewn first with Ctrl-C, then run `hewn setup` again.

The same, one at a time:

```sh
hewn service install    # runs in the background, starts at login, restarts if it stops
hewn setup --agents claude-code,codex,opencode   # registers Hewn with these agents; they sign in
hewn builder sign-in claude   # if Claude Code builds your apps: signs it in once for this Hewn
hewn doctor             # checks everything: each problem comes with the fix
hewn open               # opens Hewn in your browser, signed in
```

Claude Code signs in for Hewn by Anthropic's own sign-in, once, and your own Claude Code stays signed in as it is. Codex and OpenCode run on your own sign-in. See [How each builder is signed in](models.md#how-each-builder-is-signed-in).

On a healthy install, `hewn doctor` says:

```text
✔ Hewn          running on port 7717
✔ Service       starts at login, restarts on crash
✔ Install       Hewn 0.4.0
✔ workerd       installed
✔ Sandbox       Seatbelt: workerd and builders are confined
✔ Secrets key   in the macOS Keychain
✔ Builds apps   Claude Code found, signed in
✔ Claude -p     uses Claude Code's sign-in
✔ Visual check  chrome-headless-shell
✔ Claude Code   Hewn registered (if it asks to sign in: hewn setup --agents claude-code)
✔ Codex         Hewn registered (if it asks to sign in: hewn setup --agents codex)
✔ OpenCode      not installed on this machine (skipped)
✔ Backups       last 2026-10-19 · ~/.hewn-backups

No problems.
```

On a new Hewn, Home has **Get started**, an app from [Official Apps](using-hewn.md#official-tools). Open it there. It walks through Hewn with one app, in six steps. A checklist on its left (on top on a phone) shows them, ticked once you go on from one, and the docs for the step you're on. Pick a step there to go to it, or use **Back** and **Next** at its foot:
- **Install an app**: pick your first app.
  - Three apps from [Official Apps](using-hewn.md#official-tools), each installed with one tap, without leaving Get started.
  - An app that asks for something (a model, say) then shows what it asks for, for you to allow.
  - An install that takes longer shows **Installing** until it's done, and a message says it's still installing. One app installs at a time, and an installed app opens meanwhile.
  - If you open an app or reload while an install is on its way, the app shows **Installing** until it's done.
  - **More in Official Apps** opens Official Apps with **Back to Get started** over it. An app you install there shows as ready with the same way back, which goes on at **Open it** for that app. When the app you installed asks for an optional app, **Not now** opens the app you installed, with that way back too.
  - There, every Official App is listed, with the connections in a group of their own under the apps. A connection you install there asks for its secret next.
  - The steps after name the app you installed there, as Official Apps shows it (or "your new app" without a name):
    - **Open it** opens that app.
    - **Let an agent use it** suggests asking your agent what the app can do.
    - **Change it** has **Ask for a change…**, which opens the Change box of the app with nothing in it.
- **Open it**: an app's three parts: its page, its widget on Home, and its operations, which your agents run. **Open** opens it, and the app's back button goes to Get started.
- **Let an agent use it**: Claude Code and Codex on this computer, each with **Connect…**, and claude.ai and ChatGPT, which reach Hewn through an address of your own ([Remote access](remote-access.md)). Under them, an agent's call of one of the app's operations.
- **Change it**: how a change goes live, then four changes to try on the app. **Change…** in its first line opens the Change box of Get started itself, empty (on Get started as shipped). **Ask for this change…** opens the app with the change's words in its own Change box. Nothing is sent until you send it there, and [who builds your apps](concepts.md#hewns-two-jobs) is asked first if you haven't chosen yet.
- **Choose what waits for you**: the stops a change passes before it's live: your approval of new apps and changes from agents, a read of its code, and a second look for a new app.
  - Each pick opens Hewn's confirm, which shows what would change, and **Allow** applies it. **Not now** leaves it as it was. A pick shows once Allow has set it here.
  - Change them later in [Settings › AI](using-hewn.md#settings), and each agent in [Agents](agents.md#what-agents-can-do).
  - An agent that connects later starts from your answer on the sheet where you approve it.
- **Finish setup**: where things are in Hewn (Home, Agents, Connections, Settings), what's left in Settings, and how to delete Get started when you're done.

![Get started: Pick your first app. Three Official Apps to install with one tap, and the six steps in a checklist on the left](images/get-started.png)

**In Settings** lists what's left, with a button for each:
- Hewn runs in the background, a command for a terminal
- Claude Code's sign-in, a command for a terminal
- A model secret, for the apps that use an AI model
- Backups, and where they go
- Remote access, the public address
- A passkey, once there's a public address
- Anonymous usage counts

Each button opens the same sheet as in Settings, over Get started, or Settings itself. Get started learns only that the step is done. A step only a terminal does (the background, Claude Code's sign-in) shows its command instead, with **Copy**. For the background, stop Hewn first with Ctrl-C in the terminal it runs in, then run the command there, or **Skip** it. A step once listed here stays once it's done, ticked, wherever you did it. One done before it was listed here isn't shown. Remote access and the passkey always show, ticked once they're set up.

The question on **usage counts** comes once: **Answer…** opens it in a dialog, with [What Hewn sends](what-hewn-sends.md). Once it's been asked, here or under the Inbox's notice of an update, it isn't asked again.

The Get started widget on Home shows the six steps. A tap on the widget opens the next step. **Go to Home**, at the end of Get started, goes to Home, where its tile stays. Delete it when you're done, and Official Apps have it again. Agents don't see it.

A Hewn updated from a version before 0.5.0 already has its apps and settings, so Get started isn't added by itself. Under the notice after the update, the Inbox has a row for it: **Get started is in Official Apps**. The row stays when the notice goes, until you open it or Get started is installed. Opening it shows Get started's page with its install sheet, and it's added once you press **Install**. What you'd set up already isn't in its **In Settings** list. The Get started widget isn't put on Home there: [**+ Add widget**](using-hewn.md#home) in Edit Home adds it.

To connect the agents on this machine that will use your apps (Claude Code, Codex, OpenCode), see [Connecting agents](agents.md).

Each agent you connect asks to be approved. Check that the code matches the one in its browser window, choose what it may do, and **Approve** ([Connecting agents](agents.md)):

![Codex wants to connect: switches for what it may do (see your apps, use them, make new ones, change existing ones), Only some apps, its name, the code to check, and Decline or Approve](images/agent-approval.png)

<a id="your-first-tool"></a>

## Your first app

Start a new session in Claude Code, Codex or OpenCode, and ask:

> Make me a reading list in Hewn.

The agent builds it, writing it itself or asking Hewn's builder, and it's checked. An app an agent makes waits for you (unless you put the agent in [Auto Mode](building-tools.md#your-approval)): open the [Inbox](using-hewn.md#the-inbox) (or run `hewn review`), look at what it adds and its page (**Try it** opens it on made-up data), and **Allow** it. From then on it's on Home, and every agent you connect can use it.

![Your first app: 1, you ask Claude Code to make a reading list in Hewn. 2, it builds the app, itself or with Hewn's builder, and Hewn checks it: 24 tests pass and the page loads, and Reading List v1 waits for your approval. 3, in Hewn, you allow it: the card shows the new app from Claude Code, its checks and operations, with Don't allow and Allow. 4, it's yours: Reading List v1 is live, showing the books you're reading.](images/diagrams/first-tool.png)

Or ask in the web client, in the **New** tile on Home: what you ask for there goes live right after its checks. See [Building apps](building-tools.md).

## Upgrade

```sh
hewn upgrade
```

It installs the newest release in your minor line (e.g. 0.4.x), checks that it starts (and goes back if it doesn't), backs up your data, and restarts Hewn. If npm needs `sudo`, it prints the command, then `hewn upgrade --restart-only` finishes. It never installs a pre-release like `0.4.17-rc.1` unless you name it with `--to`. A bigger update (from 0.4.x to 0.5.0) is never installed on its own. When one is out, `hewn upgrade` tells you at the end and prints the steps, ending with `hewn upgrade --to 0.5.0`. `hewn version` shows what you're on. Open pages show **Hewn was updated**, with **Reload**, and the Inbox has a notice that links to the changelog.

A newer release shows in Settings › About with what it brings, as the changelog has it: each entry, with its own list under it where it has one. A bigger update gets its own card, with the steps to install it when you're ready. For this, npm (or a git checkout's remote) is asked at most twice a day, and the changelog is read on GitHub once a newer release is out. **Check for new versions** there turns that off. `hewn upgrade` works either way.

## Uninstall

```sh
hewn uninstall          # lists what it would remove
hewn uninstall --yes    # the service, Hewn in Claude Code / Codex / OpenCode, the pointer blocks, the Skill, the hewn command
```

Your data, backups, Hewn itself (`npm uninstall -g @hewntools/cli`) and the secrets key stay. The command prints how to remove each.

## Next

- [Concepts](concepts.md): apps, agents, Hewn's two jobs, grants.
- [The web client](using-hewn.md) and [Building apps](building-tools.md).
- [Connecting agents](agents.md): Claude Code, Codex, OpenCode, claude.ai and Claude Desktop, ChatGPT.
- [Using Hewn from anywhere](remote-access.md): your phone and other computers, on an always-on machine.
- [All the docs](README.md).
