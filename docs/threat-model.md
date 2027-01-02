# Self-host threat model

What Hewn protects when it runs on your own machine, and what it doesn't. Short version: **Hewn protects you from the code it runs and the agents it talks to over the network. It doesn't protect you from programs running as your own OS user.** For that, run Hewn as a separate user (recipe below).

![Running Hewn as its own user: your agents reach Hewn only over MCP, signed in with OAuth and limited to the scopes you approve, whether they run in the cloud like claude.ai and ChatGPT or on your computer like Claude Code. Hewn runs as a separate user, hewn, whose Keychain holds the root secret. Hewn's supervisor, the one part that isn't sandboxed, loads it and gives it to the platform. The platform, the apps and the builders each run in an OS sandbox that lets them write only their own folder. The platform database holds the grants you approved and the secrets, such as Todoist's API token, encrypted with the root secret. An app's call to another app, and its request for a model, go over Unix sockets through the platform, which checks the grant and calls the model provider with your provider secret. The Todoist connection gets its secret only while a call is in flight, and apps reach the internet only through Egress, which lets out granted hosts and refuses the rest. Run as yourself instead, anything you run, such as Claude Code with a shell, can run the hewn command as you, read Hewn's files and read the root secret from your Keychain, so its scopes don't bind it.](images/diagrams/trust.png)

## What's protected

Each part below is what Hewn guards against, and how.

<a id="tool-code"></a>

### App code

Written by a builder (an AI), or installed from a file someone shared.

