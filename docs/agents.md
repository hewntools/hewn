# Connecting agents

Agents connect to Hewn over MCP and sign in with OAuth. Each one shows up in Hewn as a request with a short code. You check that the code matches the one in the agent's browser window, choose what it may do, and approve it. No token is written into an agent's config, and you can disconnect an agent at any time: it's cut off on its next call.

You can approve in three places:
- the web client: the **[Inbox](using-hewn.md#the-inbox)**, on the right of the top bar
- the terminal: `hewn agents pending`, then `hewn agents approve <code>`
- inside `hewn setup`, which asks you right there

How each kind of agent connects:

| Agent | How it connects | Needs a public URL or tunnel | Gets the Skill |
| --- | --- | --- | --- |
| Claude Code, Codex, OpenCode on the same machine | `hewn setup` ([below](#claude-code-codex-and-opencode-on-the-same-machine)) | no | yes, with setup |
| claude.ai, Claude Desktop, ChatGPT | a custom connector ([below](#claudeai-claude-desktop-and-chatgpt)) | yes | through `hewn_docs` |
| Any other MCP client | streamable HTTP and OAuth ([below](#any-other-mcp-client)) | only from another machine | through `hewn_docs` |

![The request sheet for Codex: the scopes it asked for (see your apps, use them, make new ones, change existing ones), each with a switch, Only some apps, its name, the code to check, and Decline or Approve](images/agent-approval.png)

## Claude Code, Codex and OpenCode (on the same machine)

```sh
hewn setup
```

On a new install it first offers to run Hewn in the background, and it ends with Claude Code's sign-in for builds and Home, where Get started is ([Setup](quickstart.md#start-it)). For the agents alone: `hewn setup --agents claude-code,codex,opencode`.

Or, in the web client: **Agents › Add… › An agent that uses your apps**. Each one is set up like this:
- **Claude Code:** Hewn is registered (`claude mcp add … hewn http://127.0.0.1:7717/mcp`), then signed in (`claude mcp login hewn`).
- **Codex:** a pointer is added to `~/.codex/AGENTS.md` (Codex needs it to think of Hewn), then `codex mcp add hewn --url …` signs it in.
- **OpenCode:** Hewn is registered in its global config (`opencode mcp add hewn --url …`, in `~/.config/opencode/opencode.json`), a pointer is added to `~/.config/opencode/AGENTS.md` (OpenCode reads that, not the server's own description), then `opencode mcp auth hewn` signs it in. If you had no `~/.config/opencode/AGENTS.md` before, OpenCode now reads it instead of `~/.claude/CLAUDE.md`: move any rules you kept there.

Each one also gets the Skill **build a Hewn app** ([Apps an agent writes itself](building-apps.md#apps-an-agent-writes-itself), [source on GitHub](https://github.com/hewntools/hewn/tree/main/skills/build-a-hewn-app)): Claude Code in `~/.claude/skills/build-a-hewn-app/`, Codex and OpenCode in `~/.agents/skills/build-a-hewn-app/`. Setup and `hewn upgrade` keep it matching your Hewn, and remove its folder under its old name, `build-a-hewn-tool`, where an older Hewn put it. Your other skills aren't touched. After an upgrade, the Hewn block in `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.config/opencode/AGENTS.md` is rewritten as Hewn starts, so it names the Skill as it is now.

Afterwards, start a new session of the agent to use the apps.

Running Codex with no one there to approve (`codex exec`)? It refuses the Hewn MCP tools that aren't marked read-only: it can check an app it writes, but not get the pack or hand the app over, and it can't record anything in your apps. To let it use them, add this to `~/.codex/config.toml`:

```toml
[mcp_servers.hewn]
default_tools_approval_mode = "approve"
```

That approves every Hewn tool for that Codex, not just these: cancelling a build and running your apps' operations too. An operation marked **destructive** still [waits for you](#what-agents-can-do) to allow it in Hewn. Cancelling a build doesn't.

The same agent can also [build your apps](concepts.md#hewns-two-jobs). The last step of connecting it offers that, or choose later in Settings › AI.

## claude.ai, Claude Desktop and ChatGPT

Cloud agents can't reach `127.0.0.1`: they need Hewn on an address the internet can reach. Claude Desktop is one of them: its connectors are reached from Anthropic's cloud, even with Hewn on the same Mac.

No address of your own, and no tunnel to keep up? [Hewn Cloud](https://hewn.tools/?source=docs-tunnel#cloud), the hosted version, has one for every agent. It's an invite-only alpha: invites go out in small waves, to people on the waitlist, and the price isn't set yet.

**The easy way: your public URL.** If Hewn runs on a machine that's always on, follow [Using Hewn from anywhere](remote-access.md) first. You get one address for everything (`https://hewn.example.com`), and the connector address is `https://hewn.example.com/mcp`. It stays the same across restarts.

Then:

1. **claude.ai or Claude Desktop:** Settings → Connectors → Add custom connector. **ChatGPT:** Settings → Connectors → Create (developer mode). Paste the `/mcp` address, and leave the OAuth client fields empty.

   Claude Desktop and the Claude mobile apps use the same connectors as claude.ai: add Hewn once, on claude.ai or in Claude Desktop, and it shows up in all of them. The mobile apps can't add one.
2. Connect. The page asks you to approve it in Hewn: check the code, and approve.
3. **Tell it to look in Hewn.** Cloud agents don't use the server's own instructions, so add the pointer to claude.ai's Settings → Profile (personal preferences), or ChatGPT's custom instructions. The web client has it ready to copy (Agents › Add… › claude.ai or ChatGPT):

   ```
   ## Hewn
   My personal data and apps (e.g. activity logs, trackers) live in the `hewn` MCP server.
   When I ask about myself, my activities or my records, look there first: search for the Hewn app that keeps them, and use it.
   ```

<a id="without-a-public-url-a-tunnel"></a>

### Tunnel

To try a cloud agent without setting up a domain, `hewn tunnel start` opens a tunnel to a separate listener. There, only MCP, the sign-in pages and [share links](sharing.md#links) answer: never the web client, app UIs or admin. Requests there are rate limited and logged.

1. Install `cloudflared` (`brew install cloudflared` on macOS, or [Cloudflare's packages](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) on Linux).
2. `hewn tunnel start --quick`. It prints an `https://….trycloudflare.com` address and the connector address, `…/mcp`.
3. Add the connector as above.

A **quick tunnel** gets a new address every time it starts, including when Hewn restarts, and you then have to update the connector. For a stable address without a reverse proxy:
- **Named cloudflared tunnel** (a Cloudflare account and a domain):
  1. `cloudflared tunnel login`
  2. `cloudflared tunnel create hewn`
  3. `cloudflared tunnel route dns hewn hewn.example.com`
  4. `hewn tunnel start --cloudflared hewn --hostname hewn.example.com`
- **Tailscale Funnel:** `hewn tunnel start --tailscale` (Funnel must be enabled for your tailnet). This way isn't tested yet.

The tunnel runs with Hewn and comes back when Hewn restarts. `hewn tunnel status` shows it, and `hewn tunnel stop` closes it.

## Any other MCP client

Add Hewn as a **streamable HTTP** MCP server at `http://127.0.0.1:7717/mcp`, or through the tunnel. It signs in with OAuth (dynamic client registration and PKCE), and you approve it. Clients that only support static bearer tokens can't connect.

<a id="what-agents-can-do"></a>

## Scopes

When you approve an agent, you choose its scopes. You can narrow what it asked for, never widen it:

| Scope | Lets it |
| --- | --- |
| See | list your apps and read their [contracts](concepts.md#tools) |
| Use | call operations |
| Make | make new apps: write them itself, or ask Hewn's builder |
| Change | change existing ones, the same two ways |
| Read your inbox | see what waits for you in your Inbox, with a link to each item in Hewn. It can't approve or change anything there |

**Read your inbox** lets an agent tell you "3 things wait for you" and where. Approving stays with you. An agent that may use every app reads your whole Inbox, which names every app and your other agents. Every agent is offered it, switched off: you turn it on when you approve the agent, or later under **Agents**. `hewn agents approve` without `--scopes`, and `hewn setup --yes`, leave it off.

You can also limit it to **some apps**. Later, click the agent on **Agents** to turn scopes off and back on, within what you approved, or to disconnect it. Each switch there takes effect at once. **Done** closes the sheet, and what you changed is on **Agents**. To give it a scope it didn't ask for, disconnect it and let it ask again.

An agent you limited to **some apps** reads only what waits about those apps in your Inbox. For the rest, it gets only how many of each kind there are, and never another app's name. On its own apps' rows it still sees who asked: another agent that wants to run a schedule there, or whose change waits for you. Where a row about its app names an app it may not use (one its app wants to read), the row says "another app" instead.

With **Read your inbox**, an agent can build a notifier:

- a badge in a browser toolbar or a tray icon that shows how many things wait for you, and opens each in Hewn. An agent limited to some apps opens what's about its apps, and Home for the rest
- a morning brief that starts with what waits for you
- a check every minute that costs next to nothing: the agent sends the `etag` of its last answer, and the answer is only `unchanged` until something changes (see [`inbox_list`](../spec/agents.md#what-waits-for-the-owner))

**Which agents can use an app** is also on the app's page, under **Agents**: a switch for each agent, which takes effect at once. On **Agents**, each agent's line sums it up: one app by name ("only Running Log", "every app except Aurora Watch"), and more as how many ("only 3 apps"). Turning **Only some apps** on or off, or disconnecting the agent, resets those switches.

**New apps and changes** (on the same sheet): **Checking required** (the default), where everything it makes or changes waits for your approval, or **Auto Mode**, where it goes live once the automated checks pass and only new access, new settings, new connections, changes to connections and changes to apps with HITL operations wait for you. Choosing Auto Mode doesn't let go what already waits for you: it stays in the Inbox until you decide. See [Your approval](building-apps.md#your-approval).

Once **New apps and changes from agents** is set in Get started, the sheet where you approve a new agent asks this too. It starts from that answer, or from its own mode for an agent that connects again. Change it there before **Approve**. **Approve** in a terminal (`hewn agents approve`) doesn't ask, and a new agent starts as Checking required.

Whatever their scopes, agents can't approve [grants](concepts.md#grants) or secrets, enable [schedules](concepts.md#schedules), or manage other agents. Those are yours.

When an agent calls an operation marked **destructive**, it waits until you allow it (once) in Hewn: a banner shows on every page until you answer, and steps aside while an Inbox sheet is open. The sheet for the call shows every field it sends, a field sent empty as "empty". The agent waits for you up to about 25 seconds. If you haven't answered by then, it's told to ask you and call again with the same input once you've allowed it.

An operation tagged **HITL** acts in your name, such as posting an issue on GitHub or deleting a person from Gift Ideas. It runs at once only when you start it yourself: **Run** on the page of the app in Hewn, the CLI, or a button on the page of the app, which asks you first in Official Apps. A HITL operation of another app that the app may use runs from that button too. Every other call to it waits for you, each time: a call from an agent, or a schedule that reaches it. A HITL call inside a HITL call you allowed runs on that yes, and one inside a call you started runs at once. Two HITL calls side by side in a call from an agent or a schedule are asked for one by one when that call isn't HITL. For a post from Hewn Feedback, the app asks first on its own page, with the subject and the text, and **Post** there posts the issue. Only the input you approved runs: an agent's call changed after your yes waits again. A hitl operation can't be scheduled.

When you press **Allow once** on a HITL call after the agent stopped waiting, the call runs then, once, with what you saw, and a toast says it ran. The agent gets the result when it calls again with the same input within 30 minutes, and after that a call is a new ask. Later than that, the agent is told to read the app's log first and ask again only if the call didn't run, so a late **Allow once** doesn't run it twice. It runs as the call from the agent would have, so a destructive call it makes on the way that isn't HITL waits for you too. Allow that one within about 25 seconds, or the call stops there and the agent asks again. It doesn't run if the app changed after the agent asked. A HITL call that already ran on your yes doesn't run again when you allow another HITL call in the same call from the agent late. You aren't asked for it again either.

<a id="what-agents-see"></a>

## MCP tools

Agents get a small set of MCP tools, to:

- list your apps and read their operations
- call an operation
- ask for a new app or a change, or write one itself ([Building apps](building-apps.md#apps-an-agent-writes-itself))
- follow a build
- propose a schedule
- ask for access
- read what an app printed during its last calls ([below](#a-tools-log))
- tell you what waits for you in your Inbox (with **Read your inbox**)
- show an app's [widget](using-hewn.md#home) right in the chat ([below](#widgets-in-a-chat))

The apps an agent sees include your connections, and an agent calls the operations of a connection as it calls those of an app, under the same rules: its [scopes](#what-agents-can-do), your approvals, and a confirmation from you for each [HITL](#what-agents-can-do) call.

Every agent can also read these docs (`hewn_docs`): ask one how something in Hewn works, and it answers from these pages instead of guessing. The full list is in [the agent spec](../spec/agents.md).

When your apps change (one is added, switched off for an agent, or ready at last), a connected agent hears of it at once and lists them again. On a Hewn that may be suspended when idle ([run for someone else](remote-access.md#running-hewn-for-someone-else-hewn_hosted)), it hears the next time it lists the apps or connects instead: there, no connection to agents is kept open.

Since Hewn 0.5.0 the MCP tools for your apps are named `apps_list` to `apps_logs`, where they were `capabilities_list` to `capabilities_logs`. An agent that still calls an old name gets the same answer as before until Hewn 0.6.0, with a note to use the new name. If you allowed an old name in an agent's own settings, allow the new one too: a Claude Code permission such as `mcp__hewn__capabilities_invoke` doesn't cover `mcp__hewn__apps_invoke`. A rule for all of Hewn (`mcp__hewn`) covers both.

### Widgets in a chat

Ask an agent to show a widget ("show my reading list"). In an app that supports MCP Apps, such as Claude or ChatGPT, the widget appears in the chat. In any other app the agent gets the widget's words as text.

- **What you see:** the widget as it is on Home. A card is drawn by Hewn. A widget its app draws shows in the app's own look. Either shows at the largest of its sizes unless the agent asks for another of its sizes.
- **What the model reads:** the widget's plain words. An app's drawing goes to the widget's page in the chat, never to the model.
- **A button or a tap** runs as that agent, under what you allowed it. One that deletes or can't be undone waits for you in Hewn, as any such call by an agent does. A part that opens the app's page on Home does nothing in a chat. When the chat app refuses a tap's call, or you stop it in Hewn, the widget says so in a line under it and stays as it was, and so does one that ran and couldn't be drawn again.
- **The same rules as on Home:** nothing in it loads from an outside address.

<a id="a-tools-log"></a>

### An app's log

An agent with **Use**, **Make** or **Change** can read what an app printed during its last calls (`apps_logs`): the log you see in [Activity](using-hewn.md#activity), kept as long as [call logs](data.md#call-logs). So an agent that wrote an app can call it and see what it did. Entries are described in [the agent spec](../spec/agents.md#invoking-operations).

- **The app's stored secrets aren't in it,** nor a stored secret's value the agent sent itself: it reads `[secret]` there too. One you set after a line was kept is hidden as well, if the line kept it whole. Give secrets random values, not words an agent could guess.
- **Only apps the agent may see.** For any other, the answer is that there's no such app.
- **Each read shows in Activity,** as a read of that app.

<a id="tools-an-agent-writes-itself"></a>

## Apps an agent writes itself

An agent with **Make** or **Change** can write an app in its own folder, instead of asking Hewn's builder, and hand it to Hewn to check: see [Building apps](building-apps.md#apps-an-agent-writes-itself). The Skill that shows it how comes with setup (above).

<a id="for-mcp-directories"></a>

## MCP directories

A directory that lists MCP servers by starting one and reading its tools can't read Hewn's: it's behind sign-in, on your machine. `hewn mcp --inspect` is for them. It speaks MCP over stdio and answers `initialize` and `tools/list` with the MCP tools every Hewn has, the same on every machine: none of your apps in the descriptions, and no list of your models. A tool call gets one sentence back, saying to connect to your own Hewn. It makes no home folder, reads none of your data, opens no port and signs nobody in.

`mcp-inspect.Dockerfile`, in the repository, runs it in a container for the directories that start servers that way. It isn't an image for running Hewn.

## CLI reference

```
hewn agents                     connected agents
hewn agents pending             requests waiting for you, with their codes
hewn agents approve <code> [--scopes discover,invoke] [--name <name>] [--only <id>,<id>]
hewn agents deny <code>
hewn agents scopes <agent> discover,invoke
hewn agents app <agent> <app> on|off    (or agents tool, its old name)
hewn agents revoke <agent>
hewn tunnel [status|start …|stop]
hewn mcp --inspect              Hewn's tool list over stdio, for MCP directories (runs no Hewn)
```

The scopes by name: `discover` (See), `invoke` (Use), `create` (Make), `modify` (Change) and `inbox` (Read your inbox).
