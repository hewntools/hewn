# Concepts

**The things you track live in Hewn, in small apps of your own, and every agent you connect can use them.**

![How Hewn fits together: Claude Code in a terminal and ChatGPT in a chat call the same apps in Hewn over MCP. Each app has its own operations and its own database. Reading List keeps your books; Weekly Review reads Reading List through a grant and uses a model; the Todoist connection uses the Todoist secret, an API token. You approve each grant in the Inbox. Outside Hewn, the code of an app reaches only what you granted: model providers (Anthropic, OpenAI, OpenRouter), with your provider secret, and api.todoist.com.](images/diagrams/map.png)

<a id="tools"></a>

## Apps

![Home with seven apps as icons (Running Log, Reading List, Habits, Plant Log, Kid Quotes, Aurora Watch, Gift Ideas), Aurora Watch marked as waiting for you, and four widgets below them: today's habits, the book on the nightstand at 79%, a kid quote, and the plants that need water](images/home.png)

An **app** is one small piece of software of your own: a Running Log, a Reading List, a weather app. The contracts and agents call it a *capability*.

- It has **operations** with typed inputs and outputs (`add_book`, `list_books`), each marked `read`, `write` or `destructive`.

  ![Reading List's operations on its Info page: add_book, set_progress, finish_book, list_books and remove_book, each with what it does and Run, and Show all 12](images/tool-operations.png)

- It has its own **private database**. Nothing else can read it: other apps, agents and Hewn itself have to go through the app's operations. Reading List keeps its books in a table like this:

  ```
  books
  +---------------------------+-------------------+----------+------+-------+
  | title                     | author            | status   | page | pages |
  +---------------------------+-------------------+----------+------+-------+
  | The Left Hand of Darkness | Ursula K. Le Guin | reading  |  241 |   304 |
  | Middlemarch               | George Eliot      | reading  |  312 |   880 |
  | Kindred                   | Octavia E. Butler | finished |  287 |   287 |
  | Pachinko                  | Min Jin Lee       | finished |  496 |   496 |
  | Piranesi                  | Susanna Clarke    | want     |    0 |   272 |
  +---------------------------+-------------------+----------+------+-------+
  ```

- It can have its own **page** (UI), which the web client opens, and **[widgets](using-hewn.md#home)** for Home and for agents' chats. A widget is a card drawn from the app's data, or the app's own drawing in its own look, filled with the app's data. No script an app wrote runs in a widget.

  ![Reading List's page: two books being read, with how far along each is and the page to update, and 2026 on the shelf, the six books finished this year as spines by month](images/tool-screen.png)


Apps are **versioned**. Each change is a new version, tested before it becomes active. Your data stays and is migrated forward, and you can go back to an earlier version. Operation contracts are versioned too (`list_runs@1`): a breaking change adds `list_runs@2` next to it, so whatever relied on `@1` keeps working. See [Versions](building-apps.md#versions), and [Writing apps](writing-apps.md) for an app's code.

## Agents

**Agents** are the AI assistants you use: Claude Code, Codex, OpenCode, claude.ai and Claude Desktop, ChatGPT, or any MCP client. They connect to Hewn over MCP.
- **Approval:** they sign in with OAuth, and you approve each one in Hewn.
- **Scopes:** they get only what you approve: *see* your apps, *use* them, *make* new ones, *change* existing ones. Optionally, only some apps ([Scopes](agents.md#what-agents-can-do)).
- **Owner-only actions:** agents can't approve anything for themselves: grants, secrets, schedules, other agents.
- **Destructive operations** wait for your confirmation in Hewn.

![claude.ai using Hewn: asked how far you are in your book, it calls Reading List's list_books and shows the On the nightstand widget, The Left Hand of Darkness at 79%, in the chat. Asked to take Piranesi off the list, its call to remove_book, marked destructive, waits for you to allow it in Hewn.](images/diagrams/agents-chat.png)

See [Connecting agents](agents.md).

## Hewn's two jobs

Two jobs in Hewn use AI (Settings › AI):

- **Builds apps:** an agent talks your request through with you, proposes a **[spec](building-apps.md#asking-hewns-builder)** of what to build, and once you press **Build 1 app**, writes the app in a sandbox.

  It runs Claude Code, Codex or OpenCode on your machine, on however it's signed in: a subscription, an API key, a cloud provider such as Amazon Bedrock or Google Vertex AI, or (OpenCode) a local model server. There are no fees on top. You choose its model and effort, as in [Choosing the model](models.md#building-tools).
- **Thinks inside apps:** apps that need a model call one through Hewn, with a secret of your own and a monthly budget. See [Models](models.md).

Underneath, the **intake** talks a request through (quick, writes nothing) and the **builder** builds it (in a sandbox, takes minutes). One agent does both, and can use your apps over MCP as well.

## Builds

An app is written by an agent: the one you work in, [writing it itself](building-apps.md#apps-an-agent-writes-itself), or Hewn's builder, from a request in the web client. Either way, before anything goes live, it's [checked](building-apps.md#the-build):
- the manifest and contracts
- a scan for secrets
- its npm packages' advisories
- the tests
- the migrations, on a copy of your data (no row may go missing)
- unusual inputs to every operation
- its page, on a desktop and a phone

A new app with a page from Hewn's builder also gets a [second look](building-apps.md#the-build) at its design.

What you ask for goes live after the checks. A new app or a change from an **agent** waits for [your approval](building-apps.md#your-approval) (the Inbox, or `hewn review`). On its card, **Try it** opens its page on sample data, and an app the agent wrote itself comes with your builder's reading of its code. [The build](building-apps.md#the-build) has a table of who gets what.

Either way, an app reaches nothing new until you approve its [grants](#grants). If a build fails, you see why, and the builder can fix it. See [Building apps](building-apps.md).

## Grants

Apps are isolated by default: no network, no secrets, no model. An app reaches outside only through what it declares and you **grant**:
- **hosts:** e.g. `api.met.no`, for the weather
- **secrets:** such as an API token, held only by a connection (below)
- **other apps' operations:** e.g. a Weekly Review reading `running-log/list_runs@1`
- **a model:** at a [tier](models.md#tiers) you choose

![Allow Aurora Watch: reach services.swpc.noaa.gov, api.met.no, geocoding-api.open-meteo.com and api.open-meteo.com, a switch for each site, with Not now and Allow](images/grant.png)

A site an app tried but didn't declare is blocked, and shows on its Info. **Allow…** there saves a new version of the app that declares the site, and going back to the version before undoes it.

A grant counts only for what was there when you gave it. An app can't be allowed to use another app that isn't installed. A deleted app can still be allowed, because restoring it brings back that same app. Once the missing app is installed, you're asked then, whoever made the app installed in its place. **Allow** gives only what you were shown, so an app installed while a sheet or card is open is asked for again.

An app is **not ready** until you've granted what it needs and filled in its settings. What's left shows in the Inbox. You can revoke any grant at any time, model access and secrets too, under **Allowed to** on the app's [Info](using-hewn.md#a-tools-page). **Deny** says no: the app stays not ready and nothing asks again until its next version, unless you allow it after all or **Ask builder to work without it** (`hewn grants deny <id> <grant>` in the terminal).

## Connections

A **connection** is an app that wraps one service you have an account with (Todoist, GitHub, YNAB). It's the only kind of app that holds credentials. Other apps use the service through its operations. See [Connections](connections.md).

## Schedules

You can run an operation on a timetable, e.g. "daily 07:00", in your time zone. Agents can only **propose** a schedule, which you enable. Read and write operations only. A schedule pauses itself after three failures in a row. A run skipped while its app waits for you to allow it isn't one. See [Schedules](using-hewn.md#schedules).

![Running Log's schedules: Get summary weekly on Sunday at 6:00 PM, switched on, and List runs daily at 7:00 AM, proposed by Claude Code, with Enable](images/schedules.png)

<a id="sharing-and-official-tools"></a>

## Sharing and Official Apps

An app can travel as a file (`<tool>.hewn.zip`) or a link: its code, tests, migrations, pages and **[sample data](sharing.md#sample-data)** (made-up entries), with the [license](sharing.md#license) you pick, never your data, secrets or settings. On **Share…**, the code is checked for those first: one of your secrets, or anything shaped like one, stops the share. **Install from a file or link** makes someone else's an app of yours, after your builder reads its code and says what it does with your data. **[Official Apps](sharing.md#official-tools)** (**New** on Home, under **Install**) ship with Hewn, already read.

However it arrives, an app goes through the same checks as a build, runs in the same sandbox, asks for its [grants](#grants), and is yours from then on: nothing updates it from where it came. See [Sharing apps](sharing.md).

## The Inbox and Activity

The **[Inbox](using-hewn.md#the-inbox)** holds what needs you:
- grants
- agents waiting
- schedule proposals
- failed builds
- connections to sign in again
- model spend

**[Activity](using-hewn.md#activity)** holds everything that happened, with who did it and when:
- calls
- builds
- access changes: agents connected or disconnected, scopes, secrets, destructive calls allowed or stopped

See [The web client](using-hewn.md).

## Where it runs

On a machine of yours that stays on. Agents in the cloud call Hewn when you're not there, and schedules run on its clock, so a laptop that sleeps is the place to try it ([which box](which-box.md)). Run it on a server or a NAS with [Hewn in Docker](docker.md), and give it a public address with [Using Hewn from anywhere](remote-access.md).

The apps run in **workerd**, Cloudflare's open-source Workers runtime: each one in its own isolate, behind an egress filter. The supervisor runs workerd inside the OS sandbox (Seatbelt on macOS, bubblewrap on Linux), and runs the builder, the intake and [backups](data.md#backups). See the [threat model](threat-model.md) for what that protects.

![How Hewn runs: agents (MCP over Streamable HTTP, OAuth 2.1) and the browser reach Hewn on port 7717, or 7718 behind a proxy or tunnel. On your machine, three processes each run in an OS sandbox of their own (Seatbelt on macOS, Bubblewrap on Linux), writing only their own folder. The platform's workerd holds HewnDO, one Durable Object with the platform database, and makes model calls to Anthropic, OpenAI or OpenRouter. The apps' workerd runs each app in its own V8 isolate with its own database, and lets them reach the internet only through Egress: granted hosts, and a 403 for everything else. The builders (Claude Code, Codex, OpenCode) run headless. The platform and the apps talk over Unix sockets, with a token each way. The supervisor (hewn serve, Node) isn't sandboxed: it starts and watches both workerds, bundles app code with esbuild, checks pages in headless Chromium, runs the intake and builders, backups and tunnels, connects your local agents, and gives the root secret from the Keychain to the platform. Data lives in ~/.hewn; nightly backups in ~/.hewn-backups, 7 daily and 4 weekly.](images/diagrams/architecture.png)