- **Files:** its code can import only its own files and npm dependencies, never other files on your disk.
- **npm:** installed outside the builder's sandbox, from the npm registry only: no paths, links, git or URLs, no `.npmrc`, and no install scripts. The same goes for their dependencies.
- **Isolation:** each app runs in its own workerd isolate (a build's candidates in their own), with no filesystem, processes or environment. Its only state is its own SQLite database.
- **Network:** only the hosts you granted, redirects included. Everything else gets a 403. **Allow** on a site an app tried and Hewn blocked saves a new version that declares that one site (never a pattern, `*`, an address or a name on your own network), a host like any other from then on. The app's code wasn't written with that site in mind, so allow it only when you know why the app needs it.
- **Secrets:** only if declared and granted, per call. A result that contains one is withheld, and errors and log lines show `[secret]` in its place.
- **Other apps:** only through operations you [granted](concepts.md#grants), and only to the app that was there when you did. An app installed later under the same name, by you or an agent, is asked for again.
- **Time:** a call is stopped at its deadline, and nothing it leaves running outlives it. An app stuck in a loop is cut off by a watchdog, and suspended if it does it 3 times within an hour.

### workerd itself

Hewn runs two workerd processes, the platform's and the apps' (below). Both run inside the OS sandbox (Seatbelt on macOS, bubblewrap on Linux): no reading your home directory, and writing only Hewn's data directory. See [how Hewn runs](concepts.md#where-it-runs).

<a id="hewn-from-its-tools"></a>

### Hewn, from its apps

Your apps run in a workerd process of their own, apart from the platform's (the web client, MCP, schedules, your Hewn's own database and the secrets key).

- **What it holds:** their code, their data and their network access (the hosts you granted), and nothing else of yours. Not the secrets key, your Hewn's own database (your agents, their grants and tokens, sign-ins, call logs) or its files.
- **Its sandbox** hides the data directory but for the apps' own storage and the sockets to the platform. It gets none of Hewn's environment.
- **Reaching the platform:** only over those sockets, with a token. A program of yours that connects to one and hangs up at once is let go. On a Mac, before 0.4.16, it could make that process exit (it was restarted). With `HEWN_CHANNEL=ports`, or a data directory too deep for a socket, it is two ports on `127.0.0.1` instead, which any program on the machine can reach: each call still needs its token, but while one of the two processes restarts, another program could take its port and get the calls sent there, tokens included. A running call's requests back (to another app, or a model) carry that call's own token, good only while it runs.
- **Secrets:** one reaches it inside a call it's granted to, never the key that stores it.
- **Stalls:** an app stuck in a loop stalls only this process. The watchdog restarts the apps alone, and the web client and your agents' connections keep answering meanwhile.

### The builder

Claude Code, Codex or OpenCode, running headless.

- It runs in the OS sandbox too: it can write inside its workspace and its own state only (its temp folder is there, not those folders themselves), and on Linux Claude Code's runs also their cache folder (`claude-cli-nodejs`, in a folder of Hewn's own), and can't read the rest of Hewn's data or its backups, your repositories, credential files (SSH, cloud, registry, `.npmrc`/`.netrc`), browser data, shell history or the other builders' logins.
- On macOS it also can't ask the system services that start apps or register one as a link's or file's handler, add login items, mount disk images, use the clipboard or run your Shortcuts, and can't signal other programs or write their preferences.
- On both systems it reaches the internet only through Hewn, and can't connect to this machine's ports, your network or other programs' local sockets, with one exception: a local model server you configured in OpenCode (Ollama, LM Studio) stays reachable on its own port.
- OpenCode's tools are a list Hewn names, and every other tool is refused, including one a newer OpenCode adds, a plugin's or an MCP server's, unless your own or your organisation's OpenCode settings allow more (its managed settings, or an organisation it's signed in to). A build gets file tools (read, edit and write, find, search) and Hewn's `check`. The talk before a build gets reading, finding and searching files, and fetching web pages.
- It gets a minimal environment. It also runs without your settings, hooks, skills, plugins or memory files, in a config folder of its own that holds only its model login (never your MCP tokens, Hewn's included), and a version never keeps builder configuration for the next build.
- Claude Code has exactly the tools Hewn names: in a build its file tools and the `check` tool, no shell, and in a talk with you the web tools alone. It says which tools it has when it starts, and Hewn stops a run that has any other.
- Hewn validates, tests and renders what it wrote before anything is promoted.
- Its `check` tool runs inside the same sandbox and reaches Hewn only through files in the workspace (no port, no key).
- Hewn checks that build's workspace, whatever a request says, and validates it before it goes live, on a copy the builder can't reach (read through the builder's sandbox), so npm, the bundler and the page check never run on files the builder is still writing. It writes its answer only into the workspace's own folders and doesn't follow links there (a folder swapped for a link at the very moment of a write is a narrow gap left, and the file names are always Hewn's).

### Agents over MCP

- **Sign-in:** OAuth, with your approval for each one. Tokens are stored hashed and expire (1 hour, refreshed for up to 30 days of use).
- **[Scopes](agents.md#what-agents-can-do):** agents get only the ones you approve, and can't grant themselves anything. Reconnecting an agent keeps what you narrowed it to.
- **Destructive operations** wait for your confirmation, also when the agent reaches them through another app.
- **HITL operations** act in your name (posting, publishing, messaging other people, deleting what you keep). One runs at once only when you start it yourself: Run in Hewn, the CLI, or the page of the app, which asks you first in Official Apps. An agent's change to an app with one waits for your review, Auto Mode included, so that page runs code you stand behind, but for the known limit below. The page of an app also runs, on your tap, the hitl operations of other apps that app may use. Every other call waits for you, each time: an agent, or a schedule that reaches one. Your yes runs the whole call, hitl operations inside it included. None can be scheduled or run from a widget.
- **What an agent builds** passes Hewn's checks first, and then waits for you while the agent is on **Checking required** (the default). In **Auto Mode** it goes live once the automated checks pass, unless it asks for new access (a host, a secret, another app, a model) or a new setting, or it's a connection, or the app has HITL operations or can use one of another app: that waits for you. In both, a grant is yours to give ([Your approval](building-apps.md#your-approval)).
  - A known limit: an app can come to reach a HITL operation without a change to it, so nothing holds its code for you. It happens in four ways:
    - a change from an agent in Auto Mode names a HITL operation of another app as optional while that app isn't installed, or doesn't offer it yet, and you allow it once it does;
    - a change from an agent in Auto Mode names a HITL operation of another app as optional, in an app the agent can't see, and you allow it later;
    - an app already names a HITL operation of an app the agent can't see, one you haven't allowed (you said no to it, say): a change to it from an agent in Auto Mode goes live, and you allow the operation later;
    - an update of the other app makes an operation the first app may call HITL (an operation replaced by a HITL one, as **Delete person** in Gift Ideas).
  - Allow names the HITL operation and the app. Allowed, the page of the first app can run it as you, from code you may not have reviewed. Allow it only for an app whose changes you trust, or ask the agent to show you its code first.
- **Disconnecting** an agent takes effect on its next call.

### The internet

With a tunnel or a public URL ([remote access](remote-access.md)):

- **A separate listener:** the tunnel and the reverse proxy reach it. On any host there, only MCP and the agent sign-in endpoints answer.
- **The public URL's hosts** (`hewn url`) also answer with the web client and app UIs, behind a passkey or a sign-in link printed on the server. Admin never answers there.
- **Limits:** requests are rate limited per address (as your proxy reports it) and logged.
- **Connecting:** anyone can *ask* to connect an agent, but nothing is granted without your approval. Pending requests are capped, separately from your local ones, and expire after 15 minutes.

Out the other way, Hewn sends nothing on its own but the release check, and its usage counts only after your yes: numbers, never a name or a text ([What Hewn sends](what-hewn-sends.md)).

### Other websites in your browser

- **Its own names only:** Hewn's local port answers only `127.0.0.1`, `localhost` and `hewn.localhost`, so a page can't reach it by pointing its own name at your machine (DNS rebinding). MCP refuses other sites' requests.
- **Origins:** the web client has its own (`hewn.localhost`, or the public URL). Each app UI runs sandboxed on an opaque origin (under `/apps/<id>/`), with a strict CSP and SameSite cookies (`__Host-` and `Secure` on the public URL).
- **Sign-in:** links work once, for two minutes. Passkeys work only on the address they were made for.
- **Links and windows from other sites:** on the public URL, a link or a window another website opens lands on Home when you're signed in, never on a page it chose, and that site can't move the window afterwards. So does one from a site under the same domain, where the browser says where a page load came from (not Safari before 16.4, nor behind a proxy that drops the `Sec-Fetch-` headers). When you sign in with a passkey there, Hewn opens the page the link asked for. A link in an app outside the browser (mail, chat) opens like an address you typed, through a redirect too: on the page it points to.
- **The intake's box:** A Hewn address can't fill the intake's box or send it a request: only Hewn's own buttons put text in the box, and only your click sends it.

<a id="a-tool-someone-shared-with-you"></a>

### An app someone shared with you

A file or a link.

- **Same checks and sandbox** as an app your builder makes, and the same npm rules.
- **From a link,** Hewn fetches only `https` from public addresses (redirects included), up to 5 MB.
- **No grants:** nothing in the file grants it anything. It asks after it's installed, one grant at a time.
- **Your builder reads its code first** (with no tools and no web). That reading is advice, and the code is there to read.

### Sharing one of yours by mistake

Hewn never puts your data, secrets or settings in a file it makes (or serves at a link): only the version's code, tests, migrations, pages and [sample data](sharing.md#sample-data).

That code is what your builder wrote, though, so Share… checks it first. One of your own stored secrets in it stops the share, and so does anything shaped like a secret. Anything else that looks personal (or matches one of your settings, or is a long random string) is a warning for you to read. The check finds your stored values and common shapes, so a clean result doesn't prove the file holds nothing of yours.

### Lost data

Versions are immutable, and migrations can't destroy data and are tested on a copy first. There's [rollback](building-apps.md#versions), [export](data.md#export), and nightly [backups](data.md#backups). Backups never contain secrets in plain text or usable tokens.

## What isn't protected

**Anything that runs as your OS user can act as you on Hewn.** That includes Claude Code or Codex when they run shell commands for you. Such a process can:

- read `supervisor.json` in the Hewn home and use the admin channel, which is how the `hewn` CLI acts as you
- read Hewn's data files directly (they're yours)
- read the secrets master key:
  - macOS: Keychain, readable by your user without a prompt (`security find-generic-password`)
  - Linux with a desktop session: libsecret
  - Linux without one: a 0600 `master.key` file in the Hewn home
  - handed in at start (`HEWN_SECRETS_KEY_FILE`): the file you hand it in, and Hewn's memory while it runs
- with that key, decrypt your stored secrets

So an agent you run in a terminal with shell access isn't confined by its scopes: it can run `hewn` itself. Scopes and approvals confine agents that reach Hewn *only* over MCP, such as claude.ai and ChatGPT, or local agents without shell access.

Also:

- **Your builders' sign-ins:** Claude Code has a sign-in of its own on this Hewn, made by Anthropic's own sign-in, which Hewn never reads, copies or writes ([how each builder is signed in](models.md#how-each-builder-is-signed-in)). A run can use it, and nothing of your own Claude Code's. A run reaches all of that sign-in, the token that renews it included: code running inside a Claude Code run could use or replace its sign-in, or disturb the keychain it's kept in, and use your subscription until that sign-in is ended. On macOS, see the sandbox below. On Linux the sign-in is a file in that folder, which a run on the sign-in may write to renew it. A run on your Anthropic secret gets an empty file in its place, though one that started before a sign-in can read the file that sign-in makes. Concurrent runs share Claude Code's renewal, so one run can hold up the others' renewals while it runs and for a minute or so after. That folder is read-only to every run but for its own sessions and that renewal, and no run reads another's sessions. On Linux a run on the sign-in may also write there, as Claude Code renews by replacing its login. Claude Code's runs read no settings files there, and its account file and what could act as its settings or code are Hewn's, read-only. What else a run leaves, Hewn removes when none of its runs is live, and until then it can disturb another live run's renewal. An organisation's cached remote settings there are untested. A Codex or OpenCode build gets a copy of your own sign-in without the token that renews it, and nothing a build does to its copy comes back to yours. The copy works until it runs out, so a build can use your subscription that long: up to days for Codex and for an OpenCode provider you signed in to with your account. A build doesn't start when its sign-in runs out too soon (20 minutes for OpenCode, an hour for Codex). GitHub Copilot through OpenCode is the exception: its build gets your GitHub token, which Copilot needs and which doesn't run out (OpenCode has no shell and no web there). A sign-in by API key is the key itself.

- **On macOS the builders' sandbox allows only what a builder needs** (learned from real runs of Claude Code, Codex and OpenCode): the system's files and tools, the builder's own install, its own folders, and a short list of system services. Not your temp folders (a run has its own), your terminals (a run gets none), the system log's archive, file events, the system's password sheet, name lookups (Hewn's proxy looks names up), or the system's certificate service (it would fetch a certificate's addresses for the run). A builder with a shell (Codex) can still start the system's command-line tools and the programs on its PATH (their folders and packages, not the folders above them), and ask the Security framework for a Keychain item (it can't read your Keychain files). Claude Code's runs on its sign-in reach only a keychain of their own: its sign-in for this Hewn is kept there, in Hewn's home, never in your login keychain, which stays closed to them like the rest of your Keychains folder. Code running inside a Claude Code run (it has no shell there) could use or replace that sign-in, which later runs would then use without Hewn noticing (Hewn never reads the sign-in, so it can't tell whose it is), or disturb the keychain it's kept in and your session's keychains, so a run or your apps ask for a password again. Before each run Hewn opens that keychain again and sets it never to lock. A run can't move, remove or replace that keychain's folder, the folders above it or the link in it. Whatever a run puts in the keychain's place, Hewn's own calls on that keychain reach no other keychain of yours (they run in a sandbox of that folder), and the sign-in in the terminal runs in one that closes your Keychains folder and makes the keychain afresh. Asking for an item of the system's own keychain can bring up an administrator's password prompt. Runs on your Anthropic secret reach no keychain. A process a build detaches from its run can outlive the run, still inside the sandbox, and can still reach the loopback port that run's proxy had: whatever listens there later. A new version of a builder that needs something more fails until Hewn allows it (`hewn doctor` says so). Local sockets are closed but those in the run's own folders and the system log's. A run can still list your processes, and read the arguments and environment of those that aren't Apple's (macOS allows that to any program of yours): Hewn keeps no secrets in its own processes' environments.
- **On Linux the builders' sandbox allows only what a builder needs too:** the system's programs, libraries and settings (`/usr`, `/etc` and the like, read-only), the builder's own install, the programs on its PATH (Codex), and its own folders. Nothing else of the machine: nothing else of your home, other users', `/srv`, `/mnt` or other disks. Hewn's home stays closed even inside a folder a build may read.

- **Homebrew's data is closed to builds** (its `var` folder: the databases and logs of services you run with it), though its programs and settings are open to them.

- **Hewn's backups are closed to builds** on macOS and Linux, wherever they are (next to Hewn's home, the folder you set, any folder you set before, and the copy a restore sets aside), even inside a folder a build may read.

- **A build's only way to the internet is Hewn,** on macOS and Linux: nothing on this machine (its ports, at any of its addresses), your network (the router, other machines, a VM) or another program's local socket is reachable from it. Hewn looks up each name itself and connects only to public addresses that aren't this machine's own. A builder or a command that ignores the standard proxy settings can't reach the internet at all, nor can anything but http and https (ssh to a git server, say). A local model server's port in your OpenCode config is the one exception. On Linux a build has a network of its own and empty `/tmp` and `/run` (not Docker's socket, the system bus or snapd's).

- **Your builder's account** (a subscription, an API key or a cloud provider) is what the builder runs on. An agent asking for a new app spends it.

- **What the builder's AI model sees:** the request (asked for in the chat: your conversation with the intake, and what you attached), your instructions, your other apps' names, contracts and looks (quoted, as their makers' words: a name, purpose, description or look kept whole on one line and cut short when long, and a schema's text too long for a line kept whole over several lines, each starting with a mark that says it carries the text on, so nothing a maker wrote starts a line), a changed app's code, and screenshots of its page with sample data.

  Not your apps' data, with one exception: in a change you ask for yourself, when one of its migrations fails on a copy of the app's data, the error it reads back may quote a row. A change an agent asks for, or writes and submits, says only that the migration failed on the data, and the error stays in the build's log for you.

- **Your instructions** (standing rules for building) change only when you change them. A rule the intake proposes in the chat, to add or to drop, is recorded on the server for that conversation and saved only when you press **Keep** (or **Remove**) there, once, from your own session in the web client. Text in an app, a page or an agent's words can lead the intake to propose one, and an app's page can't keep it.

- **What an agent that may build learns about your data.** A build's checks run on a copy of the app's data, and the agent that asked is told whether they passed: a migration that would lose rows, or that fails on the data, says only that. An agent built to misbehave could shape its builds as questions and learn about your data one yes or no each time a build's checks run (each attempt and each pass of a build), at most 30 builds an hour, counted since Hewn last started. In **Auto Mode** it needn't: what it changes goes live without you seeing it, so an operation it adds can return the app's data to it if it may use that app, and a new or changed page can carry what it shows out once you open it, as any app UI can (below), whatever hosts the app has. The yes or no matters most for an agent on **Checking required**. Nothing limits it beyond the 30 an hour.

- **App UIs** run in your browser in a sandbox, on an opaque origin of their own. They can call their own app's operations, and nothing else: no access to the web client, its cookies or another UI.
  - A link in one to a page of Hewn is opened by the web client on your click (so you're signed in there): it can take you to a page, never put words in your box or send anything.
  - Get started, the app a new Hewn installs, may also ask the web client for Hewn's own sheets on your click: who builds apps, connecting an agent, a model provider's secret, the public address and a passkey. It may also learn which setup steps are done and whether Hewn runs in Docker (for the command a terminal's step shows): yes or no for each. It also gets the name, glyph, hue and saturation of each Official App installed or on its way, as Official Apps shows them to anyone. It never gets a secret, an address, a folder or a name you gave. Each sheet is drawn over the app's page, which can't reach or press it, and is answered with done or not now. It may also ask to install one of the Official Apps, to open one that's installed, or to open one with a change's words in its Change box, which sends nothing until you send it there. One tap on **Install** there installs that app with its install sheet's defaults (its name, no sample data, its suggested schedules on), with no install sheet to look at first. An app that asks for more opens Hewn's sheet to allow it, and an app that can't install that way opens its install sheet. Get started can't name anything else to install: only an Official App, never a file or a link.
  - Get started may also ask Hewn to change how agents work (each agent's approval mode, the code reading, the second look for new apps). Hewn's own confirm lists each change in Hewn's words, over the app's UI, which can't draw over it, reach it or press it. A change is set only when you press **Allow** there, so Allow proves you saw that list and chose it. The app hears only done or not now. The ask is recorded on the server: the app's page hands it over through its own session, and it is kept only for Get started as shipped, for that page's load. The confirm shows that record, and Allow sets exactly it, once, from your own session in the web client. A changed Get started (even after it asked), another app's UI, an agent, a schedule and a widget are refused, and a page's session can't confirm.
  - Which setup steps are done is checked in the web client only, since it says only yes or no. So are the sheets Get started opens, since you type into them yourself. The names Get started gets are those of Official Apps, not yours.
  - A UI can still navigate itself or open a popup, without a click, and its address can carry what it shows you: a UI built to misbehave could leave with that, whatever hosts its app is granted.
  - When Hewn checks a new version's page on this machine, before it goes live, the page reaches nothing but its own files and API. **Try it** on a change waiting for you opens a preview of its page on the app's sample data, never yours, and the app's code there reaches no sites, other apps or model.
  - Their files are served under a secret address per app (only the signed-in web client leads there), so nobody can list your apps or read their code by guessing.

- **Widgets an app draws** show on Home in a frame of their own: sandboxed, on an opaque origin, with a policy that runs only Hewn's own script. No script an app wrote runs in a widget. Hewn fills the app's layout with its data as text, so markup in the data stays the characters it is, and copies in only a short list of elements and attributes: no script or handler, no link, form or frame, and no image, font or style sheet from an outside address. A widget shows you what its app keeps, and has no way of its own to call the app, the web client or a site. A part of it can take your tap. What a tap does is written in the app's layout, never in its data: Hewn keeps each drawing's taps on its own side, and the page sends only which one you pressed. Hewn runs it as you, on that app's own operations only, only while the widget's current drawing has that tap, and asks first when the operation is destructive. In an agent's chat the widget shows in a page of Hewn's, under the same copying and a policy of the page's own. The agent's model gets the widget's words and never its markup, and a tap there runs as that agent, under what you allowed it. Before a version goes live, Hewn's check fails a layout that lets a value from the data become markup. Where Hewn has a Chromium-based browser, the check also draws the widget in that frame and fails a layout that holds any of what is left out. Without one, the build's log says the widget check was skipped, and the frame still leaves all of it out when the widget shows. A card widget is drawn by Hewn itself, from the numbers and text its app returns. A widget may be drawn to look like anything, one of Hewn's own controls included (an Allow, a sign-in, a setting). It is still the app's drawing: a tap on it can only run one of that app's own operations (on Home as you, or in a chat as the agent), open that app's page, or show a part of the widget.

- **Agents that can make or change apps** (**Make** and **Change** scopes): on **Checking required** (the default) every new app and change from an agent waits for [your approval](building-apps.md#your-approval) (the Inbox, or `hewn review`), with its files and page to look at. In **Auto Mode** it goes live once the automated checks pass without you looking, unless it asks for new access or a new setting, or it's a connection, or the app has HITL operations or can use one of another app. What you approve, or let go live, is code that will run on your apps' data, and its card can't show everything it does. Give these scopes, and Auto Mode, to agents you trust with that data. Every `hewn` command that prints what an agent, an app or a connection wrote shows it with control characters and format characters taken out, each text on its line.

- **Approval cards:** an agent's name is whatever it says. Approve only a request you just started, and check the code matches the one in its browser window.

- **Text too long to check:** Hewn looks for the stored secrets of the apps a call chain may reach in what each of its calls gives back, up to a limit per call (smaller the more apps' secrets it's checked for), and until the chain's deadline. Past either, text reads `[hidden: too much to check]` and a result is withheld: never shown unchecked.

- **A guessed secret:** Hewn hides an app's stored secret where it finds it in what a call gives back (a result, an error, a log line), in every call of a chain that may reach the app, also where the caller's own input held it. So a caller can tell whether a value it sent is a secret of an app its call may reach or, reading an app's log, of an app a logged call's chain may reach. Give secrets random values, not words someone could guess. An app that changes a secret before handing it out (reversing it, say), or nests it deeper than JSON inside JSON, isn't caught. Nor is a secret a caller sends to an app that doesn't reach the secret's own app, which prints it.

- **workerd** has no CPU limits standalone, and runs every app on one thread, in the apps' process.
  - A call that waits (on a timer, the network, another app) is stopped at its deadline.
  - Code that never yields can't be: it holds up every app until the watchdog restarts the apps' process. For more than 10 seconds no app answers (the limit: a call may not work longer than that without a pause), and running calls and builds fail.
  - Hewn names the app whose code was running in its log and [Activity](using-hewn.md#activity), and suspends one that does it 3 times within an hour ([Troubleshooting](troubleshooting.md#tools)).
  - That process runs with V8's `--expose-gc` (Hewn collects there to let go of an app's replaced versions). No app's code sees `gc`: the code that runs before each app's takes it away.
  - The blame can be wrong: an app waiting on a timer counts as running, and an app built to cheat can look like it's waiting while another is blamed. So Activity lists every app present at each stall and what it was doing, and a suspension names its stalls, so a pattern shows.

- **Supply chain:** Hewn depends on npm packages (workerd, esbuild, the MCP SDK, zod). The npm package bundles its JavaScript dependencies when a release is built. Only workerd and esbuild (native binaries) are installed from npm at install time, within a semver range. `hewn upgrade` checks that a new version starts before switching to it.

## Running Hewn as a separate user

This separates Hewn's data, its key and its admin channel from your own processes. Agents then reach Hewn only over HTTP (OAuth), so their scopes really bind them. The diagram at the top of this page shows it. **This recipe isn't tested yet.**

**Linux** (systemd):
```sh
sudo useradd --create-home --shell /bin/bash hewn
sudo -iu hewn     # then, as hewn: install Node 24 (nvm) and follow the quickstart
loginctl enable-linger hewn   # as root: so its user service runs without a login
```
The builder CLIs need their own sign-in as the `hewn` user (`claude`, `codex login`). To open the web client from your own account, run `sudo -iu hewn hewn open --print` and open the link.

**macOS:** create a Standard user "hewn" (System Settings → Users & Groups). Install Hewn as that user. The background service is a launchd *agent*, so it runs while that user is logged in (fast user switching keeps it running). A LaunchDaemon variant is future work.

Your own agents connect as usual (`http://127.0.0.1:<port>/mcp`), and you approve them in the web client.

Backups then belong to the `hewn` account, readable by it alone, like the rest of its data. Put them in a folder that account syncs, or on a disk. Your own account can't read them, so a folder it syncs won't do. To copy or restore one, use `sudo -iu hewn` (for example `sudo -iu hewn hewn backup list`).

**Docker** does this too: [Hewn in Docker](docker.md) runs Hewn as its own user in the container, with no capabilities, and once it has started nothing in the container runs as root. Its security options keep Docker's system-call filter on, adding only the calls Hewn's sandbox makes (`clone`, `unshare`, `mount`, `umount2`, `pivot_root` and `setns`), and turn off its hidden, read-only `/proc` paths for that container, so the sandbox can run there. On a machine with AppArmor, Hewn's profile takes the place of Docker's and keeps all of `/proc/sys` (the kernel's settings) out of reach. What runs in Hewn's sandbox is confined by it. Something that escaped it would meet the container under Docker's filter with those calls added, as a normal user with no capabilities. Root in the container could change some of the kernel's settings where AppArmor is off (on Docker Desktop and OrbStack, those of their Linux VM): nothing runs as root there, and `docker exec` as root is open only to whoever already has the machine's Docker, and with it its root.
