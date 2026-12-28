# Troubleshooting

Start with `hewn doctor`. It checks:

- Hewn, the service and the install
- the sandbox and the secrets key
- [the agent that builds your apps](concepts.md#hewns-two-jobs), and the browser for visual checks
- your agents, and approvals waiting
- the tunnel, and whether agents in the cloud can reach your public address
- backups

Each problem comes with the fix. Which agent builds your apps is set in Settings › AI, so with Hewn not running, doctor says it can't tell, and checks that agent once Hewn runs.

For example, with Claude Code missing from `PATH` (trimmed):

```text
✔ Hewn          running on port 7717
✔ Service       starts at login, restarts on crash
✔ Install       Hewn 0.4.0
…
✖ Builds apps   claude isn't on PATH
                → install claude, or pick another in Settings › AI
…
1 problem.
```

The log is `~/.hewn/logs/hewn.log` (`<home>/logs/hewn.log` if you set `HEWN_HOME`). `hewn logs <app>` shows one app's calls.

## Install and start

**`hewn doctor`: "Install: Hewn's own code doesn't build"** (for example `Could not resolve "zod/v3"`)
The install is incomplete or damaged. Install again (`curl -fsSL https://hewn.tools/install.sh | sh`, or `npm install -g @hewntools/cli`), then `hewn service restart`. In a checkout of the source, `npm ci`.

**`` version `GLIBC_2.28' not found ``** (from `node`, `npm` or `claude`)
The Linux is too old: Ubuntu 18.04 or similar. Node 24 and Claude Code need glibc 2.28 or newer (Ubuntu 22.04 or newer).

**Claude Code's installer hangs, or a tool dies with "Illegal instruction"** (in a VM)
The VM's CPU type hides features the binary needs. On Proxmox: Hardware → Processors → Type `host` (or `x86-64-v3`), then stop and start the VM (a reboot from inside isn't enough). Also check memory (`free -h`: 2 GB or more).

**`hewn: command not found`**
The installer put `hewn` in npm's global bin or in `~/.local/bin`, and printed which. Add that folder to your `PATH` (it printed the line to add), or run the install again.

**The service is installed but not running**
- macOS: `launchctl print gui/$(id -u)/tools.hewn.hewn | head -30`
- Linux: `systemctl --user status hewn` and `journalctl --user -u hewn -n 50`

The cause is usually in `<home>/logs/hewn.log.crash`.

**`hewn service stop` or `uninstall` fails**
On WSL the usual cause is the bus below. Fix that, then run the command again.

**`hewn open` doesn't open a browser** (WSL, a server, an SSH session)
It prints the link when it can't open one. On WSL it uses `wslview` if installed, else Windows' URL handler (`rundll32.exe url.dll,FileProtocolHandler`). `hewn open --print` only prints the link: on the public URL when one is set (with a QR code for a phone), else this machine's (`--local` forces that). The link signs whoever opens it in to Hewn as you, once, within 2 minutes. `hewn open <id> --print` does the same and lands on that app's page.

**Can't sign in from the phone / "Sign in with a passkey" fails**
The [passkey](remote-access.md#4-sign-in-then-add-a-passkey) must have been added on the current public URL (`hewn url`): passkeys made for an old address stop working. Sign in with `hewn open --print` on the server and add one again.

"Passkeys need the public URL over HTTPS" means the page isn't on `https://` (check the reverse proxy).

**"Reload to open Hewn, and if this comes back, allow cookies for this site." / "didn't keep the Hewn cookie"**
You're signed in, but the page came from a link Hewn doesn't follow, or the browser didn't send Hewn's cookie when it opened the page, or didn't keep it after you signed in: a privacy setting or an extension can do the last two. Reload, and if the message comes back, allow cookies for Hewn's address.

If the page loads but every request is refused, check that the proxy keeps the `Host` header and points at the public listener (port + 1), not the local port (see [remote access](remote-access.md)).

**WSL: "Failed to connect to bus"**
- systemd isn't enabled: add `[boot]` and `systemd=true` to `/etc/wsl.conf`, run `wsl --shutdown` from Windows, and reopen your distribution.
- systemd is enabled, but WSLg mounted its own `/run/user/<uid>` over systemd's, hiding the bus (`ls /run/user/$(id -u)/bus` finds nothing). Hewn keeps running, but nothing can control it. `sudo systemctl restart user@$(id -u).service` fixes it until the next start.

**Hewn doesn't start where Unix sockets aren't allowed**
Hewn runs as two processes, and they reach each other over Unix sockets in Hewn's folder. Some machines refuse those: a locked-down container, a sandbox. There, set `HEWN_CHANNEL=ports` (for `hewn serve`, or when you run `hewn service install`, which keeps it), and the two use two local ports on `127.0.0.1` instead. `hewn status` says "local ports" then. A folder too deep for a socket gets the ports too: a socket's path can be at most 103 bytes on macOS and 107 on Linux.

The sockets are safer: their folder is open to you alone, and a port can be reached by any program on the machine. Each call between the two still needs its token, but while one of the two restarts, another program could take its port and get the calls sent there. Use the ports only where the sockets can't be made. See [the threat model](threat-model.md).

**Port 7717 is in use**
Another Hewn is probably running: `hewn doctor` says "something answers on port 7717, but not as this home's Hewn", or that this home's `supervisor.json` is left from a Hewn that stopped. Right after a restart, run doctor again first. Choose another port: `HEWN_PORT=7727 hewn service install`. If doctor says instead that this home's workerd from a stopped run still answers, it isn't another Hewn: `hewn service start` (or `hewn serve` in a terminal, if you don't run Hewn as a service) stops it and starts again. The tunnel listener uses the next port (7728). If something else holds the tunnel port, `hewn serve` stops with "workerd did not start" instead of staying up without it: free the port or choose another.

