# Changelog

Hewn follows semver for the CLI and your data: `hewn upgrade` stays within a 0.x line, and a new line (0.4 → 0.5) is a deliberate move. Settings › About and `hewn upgrade` tell you when a new line is out, with the command to move. The tool contract (the ABI, [`spec/`](spec/README.md#versions)) is versioned separately as `major.minor`: minor versions only add, and a tool declares the lowest one it needs.

## 0.5.1 (2027-01-02)

### New

- **Hewn in Docker in two commands.** `curl -fsSL https://hewn.tools/docker.sh | sh`, then `cd hewn && docker compose up -d`. The first makes a `hewn` folder. To update, run it again inside that folder, then `docker compose up -d`. On Ubuntu and Debian, the AppArmor profile is loaded with sudo, or the two commands for it are printed. See [Hewn in Docker](docs/docker.md#setup). The folder holds:
  - the compose file and the seccomp profile, from the same release as the image
  - the secrets key, made once and left as is on each later run
- Links to Hewn on GitHub and to the Hewn Feedback app are now in Settings › About. See [Using Hewn](docs/using-hewn.md#settings).

### Changes

- **Check again on a connection that isn't working.** A connection that is set up and isn't working can now be checked again whenever you ask. See [Connections](docs/connections.md#a-connections-page).
- **The Official connections can be picked in Add a connection.** Picking one opens that connection in Official Apps, where it installs without a build. A service typed by hand goes on to the builder, as before. See [Getting one](docs/connections.md#getting-one).

<details><summary>Screenshots</summary>

![The Add a connection sheet: a box for the service, and GitHub, Telegram, Garmin, Todoist, Notion and Ghost to pick from under it](docs/images/changelog/0.5.1/add-connection.png)

_The six Official connections under the box._

</details>

- **Agents can use connections through MCP.** An agent connected to Hewn calls the operations of a connection, such as GitHub, Todoist or Ghost, as it calls those of an app, under the same rules and with the same approvals. This already worked in 0.5.0, but agents weren't told. `apps_list`, `apps_invoke` and `apps_create` now say so. See [MCP tools](docs/agents.md#mcp-tools).
- **The deprecated tag names what replaces an operation.** Where the app names a replacement, the tag says which operation to use instead: **deprecated, use find**. See [Using Hewn](docs/using-hewn.md#info).

<details><summary>Screenshots</summary>

![The operations of an app called Notes: add_note, list_notes, find, and search, which has the tag deprecated, use find](docs/images/changelog/0.5.1/deprecated-tag.png)

_An operation with the tag that names the one to use instead._

</details>

- Docs button and usage counts have moved to Settings › General from Settings › About. See [Using Hewn](docs/using-hewn.md#settings).
- A tap or a click on empty space on Home ends Edit Home and saves, as Done does. See [Home](docs/using-hewn.md#home).
- On the page of an app, the glyph at the top opens **Set icon…**. See [Home](docs/using-hewn.md#home).
- When the health check of a connection fails, a `\n` in the detail now starts a new line on the page of the connection and on Connections. See [Apps](spec/apps.md#connections-since-21).

### Safety and limits

- **A changed address needs Allow again.** When a setting that names a site, such as the Ghost site address, changes to another site, the new site now needs Allow, and the connection can't reach it until then. Until now, the Allow for the old site covered the new one, so the secret was sent to the new site without approval. The same site with another path needs no Allow. Before the setting has an address, the site can't be allowed: the row says "No site address is set yet.", and **Set…** opens the setup sheet, where the address and Allow are one step. See [Connections](docs/connections.md#a-connections-page).
- **A call you allowed is checked again right before it runs.** When something the call needs was taken off while it waited for your approval, such as a revoked secret or a changed site, or when the app was suspended or deleted meanwhile, the call no longer runs. It shows as failed in Activity, with what it waits for. Until now such a call ran. See [Activity](docs/using-hewn.md#activity).
- **An Allow now counts only for the app that was there when you gave it.** An ask to use an app that isn't installed can't be allowed until that app is installed, and you're asked for it then. After the update, an app that was allowed to use another app before that one was installed asks for it again. See [Concepts](docs/concepts.md#grants).
  - **Allow** gives only what the sheet or card showed. An app installed while it was open is asked for again.
  - In the terminal, `hewn review approve` now shows what the Allow gives and asks first when the change asks for access. Until now, it allowed without showing it. `--yes` skips the question. See [Building apps](docs/building-apps.md#your-approval).

<details><summary>Screenshots</summary>

![The Allow sheet of an app called Run Feeder: two asks to use Running Log have no switch and say The app isn't installed, and the ask to reach a site has its switch on](docs/images/changelog/0.5.1/allow-waits.png)

_Two asks that wait for an app that isn't installed, and one that can be allowed._

</details>

- **The review of a change names each operation it takes `HITL` off.** Until now, the review of a change from an agent said only that the app has `HITL` operations, even when the change took `HITL` off one of them. See [Building apps](docs/building-apps.md#your-approval).
- **`hewn review` prints text from an agent without control characters.** Control characters in a description or in a request are taken out before the terminal shows them. The same goes for `hewn grants` and `hewn logs`. See [Building apps](docs/building-apps.md#your-approval).
- **A change to a connection from an agent waits for your approval, in Auto Mode too.** So does a new connection from an agent. Until now, such a change went live once the checks passed, unless it asked for new access or a new setting, or the connection had or could use a `HITL` operation. See [Connections](docs/connections.md#a-connections-page).

### Fixes

- When you leave the Info of an app or the page of a connection before a setting or the Monthly cap is saved, and the save fails, a message now says which one wasn't saved. Until now nothing said so. See [Connections](docs/connections.md#a-connections-page).
- Text typed into a box on the Info of an app or the page of a connection, and a failed save, now stay when you allow something, close a sheet or save another setting there.
- The page of a connection no longer shows over the page opened after it.
- An `http://` address in the health line of a connection now links to that address.
- On a Mac, `Ctrl K` no longer opens search, so in a text box it deletes to the end of the line again. `⌘K` opens search on a Mac, and `Ctrl K` opens it on other operating systems. See [Search and commands](docs/using-hewn.md#search-and-commands).
- On a hosted Hewn, Activity now shows the cost of a model call in the unit the host charges in. A call made before the Hewn was hosted still shows the cost in dollars. Until now it read "model $0". See [Using Hewn](docs/using-hewn.md#activity).
- On a hosted Hewn, when the spend of an app this month rounds to 0 Credits, Info now says "under 0.01 Credits", as Activity does, not "0". See [Models](docs/models.md#tiers).
- An Official App deleted for good is now shown by name in Activity and the Inbox, not by id.
- In the README on npm, each link to a docs page now opens that page on docs.hewn.tools. Two links in [Sharing](docs/sharing.md) open at the heading they name.
- Behind two proxies, such as Cloudflare in front of a Caddy of your own, every visitor shares one rate limit. [Remote access](docs/remote-access.md#what-the-public-address-exposes) now says how to count each visitor.
- Fixes to what agents and builders are told:
  - An agent that names an app that isn't there, or one it may not see, is told "no app", not "no capability".
  - The prompt of the intake says app, where it said capability and tool.
  - An agent that hands over an app with `apps_submit`, installs one, updates one from Official Apps or makes a quick change is told that it is checked, not that a builder works on it for 2–10 minutes.
  - The Skill for building an app tells builders that code which tests the kind of `ctx.caller` must accept `"app"` as well as `"capability"`, which a call from another app stops sending in 0.6.0.
  - `hewn_docs` now finds the two sections of the brief for builders by the anchors from before 0.5.0. Until now it answered "No section".

## 0.5.0 (2026-12-31)

**TL;DR**

- **Tools are now called apps.** **Accounts** is now **Connections**, and **keys** are now **secrets**. The old names are deprecated as of 0.5.0, and will be removed in 0.6.0.
- **Upgrading from 0.4.x takes one command:** `hewn upgrade --to v0.5.0`. Nothing else is needed: there are no manual migrations and nothing to remove. Your apps, data, secrets and schedules are left as is, with a backup taken first. A plain `hewn upgrade` stays on 0.4.x.
- A new **Get started** app: an onboarding guide to Hewn.
- **Six connections and seven new Official Apps** bring in GitHub, Todoist, Garmin, Notion, Telegram and Ghost.
- **Official Apps can be updated**.
- **Actions that require a human in the loop wait for your approval.** A post or a delete operation marked as `HITL` waits for your approval each time, unless you started it yourself.
- **Hewn now runs in Docker.**

### Breaking changes and deprecations

Three names change in 0.5.0: **tools** are now **apps**, **Accounts** is now **Connections**, and **keys** are now **secrets**. The old names in the table are deprecated in 0.5.0 and removed in 0.6.0. Until then, each old name works as before. The **Polish** feature is removed in 0.5.0.

| Old name | New name | Removed in |
| --- | --- | --- |
| CLI: `hewn accounts` | `hewn connections` | 0.6.0 |
| CLI: `hewn agents tool` | `hewn agents app` | 0.6.0 |
| CLI: `hewn models key` | `hewn models secret` | 0.6.0 |
| Skill: `build-a-hewn-tool` | `build-a-hewn-app` | 0.6.0 |
| MCP tools: `capabilities_list` to `capabilities_logs` | `apps_list` to `apps_logs` | 0.6.0 |
| Field: `capabilityId` (MCP tools, a page's `api/invoke`, build requests to a host) | `appId` | 0.6.0 |
| Manifest: `capability.json`, `requires.capabilities`, `kind: "capability"` | `app.json`, `requires.apps`, `kind: "app"` | 0.6.0 |
| App pages: `/tools/<id>/` | `/apps/<id>/` | 0.6.0 |
| Links: `#/accounts`, `#/new/tools/<id>`, `#/activity?capability=<id>` | `#/connections`, `#/new/apps/<id>`, `#/activity?app=<id>` | 0.6.0 |
| `hewn status --json`: `tools`, `supervisor.toolsPid`, `supervisor.toolsRestarts` | `apps`, `supervisor.appsPid`, `supervisor.appsRestarts` | 0.6.0 |
| `hewn feedback --json`: `capabilityId`. A file from `hewn export`: `capability` | `appId`, `app` | 0.6.0 |
| Settings: `toolDataLimitMB`, `toolDataLimitsMB` | `appDataLimitMB`, `appDataLimitsMB` | 0.6.0 |
| Metrics: `hewn_tools`, `hewn_tools_used` | `hewn_apps`, `hewn_apps_used` | 0.6.0 |
| Docs pages: `docs/building-tools.md`, `docs/capabilities.md`, `spec/tools.md`, `spec/capability-model.md` | `docs/building-apps.md`, `docs/writing-apps.md`, `spec/apps.md`, `spec/app-model.md` | 0.6.0 |
| Feature: Polish | None. Describe what you'd like in the Change panel. | 0.5.0 |

Nothing needs changing by hand when you upgrade:

- **The Skill** gets its new name when you run `hewn setup` or upgrade.
- **Agents** are shown the new MCP tools when they connect. A call to an old name gets the same answer as before, with a note to use the new name.
- **Official Apps** get the new names with an update in the Inbox, and one you changed gets them with its next change.
- **Apps you built** keep working as they are. The next change to an app moves it to the new names by itself: `capability.json` becomes `app.json`, and `requires.capabilities` in it becomes `requires.apps`. Code and data stay as they are. The upgrade to 0.6.0 moves the manifests and grants that are left.
- **Scripts of your own** that read `hewn status --json`, `hewn feedback --json`, a file from `hewn export` or the metrics find both names there through 0.5.x. The data limit settings take both names too.

Two things to check:

- **An allow rule for an old MCP tool** doesn't cover the new one. If the settings of an agent allow `mcp__hewn__capabilities_invoke`, allow `mcp__hewn__apps_invoke` too. A rule for all of Hewn (`mcp__hewn`) covers both.
- **A reverse proxy or an access rule that names the path `/tools/`** needs `/apps/` added.

For app makers, two names in app code are left for you to change. What a page's `api/invoke` returns says `appId` now, and keeps `capabilityId` beside it through 0.5.x. `ctx.caller.kind` is the one name that isn't renamed yet: a call from another app still says `"capability"`, and says `"app"` from 0.6.0 (ABI 3.0). Code that tests it can accept both words now, and is then ready for 0.6.0. See [Agents](docs/agents.md#mcp-tools) and [Writing an app](spec/apps.md#the-manifest).

### New

- **Learn Hewn in six short steps with Get started.** A new Hewn now has Get started on the Home screen, a guide you follow with one real app, from installing it and letting an agent use it to trying a change and choosing what waits for your approval. On a Hewn updated from 0.4.x, a row in the Inbox offers Get started. See [Start it](docs/quickstart.md#start-it).

<details><summary>Screenshots</summary>

![Get started at the first step, Pick your first app: the six steps in a checklist on the left, and Habits, Plant Log and Reading List, each with Install, over More in Official Apps](docs/images/changelog/0.5.0/get-started.png)

_Get started on a new Hewn, at the first step._

</details>

- **Setup in a terminal is three questions.** After an install, you answer in `hewn setup` whether to run Hewn in the background, register it with the agents on this machine and sign Claude Code in for builds. See [Start it](docs/quickstart.md#start-it).
- **Connect the services you already use.** Official Apps now include six connections, ready for your apps and your agents:
  - **GitHub:** read issues and pull requests, and post an issue.
  - **Todoist:** list, add and tick off tasks.
  - **Garmin:** read sleep, activities, steps and recovery.
  - **Notion:** list, add and tick off the items of a database.
  - **Telegram:** send yourself messages through a bot of your own.
  - **Ghost:** read posts and write drafts.

  **Set…** on the page of a connection can now open numbered steps for getting the secret, with a link to the service. See [Getting one](docs/connections.md#getting-one).

<details><summary>Screenshots</summary>

![Official Apps under the Connection tag: GitHub, Telegram, Garmin, Todoist, Notion and Ghost, each with an icon, a line on what it connects and Install](docs/images/changelog/0.5.0/official-connections.png)

_The six connections in Official Apps._

![The sheet for the GitHub secret: six numbered steps, the first a link to the GitHub page for a new token, and a box to paste it in](docs/images/changelog/0.5.0/github-secret-steps.png)

_The steps for getting the GitHub secret._

</details>

- **Seven new Official Apps are built on those connections:**
  - **Daily Brief:** a short Telegram message each morning with your habits, tasks and issues.
  - **Issue Tracker:** the GitHub issues and pull requests you follow.
  - **Todoist Today:** the tasks due today and overdue.
  - **Garmin Trend:** training, sleep, recovery and steps, the last 7 days against the 3 weeks before.
  - **Notion Backlog:** a Notion database as a backlog.
  - **Ghost Deck:** the drafts waiting on your Ghost site.
  - **Hewn Feedback:** post feedback on Hewn itself as a GitHub issue.

  An app that needs a connection you don't have is marked on the card, with a button to that connection. See [Connections](docs/connections.md).

<details><summary>Screenshots</summary>

![Official Apps, the rows with the seven new apps: Issue Tracker, Hewn Feedback, Todoist Today, Garmin Trend, Notion Backlog, Ghost Deck and Daily Brief, each with a picture, what it does, the connection it uses and Install, under Running Log and Aurora Watch](docs/images/changelog/0.5.0/new-official-apps.png)

_The seven new Official Apps, each built on a connection._

</details>

- **Official Apps can be updated.** When a newer Hewn brings a later version of an Official App you installed and haven't changed, the page of the app reads "v2 is available". All updates wait in one row of the Inbox, and an update leaves your data, secrets, settings and schedules as is. See [Updates](docs/using-hewn.md#updates).
- **Official Apps come with suggested schedules.** Each schedule is listed on the install sheet in your time zone, such as "Daily at 6:00 PM". An accepted schedule starts once the app is installed, with nothing to add by hand. See [Official Apps](docs/sharing.md#official-tools).
- **Remove sample data from an app.** The new Official Apps come with sample data too, and **Remove sample data** in Info › Data takes out the sample entries while leaving what you added alone. Sample entries put in before 0.5.0 are not marked, so they are not affected. **Start with sample data** on the install sheet now starts unticked. See [Remove sample data](docs/sharing.md#remove-sample-data).
- **An app can have an optional dependency on another app.** Daily Brief, for example, has summaries from apps such as Habits, Todoist Today and Issue Tracker only if you have them. Once you install one of them, you're asked to allow what Daily Brief reads from it. Until now, an app **needed** every app it used, and wouldn't start at all if they weren't granted. See [Operations](docs/writing-apps.md#operations).
- **Each app has one, permanent thread.** What you asked for, the replies, each build and the changes agents asked for stay in order in the Change panel, in every tab. A build you ask for includes the last 20 entries, so a follow-up doesn't need to repeat what came before. See [The thread](docs/building-apps.md#the-apps-thread).
- **Agents can read your inbox.** With the **Read your inbox** permission switched on for an agent, the agent can list what waits for you with a link to where you deal with each item. An agent can't approve or change anything there, and the switch is off by default after you upgrade. See [What agents can do](docs/agents.md#what-agents-can-do).
- **Hewn runs in Docker.** An image for amd64 and arm64 is at `ghcr.io/hewntools/hewn`, with a [compose file](docker/compose.yaml) to copy. Hewn runs as a normal user with the sandbox on, and a Cloudflare tunnel in the compose file lets agents in the cloud reach your Hewn with no open port. See [Hewn in Docker](docs/docker.md).
- **Dates and times follow your language.** Pick a language under Settings › General › **Dates**, and dates and times on pages and widgets will be in your language's standard format, with a 12 or 24 hour clock. Until you pick one, dates follow the region of your browser. See [Using Hewn](docs/using-hewn.md).
- **The docs are available on Home.** Press **?** beside the Inbox to open the docs on docs.hewn.tools, or use **Documentation** in the command palette. The button can be hidden in Settings › About. See [Docs](docs/using-hewn.md#docs).
- **Opt-in anonymous usage counts.** You're asked once, in the last step of Get started or in the Inbox after the update. With **Send anonymous usage counts** on in Settings › About, a few numbers go to hewn.tools once a day to help guide development. See [What Hewn sends](docs/what-hewn-sends.md).
- **The secrets key can be handed in at start.** The key that encrypts your stored secrets can now come from a file you hand in each time Hewn starts, as a container does with secrets, and then isn't written to your data. `hewn secrets-key new <file>` makes one. See [The secrets key](docs/data.md#the-secrets-key).
- **The Official Apps you have got better.** Each change comes as an update:
  - Runs from Garmin can be brought into Running Log, by hand or on a schedule.
  - Idea Tracker is now a board with a column for each stage.
  - Reading List has book covers.

  The other five have smaller additions. See [Updates](docs/using-hewn.md#updates).
- **For app makers: ABI 2.9.** Apps made for an earlier 2.x keep working. What's new:
  - An app can name another app as optional.
  - An operation can be marked HITL, for actions that require your approval.
  - Operations and pages get the time zone and the language of the owner.
  - A connection can carry numbered setup steps for the secret.
  - A widget can show a picture the app stored.

  The types and schemas are published as [`@hewntools/spec` 2.9.0](https://www.npmjs.com/package/@hewntools/spec). See [Widgets](docs/writing-apps.md#widgets).

### Changes

- **Tools are now called apps.** App is the word everywhere tool was: in the web client, the terminal, the docs and what agents read over MCP. The apps that ship with Hewn are **Official Apps**, and the UI of an app is the `page`. On claude.ai or ChatGPT, the pointer you have keeps working, and copying it again from **Agents** › **Add…** is optional. See [Concepts](docs/concepts.md#tools).
- **App names for agents, manifests, addresses and scripts.** The table at the top lists each old name with its new one, and each old name works as before through 0.5.x. What changes around them:
  - **Agents:** the MCP tools are `apps_list` to `apps_logs`, and they take and return `appId`. The tools that kept their names, `widgets_show` and the `schedules_` ones, take `appId` too. A call to an old name gets the same answer as before, with a note to use the new name. An agent that remembers Hewn tools is told they're apps now, in what Hewn says when it connects and in the Skill. See [MCP tools](docs/agents.md#mcp-tools).
  - **Manifests:** a new app has `app.json`, with the apps it calls under `requires.apps`. An app on the old names moves over by itself the next time it's changed: the manifest file is renamed, and so are `requires.capabilities` and the kind `capability` in it. The **Files** of that version show `app.json` where `capability.json` was, and the code is left as written. A folder with both files, or a manifest with both fields, is refused. See [Writing an app](spec/apps.md#the-manifest).
  - **Official Apps:** one you haven't changed gets an update in the Inbox that brings the new names. One you changed moves over with its next change, as any app you built. The update changes nothing in what the app keeps, its settings or what it's allowed to do. See [Updates](docs/using-hewn.md#updates).
  - **App pages** are served at `/apps/<id>/`. A page that was open across the upgrade keeps working, and `/tools/<id>/` still answers through 0.5.x.
  - **Shared apps:** a file shared from 0.5.0 installs on 0.5.0 and later, and Hewn 0.4.x says it's from a newer Hewn. A file shared before 0.5.0 installs on 0.5.0 too. See [Sharing apps](docs/sharing.md).
  - **Scripts:** `hewn status --json`, `hewn feedback --json`, a file from `hewn export`, the data limit settings and the metrics carry both names. See [Your data](docs/data.md) and [From the terminal](docs/building-apps.md#from-the-terminal).
  - **Docs:** four pages have new addresses, `docs/building-apps.md`, `docs/writing-apps.md`, `spec/apps.md` and `spec/app-model.md`. An old link still leads there: docs.hewn.tools sends it on, and in the repository a short page points to the new one. Agents find a page by its old name with `hewn_docs` too. See [Building apps](docs/building-apps.md).
  - **For hosts:** a build request and the model call of an app carry `appId` beside `capabilityId`. The workspace of a build has `OTHER_APPS.md`, `owner-instructions/every-app.md` and `this-app.md`, where it had `OTHER_TOOLS.md`, `every-tool.md` and `this-tool.md`. See [Remote builder](docs/internal/remote-builder.md).
- **Accounts is now Connections, and easier to read.** The page of a connection is laid out like the page of an app, with **Replace…** and **Revoke** for the secrets. A secret the service refuses now reads **Refused**, with what the service said. See [The page of a connection](docs/connections.md#a-connections-page).
- **Every credential is called a secret.** A secret is named for the app, such as "Todoist secret", in Settings, the Allow sheet, the Inbox and the terminal. Words like token or API key show only in the setup steps that point at the service. See [Setup](docs/models.md#setup).
- **Plainer words everywhere.** Pages, sheets and the terminal now read in whole sentences. A schedule reads "Daily at 6:00 PM", a call that waits for you is named by what it does, and a failure is one plain line with the reason under **Why**. Lines that only reassured are gone, and the docs are shorter. See [Activity](docs/using-hewn.md#activity).
- **Info is easier to scan.** Each operation shows the kind and the first sentence of the description, with the rest under **Full description**. When the model of an app can't run, the reason is one sentence, with a button to Settings › AI. See [Info](docs/using-hewn.md#info).
- **Installing an Official App is quicker.** A card in Official Apps has **Install**, which opens the install sheet at once. When the install ends, the widgets of the app are right there with **Add to Home**. See [Official Apps](docs/using-hewn.md#official-tools).
- **The Official Apps all work the same way.** Boxes save as you edit, a row is removed with ✕ and **Undo**, and bigger deletes ask first. Apps that read a service have **Refresh**, and everything an Official App keeps can be deleted. See [Deleting what an app holds](docs/using-hewn.md#deleting-what-an-app-holds).
- **Versions are easier to follow.** A version number could be displayed in 6 different ways before, now it looks the same on every page. An Official App, or an app you installed from someone else, that you then change becomes a fork, marked **Forked**, with version numbers that start again at v1 and the license of the original. See [Updates](docs/using-hewn.md#updates) and [License](docs/sharing.md#license).
- **Getting around is easier.** The Hewn mark in the top bar goes Home, and Back always goes to the page you came from. Right-click the empty space on Home, or press and hold on a phone, for **Add widget**, **New…** and **Edit Home**. `⌘K` (`Ctrl K` off a Mac) opens search from the page of an app too. See [Pages and sheets](docs/using-hewn.md#pages-and-sheets).
- **Ask for something an Official App does, and you get a link to it.** "Put my overdue Todoist tasks on Home" now gets an answer that names Todoist Today, instead of a proposal to build another app. See [Getting one](docs/connections.md#getting-one).
- **Any access can be revoked.** Model access has **Revoke** on Info, and a secret has **Revoke** on the page of the connection. A revoked secret is kept, and reads "Not allowed" with **Allow** until you allow it again. See [Info](docs/using-hewn.md#a-tools-page).
- **Full auto is now Auto Mode.** What now waits for you in Auto Mode is under Safety and limits. See [Your approval](docs/building-apps.md#your-approval).
- **Polish is gone.** Builds have improved since Polish came in 0.4.10, so describe what you'd like in the Change panel instead. See [Changing an app](docs/building-apps.md#changing-an-app).
- **Start over** asks for the typed id alone, and the button reads **Delete the data**.
- Start over, Remove sample data and Activity no longer promise a backup copy, since the copies kept inside can't be seen or restored yet.

### Safety and limits

- **Actions marked as requiring owner approval now wait for you.** An operation that needs your approval, such as posting an issue from Hewn Feedback, is marked **HITL**. It runs at once when you approve it on the page of the app, and any call from an agent, a schedule or another app waits for your yes each time. See [What agents can do](docs/agents.md#what-agents-can-do).
- **A delete from an agent waits for you each time.** Deleting a person, a kid, a plant, a habit or an idea in an Official App is HITL, and so is forgetting the chat on Telegram. See [What agents can do](docs/agents.md#what-agents-can-do).
- **In Auto Mode, changes to apps with HITL operations wait for you.** Until now, a change from an agent in Auto Mode went live once the checks passed. Now a change to an app with a HITL operation, or to an app allowed to use one, waits for your review, and the card says why. This behaviour will be simplified and more configurable in coming 0.5 point releases. See [Your approval](docs/building-apps.md#your-approval).
- **Standing rules for the builder wait for your Keep.** A rule you give in the box where you describe an app is saved once you press **Keep**. Text in an app, a page or the words of an agent can at most lead to a proposal. See [Instructions](docs/building-apps.md#instructions).
- **Words from the maker of an app reach the builder as quotes.** The name, purpose and descriptions of an app reach the builder of another app encapsulated as quoted text, marked with whose words they are, so nothing in them can pass for a line from Hewn. See [The build](docs/building-apps.md#the-build).
- **No new secrets key over secrets you can't read.** A home that holds secrets whose key is missing no longer gets a new key, which made them unreadable without a word. Starting Hewn now fails instead, with how to bring the key back. See [Install and start](docs/troubleshooting.md#install-and-start).

### Fixes

- Sample data is dated in your time zone, so a sample entry made near midnight lands on the right day.
- A page no longer stays blank when a request never gets an answer. After 20 seconds you get **Try again**.
- A widget with a date passes the check on any day of the week, so Habits installs on a Wednesday too.
- A schedule whose app waits for your approval is skipped, not counted as a failed run.
- A widget whose app can't run yet has the reason in one line, with a button for the next step. Before, the card on Home was empty.
- An app installed again after a delete gets the old name back, not "Todoist 2".
- A deleted app is shown by name in Recent, Activity and Settings › Data, and **Restore** brings it back with what you allowed for it.
- Official Apps fit a phone, with no page or date box running off the right edge.
- On a phone, ☰ closes on a second tap.
- On a phone, a long site under **Allowed to** wraps instead of running under the buttons.
- Sheets are easier to read over a build log or the wallpaper on Home, and faint text on a sheet is darker in light mode.
- Toasts show above an open sheet, and the buttons in them work there.
- The sheet to allow what a new version needs opens only on the page of the build.
- The widget picture on the page of a build fits the widgets, each captioned with title and size.
- On the install sheet, a call to another app is tagged **read** or **write** by what it does. Before, every call was tagged **write**.
- The install sheet of Gift Ideas names everything sent to the model, wishes included.
- A health notice for a connection in the Inbox opens Connections, with the connection marked.
- A connection install ends as an app install does, with the **Allow** sheet for the secret or the sign-in.
- Replacing a secret while a site still waits for your approval saves the secret, instead of showing an error.
- A destructive call from an agent shows every field it sends, an empty one as "empty".
- A call with input that can't run fails at once, not after you allow it.
- "Set the public address" shows in Activity only when the address changes, not after every upgrade.
- In Inbox › Recent, a grant row shows the whole sentence.
- A backup folder chosen in Settings › Data is now used, instead of the default folder.
- `hewn service install` and `hewn setup` stop when Hewn already runs in a terminal, instead of installing a service that can't start.
- A build waits 90 seconds before the next try while the Claude Code sign-in is renewed. Before, the next try failed the same way at once.
- A cron schedule with Sunday written as 7 runs as it reads.
- **Run** on an operation shows a run that worked, even with site storage turned off or full.
- When sample data stops partway, the app is left empty, and the install page reads that the sample data didn't go in.
- Pages on the public address keep loading after many reloads from one network.
- A line that ends with the words of an error ends with one full stop, not two.
- An open folder follows the **Spacing** setting in Edit Home.
- In Gift Ideas, an occasion for several people reads as the occasion, with "3 people" under it.
- On a Hewn run for someone else, **Anything else** on Agents reads that the address isn't ready yet. Before, the button did nothing.
- After **Denying** a grant ask, the Inbox count goes down at once.
- A widget in the design of the app fills the tile in Safari when the page is zoomed.
- The Aurora Watch widget has no dark square at the top right on nights with tall curtains.

## 0.4.17 (2026-12-21)

### New

- **Widgets can follow a tool's own design.** A widget on Home can now have the same colours, type and pictures as its tool, instead of the look of a standard card. The card widgets you have keep working as before. See [Widgets](docs/capabilities.md#widgets).

<details><summary>Screenshots</summary>

![Home with a Reading List widget that shows a book's cover and how much is read, and a Habits widget with two of four habits ticked, beside four tools, a folder and New](docs/images/changelog/0.4.17/own-widget.png)

_Widgets for Reading List and Habits, each in its tool's design._

</details>

- **New widgets for the official tools.** They have all been redesigned this way. Tools you installed earlier keep the widgets they have. See [Hewn's own tools](docs/using-hewn.md#official-tools).

<details><summary>Screenshots</summary>

![Home with medium widgets for Plant Log, Gift Ideas, Kid Quotes and Habits, and small strips for Reading List and Plant Log](docs/images/changelog/0.4.17/hewns-widgets.png)

_Plant Log, Gift Ideas, Kid Quotes and Habits, with two strips on the right._

</details>

- **Get more done in a widget.** Check off a habit, open a book or read more with a tap right where you see it. Until now a widget could only have a few buttons. See [Home](docs/using-hewn.md#home).
- **The same widgets in your agent's chat.** Ask for a widget in Claude, ChatGPT or another app that supports MCP Apps, and you get the tool's own design there too. The model reads only the words in it, and taps follow what you allow that agent. See [Widgets in a chat](docs/agents.md#widgets-in-a-chat).
- **Redesign the widgets you have.** Choose **Redraw in Reading List's own look…** (with your tool's name) under **More** in a card widget's menu. You can edit the request before you send it, and the widget keeps its place on Home. See [Home](docs/using-hewn.md#home).
- **A new widget size, the strip.** One line on Home, for a glance in the least space. See [Home](docs/using-hewn.md#home).
- **For tool builders: ABI 2.8.** Give a widget a layout of its own in HTML and CSS, with parts that take a tap and the new strip size. It is checked at every size before it goes live, and tools made for an earlier 2.x keep working. The types and schemas are published as [`@hewntools/spec` 2.8.0](https://www.npmjs.com/package/@hewntools/spec). See [Widgets](docs/capabilities.md#widgets).
- **Folders on Home.** Group your tools by dragging one onto another, or with **Move to folder** in a tool's menu. Arrange them as you like inside, and search by the folder's name to find them. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![A folder called Family open over Home, with Gift Ideas, Kid Quotes and Plant Log in it](docs/images/changelog/0.4.17/folder.png)

_An open folder._

</details>

- **Sort your tools from A to Z.** New tools land in their place, and your own order is kept for when you want it back. Choose **A–Z** or **My order** in Edit Home. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![Edit Home, with + Add widget, My order and A–Z, Hidden, Spacing and Done at the top, an × on each tool and widget, and a grip at each widget's corner](docs/images/changelog/0.4.17/edit-home.png)

_Edit Home, with the new choices at the top._

</details>

- **Choose how roomy Home is.** Pick **Spacious**, **Between** or **Compact** under **Spacing** in Edit Home, and see the result right away. Between is the new default, and Spacious is closest to 0.4.16. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![Edit Home with Spacing open and Spacious picked: two medium widgets side by side, with four tools and a folder in a row under them](docs/images/changelog/0.4.17/spacing-spacious.png)

_Spacious._

![The same Home with Compact picked: smaller widgets, with the tools beside them](docs/images/changelog/0.4.17/spacing-compact.png)

_Compact._

</details>

- **Hide tools, and bring them back.** Turn off **Show on Home** in a tool's menu to keep Home tidy. Your hidden tools are under **Hidden** in Edit Home and in search, ready to put back. Until now a hidden tool had no way back to Home. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![Edit Home with the drawer of hidden tools open at the bottom, holding Idea Tracker and Running Log, each with a +](docs/images/changelog/0.4.17/hidden.png)

_Two hidden tools, one tap from being back on Home._

</details>

- **Rearrange Home on your phone.** Press and hold a tool or a widget, then drag it where you want it. Until now this took a mouse. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![Edit Home on a phone, with Running Log lifted under a finger and a dashed gap where it will land](docs/images/changelog/0.4.17/phone-move.png)

_A tool on its way to a new place._

</details>

- **Rearrange Home without dragging.** Use **← Earlier** and **Later →** in a tool's or a widget's menu, also with a keyboard or a screen reader. See [Home](docs/using-hewn.md#home).
- **A loading animation for every wait.** You now see it when Hewn or a tool takes a moment to open, when a button is working and when a widget refreshes. See [Hewn's mark](docs/using-hewn.md#hewns-mark).

### Changes

- **Better-looking widgets from the builder.** Ask for a tool with a widget, and the widget now comes in the tool's own design. You can still ask for a plain card. See [Widgets](docs/capabilities.md#widgets).
- **Stricter checks for widgets.** Every design is checked at each size, in light and in dark, before it goes live. Cut-off text and taps that wouldn't work fail the build, with what to fix in its log. See [Widgets](docs/capabilities.md#widgets).
- **The same grid on every screen.** Tools and widgets now keep their proportions from phone to desktop, and a wider window fits more of them. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![Home on a phone: a Reading List widget, a row of two tools and a folder, a Habits widget, then two more tools and New](docs/images/changelog/0.4.17/phone-home.png)

_Home on a phone._

</details>

- **Clearer menus on Home.** The actions you use most are in a row at the top, and the rest are grouped below. On a phone the menu is a sheet at the bottom of the screen, within reach of your thumb. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![A tool's menu: Open, Change, Info and Activity on top, then Earlier and Later, Move to folder, Edit Home and Show on Home, then Manage and Delete](docs/images/changelog/0.4.17/menu.png)

_A tool's menu on Home._

</details>

- **Edit Home is easier to find.** Click the pencil in the bottom right corner to open it. A right-click, the `e` key and search still work too. See [Home](docs/using-hewn.md#home).
- **Resize a widget by dragging its corner.** Try the sizes right on Home, in Edit Home. See [Home](docs/using-hewn.md#home).
- **Preview every size before you add a widget.** Compare them side by side in **+ Add widget**, and tap the one you like. See [Home](docs/using-hewn.md#home).

<details><summary>Screenshots</summary>

![The Add a widget sheet with Habits picked, and its widget at four sizes in a row](docs/images/changelog/0.4.17/add-widget.png)

_The Habits widget at its four sizes._

</details>

- **Smooth animations on Home.** Opening a folder, moving a tool and resizing a widget are now animated. They are off when your system is set to reduce motion. See [Home](docs/using-hewn.md#home).
- **A clearer glass style.** Menus, cards and sheets are more see-through, with a bright rim, and faint text on them is easier to read. Tools that use Hewn's styles get the new look too.

<details><summary>Screenshots</summary>

![Search open over Home in 0.4.16, with the tools behind it hidden by frosted glass](docs/images/changelog/0.4.17/glass-before.png)

_Before, in 0.4.16._

![Search open over Home in 0.4.17, with the colours of the tools behind it showing through the glass](docs/images/changelog/0.4.17/glass-after.png)

_After, in 0.4.17._

</details>

- **See why a widget couldn't refresh.** Point at the mark under it for the reason, and choose **Ask builder to fix this** in its menu. See [Home](docs/using-hewn.md#home).
- **Less to download.** Files that haven't changed are no longer downloaded again each time you open Hewn, a tool or a widget.
- **Aurora Watch is up to date when you open it.** The Refresh button is gone, as a forecast over half an hour old is replaced when you open the tool. For a fresh one on Home every evening, add a schedule for `fetch_tonight`. One you installed earlier keeps its button. See [Schedules](docs/using-hewn.md#schedules).

### Safety and limits

- **[GHSA-jffg-mv5v-cprq](https://github.com/hewntools/hewn/security/advisories/GHSA-jffg-mv5v-cprq): input that one of Hewn's local servers couldn't read could stop Hewn.** Upgrade to 0.4.17.
- **[GHSA-jgwh-w6jc-qggf](https://github.com/hewntools/hewn/security/advisories/GHSA-jgwh-w6jc-qggf): another local account could use the browser that checks a tool's screens.** Upgrade to 0.4.17.
- **Firm limits on widgets.** No script from a tool can run in a widget, and nothing it shows can be sent elsewhere. A tap can only use that tool's own operations. See [What isn't protected](docs/threat-model.md#what-isnt-protected).
- **Tool checks are closed to other programs.** A tool's screens are checked in a browser on your machine before they go live. Other programs can no longer connect to that browser or call the tool during a check, and a tool's page can't leave files in your Downloads.
- **Unreadable requests no longer stop Hewn.** They are now refused. Until now, one sent to a server that Hewn runs on your machine for its own parts could shut Hewn down.

### Fixes

- Leaving a page while it loads no longer takes you back to it, or covers the next page with Home or a **Try it** preview.
- Typing on an iPhone no longer zooms the page in.
- Pressing and holding a tool or a widget on an iPhone no longer selects its text, and holding Home's empty space opens the menu with **Edit Home**.
- Opening Hewn on an iPhone no longer stops for a moment before Home shows.
- Buttons in widgets can be reached with a screen reader. See [Home](docs/using-hewn.md#home).
- Long labels on widget buttons end in … instead of being cut at both ends.
- List widgets fill their preview again when you go from a small size to a larger one.
- The **Done** button in Edit Home stays readable under the pointer in dark mode.
- The **Attach** button is no longer cut off in a tool's **Change** panel and on a phone. See [Asking Hewn's builder](docs/building-tools.md#asking-hewns-builder).
- Connections made by an agent are listed on **Accounts** while they wait for your approval, not only in the Inbox. See [Connections](docs/connections.md#getting-one).
- Tools and connections made by an agent keep their icon while they wait for your approval.
- Lists in the release notes in Settings › About are shown as lists.
- Browsers used to check tools are closed when Hewn quits, and their folders are cleaned up. For folders left by an older Hewn, see [Troubleshooting](docs/troubleshooting.md#building).
- Hewn stays responsive while tools are being built and checked.

## 0.4.16 (2026-12-17)

### New

- **Widgets redraw when their tool's data changes.** A change made anywhere (an agent's call, the tool's own screen, a schedule) now shows on an open Home within a few seconds, instead of at the widget's next timed refresh. Only that tool's widgets redraw, and the timer stays for what changes without a write, like the date. See [Home](docs/using-hewn.md#home).
- **A widget's button runs in one step.** A press on Home now runs the operation and brings the widget back redrawn in one request, instead of three in a row, so the button is busy for less time. A button that changes or removes data for good still asks first. See [Home](docs/using-hewn.md#home).
- **Choose how long an untouched Home keeps updating.** Settings › General › **Home keeps updating**: always (the default), or 10 minutes, 30 minutes or 1 hour. After that long with no input, Home stops asking Hewn for changes, so a Hewn set to sleep when idle can, and shows **Tap to refresh**. On a hosted Hewn it's always 10 minutes. See [Settings](docs/using-hewn.md#settings).
- **See the sites a tool tried and Hewn blocked.** Hewn still blocks a site a tool wasn't built to reach, and now the tool's Info page lists it under **Allowed to**, with how often it tried today. **Allow…** saves a new version of the tool that may reach that site, with the same code; going back a version undoes it. **Ignore** puts the row away. See [A tool's page](docs/using-hewn.md#a-tools-page).
- **`hewn mcp --inspect` for MCP directories.** Directories that score a server by starting it and reading its tools couldn't read Hewn's, which sit behind sign-in. This mode lists them over stdio, refuses calls, and touches nothing of yours. It isn't a way to run Hewn. See [Connecting agents](docs/agents.md#for-mcp-directories).

### Changes

- **Hewn tells you about bigger updates, and offers only releases.** On 0.4, when 0.5.0 is out, Settings › About shows it with the steps to move; a plain `hewn upgrade` stays on 0.4 and prints the same steps. Pre-releases like `0.4.17-rc.1` are no longer offered, though `hewn upgrade --to <version>` still installs one. See the [quickstart](docs/quickstart.md#upgrade).
- **Clearer tools for agents.** Each of Hewn's agent tools now has a title, says whether it only reads, describes every parameter, and, where its result is fixed, declares its shape, so an app can show it, run the read-only ones without asking, and read results as data. Tools easily mixed up say when to use each. `capabilities_check`'s structured result carries its report, so Claude Code no longer drops what to do next. The server reports Hewn's version, and a connected agent sees its tool list change once. See [the agent contract](spec/agents.md#scopes-and-mcp-tools).
- **Codex without a person.** The docs now say how to let `codex exec` use Hewn's tools, which it refuses unless they're read-only or `default_tools_approval_mode = "approve"` is set, and what that setting turns on. See [Connecting agents](docs/agents.md#claude-code-codex-and-opencode-on-the-same-machine).
- With `HEWN_HOSTED=1`, agents get no standing stream, so an agent reconnecting no longer wakes a Hewn that's suspended when idle. It hears of a changed tool list the next time it lists them. Self-hosted Hewn is unchanged. See [Running Hewn for someone else](docs/remote-access.md#running-hewn-for-someone-else-hewn_hosted).

### Safety and limits

- **[GHSA-r52h-x8xf-43f3](https://github.com/hewntools/hewn/security/advisories/GHSA-r52h-x8xf-43f3): stored secrets could reach other tools in a call chain.** Upgrade to 0.4.16.
- **[GHSA-cx87-g573-x4c3](https://github.com/hewntools/hewn/security/advisories/GHSA-cx87-g573-x4c3): checks for stored secrets could hold Hewn up.** Upgrade to 0.4.16.
- **[GHSA-45w5-c79f-m2q7](https://github.com/hewntools/hewn/security/advisories/GHSA-45w5-c79f-m2q7): another local account could run a command as Hewn's user.** Upgrade to 0.4.16.
- **[GHSA-2mrc-hwx9-4qqh](https://github.com/hewntools/hewn/security/advisories/GHSA-2mrc-hwx9-4qqh): code in Hewn's platform process could leave its sandbox.** Upgrade to 0.4.16.
- **[GHSA-rw3f-72gq-57qf](https://github.com/hewntools/hewn/security/advisories/GHSA-rw3f-72gq-57qf): other local accounts could read Hewn's data.** Upgrade to 0.4.16.
- **[GHSA-rcmw-pv49-4xv3](https://github.com/hewntools/hewn/security/advisories/GHSA-rcmw-pv49-4xv3): another local account could take your web sign-in.** Upgrade to 0.4.16.
- **Hewn keeps answering while many calls are checked for stored secrets.** Calls take turns being checked and share what they look for, so a tool that makes many calls at once no longer holds Hewn up or runs it out of memory. A call that runs out of time now says so, instead of "[hidden: too much to check]".
- **A connection's keys are hidden wherever a chain of tools takes them.** Hewn now hides a tool's stored keys in what every tool whose calls may reach it gives back, in its log and in its failed calls, not only in that tool's own. In a key written as JSON, a password in a connection string or an address is hidden too, and fields that hold public things (a sign-in's scopes, a key file's Google addresses) no longer withhold a result that names them. See [What's protected](docs/threat-model.md#whats-protected).
- **`hewn` commands talk only to your Hewn.** They send Hewn's keys only to a Hewn that shows it holds them, so another program on its port gets nothing, and `hewn doctor` runs nothing such a program answers with.
- **Hewn's processes stay in their sandboxes across restarts.** On macOS a sandbox's rules are no longer kept where the process inside could change them; on Linux Hewn's process writes only its own folders, and the tools never start through a link; and what it asks Hewn's supervisor to touch stays in Hewn's folders.
- **Hewn's data on disk is yours alone.** Hewn's folder, what it writes there and its backups can be read only by the account Hewn runs as, and an existing folder is closed at the next start. If Hewn runs as its own account, keep its backups in a folder that account syncs, or on a disk. See [Backups](docs/data.md#backups).
- **Hewn listens on IPv6's loopback too.** Browsers opening hewn.localhost try IPv6 first; Hewn now holds that address as well, so no other account on your machine can take your sign-in link or your session there. If something already listens there, Hewn doesn't start, and says so.
- **Home runs only the buttons a widget shows.** A press on Home runs only if the widget's current view has that button, with that input; anything else is refused. In an agent's chat a press still runs as the agent, under its grants. See [Tools](spec/tools.md#widgets-since-23).

### Fixes

- On a phone, a long tool name ends in … instead of pushing past the screen (in the top bar and on a version's page), a tool's Info and a connection's page put the purpose and **Open** (a connection's status and **Set up**) under the name, Settings' sections wrap instead of running off the edge, and its choices go under their words. The H behind a new tool's page sits below its text ([Hewn's mark](docs/using-hewn.md#hewns-mark)). See [On a phone](docs/using-hewn.md#on-a-phone).
- Smaller fixes to the look: a version's page keeps a long name in its side column, an attached file shows in dark mode, sliders and the model menu no longer draw a near-black track in light mode, the **builds tools** label on Agents isn't underlined, a connection that only lacks its key no longer shows a stray "0" ([A connection's page](docs/connections.md#a-connections-page)), and **Change it** says *Ask for a change* ([A tool's page](docs/using-hewn.md#a-tools-page)).
- `hewn doctor` reports the builder Hewn uses, or says it can't tell until Hewn runs, and no longer mistakes another Hewn on the port, or a file a crashed one left, for this one. When a builder can't be used, Hewn says to log in or pick another in Settings › AI, not to edit platform.json, and `hewn serve` says at start when platform.json names one. On Linux without bubblewrap, `hewn serve` says how to install it instead of crashing. See [Troubleshooting](docs/troubleshooting.md).
- On a Mac, a connection that closed at once could stop one of Hewn's processes, and the calls running then failed. Hewn now runs workerd 1.20261201.1, which carries on. Linux wasn't affected.
- A widget gets the same "does it fit" verdict on every machine, for Latin, Greek and Cyrillic text. The check measured it in the machine's own font, so Habits failed to install on a Linux machine with only the Liberation fonts; it now measures at least as wide as a Mac's font. Habits' small widget says "Done". On a machine with none of the fonts it needs, the fit isn't measured, and the build's log says so. See [Troubleshooting](docs/troubleshooting.md).
- Quick changes to a tool (a model tier, a widget deleted, an **Allow**, sample data you wrote) go one at a time: a second one says a change is on its way, instead of failing as it goes live. A model change that doesn't go live leaves no model approved, a deleted widget leaves Home only once the deletion goes live, and retrying a failed deletion says to delete the widget again. See [Changing a tool](docs/building-tools.md#changing-a-tool).
- A change chat that agrees on a separate new tool no longer fails every reply with "intake draft missing 'request'". It offers **Start it in New tool**, with the draft in New's box. See [Changing a tool](docs/building-tools.md#changing-a-tool).
- A builder that's working is no longer stopped for "no activity" because its output or its file writes weren't seen in time: Hewn now reads output already waiting, and looks for files written in a folder the builder made during the run (on Linux), or written late on a busy Mac. See [Troubleshooting](docs/troubleshooting.md).
- Pages and sheets keep their place. Leaving a page right after a sheet closes, or while an action finishes, no longer draws the next page twice and closes a dialog you'd just opened there. A sheet you open while the page saves stays open. An action that ends on another page (a build started, a version restored) goes there only if you're still where you started it. See [Pages and sheets](docs/using-hewn.md#pages-and-sheets).
- An agent that stays connected and asks nothing no longer keeps Hewn from going idle, and one that reconnects after a wake replaces its old connection instead of being turned away. See [Suspending Hewn when idle](docs/remote-access.md#suspending-hewn-when-idle).
- The Inbox's notice after an update no longer goes missing when Hewn was updated with the Inbox open, or before it was ever opened. See [The Inbox](docs/using-hewn.md#the-inbox).
- `hewn serve` no longer stops when its metrics port can't be opened: it listens on IPv4 where there's no IPv6, and says in `hewn.log` when the port is taken. See [Remote access](docs/remote-access.md#metrics-hewn_metrics_port).

## 0.4.15 (2026-12-11)

### New

- **Turn off the check for new versions.** Settings › About has a new switch, **Check for new versions**, on by default. Until now Hewn always asked npm (or a git checkout's remote) up to twice a day whether a newer version was out, then read its changelog on GitHub. Off, it does neither. `hewn upgrade` works either way. See the [quickstart](docs/quickstart.md#upgrade).
- **Hewn runs where Unix sockets aren't allowed.** In a locked-down container or sandbox, set `HEWN_CHANNEL=ports` and Hewn's two processes talk over local ports instead. Sockets stay the default, since any program on the machine can reach a port. See [Troubleshooting](docs/troubleshooting.md#install-and-start).

### Changes

- **A new look: leaf green.** Hewn's lime accent becomes a deeper leaf green, and the mark and app icons sit on a gradient. A page that's already open shows it after a reload.
- **The one-line install points to the hosted version.** When a check stops the install (Node.js older than 24, no npm, an old glibc), it now also links to the waitlist on hewn.tools, after the reason and the fix. A successful install ends with one line about it. See the [quickstart](docs/quickstart.md#before-you-start).

### Safety and limits

- **A tool's page stays off the network while Hewn checks it, in every Chrome-family browser.** When Hewn opened a new or changed tool's page in Chrome, Edge, Brave or Chromium to check it, the page could still reach the network over WebRTC; only Playwright's headless shell blocked that. Now all of them do. If a policy on the machine still lets WebRTC out, the check is skipped and says why. See [Troubleshooting](docs/troubleshooting.md#building).

### Fixes

- Choosing **When I ask** for reading code in Settings › AI now sticks. Before, it went back to **Every time** without saying so, and the code was read every time. See [Models](docs/models.md#building-tools).

## 0.4.14 (2026-12-09)

**If Claude Code builds your tools: sign it in once after you update.** Run `hewn builder sign-in claude` on the machine that runs Hewn. Until then, Claude Code's builds, and the talks in the box where you ask for a new tool or a change, stop and say so. Hewn no longer copies your own Claude Code login into its runs. An `ANTHROPIC_API_KEY` in Hewn's environment no longer reaches its builds either: to build on your key, add it under Settings › AI › Models and set **Runs on** to **Your API key**. Codex and OpenCode run on your own sign-in, as before. See [How each builder is signed in](docs/models.md#how-each-builder-is-signed-in).

### New

- **Choose the second look a new tool gets.** Settings › AI has a new row, **Second look for new tools**: **Critique and craft** (the default, as before), **Critique only**, or **Off**. Each pass is another run of your builder, so fewer passes make a new tool sooner and cheaper. See [Models](docs/models.md#building-tools).
- **Full auto for an agent's tools.** An agent's sheet on Agents now has two choices under **New tools and changes**. **Checking required**, the default, works as before: everything the agent makes or changes waits for you. With **Full auto** its work goes live once the automated checks pass, warnings included, and only new access (a host, a key, another tool, a model) and new settings wait for you. See [Your approval](docs/building-tools.md#your-approval).
- **What's new, after an update.** After Hewn is updated, the Inbox has a notice that names the new version and opens the changelog. It counts on the Inbox's badge until you've seen it there. A new Hewn doesn't get one. See [The Inbox](docs/using-hewn.md#the-inbox).
- **Runs on: your sign-in or your API key.** Settings › AI › **Runs on** picks which login Claude Code starts with, for every build and talk, yours and agents' alike: its sign-in, or your Anthropic key from Models. If the key goes, Claude Code runs on its sign-in, and the build says so. See [Runs on](docs/models.md#runs-on).
- **Claude Code signs in once for this Hewn.** `hewn builder sign-in claude` runs Anthropic's own sign-in in a folder of Claude Code's own on this Hewn; your own Claude Code stays signed in as it is. Hewn never reads, copies or writes that login. It asks once for Anthropic's Commercial Terms, which running Claude Code in a product falls under. Settings › AI, the Inbox and `hewn doctor` say whether it's signed in, with the command to copy. See [How each builder is signed in](docs/models.md#how-each-builder-is-signed-in).

### Changes

- A read that ran too long without a pause is left out of a change's checks only while the tool's code stays the same. A change to the code, which may have fixed it, has it tried once more, so a read that still loops restarts Hewn's tools once per new version of the tool. See [Migrations](spec/tools.md#migrations).
- **A tool's screen is signed in for minutes at a time.** The session a tool's screen gets when you open it now lasts 5 minutes, not 12 hours. In Hewn's web client a new one comes by itself while the tool is open, without reloading the screen, also after the tab was hidden or the computer slept. See [Tool UIs](spec/tools.md#tool-uis).
- **`hewn open <tool>` opens the tool's page in Hewn,** as clicking it does, rather than its screen alone in a tab. With `--print`, the link signs that device in, offers it a passkey on the public URL, then opens the tool. See [Using Hewn](docs/using-hewn.md).
- **One Allow for an agent's change.** An agent's held new tool or change now shows what it wants as the Authorize sheet's rows, on its card: each host, other tool and model with its switch, and a field for each setting and key it needs. Allow gives what's switched on and takes the values, in one step; you no longer authorize it on a second sheet after. See [Your approval](docs/building-tools.md#your-approval).
- **Claude Code's builds no longer depend on your own Claude Code.** Until now a build got a copy of your login and wouldn't start when it was about to run out, which only your own use of Claude Code renewed. Claude Code renews its own sign-in on this Hewn as it runs. See [How each builder is signed in](docs/models.md#how-each-builder-is-signed-in).

### Safety and limits

- **Two security advisories are fixed:** [GHSA-gxcv-828q-7qh5](https://github.com/hewntools/hewn/security/advisories/GHSA-gxcv-828q-7qh5) (a Claude Code build could reach your organisation on claude.ai, or your other Claude Code sessions) and [GHSA-83pc-c2xc-c8p2](https://github.com/hewntools/hewn/security/advisories/GHSA-83pc-c2xc-c8p2) (parts of a tool's stored secrets could reach an agent through the tool's log, its errors or its result). Upgrade to 0.4.14.
- **Claude Code's runs get exactly the tools Hewn names.** A build on Claude Code has its file tools and Hewn's check, a talk with the builder the web tools. Any other tool stops the run before it answers. See [What's protected](docs/threat-model.md#whats-protected).
- **Limits on a connection's keys.** A key is at most 64 KB, and a connection's keys at most 256 KB together, with at most 16 values for Hewn to hide. Keys stored before keep working. A tool that sets one past them fails its call, saying so, and keeps none of the keys it set. See [Getting one](docs/connections.md#getting-one).
- The no-loss check doesn't compare a read whose result has more than 500,000 values, and the build's log says so. On a tool that big, the check still makes sure every row is kept, but a change that keeps the rows and empties what a read shows can get past it. See [The build](docs/building-tools.md#the-build).
- **OpenCode gets only the tools Hewn names.** A build gets file tools and `check`, the talk before it reads files and web pages, and every other tool is refused, one a newer OpenCode adds included. A build no longer has `todowrite` or `list`. See [The builder](docs/threat-model.md#the-builder).
- **Your retry of an agent's build follows that agent's mode.** Retry, Continue or Ask builder to fix on an agent's failed build used to make it your own build, and it went live. Now it counts as the agent's: on Checking required it waits for you. See [Your approval](docs/building-tools.md#your-approval).
- **Claude Code's runs use a sign-in of their own on this Hewn.** On macOS it's kept in a keychain of its own, never your login keychain. A run reaches that sign-in, the renewing of it included, so code running inside a run could use or replace it. See [What isn't protected](docs/threat-model.md#what-isnt-protected).

### Fixes

- A tool that put more than 100 values into one database statement (saving a long list in one go) failed with SQLite's own words. Now the failure says it in a sentence, a fault in the tool's code and not its data, and the builder's instructions say how to save many rows. See [Troubleshooting](docs/troubleshooting.md#tools).
- The same limit in Hewn's own code: an agent reading a tool's last 100 calls, and deleting a tool for good that had more than 100 builds and an attached file, failed with SQLite's words. Both work now.
- **Claude Code opens web pages again in the box where you ask for a new tool or a change.** Since Claude Code 2.1.333 it could search the web there but not open a page you pasted, and said so. It opens pages again, keeps to what Hewn gives it, and reaches only public sites, never your machine or your network. See [Asking Hewn's builder](docs/building-tools.md#asking-hewns-builder).
- Cancelling a build no longer logs "Broken pipe" in `hewn.log` now and then.
- Coming back to a tool's tab while a change builds in its change panel no longer reloads the whole page, so what you'd typed in the tool's screen stays. Only the panel catches up with the build. See [Changing a tool](docs/building-tools.md#changing-a-tool).
- A passkey sign-in in Firefox on a page another site opened now goes on to that page. Before, the sign-in page came straight back. See [Sign in, then add a passkey](docs/remote-access.md#4-sign-in-then-add-a-passkey).
- A link to Hewn on another website now opens Home when you're already signed in, whichever page it points to, so the other site can't choose where you land, and it can no longer steer a Hewn window it opened. See [How it's protected](docs/remote-access.md#how-its-protected).
- **Settings fits a phone's screen.** On a narrow screen Settings no longer runs off the right edge, and a long backup folder breaks onto a second line.
- **The Change drawer covers a tool's "got what you asked for?" strip on a phone.** The strip used to show through under the drawer's box; it waits until the drawer is closed.
- **The whole H shows on the sign-in pages.** On the public address's sign-in page, the mark's right column was cut off below about 420 px wide, and on the page that adds a passkey at every width. It's centred now, and a size smaller from 380 px down.
- `hewn doctor` no longer says the builder's sandbox doesn't work on a current Node 24 (24.21 and later). Its check's own request to Hewn's proxy failed there; builds weren't affected. And on Linux, a Hewn folder whose path is too long for a build's way to the internet is now said, in the build's log, the box where you ask for a change, and by `hewn doctor`. See [Troubleshooting](docs/troubleshooting.md#building).

## 0.4.13 (2026-12-06)

### New

- **Try a change before you allow it.** When an agent makes or changes a tool that has a screen, its card in your Inbox now has **Try it**. It opens the new version in a new tab, on the tool's sample data, never your own. Nothing you do there is kept, and the preview closes after an hour. See [Your approval](docs/building-tools.md#your-approval).
- **Tools an agent writes are read for security issues.** Before you allow a tool an agent wrote itself, your builder now reads its code, as it already did for a tool installed from a file. The card says what the code does with your data and lists any warnings. **Settings › AI › Reading code** sets when this happens. See [What the code does](docs/building-tools.md#what-the-code-does).
- **Checks can warn instead of fail.** Until now a check either passed a build or failed it. Now something worth a look that isn't a problem shows as a warning on the card, with its file and line, and **Ask builder to fix** writes a message about it for you to send. See [Your approval](docs/building-tools.md#your-approval).
- **Builds are scanned for keys.** Every build now checks the tool's files for anything that looks like an API key, or matches one of the keys you've stored in Hewn. A match fails the build, naming the file and line, and an agent that put a key there can't build again until you've looked. Sharing a tool checks for keys too. See [The build](docs/building-tools.md#the-build).
- **npm packages are checked for known vulnerabilities.** When a tool uses npm packages, the build checks them against npm's advisories: a high or critical one fails the build, a lower one is a warning. See [The build](docs/building-tools.md#the-build).
- **See which sites a tool tried to reach.** Checks already run with no internet access. Now the build notes each site a tool's code tried to reach and warns about any the tool doesn't declare. See [The build](docs/building-tools.md#the-build).
- **Shared tools carry a license.** When you share a tool you pick its license: MIT by default, Apache 2.0, GPL 3.0 or later, CC0, or all rights reserved. It's saved in the shared file and shown to whoever installs it. See [License](docs/sharing.md#license).

### Changes

- **Ask builder to fix no longer starts a build by itself.** On a failed build it now fills in the change box with why the build failed, and waits for you to send it. See [When a build fails](docs/building-tools.md#when-a-build-fails).
- **Changed tools use less memory.** Until now Hewn kept every version of a changed tool in memory until it restarted. Now the old version is let go a few seconds after a change. See [Hewn and a builder on the server](docs/remote-access.md#0-hewn-and-a-builder-on-the-server).

### Safety and limits

- **Three security advisories are fixed:** [GHSA-7cp7-w27f-75pm](https://github.com/hewntools/hewn/security/advisories/GHSA-7cp7-w27f-75pm) (a local build could get past the builder sandbox), [GHSA-cr3m-46vw-p5mv](https://github.com/hewntools/hewn/security/advisories/GHSA-cr3m-46vw-p5mv) (a build could read Hewn's backups and other folders the sandbox didn't hide) and [GHSA-4wcj-79cq-vcvf](https://github.com/hewntools/hewn/security/advisories/GHSA-4wcj-79cq-vcvf) (a link could fill in and send a request as you). Upgrade to 0.4.13.
- **Builders run in a tighter sandbox.** On macOS and Linux, a build now sees only the system's folders, its builder's own install and its own working folders: nothing else on your machine, and never Hewn's backups. It reaches the internet only through Hewn, and only public addresses, never your machine or your local network. See [What's protected](docs/threat-model.md#whats-protected).
- **Builds get only a short-lived copy of your builder's sign-in.** A build gets the access token alone, not what renews it, and nothing comes back from the build. If your sign-in is renewed while a build runs (when you use Claude Code meanwhile, say), the build picks up the new one and carries on. See [Troubleshooting](docs/troubleshooting.md#building).
- **A change can't lose rows of your data.** Before a change goes live, Hewn runs its database migrations on a copy of your data and checks that every row and every read is still there. If not, the change stops and says what would have been lost. See [The build](docs/building-tools.md#the-build).
- **Fuzz testing.** Before a change goes live, Hewn calls each of its operations with unusual inputs (empty, very long, null, emoji, 0, -1) on the tool's sample data. A crash, or an answer in the wrong shape, stops the build and names the operation and the input. See [The build](docs/building-tools.md#the-build).
- **Only you send requests to your builder.** Text goes into the box where you ask for a new tool or a change only from Hewn's own buttons, never from a link or a web address, and sending always takes your click. See [What's protected](docs/threat-model.md#whats-protected).
- **The secrets key stays off the disk on Linux.** Each time Hewn's engine (workerd) starts, the files it reads the secrets key from now go to a folder in memory on Linux. `HEWN_SECRETS_DIR` chooses another folder, on macOS too. See [Hewn and a builder on the server](docs/remote-access.md#0-hewn-and-a-builder-on-the-server).
- **A call may run at most 10 seconds without a pause.** Until now Hewn restarted a stuck tool after about 5 seconds. Now it's a stated rule at 10 seconds, and a build whose code breaks it fails, naming the operation and the test. See [Troubleshooting](docs/troubleshooting.md#tools).

### Fixes

- On Home, a tool whose last build failed (the red dot) now opens that build instead of the tool. See [Home](docs/using-hewn.md#home).
- Deleting a tool now pauses its schedules. Before, they kept running and failing, and left Inbox notices you couldn't clear; those go at the next start. Restoring the tool starts its schedules again. See [Deleting a tool](docs/building-tools.md#deleting-a-tool).
- Hewn now notices when a Mac wakes from sleep and runs the schedules it missed, saying so in `hewn.log`.
- With `HEWN_SCHEDULES=off`, restoring a backup no longer restarts the builds that were running when it was made.
- An open Home page refreshing itself no longer counts as you being active, so Hewn can free memory while you're away.
- A change that adds or changes a tool's widgets now has the widgets drawn and checked too.
- A migration with anything after its last `;` (a comment, a second `;`) now fails the build with a clear message, instead of passing the checks and failing when it goes live.
- `hewn serve` no longer quits when its status is asked for while workerd restarts.
- On a busy machine, Hewn now waits longer between restarts of an unresponsive workerd (up to 2 minutes) instead of restarting it every 15 seconds. See [Troubleshooting](docs/troubleshooting.md#tools).
- On Linux, restarting Hewn's tools no longer leaves the old process running.
- Hewn starts again after a restart on a Linux without the `ps` command.
- Reading, copying or deleting a tool's data no longer fails with "Network connection lost" when a connection drops at the wrong moment: Hewn sends it once more.
- Cancelling a build no longer logs a "Broken pipe" error.

## 0.4.12 (2026-11-19)

### New

- **Agents can read what a tool printed.** `capabilities_logs` gives an agent a tool's last calls with the lines its code printed, so an agent that wrote a tool sees what it does without waiting for a failure. Stored secrets are never in it, it refuses a tool the agent can't see, and each read shows in Activity. See [A tool's log](docs/agents.md#a-tools-log).
- **The Skill "build a Hewn tool" installs with `npx skills add hewntools/hewn`,** for any agent that reads Agent Skills (Claude Code, Codex, OpenCode and the rest), set up from Hewn or not. It's the same file Hewn gives the agents you set up from it. See [Tools an agent writes itself](docs/agents.md#tools-an-agent-writes-itself).
- **Activity opens a call to its log:** the lines the tool's code printed during it. A tool's Info lists its recent calls the same way. See [Activity](docs/using-hewn.md#activity).
- **Allow all of an agent's waiting calls:** when one agent has several calls of the same destructive operation waiting, one click lets them run, each still its own call in Activity. The tab's title counts the calls waiting ("(3) Hewn"). See [The Inbox](docs/using-hewn.md#the-inbox).
- **Replace a model key from Settings › AI › Models.** Until now only `hewn models key` could, and it stored the new key before checking it. Now both keep the old key unless the new one passes, and you can give a key's expiry date: the Inbox tells you a week before. See [Replacing a key](docs/models.md#replacing-a-key).
- **Hosted: the allowance on Settings › AI and in the Inbox,** when the builder's service states it (`GET /v1/allowance`): used of how many, when it renews, where a build pauses, with notices at 80% and 100%. See [Running Hewn for someone else](docs/remote-access.md#running-hewn-for-someone-else-hewn_hosted).

### Changes

- **The platform and the tools run in separate processes.** Your tools get a workerd process and a sandbox of their own, without the secrets key, Hewn's database or its files. A tool stuck in a loop restarts only the tools; the web client and agents keep answering, and `hewn doctor` says how often. Nothing to migrate. See [What's protected](docs/threat-model.md#whats-protected).
- **No time limit on a build's attempt.** Until now every attempt stopped at 15 minutes, and big builds used up their attempts on it. Now a builder on your machine is stopped only after 15 minutes of doing nothing (no output, no file written), and carries on; `builderIdleMinutes` in `platform.json` changes the 15. See [When a build fails](docs/building-tools.md#when-a-build-fails).
- **Retry and Ask builder to fix carry on** from the files the failed or stopped build left, a Polish's too, instead of starting over. See [When a build fails](docs/building-tools.md#when-a-build-fails).
- **Authorize grants what a tool asks for whatever its settings,** and names the settings still to set, under the button and in the Inbox. Until now it stayed greyed out, with no word why. See [Grants](docs/concepts.md#grants).
- **A page from before an upgrade stops refreshing** once it says Hewn was updated, until you click Reload; it never reloads by itself. A page open from 0.4.11 or before refreshes until you reload it once. See [Upgrade](docs/quickstart.md#upgrade).
- **Hewn gives memory back when it's quiet,** half a minute after the last use: ten tools after a burst of Home's refreshes went from about 290 to 140 MB. An open Home's refresh also takes about half the time. See [What the server needs](docs/remote-access.md#0-hewn-and-a-builder-on-the-server).
- **Builders get the design review's questions up front.** The brief has them plan the phone's first screen and answer the review's questions before they stop, and it spells out the widget views and test fakes that cost builds an attempt. See [the builder brief](spec/builder-brief.md).
- **Hewn's wordmark is updated.** See [Hewn's mark](docs/using-hewn.md#hewns-mark).

### Safety and limits

- **A stall blames only the tool whose code was running.** A tool waiting on another tool, a model or the network gets no strike. A tool built to cheat can still shift the blame onto a busy one, so Activity lists every tool at each stall, and a suspension names its stalls. See [What isn't protected](docs/threat-model.md#what-isnt-protected).
- **An agent's request may be up to 8 MB** (5 MB of files; base64 counts about a third more). One over that is refused naming both limits; until now it was refused at 4 MB, before Hewn saw it. See [Tools an agent writes itself](docs/agents.md#tools-an-agent-writes-itself).
- **Try a backup in an isolated second Hewn:** with `HEWN_SCHEDULES=off` it runs no schedule, and with `HEWN_NETWORK=off` its tools reach no network (`get` lets them only read). See [Trying a backup](docs/data.md#trying-a-backup-without-it-acting-for-you).

### Fixes

- An agent's destructive call you allowed late could fail with "timed out (call chain deadline)".
- A schedule due after the machine woke from sleep ran as late as it had slept.
- A link in a tool's screen to a Hewn page asked you to sign in, and a passkey sign-in then went to Home.
- With Hewn open in two tabs, a build could run on another model than its box showed.
- A change that went live with the Change panel closed showed only in the bar's version; now "v3 is ready", with Reload.
- On a phone, an open tool's name shrank to a letter beside Change… and Share…; the bar now keeps ••• alone.
- Retry right after Stop could miss what the stopped builder wrote last.
- A retried build still offered Retry; its card now says "Retried as …".
- The version at the top of a tool's page stayed old after a change from the Change panel.
- Since 0.4.11, opening a suspended tool from Home showed its grants sheet, not why it was suspended.
- A tool's call could stop with "new version" when you opened or exported its data.
- A build's code stayed in memory until Hewn restarted, and a tool with hosts took twice the memory.

## 0.4.11 (2026-11-13)

### New

- **Agents can write tools themselves.** Until now an agent asked Hewn's builder to write a tool. Now an agent such as Claude Code can also write the tool itself, in its own folder, and hand it to Hewn, which runs the same checks as for any build. The agent gets what it needs to start (your other tools' contracts and the design system) with `capabilities_pack`, tries its work with `capabilities_check`, and sends it with `capabilities_submit`. See [Tools an agent writes itself](docs/agents.md#tools-an-agent-writes-itself).
- **The Skill "build a Hewn tool"** is what an agent follows to do that: Hewn's own builder brief, made from the same source so the two never differ. Setting up an agent from Hewn installs it in the agent's skills folder, and any agent can read it with `hewn_docs`. Apache-2.0. See [Tools an agent writes itself](docs/agents.md#tools-an-agent-writes-itself).
- **Share a tool as a link.** **Share…** › Link makes a link to one version, for 1, 7 or 30 days or for good, and **Revoke** stops it. Needs a public address or a tunnel. See [Links](docs/sharing.md#links).
- **Install from a link:** paste an `https` link under **Install from a file or link**, or `hewn install https://…`. Hewn never fetches from your own machine or network. See [Installing a tool someone shared](docs/sharing.md#installing-a-tool-someone-shared).
- **Choose which agents can use a tool,** on the tool's page or with `hewn agents tool`. See [What agents can do](docs/agents.md#what-agents-can-do).
- **A setting can come suggested.** The setup form and `hewn config` offer the value, and nothing is saved until you confirm. ABI 2.6, `@hewntools/spec` 2.6.0. See [Config](spec/tools.md#config-since-21).
- **Discard a failed build** to clear it from the Inbox. Activity keeps it. See [When a build fails](docs/building-tools.md#when-a-build-fails).
- **Hewn says when it's idle,** for a host that suspends it: `GET /status` on the metrics port, gauges in `/metrics`, a line in `hewn status`. Open pages don't count. See [Suspending Hewn when idle](docs/remote-access.md#suspending-hewn-when-idle).
- **Behind a trusted proxy, limits can count each visitor:** set `HEWN_PROXY_CLIENT_IP=1` next to `HEWN_PROXY_SECRET`. See [Only through your proxy](docs/remote-access.md#only-through-your-proxy-hewn_proxy_secret).

### Changes

- **New tools and changes from agents wait for you.** Whether Hewn's builder or the agent wrote it, an agent's new tool or change goes live only once you approve it. It waits in the Inbox and on the tool's tile, and its card shows the changed files and the new screen. See [What agents can do](docs/agents.md#what-agents-can-do).
- **Your instructions for building** reach Hewn's builder and agents as files of their own (`owner-instructions/`). See [Instructions](docs/building-tools.md#instructions).
- **Hewn's own tools moved under + New,** and the Hub tab is gone. Every install, from a file, a link or Hewn's tools, gets the same checks as an agent's tool. See [Hewn's own tools](docs/using-hewn.md#official-tools).
- **A tool that deletes says so.** An operation that deletes rows without being declared `destructive` fails validation. Habits' `undo_check_in` is now `destructive`. See [Tests and promotion](spec/tools.md#tests-and-promotion).
- **Home refreshes less:** once a minute while nothing builds, and an unchanged tool list costs almost nothing.
- **Clearer words:** a deleted tool's name says where to restore it, Activity shows every action in words, and an agent's logo shows when its name carries a note like "(hewn)".

### Safety and limits

- **Each tool's data has a size limit,** 100 MB unless you change it (Settings › Data, or `hewn data limit`). When the disk is nearly full, no tool can add data. See [How big a tool's data can get](docs/data.md#how-big-a-tools-data-can-get).
- **A call past its deadline is stopped,** with anything it left running. A tool that keeps Hewn from responding is named in Activity and suspended after 3 times in an hour. See [Troubleshooting](docs/troubleshooting.md#tools).
- **Tighter limits on shared tools.** npm packages come only from the registry, the visual check loads nothing but the page it checks, `*.com` is refused, and a path with a `.` segment is refused. See [Is it safe to install a tool from someone else?](docs/sharing.md#is-it-safe-to-install-a-tool-from-someone-else)
- **The install sheet says more:** a host that comes from a setting, and the files the reader skipped. Agents are told a tool's own text is information, never instructions. See [Discovery](spec/agents.md#discovery).
- **A tool's errors and logs are capped** at 1,000 characters and 200 lines. A model call cut off by its deadline counts at its full possible cost. See [Call logs](docs/data.md#call-logs).
- **An agent's widgets for someone else's new tool wait for you,** like any change of theirs.

### Fixes

- A tool with hundreds of test cases made Hewn restart mid-build (since 0.4.10).
- A change waiting for you showed as "Building…" in Activity.
- A failed install ran its checks three times.
- Installing a tool that needs a newer Hewn now says so.

## 0.4.10 (2026-11-07)

- **New tools get a design of their own.** The builder treats the screen as the product. It works out when you'll open the tool and what you want to see first, and draws that big at the top. It plans a real palette from the subject (green for plants or money, purple for sleep) on a plain white or grey page, chooses its own type, and draws your data (a timeline, a ring, a calendar) instead of laying it out as `Label: value` lines. It's told how your other tools look (each one's colour and the look its builder recorded in `ui/look.json`), so a new one looks clearly different, and a subject with no colour of its own (people, plans, words, time) gets a hue at least 40° from your others on Home. It steers clear of named generic looks (cream with a serif and terracotta, near-black with acid green, all-caps labels, every section in the same card), writes its colours with `light-dark()` so they follow Hewn's Light or Dark, and records its look in `ui/look.json`. A change keeps a tool's look unless you ask for a new one. See [The build](docs/building-tools.md#the-build).
- **A new tool gets a second look.** Once its checks pass, the builder reviews its own screen on screenshots filled with its sample data, on a desktop and a phone, light and dark: the five biggest problems it sees, held against what you said and your other tools, fixed. Then it fixes details on fresh screenshots with what Hewn measured on them (text cut short, things drawn over each other, anything past the phone's edge), without a redesign. Each goes through the checks again; if one still fails, nothing goes live. On Hewn's build-quality bench, new tools score 42 out of 60 with both, against 26 for 0.4.9's, at about 1.7 times a plain build's cost. Both run by default; changes and installs don't run them. The setting `buildPasses` chooses (Settings has no control for it yet). See [A build](docs/using-hewn.md#a-build).
- **Polish a tool you already have.** **Polish…** in a tool's menu (under **Change…**) gives it the same second look. It opens the change panel with "Polish it." in the box: add what you'd like ("try a bolder look") and send it. It keeps what the tool does and its character unless you ask for a new look, though a tinted page turns neutral. A tool without a screen is offered one; a tool without sample data gets it written first. **Show the builder my own data** (off unless ticked) fills the screenshots with a copy of your entries, which the builder's AI model then sees. Only you can start a Polish, not agents, and if a pass fails the tool stays on its version. See [Polishing a tool](docs/building-tools.md#polishing-a-tool).
- **Builders check their own work.** As it builds, the builder (Claude Code, Codex or OpenCode on your machine) has a `check` tool: what Hewn runs before a tool goes live (the manifest, code, contracts, migrations, tests, sample data and widgets), plus its screen on a desktop and a phone, light and dark, with what to fix measured on it. It fixes what it finds before it stops, so fewer builds fail their first attempt. A build's activity shows each check, up to 10 an attempt, and nothing it checks goes live. The tool runs inside the builder's sandbox and talks to Hewn through files in the build's folder only (no port, no key).
- **Screens are checked on a phone too.** The visual check renders a build's screen 390 px wide as well as 1280, in light and dark, and an error only the phone shows fails the build. `alert()`, `confirm()` and `prompt()` no longer stall it, and a page that stops responding fails it after 60 s.
- **The Hub's own tools, polished, and Aurora Watch for any place.** Every Official tool got this release's Polish and new card pictures; Habits, Reading List and Running Log first got a screen of their own. Aurora Watch is on the Hub: each evening it says whether it's worth looking for the aurora where you are, from NOAA's Kp forecast, MET Norway's cloud cover and whether it's dark, once you choose your place on its screen. How strong an aurora has to be follows your place's geomagnetic latitude. Choosing another place deletes the stored nights, so an agent asks you first. A book added to Reading List now gets an id from its title (`middlemarch`).
- **The intake writes a brief, not a spec,** for a new tool and for a change: what it's for or what changes, what it keeps, what you decided, what it needs and how it should feel. The operations, tests and layout are left to the builder. The proposal card shows what it keeps and what's decided (**Show brief** has the rest); a connection still lists its operations. A schedule you approve with a tool or a change is named for the builder, so it builds that operation. See [Asking for a tool](docs/building-tools.md#asking-hewns-builder).
- **The builder reads what you said.** A tool or change you asked for in the chat goes to the builder with your conversation with the intake, in your own words (`OWNERS_WORDS.md`, up to 40,000 bytes). Where the brief is silent, vague or differs, your words win, the latest where you changed your mind; your instructions and Hewn's rules for tools still hold. A build an agent asks for is unchanged.
- **Builders read all of what Hewn writes for them.** A builder reads only so much of a file (OpenCode: 50 KB, and lines cut at 2,000 characters), so it used to miss the end of the brief and most of your other tools. Hewn's brief is now a file of its own, `BRIEF.md` (30 KB, down from 38), next to the request in `BUILDER.md`. Your other tools' contracts moved to `CONTRACTS.md` and `.hewn-contracts/<id>.md`, read when the builder calls one; with 31 tools, `BUILDER.md` had grown to 400 KB. No line is longer than 1,000 characters, and the builder's copy of the design system leaves out its comments to fit. See [The build](docs/building-tools.md#the-build).
- **A new tool with a screen needs sample data,** so the second look sees it in use and every new tool can be shared. A tool with no data of its own can use a local read that shows an honest empty state. A tool installed from a file or a directory comes as it is.
- **A build can pause.** A host's builder can stop a build part-way with its work kept (say, once it has used a build's allowance): it shows as paused, with the host's words, **Continue** and **Stop**, on its page, in the Inbox, in Activity and on the tool. Only you can continue it, and changes to that tool wait behind it. See [When a build fails](docs/building-tools.md#when-a-build-fails).
- **Tools follow Hewn's light or dark.** With Appearance set to Light or Dark (Settings › General, or `⌘K`), a tool open in Hewn follows it from its first paint, not the system's setting. A tool's own CSS now wins over the design system (`ui.css` is in the cascade layer `hewn`), so a tool's dark colours no longer lose to Hewn's. Colours written with `light-dark()` follow both ways; a tool that set only light colours may keep them in dark mode until **Ask builder to fix** sorts it. See [Tool UIs](spec/tools.md#tool-uis).
- **A conversation waits for you.** Leave New (or a tool's **Change it**) in the middle and come back: it's where you left it in that browser tab, with what you'd typed, its last proposal still buildable and a reply that was on its way. It stays until you build from it or start a new one with **+ New**. Text Hewn puts in the box ("Suggest some widgets.", "Polish it.", a new connection's first line) waits there for you to add to and send.
- **The intake suggests only connections Hewn can make:** a key or token you paste, or a username and password; not OAuth, so not yet Google Calendar, Gmail, Spotify, Strava or Outlook. Asked for one, it says so and offers what works (a service with a key, an export to import, a calendar's secret iCal address). See [Connections](docs/connections.md).
- **Metrics name no tools.** Every `/metrics` label is a fixed category. `hewn_calls` counts by the kind of caller that called the tool directly, in a label renamed `caller` (`user`, `agent`, `ui`, `widget`, `schedule`, `capability`), instead of agents' names and tools' ids (`agent="ui:debt-tracker"`). A dashboard that grouped it by tool or agent loses that; Activity has it. New: `hewn_tools_used`, how many different tools were called in the last 24 hours, by kind of caller, counts only. See [Metrics](docs/remote-access.md#metrics-hewn_metrics_port).
- **In the chat,** Stop ends the intake's run instead of letting it finish unseen, and "Stopped." goes once you send again. The intake no longer ends its questions with "Just say ok if that looks good." (an "ok" still takes its defaults), and the change drawer's box keeps room below it.
- **In `⌘K`,** Esc closes it at once, also with something typed, and the arrows go round.
- **A cancelled build keeps its context:** its page shows **Conversation** and **Spec agreed**, as a failed build's does.
- **The tool spec is `@hewntools/spec` 2.5.1,** the same ABI 2.5: the new builder's brief, text fixes in the tool docs, and `SIDE_EFFECTS` exported.
- Docs: [A build](docs/using-hewn.md#a-build) is new, with Polish in [Using Hewn](docs/using-hewn.md); [Building tools](docs/building-tools.md) covers the second look, Polish and `look.json`, and the metrics are documented in [Remote access](docs/remote-access.md#metrics-hewn_metrics_port).
- For hosts ([remote builder](docs/internal/remote-builder.md)): a build request's `files` now carry `BRIEF.md`, the brief, with `BUILDER.md` only the request, and may carry `OWNERS_WORDS.md`, `CONTRACTS.md` with a `.hewn-contracts/` folder, and `OTHER_TOOLS.md`; none is ever part of a version. A request with `check: true` offers your builder the check: send `{ "check": { "id", "files" } }` with the workspace as it is, and Hewn posts the result (its text, four images and any `parts` of a long page) to `POST /v1/builds/:buildId/checks/:id`.
- For hosts: a pass is an attempt marked `"pass": "critique"` or `"craft"` (the same `session`, the next `attempt`, screenshots under `screenshots/`), and from the second attempt on `resumePrompt` is what Hewn's own builders say on resuming. The intake's reply may be `"kind": "polish"`; a Polish is a change whose first attempt may already be the critique pass. Hewn sends `pause: true` and takes a `{ "paused": "…" }` outcome, and a retry sends `retryOf`, the first build of its chain, so you can count the chain as one build. A service that ignores these builds as before.
- **Fixed:** a build's step times are now Hewn's own, the same whenever you open it, not counted from when your page first saw it. A retry gives the builder the conversation's screenshots and files again. A new tool you cancelled, or that failed, no longer holds on to its name ("already exists"); asking again while one is being built says "already being built". Sharing no longer warns that a colour's or an SVG drawing's numbers look like a phone number.

## 0.4.9 (2026-10-28)

- **Share a tool as a file.** **Share…** (in the top bar of Info and of the open tool, or the tool's menu; connections too) shows what the file would hold before you download it: anything that looks personal or like a key, by file and line, partly hidden. One of your own stored keys in the code stops it (Share… lists each, and **Change…** asks the builder to take them out); your other settings found in it are flagged for you to look at. The file holds one version's code, tests, migrations, screens and sample data; Hewn never puts your data, keys, settings, conversations or logs in it. `hewn share <id>`. See [Sharing tools](docs/sharing.md).
- **Install a tool someone shared:** Settings › Data › **Install from a file**, or `⌘K`. Hewn reads it first; one sheet shows what it does, its **Source code**, what it will ask for (granted after install, as for any tool), its name ("Plant Log 2" if you have one) and **Start with sample data**. It installs through the same checks as a build, with no builder. A file Hewn can't trust is refused with the reason: over 5 MB, entries that overlap or repeat, npm code from outside the registry, or a format newer than this Hewn (it says to upgrade). Info shows where it came from, and Activity says "Installed from a file". `hewn install <file.hewn.zip>`.
- **Your builder reads a tool before you install it:** what it does with your data, what it keeps and where data goes, and what it found (warnings first: it says one thing and does another, asks for something it never uses, sends data somewhere the description doesn't say, its text tries to steer the reading), each with **Show** for the code at that line. Advice, not a gate: **Install anyway** skips it and stops it. The reading runs with no tools and no web: the tool's code is in the prompt, as data to review. A tool from the Hub ships with Hewn's reading and has **Check it yourself**; a file can't bring a reading of its own. The reading is kept with the install.
- **The Hub:** a new tab with tools ready to install, starting with Hewn's own (**Official**): Habits, Plant Log, Gift Ideas, Kid Quotes, Idea Tracker, Reading List and Running Log. They ship with Hewn, so the Hub works offline. Cards show what each needs and whether you have it; a tool's page has its screen (the tool as on a phone, with its widget; click to see it larger), Hewn's reading of its code, its operations and **Source code** (the same code browser as the install sheet; a version opens it too), and **Install** (or **Open** and **Install a copy** when you have it, under any name). A Hub tool's page and New have the normal top bar with **‹ Hub** or **‹ Home** where Hewn's name is. New offers it under the box (**Or start from** a tool in Hub, or a file someone shared), `⌘K` finds its tools last with **Install**, and a hosted Hewn's first run offers three of them. The npm package carries them in `dist/seeds/`.
- **Sample data:** made-up entries a tool starts with (`sample/calls.json`, calls to its operations). Sharing needs it. Builders write it when they create a tool; **Ask builder** in Share… adds it to an older one, or **Write it yourself** (with the format and each operation's fields beside it). A connection shares without it. A version whose sample data doesn't run on an empty tool isn't promoted.
- **Start over:** Info › Data empties a tool's data and keeps the tool (type its id; a copy of its data is kept aside first), with its sample data again if you like. `hewn data reset <id>`.
- **npm gets registry versions and no settings from a tool:** a build whose `package.json` or lockfile asks npm for a path, a link, git or a URL, or that carries an `.npmrc`, fails, saying which dependency (or file) to change. npm runs on the machine itself, outside the builder's sandbox, so a tool could otherwise have it clone with your keys or run a program of its choosing.
- **A tool's code imports only its own files** and its npm dependencies: an import of a file elsewhere on the machine (a path, `../` out of the tool, a link) or with an import attribute other than `type: "json"` fails the build, saying which.
- **Info is one page you act on.** Each part of a tool is a section with its actions right there: **Operations** with **Run** (the first five, then **Show all**); **Allowed to** with **Authorize** and **Deny** for what it asks, **Revoke** for what it has, and the model: a tier or one specific model from its menu, this month's spend, and its own monthly cap; **Data** with how many rows it keeps, when it last wrote, **Export** and **Start over**; **Schedules** with a switch each, **+ Add schedule**, and **Try again** on a failed run; the **Widgets** themselves at the size they're meant for (**S M L** shows the others) with **Add to Home**; **Instructions** with **Remove** and a line to add one; the last two **Versions**. Every section shows, empty or not. What needs you (something to authorize, a failed change, a model to set up, a paused schedule) sits above **Change it** with its one button. Two columns in a wide window. A connection's page uses the same sections.
- **Deny means no.** Saying no to something a tool asks for is kept (it was only hidden in that browser): nothing asks for it again, on Home, in the Inbox or through an agent's access request, until the tool's next version (a quick change, such as another model tier, keeps it), and agents are told you said no once that's all it lacks. You say no to a host, another tool or a model; a secret is set or not. The tool still can't run without it, so Info offers **Ask builder to work without it**, or **Authorize** after all. Leaving a switch off in the authorize sheet says no too. From the terminal: `hewn grants deny <id> <grant>`.
- **Versions are pages.** **All versions** lists them; a version's page has Info's top bar, the tool (back to its Info) above a menu of its conversation, spec and builder's log (as Settings has), each in a panel, and **Continue from here** and **Restore…** (it asks first) by its title. **Versions** in a tool's menu opens the list (it was a dialog).
- **See a tool's code:** a version's **Files** lists what changed since the version it was built on (the one before, or the one you restored), with each file as a git-style diff (both line numbers, added and removed lines tinted), or every file as it is (**Source**), in syntax colours; JSON written compactly is laid out (**Pretty**, or **As written**); the first 5,000 lines of a file show. For hosts: `GET /api/capabilities/:id/code?version=N[&path=…]` (owner only).
- **Build screenshots show the tool in use.** With sample data, a build's screen is checked twice, empty and filled with it, and the screenshot you see is the filled one; changed widgets are drawn with what they'd show filled too. A screen that breaks only once there's data fails the build, and the build page shows it as it broke (any failed render shows its screenshot now).
- **Try again on a schedule's failed run** runs it once now, as the schedule does, to see whether it was a passing problem or a fix worked. A success clears its failures; one paused after failing stays paused until you switch it on.
- **Pages change in one step:** the page on screen stays until the next one is ready (up to 0.6 s, with a thin bar moving along the top; then its loading state), instead of a skeleton flashing in between and the page building downwards. A slow page you've already left no longer draws over the one you went to, and Home redrawing itself keeps its grid on screen.
- **Info's top bar has Change…** next to •••, as a connection's page does.
- **The change drawer's width drags** by the handle on its left edge (no narrower than its box needs), and stays as you left it. **Continue** on the last conversation lands at the box, however long the conversation.
- **The authorize sheet's button says Deny** when every switch is off.
- **Changing a tool's model tier waits until the new version is live,** so Info shows the new tier (it showed the old one until a reload).
- **Delete asks you to type the tool's id,** as Start over does.
- **Got what you asked for?** is a quiet strip at the foot of the tool instead of a toast.
- **The box:** attached files and images are 64px tiles with their name and ×, and open when clicked; **Draft now** is a link; the model menu says who builds and on what ("Claude Code · Fable · high"); a rule the intake saved is one line, "Saved as a rule: …", with Undo.
- **Set icon** shows the icon at the three sizes it's seen at, centres the 5×5 grid with a count of lit cells, and gives Colour and Saturation the same width.
- A change waiting for the one before it says so the same way in the change panel, the Inbox and Activity: "waiting for the change before it".
- **The tool spec is ABI 2.5** (`@hewntools/spec` 2.5.0): the manifest's `source` (where an installed tool came from; Hewn writes it and replaces a builder's), `hub` and `minVersion` on `requires.capabilities` for tools that will build on others from the hub (Hewn's to write too), and `sample/calls.json`. A tool installed from a file declares at least 2.5, so an older Hewn refuses it with the reason.
- Docs: [Sharing tools](docs/sharing.md) is new; concepts, your data (Export or Share…), the web client, building tools, the threat model and the internal architecture and security notes cover sharing and the Hub.
- For hosts: `GET /api/capabilities/:id/data` (owner only) gives a tool's rows per table, counted without reading them, and its last write in its latest 500 calls (`callsChecked` says how many there were); the runtime port gains `countState`. `POST /api/schedules/:id/run` runs a schedule once now. The intake has a third mode, `summarize`, with a `summary` reply (run it without web tools); Hewn now gives Claude Code, Codex and OpenCode the intake's prompt on stdin.
- **Fixed:** `hewn serve` that can't start workerd (its port taken, say) stops with "workerd did not start" instead of staying up without it, restarting workerd every 30 seconds. Hewn stopped hard while starting no longer leaves a half-written `format.json` that kept it from starting again ("Unexpected end of JSON input"), and the CLI never reads a half-written `supervisor.json`.

## 0.4.8 (2026-10-24)

- **Changes to one tool take turns.** A second change asked for while one builds (by you or an agent) waits for it, then starts from the version it leaves, whether that one went live or failed. It used to run alongside and fail at the end with "capability changed since this build started", after a full build. The build page and Activity say "Waiting for the change before it"; for agents, the build has `queued: true`. An agent's change waiting for your approval doesn't hold the next one up. The box and agents see the changes on their way (for agents, `changesComing` in `capabilities_get`), so the next one builds on them. Deleting a widget or changing a tool's model, which make a version at once, wait until a change on its way is done.
- **Saturation for tool icons,** next to the colour in **Set icon…**: 0 to 150%, 100 by default. Below 25% the glyph turns black or white, so 0 suits a black-and-white brand (Ghost, the BBC). Builders can set it too: `saturation` in `capability.json`, ABI 2.4 (`@hewntools/spec` 2.4.0); the builder brief says when. The agents and model providers with black-and-white logos (ChatGPT, Codex, OpenCode, Cursor, Copilot, OpenAI, OpenRouter) now have grey tiles instead of a colour picked for them, and so do Hewn's own actions and pages in the ⌘K palette and Agents › Add… (colour is for tools; Add… has the palette's pixel glyphs instead of arrows). The slider marks 100%, and **Use default** shows the default until you save. Set icon… saves only what you changed, so a builder's later colour still shows where you left it alone.
- **"Keep talking" greys out the proposal's Build button,** so it's clear the next reply brings a new proposal (or **Draft now** does).
- **Dragging a slider out of a dialog no longer closes it** when you let go outside (Safari).
- **Ask the box how Hewn works.** A question in the box where you describe a tool ("can a tool read my calendar?", "how do I undo a change?") gets an answer from Hewn's docs instead of a proposal, and it says when the docs don't cover it. Reply to carry on ("ok, draft one"). It sticks to Hewn: trivia, or something Hewn doesn't build (a Claude skill), gets a line saying so, and a tool if one would do. For hosts: the intake's reply may be kind `answer`.
- **The box's replies show bold, lists and code** instead of the raw Markdown (`**`, `- `, backticks).
- **Agents can read Hewn's docs:** a new MCP tool, `hewn_docs`, every agent has, whatever its scopes. It lists the pages (the user docs and the tool and agent spec), searches them, or reads a page or one section, so an agent you ask how something in Hewn works answers from the docs instead of guessing. The npm package now ships the docs for it (`dist/docs/`).

## 0.4.7 (2026-10-24)

- **OpenCode builds tools, talks them through, and uses them.** Pick it under Settings › AI › Builds tools (or on the first run), on any provider it's signed in to (`opencode auth login`), on its free tier, or on a local model server from your `~/.config/opencode/opencode.json` (Ollama, LM Studio): Hewn lets the build reach that server's port and nothing else on your machine. Its models are listed as `provider/model`, with the model's own reasoning levels as efforts. It builds like the others: in a sandbox, in a home of its own (your provider logins for the run, never your config, plugins, sessions or MCP tokens), with file tools only, and a failed validation resumes its session. Connect it as an agent from Agents › Add… or `hewn setup --agents opencode`: Hewn registers itself in OpenCode's global config and `AGENTS.md`, then `opencode mcp auth hewn` signs it in. `hewn doctor` checks it. If it had no `~/.config/opencode/AGENTS.md`, it now reads that instead of `~/.claude/CLAUDE.md`.
- A build on a model OpenCode doesn't list stops at once ("… isn't available"), and a run that never says anything is stopped after three minutes instead of the full fifteen: OpenCode 1.18.18 hangs rather than fails on a model it can't resolve.
- **When an agent won't run the model you picked, the message says why,** in the agent's words ("opencode/deepseek-v4-flash-free isn't available (Upstream request failed: Model is unavailable)"), and the model lists mark a model that failed in the last hour: OpenCode's free tier changes which models it serves, and its list can lag behind.
- **One retry at a time.** A failed build that was retried already (by you, or by Hewn after a restart) can't be retried again; the answer names the retry to wait for. An agent that checked on an old build after a restart used to start a second build of the same request next to the first.
- Starting an OpenCode build no longer pauses Hewn while its plugin SDK is copied into the build's home (cloned, off the main thread; `opencode models` and `opencode debug config` are asked the same way), and the watchdog pings twice before calling workerd stuck, so a pause on Hewn's own side doesn't restart it under a running build. The build page's clock runs from the first attempt instead of starting over on a retry.
- Settings › AI › Builds tools › Model… reads the agent's list afresh each time it opens (a provider you just signed in to shows at once), shows Effort only for a model with levels, and no longer says "stays on this one" under each pinned model. Clicking a disabled control in a sheet no longer closes it. The "OpenCode is connected" sheet doesn't offer "Build tools" when OpenCode already does that. `hewn uninstall` takes Hewn out of OpenCode's config and MCP logins itself (plain JSON; a `.jsonc` with comments is listed for you).
- `hewn doctor`'s "Builds tools" line names the agent ("Claude Code isn't logged in") and gives its own install or sign-in step ("run codex login", OpenCode's install line) instead of a generic one.
- Review fixes before the merge: provider keys from your environment (OpenRouter, Gemini, Groq…) reach only the OpenCode run, not Claude Code's or Codex's; your OpenCode directories stay closed to builders when the XDG variables move them; the run's copy of your provider config goes when the run ends, as its login copy does; the model check runs from the run's own home, not the workspace; a reasoning level OpenCode names in a way Hewn can't pass isn't offered; each intake gets an OpenCode home of its own.

## 0.4.6 (2026-10-22)

- **A build keeps what led to it,** for the tool's life: your conversation with the intake, the spec, and the builder's log (which used to go after 30 days). The build page has **Conversation** next to **Spec agreed**; in **Versions**, each version's **Details** opens its conversation, spec and log, and **Continue from here** starts a change with that conversation as context. Builds also record which brief they ran on.
- **Instructions for building:** standing rules the builder follows on every build, for every tool (Settings › AI › Instructions for building) or for one tool (Info › Instructions). Tell the intake a rule ("always Swedish copy", "keep this one to a single screen") and it remembers it: the chat shows what was saved, with Undo. One rule per line, yours to edit. Each build records the instructions it ran with.
- **The intake asks until it's clear.** A one-line idea gets questions before a proposal, each with the default it would assume ("I'd assume one entry per day; right?"), so "go ahead" answers them all; a specific change ("show pace per km in the table") still gets a proposal at once, a vague one ("improve the UX") gets asked what bothers you. No more cap of three rounds: **Draft now** in the box skips the rest and takes its assumptions, listed with the proposal.
- **Paste a screenshot, drop a file, or Attach.** Images (resized before they go up; up to 5 per message) and text files (up to 256 KB) go with your message to the intake, and with the build to the builder, in its workspace under `attachments/`, listed in the request. They stay with the build like the conversation, and show in it. A tool's own top-level `attachments/` folder is reserved for them from now on (workspace only, never part of a version). For hosts: `attachments` on `/v1/intake`.
- **A failed validation no longer starts the builder over.** The next attempt resumes the first one's session with the failure (Claude Code and Codex), so it fixes the candidate instead of re-reading the brief and rewriting it: a second attempt takes a fraction of the first. The host's builder gets a `session` per build to do the same. Claude Code builds and the Claude Code intake also run `--restricted` (no code-running tools), each build's builder session lives in a home of its own (no other build can read it), and every workspace gets an `AGENTS.md` pointing at the brief, for builders that read it on their own. The brief asks for icons centred in their 5×5 grid. The builder brief is `@hewntools/spec` 2.3.3.
- **Got what you asked for?** When you next open a tool after a build went live, a note at the bottom asks once per version (within a week of the build): Yes, Not quite (which opens the change panel), or skip. The answer stays in your Hewn; nothing is sent anywhere. `hewn feedback` lists recent builds with what they ran on, attempts, your answers and what the record shows (a failed build whose retry went live, another change within a day, a restore within a week, the tool deleted within a day).
- **Fixed: `hewn models <subcommand>` from the terminal.** It skipped the word after `models`, so `hewn models key anthropic` (and `use`, `tier`, `cap`, `price`, `set`, `list`, `check`) failed with "unknown: hewn models anthropic". Settings › AI › Models was unaffected.
- **The intake gets 15 minutes, not 5,** so a long brief on a slow, careful model (Opus at high effort) finishes. Past that it's stopped with "intake took longer than 15 minutes, so Hewn stopped it" instead of the last raw line of its output.
- **Fixed: a tool's hidden message showed as an empty red box.** The UI kit's `.notice` (and any other class that sets `display`) no longer overrides `hidden`.
- **The chat box's example goes after your first message** (no "Track my coffee beans…" under a conversation about something else).

## 0.4.5 (2026-10-21)

- **For hosts: tools that think run on the host's models** (hosted mode, `HEWN_HOSTED`). A tool's `ctx.model` goes to the host's `/v1/generate` (through the supervisor, which holds the token), so the owner needs no API key. Settings › AI › Models shows what each tier runs on and what the host charged this month (builds, talking requests through, tools that think), with no providers, keys or USD caps. A refusal (over the month) reaches the tool's caller in the host's words. See the [remote builder protocol](docs/internal/remote-builder.md#tools-model-calls-post-v1generate-hosted).
- **A tool's own monthly cap, when hosted:** in Credits, in the tool's model settings; over it, its calls are refused and the Inbox says so.
- **A tool's model settings save with one button:** the cap and the model together (Save), no separate Save for the cap.
- **After Reload, the change drawer says the new version is on screen** (with Change more and Undo) instead of offering Reload again, and the tool's bar shows the new version.
- **Fixed:** the change drawer's conversation couldn't be scrolled up once it was longer than the drawer; text put in the message box for you shows whole.
- **A model reply cut off at the tool's limit fails clearly** (Anthropic, OpenAI, OpenRouter and the host's models): "The model's reply was cut off at this tool's limit of N tokens (maxTokens). The tool needs a fix: ask the builder to raise its limit." instead of half a reply. It's still paid for.
- **Builders size `maxTokens` to the reply and pass `schema`** whenever the code reads data from it (the builder brief; @hewntools/spec 2.3.2).
- **Ask builder to fix this:** when an operation fails in a tool's own screen, a run from Info fails, a widget can't refresh or a schedule's run fails, Hewn offers to have the tool fixed. It opens a change with the operation, the error, its input and the last log lines written in, for you to read and send. Hewn keeps each tool's last ten failed calls for this, no longer than the call log (never a stored secret or a credential-like value, never the sign-in step).

## 0.4.4 (2026-10-20)

- **For hosts: hosted mode** (`HEWN_HOSTED=1`, with `HEWN_BUILD_URL`; optional `HEWN_HOST_SIGNIN_URL`). For an owner who has no terminal: signed-out pages and agent approval send them to the host's sign-in instead of a command, the first run goes straight to making something (no "who builds" step), and Settings hides what the host manages. See [remote access](docs/remote-access.md#running-hewn-for-someone-else-hewn_hosted).
- **Signing in to approve an agent lands on Agents,** where its request waits, also when the sign-in comes back from a link (the host's, or `hewn open --print`).
- **The first run uses the intake's box:** describe the tool, see the model it builds with, Send.
- **Remote access** no longer offers to add a passkey on a browser that already has one (made there, or signed in with), and no longer says "tool apps open from Home".
- **Agents are sent to the web client only:** a tool waiting for the owner's sign-in or approval tells the agent to open it in Hewn (Accounts), not `hewn connect`; a deleted tool's id says it can be restored under Settings › Data.

## 0.4.3 (2026-10-20)

- **Fixed:** with `HEWN_BUILD_URL` set, the host's builder and intake are the default again, also after you save another setting (saving a setting no longer stores the defaults of the others, and a builder stored that way that you didn't choose is dropped when Hewn starts).
- **The host's builder shows Hewn's icon** wherever a builder is shown, under the name the host gives it, and the "on the host's keys" notes are gone.
- **A widget's options can be changed** after it's on Home: **Options…** in its menu opens the form it was added with, filled in, with a preview.
- **Fixed:** Edit Home couldn't save (Done, + Add widget) when a widget's options no longer matched its tool after a change. A widget placed earlier now saves as it is and shows its error until you set new options.
- **The icon shows while the host's builder works:** the build service can send a file mid-build (`{ "file": … }`, see the remote builder protocol), so the tool's icon appears on Home and the build page as soon as it's written, not when the build ends.
- **The build page has the standard top bar** (Hewn, the tabs, Search and the Inbox), like other pages.
- **The intake says "Thinking…"** while the model thinks before it answers (Claude Code, and the host's intake when the service sends it).
- **Visual check as root:** when Chromium won't start because Hewn runs as root (a container), the skipped check says so and points to `HEWN_BROWSER` ([troubleshooting](docs/troubleshooting.md)).

## 0.4.2 (2026-10-20)

- **One choice for building.** Talking a request through and building it are one job now, "Builds tools", with one agent to pick (in the first run, Settings › AI and the command palette). The docs call them Hewn's two jobs: building tools, and thinking inside them.
- **Choose the model and effort for building.** Settings › AI lists what the agent offers: Default, a family that follows the newest (Claude Code's Fable, Opus, Sonnet, Haiku), or a pinned model (any Codex model, or a full Claude name), with an effort. Switching agent means choosing its model; Hewn remembers the last one for each. A model that's gone or misspelled stops the build (or the chat) at once with "… isn't available. Pick another model"; nothing is built on a model you didn't choose.
- **Change the model where you type:** the box where you describe a tool shows the model it builds with; its menu has the current model, an effort slider and the other models, and changes your setting.
- **Agents can ask for a model too**, on `capabilities_create`, `capabilities_modify` and `capabilities_add_widgets` (`model`, `effort`), but only one you tick under "Agents may ask for". Any other is an error naming the allowed ones, as is an effort the model doesn't take (naming its levels); nothing is built.
- **Each build says what it ran on**, on its page and in Activity ("Built with Claude Code · claude-fable-5-5 · high effort").
- **At most 5 builds run at once**; the rest wait their turn (and can be cancelled while they wait).
- **The build page** shows who asked, the builder, the model and the effort in one strip, and "Spec agreed" opens to the spec. Cancel build is in the card; a building tile or Inbox row opens its build.
- **The Inbox:** every row opens what it's about with one tap, and a schedule that stopped itself after failing (say a fetch whose service was down) shows there, so a widget doesn't go stale quietly.
- **Schedules say why a run failed,** with when, in the tool's own words ("Last run 3 h ago failed: NOAA is unreachable").
- **Reviewing an agent's change:** each new operation leads with its first sentence; the agent-facing rest is under "Full description".
- **Fixed:** authorizing a tool that uses a model failed ("keyBlock?.saveBudget is not a function") when a model key was already set.
- **About shows what's new** in a newer release, from the changelog, above the upgrade command.
- **For hosts:** with `HEWN_BUILD_URL`, Hewn's builder and intake run on the host's own service and model keys (a refusal, such as over a quota, says why and isn't retried; what the host charges for a build shows on its page and in Activity). The protocol is in [`docs/internal/remote-builder.md`](docs/internal/remote-builder.md).

## 0.4.1 (2026-10-19)

- **Linux and WSL: the secrets key stays where it is.** Hewn keeps its key in a keyring only when one actually answers `secret-tool`; WSL and servers have a session bus but no keyring, and installing `libsecret-tools` there made Hewn restart over and over ("Could not connect"). A home that already has `master.key` keeps using it, even if a keyring appears later. `hewn doctor` no longer suggests `libsecret-tools` on machines without a keyring.
- **`hewn doctor` checks Claude Code and Codex point at this Hewn.** An agent registered with another Hewn (another home on another port) is now a warning with the fix, instead of "Hewn registered".
- **A failed build says why everywhere.** The Inbox and Activity show the build's own reason ("1 of 3 tests didn't pass", or what stopped the builder), not just "The builder stopped".
- **Accounts shows a connection's health detail** ("expired · The session ended on 12 October").
- **Web client polish:** tool names on Home and widget titles wrap between words (with an ellipsis when they don't fit) and tiles line up; Home starts just under the top bar; bar charts scale to their data; a single call in Activity opens like a group does; the command palette lists name matches first; the passkey page fits a phone.
- **Hewn says what uses your account.** The proposal card says which agent builds it, on its own account (a subscription, an API key or a cloud provider); a build an agent asked for says so on its page and in Activity ("Codex asked · building with Claude Code, on your account"); Settings › AI says what each job runs on.
- **`hewn url --listen 0.0.0.0`** puts the public listener on every interface (a container, or a proxy anywhere on the network) instead of failing to bind next to the loopback one.

## 0.4.0 (2026-10-19)

The first public release. What's in it:

- **Tools of your own.** Each has typed, versioned operations, its own SQLite database, tests, and optionally its own screen and widgets. Every change is a new version, tested on a copy of your data before it goes live; restore an earlier one any time.
- **Built by your coding agent.** Describe a tool; the intake (Claude Code or Codex on your machine) asks what it needs to know and proposes it, and the builder writes it in a sandbox. A failed build says why and can be fixed with one click.
- **Every agent.** Claude Code, Codex, claude.ai, ChatGPT and any MCP client connect over OAuth. You approve each one and choose what it may do (see, use, make, change; all tools or some). Destructive calls wait for you. Widgets show right in the chat in clients that support MCP Apps.
- **Connections** to the services you use, holding their keys encrypted where no tool or agent can see them, with health checks and sign-in flows.
- **Models for tools that think,** with your own Anthropic, OpenAI or OpenRouter key, four tiers, and a monthly budget.
- **Schedules** in your time zone; agents can only propose them.
- **The web client:** Home with widgets, the Inbox for what needs you, Activity, a command palette, Settings, and a phone layout. Use it from anywhere with a public URL and passkeys.
- **Behind a proxy:** with `HEWN_PROXY_SECRET`, the public listener answers only requests that carry it ([remote access](docs/remote-access.md)).
- **Your data stays yours:** local first, nightly backups, export, and a threat model that says what's protected and what isn't.
- **Install** with `curl -fsSL https://hewn.tools/install.sh | sh` or `npm install -g @hewntools/cli`, on macOS, Linux and Windows (WSL). ABI 2.3.