**`hewn service install` or `hewn setup` says Hewn is running, but not as a service**
A Hewn for this home runs in a terminal (`hewn serve`), and the service would start a second one on its port, which can't start. Stop the one in the terminal first (Ctrl-C there), then run `hewn service install` (or `hewn setup`) again. `hewn service install --force` installs the service anyway. When it says something answers on the port instead, another Hewn or another program holds it: stop it, or choose another port as above.

**Hewn won't start: "this Hewn home holds … stored secrets but its secrets key isn't …"**
The home holds secrets, and their key isn't where Hewn keeps it: the home was moved to another folder, restored on another machine, or its key file is gone. Hewn won't make a new key over them, as that would leave them unreadable. Bring the old key back ([Moving to a new machine](data.md#moving-to-a-new-machine)) and start Hewn again. If the key is lost for good, `hewn secrets-key new --yes` makes a new one, and each app asks for its secrets again.

**Hewn won't start: "the secrets key handed in isn't this home's"**
The key in `HEWN_SECRETS_KEY_FILE` opens none of the secrets the home holds, or the home was started with another key. Hand in the key they were stored with. If this key is meant to be the home's new one (a backup tried somewhere new, say), run `hewn secrets-key new --yes` with it handed in, and each app asks for its secrets again. In Docker, see [Hewn in Docker](docker.md#the-key).

**Hewn won't start: "HEWN_SECRETS_KEY_FILE … is in the Hewn home" or "… can't be read"**
Keep the key file outside the Hewn home, where its data and backups would hold it. It must be readable by the user Hewn runs as, and by no one else: `chmod 600` it.

**Hewn in Docker doesn't start**
`docker compose logs --no-log-prefix hewn` says why, and [Hewn in Docker](docker.md#when-it-doesnt-start) says what to do.

**Hewn keeps restarting: "can't store the secrets key with secret-tool: … Could not connect"** (WSL, a server)
Hewn 0.4.0 used `secret-tool` (from `libsecret-tools`) even with no keyring to talk to. Upgrade, or remove it or tell Hewn to use its key file, then restart:

```sh
sudo apt remove libsecret-tools    # or: set HEWN_KEY_SOURCE=file for the service
hewn service restart
```

Your key stays in `~/.hewn/master.key` and your secrets keep working.

## Sandbox (Linux)

**"bubblewrap isn't installed"**: `sudo apt install bubblewrap`. `hewn serve` says this and exits when bubblewrap is missing, as `hewn doctor` does. In a minimal container, install it there too. `hewn serve --no-sandbox` runs workerd without the sandbox.

**bubblewrap is installed but fails** (`setting up uid map: Permission denied`)
Ubuntu 24.04 restricts unprivileged user namespaces through AppArmor, and its bubblewrap package doesn't allow them. Give bwrap (only) its own profile:

```sh
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

Then `hewn service restart` and `hewn doctor`. The blunt alternative allows user namespaces for every program: `echo 'kernel.apparmor_restrict_unprivileged_userns=0' | sudo tee /etc/sysctl.d/60-userns.conf && sudo sysctl --system`.

## Building

**"Claude Code is not signed in"**: run the command it shows (`hewn builder sign-in claude`, with `HEWN_HOME=…` in front when Hewn runs with a home of its own) in a terminal on the machine that runs Hewn, once ([how each builder is signed in](models.md#how-each-builder-is-signed-in)). Then retry the build, or send your message again: the error goes once a later message gets a reply.

**"The Claude Code sign-in stopped working"**: the sign-in ended (it expired, or it was signed out elsewhere). Sign it in again the same way.

**"The Claude Code keychain is damaged"** (macOS): the keychain or its password isn't intact. Sign it in again the same way, which makes the keychain afresh.

**"The Claude Code keychain folder holds files from elsewhere"** (macOS): Hewn keeps Claude Code's sign-in in a keychain of its own, in Hewn's home, and won't make, open or remove anything in that folder it can't tell is its own. `hewn builder sign-in claude` says which folder: look at what's there, move it away yourself, then sign in again. "The Keychain didn't answer" is passing: try again in a moment.

**"A run that renewed the Claude Code sign-in stopped partway"**: a run stopped partway through renewing Claude Code's sign-in, and Claude Code takes the renewal over within a minute or two. Try again then.

**"It isn't clear whether the sign-in took"** (or `hewn builder status`: "can't tell"): asked whether it's signed in, Claude Code didn't answer yes or no, and what it said instead is in brackets. Run `hewn builder status` to ask again. If it still can't tell, `hewn doctor` checks Claude Code and its sandbox. If it says not signed in, sign in again the same way.

**"Builder isn't logged in"** (Codex or OpenCode): `codex login`, or `opencode auth login`. Then check Settings › AI, or run `hewn doctor`.

**"Anthropic refused your Anthropic secret from Settings › AI"**: Claude Code [runs on your secret](models.md#runs-on), and Anthropic said no. Replace the secret under Models, or set Runs on to Your sign-in.

**"This Claude Code no longer lets builds use its sign-in"** (and `hewn doctor`: "Claude -p … would fail"): a Claude Code update changed `claude -p` so it no longer uses a sign-in. Keep the Claude Code version you had until a Hewn update handles it, or set Runs on to Your Anthropic secret.

**"Claude Code started with tools Hewn doesn't give it"** (or "… didn't say which tools it has"): Hewn names every tool Claude Code may use, and a run that starts with any other, or doesn't say, is stopped before it does anything. A Claude Code update can change that. Check for a Hewn update, or pick another builder under Settings › AI.

**`hewn doctor`: "… doesn't run in its sandbox"**
On macOS a builder's sandbox allows only what that builder was seen to need. A new version of Claude Code, Codex or OpenCode that needs something more fails there, and so do its builds. Update Hewn (a newer one may allow it), or pick another builder in Settings › AI until it does. The line also says when a build's sandbox can't reach the internet, or can reach it or this machine without Hewn.

**`hewn doctor`: "Builder sandbox: the Hewn folder's path is too long for the socket a run reaches the internet through"**
On Linux a build, and the box where you ask for an app or a change, reach the internet through a socket in their own folder, and a socket's path can be at most 107 bytes. With Hewn's folder that deep they have no internet, so they can't reach their model either: builds fail, and each build's log says why, as does the box. Move Hewn's folder to a shorter path (`HEWN_HOME`, 53 characters or fewer).

**A build says "Hewn's builder sandbox reaches public addresses only"**
A build reaches the internet through Hewn, and only public addresses: not this machine, your network or a name that points there (a local model server's port in your OpenCode config is the one exception). A package registry or git server on your network isn't reachable from a build, nor is the internet through a proxy of your own (a company's): Hewn connects directly.

**"Codex's sign-in runs out within the hour"** (or "OpenCode's anthropic sign-in runs out within 20 minutes")
A Codex or OpenCode build gets a copy of your sign-in without what renews it, so it doesn't start when the sign-in runs out too soon (an hour for Codex, 20 minutes for an OpenCode provider you signed in to with your account). Use that CLI yourself once, any prompt: it renews its sign-in. Then try the build again. OpenCode can only be checked when the build names its model (Settings › AI). With OpenCode's own choice the build starts anyway.

**"Codex's sign-in was renewed while this build ran … carrying on with the current one"**
Using Codex (or OpenCode) yourself while a build runs can renew your sign-in, which ends the copy the build had. The build then takes a copy of your current one and carries on where it was, at most twice. There's nothing to do. When Hewn can't get a fresh copy ("… renewed or ended while this build ran, and Hewn couldn't get a fresh copy"), your sign-in itself ended: use that CLI once to sign in, then retry the build. The intake says the same while it answers you, and asks again by itself when it can.

**A command in a Codex build can't find a file or folder of yours**
A build sees the system's folders, the programs on its PATH and its own folders, nothing else of the machine: nothing else of your home, `/srv`, `/mnt` or another disk. What an app needs from you goes in the request (attach it in the chat), not a path.

**A tool you linked with `npm link` doesn't work in a Codex build**
A build may run a program on your PATH, but not read the project folder a link in your home points into (its other files, an `.env`). Install the tool (`npm install -g`) rather than linking it, for Codex to use it.

**A command in a Codex build can't find `node` or `npm` (or another tool you installed with a version manager)**
A build can start what's on your PATH, but not reach into a version manager's own folder in your home, where its shims lead (Volta's `~/.volta`, asdf's, mise's, pyenv's, rbenv's), nor Rust's `~/.cargo` and `~/.rustup`: those don't work in a build. nvm's Node versions and their global tools do, and so do tools installed with pipx or uv. Point Codex at a tool installed outside your home folder, or with one of those.

**A command in a Codex build says "openpty: Operation not permitted"**
A build gets no terminal (the sandbox can't tell one of its own from your other terminal windows), so a program that needs one (`script`, `expect`, an interactive prompt) doesn't run there. Codex runs its commands without one.

**"opencode said nothing for 3 minutes, so Hewn stopped it (it never started)"**
OpenCode sometimes never gets going (seen with 1.18.18, mostly when a model it can't resolve is involved). Hewn stops it after three silent minutes instead of waiting the whole build out. Retry the build. If it keeps happening, check that the model in Settings › AI is one `opencode models` lists.

**"no activity for 15 minutes"** in a build's log
The builder did nothing (no output, no file written) for 15 minutes. Before it stops one, Hewn looks through the workspace for a file written since, so a machine slow to report writes doesn't stop a builder that's working.

- If it had been working, Hewn resumed it where it was (the log says "; resuming") and the attempt goes on.
- If it never did anything, it hung from the start, and the attempt failed: retry it, and if it keeps happening, check the builder's sign-in and the model in Settings › AI.

To give a slow builder longer, set `builderIdleMinutes` in `platform.json`.

**"intake took longer than 15 minutes, so Hewn stopped it"**
The talk before a build (the [intake](concepts.md#hewns-two-jobs)) had no answer after 15 minutes, which usually means it hung (a dropped connection, a stuck sign-in). Send your message again. If it keeps happening with a long brief, pick a faster model or a lower effort in the chat box's model menu.

**A build fails**
The build says why (the failing test, the invalid manifest, the error on its page), with its log, and offers **Ask builder to fix**. When the builder itself is unavailable (signed out, out of usage), the build stops instead of retrying.

**`hewn.log`: `error: … disconnected: write(): Broken pipe` (or `Connection reset by peer`) right after you cancel a build**
Harmless: the build's page closed its live log as the cancel answered while Hewn was still writing the log's last lines. Since 0.4.13 a cancel answers only once the live log has ended: with its last lines, or, if the build takes more than 2 seconds to stop, without them (the build's page shows the cancelled build either way).

**"Model not available: … isn't available (…). Pick another model"**
The model you pinned for building won't run. The brackets carry the agent's reason (retired, misspelled, not on your account, or OpenCode's free tier no longer serving it). Nothing was built. Pick another model, or a family that follows the newest ([Models](models.md#building-tools)), and retry.

**An agent's build fails with "the owner doesn't let agents ask for …"**
The agent asked for a model you haven't allowed. Tick it under **Agents may ask for** in Settings › AI, or let the agent leave the model out (your choice is used then).

**"Visual check: no Chromium-based browser"**
Built UIs aren't rendered before promotion. Install one: `npx playwright install chromium-headless-shell` (on Linux and WSL, `npx playwright install --with-deps chromium-headless-shell`).

**A widget fits on one machine and is cut off ("the content doesn't fit") on another**
The check measures widgets in Arial's widths, a little wider than SF, so the verdict is the same on any machine that has Arial or a font cut to its widths. macOS and Windows have Arial. On Linux, install Liberation Sans (`fonts-liberation`, which `npx playwright install --with-deps` brings) or Arimo. Without any of them, the check gives no verdict on what follows from where text ends: whether content is cut off or scrolls, whether a tap target is big enough, and whether the icon's corner is free. The build's log says "the widgets' fit, tap sizes and icon corner aren't measured: this machine has none of Arial, Liberation Sans or Arimo (on Linux, install fonts-liberation)", and the rest of the check runs.

**"Visual check: the browser … doesn't keep WebRTC to itself"**
The browser lets a page's WebRTC reach the network, often because of a policy on this machine (an organisation's Chrome or Edge settings). Hewn skips the check rather than run an app's page that way. Install Playwright's headless shell, which Hewn uses first: `npx playwright install chromium-headless-shell`.

**"Visual check: the browser didn't start … Hewn runs as root"**
Chromium won't start as root with its sandbox on, which is usual in a container. Hewn doesn't turn the sandbox off by itself. If the container is the boundary you rely on, point `HEWN_BROWSER` at a small wrapper that adds the flag, and restart Hewn:

```sh
#!/bin/sh
exec /path/to/chrome-headless-shell --no-sandbox "$@"
```

Better still, run Hewn as a user other than root.

**"Visual check: the browser didn't start: Remote debugging pipe file descriptors are not open"**
The browser was told to use a pipe to Hewn and didn't get it. Since 0.4.17 Hewn holds a pipe to the check's browser, so that the browser quits when Hewn is gone. A `HEWN_BROWSER` wrapper has to pass its open files on to the browser, as a shell script that ends in `exec … "$@"` does. A wrapper that closes them gets this message, and the check is skipped.

**Headless browsers left running, or `hewn-browser-…` folders left behind**
Before 0.4.17, a Hewn that was killed, or ended by a timeout, during a visual check left the check's browser running, and the browser's profile folder (`hewn-browser-…`) stayed. Since 0.4.17 the browser quits when the Hewn that started it is gone. A check that ended normally could leave its folder too, when the browser's helper processes were still writing to it. Since 0.4.17 the check removes it once they are gone, trying for up to three seconds, and a folder that stays after that goes as described below.

- **In `tmp` in Hewn's data folder:** a running Hewn keeps the folders here, and cleans only here. It empties `tmp` when it starts, and each check removes a folder whose browser is gone, once nothing was added to that folder for a minute. It leaves out the folders of the browsers it has open itself.
- **In the system's temp folder:** a running Hewn never looks here. The folders are from a Hewn before 0.4.13, which kept them here, or from Hewn's own tests in a checkout. Remove them by hand. `pgrep -fl hewn-browser-` lists the browsers that still run: stop those with `kill` and the number it shows. Once it lists none, delete the folders: `rm -rf "${TMPDIR:-/tmp}"/hewn-browser-*`.

<a id="tools"></a>

## Apps

**An app's call gets "egress denied: … is not in this capability's approved hosts"**
The app tried a site it wasn't built to reach, so Hewn blocked it. Its Info page lists the site under **Allowed to**, with how often it tried today. **Allow…** saves a new version of the app that declares that one site, so its next call reaches it. Going back to the version before undoes it. If the site should be one you choose, ask for a setting instead (**Change it** on Info). See [An app's page](using-hewn.md#a-tools-page).

**A call fails with "timed out (call chain deadline)", or "stopped: … ran past its deadline"**
A call chain has 30 seconds (a widget 15), and past that the call is stopped, code and all. Other calls running on the same app then stop with it and say which call ran out of time. An app with long work should do part of it per call ([Writing an app](../spec/tools.md#runtime)): **Ask builder to fix this** on the failed call.

**A call fails with "… tried to use too many values in one step"**
The app's code put more than 100 values into one database statement, the most one takes: saving a long list in one go, say. It's a fault in the app's code, not in its data, and the data it had is still there. **Ask builder to fix this** on the failed call: the builder saves the rows one at a time, or in smaller groups ([Writing an app](../spec/tools.md#ctx)).

**A build or a call fails with "Hewn's apps stopped (Network connection lost.)"**
The connection to Hewn's apps process broke before it answered. If the apps were restarted just then (`hewn.log` says why, a line or two before), that's the cause: try again.

Otherwise a kept-alive connection closed as the request went out on it. Hewn sends such a request once more when it only reads an app's data, or copies or drops it. A call that runs an app's operation, a migration or a load of rows isn't sent twice, since it may already have run: that one can still fail this way, rarely, and trying again works.

**"Suspended: it worked for more than 10 seconds without a pause 3 times within an hour"**
An app whose code never lets go (an endless loop) holds up all your apps: Hewn restarts them after 10 seconds (a call may not work longer than that without a pause), and calls and builds running then fail. The web client and agents' connections keep answering.

The app that was running gets `ERROR stalled: …` in its log (`hewn logs <id>`) and in [Activity](using-hewn.md#activity). Apps only waiting at the time are listed as held up, not blamed.

An app named 3 times within an hour is suspended: its calls, [schedules](concepts.md#schedules) and widgets are refused until you **Resume** it (or `hewn resume <id>`), or **Ask builder to fix**. Schedules refused meanwhile don't count as failures.

**`hewn doctor`: "the apps restarted 2× (an app stuck in a loop, or a crash)"**
The apps' process was restarted that many times since Hewn started: an app held it (Activity names the app, as above) or it exited ("tools: workerd exited" in `hewn.log`). `hewn status` shows `restarts: Hewn 0, apps 2`. Hewn's own restarts restart the apps too. If they keep restarting with no app named, open an issue with those lines from `hewn.log`.

On Linux, Hewn before 0.4.13 could leave one sandbox with its `workerd` running for each restart of its apps: in `ps -o pid,ppid,rss,args -C bwrap,workerd`, a `bwrap` whose parent is 1, with a `workerd` under it. Stop that `bwrap`, or reboot. Hewn looks for those itself at each start (from `/proc` on Linux, so a server without `ps` is fine).

**`hewn.log`: "workerd unresponsive for 21s; restarting it (restarted again before it answered for a minute: the next restart waits for 40s without an answer)"**
Hewn's own process didn't answer its health check for more than 10 seconds, so it was restarted (the first time, the line ends at "restarting it"). On a machine short of CPU, each restart before Hewn has answered for a minute doubles the wait before the next one, up to 2 minutes. If these lines keep coming, the machine needs more CPU, or something else on it is using it.

**A build fails with "It worked too long without a pause"**
An operation worked for more than 10 seconds without a pause in its tests, its [sample data](sharing.md#sample-data) or its page, so Hewn restarted its apps. The failure names the operation and what it ran on ("`import_feed@1` worked for more than 10 seconds without a pause, on test 'big feed'"). Builds that failed before 0.4.13 say "Its code kept Hewn's apps from responding". The build isn't tried again by itself: it would do the same. **Ask builder to fix** puts that in the change panel's box, for you to send.

## Agents

**An agent can't connect, or keeps asking to sign in**
Check the **[Inbox](using-hewn.md#the-inbox)** in the web client (or `hewn agents pending`) for a request waiting for you. Requests expire after 15 minutes. Run `hewn setup` again for Claude Code, Codex or OpenCode.

**Connect an agent (web) waits forever at "signs in"**
The agent couldn't open a browser (WSL, or Hewn running as a service with no desktop session). Use **Open the sign-in page** in the dialog when it appears. Otherwise run the sign-in in a terminal yourself: `claude mcp login hewn`, and approve it in Hewn. It gives up after 15 minutes.

**claude.ai or ChatGPT doesn't think of Hewn**
Add the Hewn pointer to its instructions (see [Connecting agents](agents.md)).

**claude.ai stopped working after a restart**
A quick tunnel gets a new address when it starts. Check `hewn tunnel status`, and update the connector. Use a named tunnel for a stable address.

**The public address doesn't answer** (`hewn doctor`: "Cloud agents: … doesn't answer from this machine")
Doctor asks your public address for MCP's sign-in metadata (`/.well-known/oauth-protected-resource/mcp`), from the server itself. Check that the proxy or tunnel is running (`hewn tunnel status`), that the name's DNS points at it (`hewn url` shows the record), and, with `HEWN_PROXY_SECRET`, that the proxy sends the secret. If the address works from another network, this machine may just not reach itself by that name (a router without NAT loopback). See [Using Hewn from anywhere](remote-access.md).

**OpenCode doesn't offer the model you expect**
Hewn lists what `opencode models` lists: the providers you're signed in to (`opencode auth list`), those in `~/.config/opencode/opencode.json`, and its free tier. A model from your own `opencode.json` under a project folder isn't there: Hewn runs OpenCode with your global config only.

## Data

**Restore a backup, move to a new machine, or bring back secrets after a restore:** see [Your data](data.md).

**Deleted an app by mistake:** Settings › Data › Deleted apps › **Restore** (data included), or `hewn restore <id>`.

**A new version broke something:** **Versions** in the app's menu › **Details** on the one before › **Restore…**, or `hewn rollback <id>`.

## Reporting

See [SECURITY.md](../SECURITY.md) for security problems. For anything else, open an issue on [GitHub](https://github.com/hewntools/hewn/issues) with `hewn doctor`'s output, and the relevant lines from `hewn.log`.
