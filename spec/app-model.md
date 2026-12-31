<a id="capability-model"></a>

# App model

This document defines Hewn's domain concepts and the invariants between them. It is meant to be more stable than any database schema, repository layout or host implementation.

Until spec 2.9 (Hewn 0.5.0) an **App** was called a **capability**. Its new names are read at any declared ABI, and the old word is left until ABI 3.0 (Hewn 0.6.0) in names a host still reads or gives, among them the old names of the manifest (`capability.json`, `requires.capabilities`, `kind` `"capability"`, `CapabilityManifest`), `ctx.caller.kind` for another App's call, and `capabilityId`, the name of the first parameter of `ctx.call`. For the practical side, see [Writing an app](apps.md) and [Connecting an agent](agents.md).

[ABI](README.md#versions) 2.9 is current. Anything added after 2.0 is marked with the minor version that introduced it ("since 2.1"); see [App ABI](#app-abi).

<a id="capability"></a>

## App

An **App** is a stable, durable, user-owned unit of software capability.

An App answers:

> What durable ability does this user own?

Examples:

- running log
- reading tracker
- invoice analyzer
- photo organizer
- file converter
- travel planner

An App may have an optional UI, but UI is not required.

An App may be implemented using many different technologies over its lifetime without losing its identity.

### Stable properties

An App should have at least:

- stable ID
- name
- purpose
- description
- active implementation version
- public operation contracts

In ABI 2 the manifest also carries tags, an optional UI, widgets (since 2.3) and the authority the implementation needs (`requires`). See [App Manifest](#app-manifest).

Not yet part of the model:

- artifact types
- event types
- a natural-language entry point

<a id="capability-purpose"></a>

## App purpose

Purpose describes why the App exists.

It helps agents understand when the App is relevant.

Example:

> Maintain a durable personal running history that authorized agents can record into and summarize.

Purpose should survive implementation rewrites.

<a id="capability-version"></a>

## App Version

An **App Version** is an immutable implementation version of an App.

Example:

```text
App: running-log
Implementation version: 12
```

An App Version may contain:

- source
- manifest snapshot
- build metadata
- tests
- runtime artifact
- migration logic
- provenance
- change summary

Only one version is normally active.

Previous versions may remain available for history or rollback.

## Operation Contract

An **Operation Contract** is a stable public API exposed by an App.

Example:

```text
record_run@1
```

An Operation Contract should include:

- name
- description
- contract version
- input schema
- output schema
- side-effect classification

In ABI 2 an operation may also be marked deprecated (since 2.1).

Not yet part of the contract (coming later):

- idempotency characteristics
- per-operation grants
- timeout expectations
- artifact inputs or outputs
- rate constraints

### Implementation version is not operation version

These are intentionally separate.

For example:

```text
App implementation v5 -> record_run@1
App implementation v6 -> record_run@1
App implementation v7 -> record_run@1
App implementation v8 -> record_run@2
```

Internal refactoring should not force callers to understand implementation versions.

### Retiring an operation

A contract is retired explicitly (since 2.1): first marked deprecated, with its replacement, so callers see it and move; removed only in a later version, and only once nothing the platform knows of (other Apps, schedules) still uses it.

## State

**State** is private durable data owned by the stable App identity.

Examples:

- runs stored by a running App
- books stored by a reading App
- categorized transactions stored by a finance App

State does not belong to:

- an agent
- a conversation
- an implementation version
- a UI session

### State invariant

> External callers interact with state through App interfaces, never raw storage.

An Agent should not query an App's internal database.

Another App should not read its files directly.

This strict encapsulation allows internal schema changes without breaking external callers.

## Artifact

An **Artifact** is a durable user-owned data object that may be produced or consumed by Apps.

Examples:

- PDF
- image
- spreadsheet
- Markdown file
- report
- exported dataset

Artifacts differ from private App state because they are intended to have an identity outside one App's implementation.

Artifacts are not yet part of the spec. ABI 2 has no artifact type, and an App that handles files keeps them in its own state.

## Agent

An **Agent** is an external client acting under delegated user authority.

Examples:

- Claude Code
- Codex
- ChatGPT
- voice assistant
- IDE agent

The owner authorizes an Agent with scopes:

- `discover`: list Apps and read their contracts
- `invoke`: call operations
- `create`: request new Apps
- `modify`: request changes to existing ones

The owner may narrow what an Agent asks for, and limit it to some Apps. Approving grants, setting secrets and configuration, enabling schedules and deleting Apps belong to the owner alone, whatever an Agent's scopes.

Agents do not receive source access or raw state access. These are separate privileged concerns.

The agent contract (endpoint, sign-in, the tools each scope unlocks) is [Connecting an agent](agents.md).

## Builder

A **Builder** is a replaceable mechanism that turns a requested App change into a candidate implementation.

A Builder may receive:

- App purpose
- current manifest
- current source
- current version
- requested change
- runtime contract
- platform SDK documentation
- tests or fixtures

A Builder should not receive:

- production secrets unless explicitly required and mediated
- unrestricted access to unrelated Apps
- authority to promote its own result

### Builder invariant

> Builder proposes; platform promotes.

Hewn hands its builders [`builder-brief.md`](builder-brief.md) as the build contract.

## Runtime

A **Runtime** executes a promoted App implementation.

ABI 2 defines one runtime profile, `isolate`: JavaScript in a V8 isolate, like a serverless worker. Other profiles (processes, containers) may be added later without changing what an App is.

A Runtime is not part of App identity.

## Grant

A **Grant** is explicit authority allowing an actor to access a resource or perform an action.

Possible actors:

- Agent
- App
- Builder
- user-facing client

Possible resources:

- App
- operation
- Artifact
- external account
- external API scope

In ABI 2, an App's grants come from its manifest's `requires`: a host it may reach, a secret it may hold, another App's operation it may call, and a model it may use (since 2.2). Each is approved by the owner, one by one, before the App is ready; another App's operations marked optional (since 2.9) are asked for once it is installed, and don't hold it back. An Agent's authority is its scopes.

The authorization representation may later use a relationship-based engine, but the conceptual model should not depend on one product.

<a id="capability-manifest"></a>

## App Manifest

The App Manifest (`app.json`) is the public machine-readable description of an App. A host validates it before any version is installed or promoted. The types are [`src/manifest.ts`](src/manifest.ts) and the JSON Schema is [`schemas/app.schema.json`](schemas/app.schema.json); this section summarises them for ABI 2.9, and [Writing an app](apps.md#the-manifest) explains each field.

Since 2.9 the file is `app.json` (`AppManifest`, [`schemas/app.schema.json`](schemas/app.schema.json)) and `requires.capabilities` is `requires.apps`. A host reads the old names until ABI 3.0 and refuses a folder with both files or a manifest with both fields. Unlike other additions, both sets of names are read by a host of ABI 2.9 or later whatever `abi` the manifest declares: they are names, not features, so an app moved to the new ones keeps the ABI it runs with and none of 2.9's stricter rules is switched on for it.

```ts
interface AppManifest {
  id: string;                 // ^[a-z0-9][a-z0-9-]*$, must match the app's id
  name: string;
  purpose: string;
  description?: string;

  /** Lowest ABI (major.minor) the app needs. Missing means "2.0". See App ABI. */
  abi?: string;
  /** Since 2.1. Default "app" ("capability" before 2.9). */
  kind?: "app" | "capability" | "connection";
  /** Runtime profile. Default and only value "isolate". */
  runtime?: "isolate";

  /** Tile colour: OKLCH hue, integer 0–359. */
  hue?: number;
  /** Since 2.4. How colourful the tile is: percent of the design system's chroma, integer 0–150, default 100. */
  saturation?: number;
  /** Since 2.5. Where an installed app came from; written by the host, a builder's value is replaced. */
  source?: { id: string; name?: string; version: number; hash: string; from: "file" | "link" | "hub"; host?: string };
  /** Since 2.7. The license it's shared under, an SPDX id or expression; written by the host when the owner shares it. Missing: all rights reserved. */
  license?: string;
  /** Since 2.9. The service's own site, an https address: a connection's page links to it under its name. */
  link?: string;
  tags?: string[];

  /** Since 2.1. Non-secret settings the owner fills in; code reads ctx.config.NAME. */
  config?: { name: string; description: string; suggested?: string }[];   // name: ^[A-Z][A-Z0-9_]*$, unique; suggested since 2.6

  /** Authority the implementation needs. Usable only once the owner grants it. */
  requires?: {
    secrets?: { name: string; description: string; steps?: SecretStep[]; afterSave?: string }[];  // connections only; steps, afterSave since 2.9
    hosts?: string[];
    apps?: { id: string; operations: string[]; hub?: string; minVersion?: number; optional?: boolean }[];  // since 2.9; hub, minVersion since 2.5; optional since 2.9
    capabilities?: { id: string; operations: string[]; hub?: string; minVersion?: number; optional?: boolean }[];  // the same, its name before 2.9: never both
    model?: ModelRequirement;                            // since 2.2
  };

  operations: OperationManifest[];   // at least one
  ui?: { available: boolean };
  widgets?: WidgetManifest[];        // since 2.3, at most 8
}
```

Required: `id`, `name`, `purpose`, `operations`.

### Operations

```ts
interface OperationManifest {
  name: string;          // ^[a-z][a-z0-9_]*$
  description: string;
  version: number;       // contract major version, >= 1
  inputSchema: JSONSchema;   // must be { "type": "object", ... }
  outputSchema: JSONSchema;
  sideEffect: "read" | "write" | "destructive";
  /** Since 2.9: it acts in the owner's name ("human in the loop"): only the owner starts it. Write or destructive only, never read. */
  hitl?: boolean;
  /** Since 2.9, for an operation with hitl only: the words the owner is asked in when a call waits ({name}: an input property). */
  confirm?: { title: string; summary?: string; action?: string };
  /** Since 2.1. Still works; callers should move to `replacement`. */
  deprecated?: { replacement?: string; note?: string };   // replacement: "op@N" or "app-id/op@N"; note max 500
}
```

- An operation is addressed as `name@version`. Each `name@version` appears once.
- Schemas are JSON Schema 2020-12. Inputs and outputs are validated on every call.
- A published `name@version` doesn't break: a new version of the app must accept every input the old one accepted and keep every output guarantee, and keep its `sideEffect`. A breaking change is a new `name@N+1` next to the old one. The checks a host applies are listed in [Writing an app](apps.md#changing-a-published-operation).
- A deprecated operation (since 2.1) may be removed later, once nothing the platform knows of (active apps, schedules) uses it.

### `requires`

- **`hosts`**: hostnames reachable over HTTP or HTTPS. `*.example.com` matches its subdomains. `config:NAME` (since 2.1) means the host in that config value (the config must be declared, and can't carry `suggested`: the owner types the host).
- **`secrets`**: credentials, `name` matching `^[A-Z][A-Z0-9_]*$`. Only a connection may declare them.
  - `steps` (since 2.9): how to get the secret, which the setup sheets show as numbered steps above the paste box. One to eight steps, each `{ text, link?, suggest? }`:
    - `text`: one sentence. With a `link`, the words in `[` `]` carry it (`"Open [BotFather], and press Start."`); with none marked, the whole sentence does;
    - `link`: an `https://` address the step opens;
    - `suggest`: a value the sheet offers to copy at that step. `bot_username` is a fresh, likely-free Telegram bot username, such as `hewn_family_k7q2m_bot`.

    A link shows on its words with ↗, and its host after them, whatever manifest it comes from.
  - `afterSave` (since 2.9): one sentence under the paste box, for what's left to do once the secret is saved.
- **`apps`** (`capabilities` before 2.9): other apps' operations this one calls through `ctx.call`, pinned as `name@N` (at least one per entry). An entry marked `optional` (since 2.9) is one it works with but doesn't need: it is ready while that app is missing, and while the owner hasn't granted its operations; until both are in place, a call to it fails with an error naming it, whose `code` the calling code can test to go on without it. The error doesn't say which of the two is missing: an ungranted call fails with `code` `"not_allowed"` whether or not the app is installed, and only a granted call to one that has since gone fails with `code` `"not_installed"` ([how an app catches them](apps.md)). Once that app is installed, its operations are asked for as grants like any other, and none of them stands in the way of being ready.
- **`model`** (since 2.2): a model the platform runs for it through `ctx.model.generate`. Exactly one of `tier` (`light` | `standard` | `strong` | `max`, mapped to a model by the owner) or `model` (pinned `<provider>/<model-id>`, provider `anthropic` | `openai` | `openrouter`). `input` lists what prompts carry (`text`, `image`).

```ts
interface ModelRequirement {
  tier?: "light" | "standard" | "strong" | "max";
  model?: string;
  input?: ("text" | "image")[];
}
```

Nothing under `requires` is usable until the owner grants it; until then the app is not ready (an `optional` app's operations aside).

### Connections (`kind: "connection"`, since 2.1)

A connection wraps one external service and is the only kind that holds credentials. Apps reach the service through its operations. A connection:

- must have `health@1`: `read`, no required input, output `{ status: "connected" | "expired" | "broken" }`. The platform calls it to show the owner the connection's state.
- may name the service's own site in `link` (since 2.9), an https address. Its page links to it under its name.
- may have `connect@N`, the owner's sign-in step: `write`, output `{ status: "connected" | "needs_input" }`. `needs_input` asks for another step (`message`, `inputSchema` for the next fields, `state` sent back). Only the owner runs it; it can't be scheduled.
- has no UI and no widgets: it serves other apps, and the owner sees it among their connections rather than their apps.
- stays a connection: a later version can't drop `"kind": "connection"`.

### Widgets (since 2.3)

```ts
interface WidgetManifest {
  name: string;          // ^[a-z][a-z0-9_]*$, unique
  version: number;       // bumped when the widget's meaning changes
  title: string;         // max 40
  description?: string;  // max 200
  operation: string;     // "name@N" of a declared read operation
  sizes: ("strip" | "small" | "medium" | "large")[];   // at least one; "strip" since 2.8, only with a layout
  refresh?: { every?: string };   // "15m", "1h": 5m–24h, default 30m
  open?: string;         // "ui" or "ui#section"; needs ui.available
  layout?: string;       // since 2.8: "ui/widgets/<name>.html", the layout of a widget the app draws itself
}
```

The widget's operation must be a `read` operation. It returns a view model for one of the platform's templates (`stat`, `list`, `chart`, `progress`, `text`; see [`src/widgets.ts`](src/widgets.ts) and [Writing an app](apps.md#widgets-since-23)). The platform draws it on the owner's Home and in agent chats; for such a card widget, app code ships no widget HTML. Widget runs are read-only: writes throw, secret updates are dropped, and there is no model. A view may carry buttons, each running one of the app's own operations as an ordinary call by whoever pressed it.

**A widget the app draws** (since 2.8) declares a `layout`: a file under `ui/widgets/` with the widget's CSS and a `<template data-size="…">` for each size it offers. Its operation returns an object, and the platform fills the layout with it: `{{name}}` is a value as escaped text, `{{#name}}…{{/name}}` repeats for a list or shows for a value that's set, `{{^name}}…{{/name}}` shows for an empty one. The platform shows the filled markup in a sandboxed frame on an origin of its own, where only the platform's script runs: it copies an allow-list of elements and attributes, so no script the app wrote runs in a widget, and nothing in it loads from an outside address. The object's `text` is the widget in plain words, which is what an agent's chat shows. A version whose layout is missing, lacks an offered size, puts data where it wouldn't stay text, or can't be filled by its test cases fails validation. [Writing an app](apps.md#a-widget-the-app-draws-since-28) has the rules in full.

<a id="capability-abi"></a>

## App ABI

The App ABI is what an app's code and the platform agree on: the module the code exports, the `ctx` each handler receives, the environment it runs in, and the manifest format above. It is the same on every runtime and every host. The types are [`src/ctx.ts`](src/ctx.ts) (module and `ctx`), [`src/model.ts`](src/model.ts) (`ctx.model`) and [`src/abi.ts`](src/abi.ts) (the version and its history); this section summarises them for ABI 2.9. [Writing an app](apps.md) has the same contract with examples, and [`builder-brief.md`](builder-brief.md) is the version handed to builders.

### Versions

A manifest's `abi` declares the lowest version the app needs. Minor versions only add (new `ctx` members, optional manifest fields, grant kinds); anything else is a new major. A host refuses a manifest that declares a version it doesn't implement (another major, or a higher minor) or that uses a feature newer than the version it declares. `ctx.model` is given only to code whose manifest declares at least 2.2; `ctx.config` is always present, and empty unless the manifest declares `config` (which needs 2.1).

| ABI | Adds |
| --- | --- |
| 2.0 | the base: the module, `ctx.db`, `ctx.secrets`, `ctx.updateSecret`, `ctx.call`, `ctx.caller`; the manifest without the fields below |
| 2.1 | `kind` (connections), `config`, `config:NAME` hosts and `ctx.config`, `deprecated` operations |
| 2.2 | `requires.model` and `ctx.model.generate` |
| 2.3 | `widgets` (and read-only runs) |
| 2.4 | `saturation` |
| 2.5 | `source`, `requires.apps[]` `hub` and `minVersion`, `sample/calls.json` |
| 2.6 | `config[].suggested` |
| 2.7 | `license` |
| 2.8 | a widget's `layout`, and the widget size `strip` |
| 2.9 | `requires.apps[]` `optional`, `requires.secrets[]` `steps` and `afterSave`, `link`, `sampleData`, `ctx.sample`, `ctx.timeZone` and `ctx.locale`, a widget layout's `<time datetime data-format>`, app names: `app.json`, `requires.apps` and `kind` `"app"` (`capability.json`, `requires.capabilities` and `"capability"` before, read through Hewn 0.5.x) |

A manifest without `abi` is 2.0.

### Module

The implementation is one JavaScript module (the platform bundles `src/index.ts` and its npm dependencies). It exports one handler per declared operation, keyed `name@version`:

```ts
export const operations: Record<string, (input: unknown, ctx: Ctx) => unknown | Promise<unknown>> = {
  "record_run@1": (input, ctx) => {
    ctx.db.prepare("INSERT INTO runs (distance_km) VALUES (?)").run(input.distanceKm);
    return { ok: true };
  },
};
```

- Every operation in the manifest must be exported; a version that doesn't is rejected.
- A handler may be `async`. Its return value is the output, passed as JSON (`undefined` becomes `null`).
- A thrown error fails the call (`operation_failed`) with the error's message, cut to 1,000 characters.

### `ctx`

```ts
interface Ctx {
  db: Db;
  secrets: Record<string, string>;
  updateSecret(name: string, value: string): void;   // also update_secret
  config: Record<string, string>;                     // since 2.1
  call(capabilityId: string, operation: string, input?: unknown): Promise<unknown>;
  caller?: { kind: string; id: string };
  model?: { generate(req: GenerateRequest): Promise<GenerateResult> };   // since 2.2
  timeZone: string;   // since 2.9: the owner's, an IANA name ("Europe/Stockholm")
  locale: string;     // since 2.9: the owner's language for dates and numbers, a BCP 47 tag ("sv-SE")
}

interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    all(...params: unknown[]): Record<string, any>[];
    get(...params: unknown[]): Record<string, any> | undefined;
  };
  transaction<T>(fn: () => T): T;
}
```

- **`db`**: the app's own private SQLite database, synchronous, and its only state. `transaction(fn)` groups writes atomically and nests. `BEGIN`/`COMMIT`/`ROLLBACK`, `SAVEPOINT`/`RELEASE` and `ATTACH` are not allowed. Its size has a limit the owner sets (on Hewn, 100 MB unless they change it): a write that needs more room fails (`SQLITE_FULL`), and so does the operation. What it deletes makes room again. One statement has at most 100 parameters (Durable Object SQL's limit, a `?N` at most `?100`; the Node host counts them in the SQL the same way): more fails, and so does the operation.
- **`secrets`**: the granted values of `requires.secrets`, per call (connections only). What of them the platform hides: a secret of 8 characters or more, whole; in one written as a JSON object or array, each string in it of 16 characters or more, other than an email address alone (a connection string or an address with a password in it is looked for) and a field that holds something public and looks so: `scope` or `scopes` of words and addresses without digits, a `token_type` or `type` that's a word, and an `auth_uri`, `token_uri` or `auth_provider_x509_cert_url` that's a plain https address (no user, query or part of 16 characters or more). A shorter one isn't looked for. One in a result withholds it, and in an error or a log line it reads `[secret]`, in what this app's calls give back and in what the calls of every app in a call chain that may reach it give back: as it is, and as JSON writes it once or twice (in a string, and in JSON inside one). One nested deeper, or changed (reversed, say), isn't found.
- **`updateSecret(name, value)`**: stores a new value for a declared secret, e.g. a refreshed token. Updates are kept only when the operation succeeds and its result isn't withheld, all or none; what it wrote to `db` stays. A value over 64 KB (65,536 characters) fails the call, saying so, and so does one that takes the app's stored secrets past 256 KB in all, or past 16 values to hide (those it hides, as above), every stored value counting, one a version no longer declares included. Secrets stored before these limits keep working, stay hidden as any other, and may be updated to no more than they were.
- **`config`**: the owner's values for the manifest's `config`.
- **`call(id, "op@N", input)`**: calls another app's operation, which must be declared in `requires.apps` and granted. The callee validates the input as usual. Calls nest at most three apps deep, and cycles are refused.
- **`caller`**: who made this call (e.g. `{ kind: "capability", id: "reading-stats" }`). For provenance, not authorization. Another app's call has `kind` `"capability"` through ABI 2.x and `"app"` from ABI 3.0.
- **`model.generate(req)`** (since 2.2): present only when the manifest declares ABI 2.2 or later and `requires.model`, the grant is given, and the call isn't a widget's.
- **`timeZone`, `locale`** (since 2.9): what the owner set (time zone, and how dates are written), on every call, always valid: a bad setting falls back to `"UTC"` and `"en-US"`. "Today" is counted in `timeZone`, not in the runtime's clock.

```ts
interface GenerateRequest {
  system?: string;
  prompt?: string | ContentPart[];   // one user turn
  messages?: { role: "user" | "assistant"; content: string | ContentPart[] }[];   // instead of prompt, user first
  schema?: JSONSchema;               // structured output: the reply is checked and returned as `json`
  maxTokens?: number;                // default 1024, at most 16000
}
type ContentPart = { type: "text"; text: string } | { type: "image"; data: string /* base64 */; mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" };

interface GenerateResult {
  text: string;
  json?: unknown;
  usage: { inputTokens: number; outputTokens: number };
  cost: number;     // USD
  model: string;    // "<provider>/<model-id>" that ran
}
```

Images: at most 20 per request, 5 MB and 8000 px a side each. Text: at most 400 000 characters per request. Each call is checked against the owner's budget first; a refused or failed call throws.

### Environment

- Code runs as JavaScript in an isolate (V8, like a Cloudflare Worker), not as a Node.js process. Standard web APIs (`fetch`, `crypto`, `URL`, `TextEncoder`, …) and Node built-ins that need no host (`node:crypto`, `node:buffer`, `node:util`, …) are available.
- `fetch` reaches only the hosts in `requires.hosts` that the owner approved; anything else gets a `403` response.
- No filesystem (`node:fs` sees an empty, throwaway disk), child processes, raw sockets or environment variables.
- `console.log` (and `warn`/`error`) are the app's logs, which the owner sees: up to 200 lines per call, 500 characters each. One call of `console.log` is kept up to 8,192 characters, and what a call prints up to 256 KB in all. One over 24,576 characters, or an error that long, is cut there, and its end goes where part of a stored secret could be: as much as the longest stored secret of the apps in the call chain takes, and all of it when that's over 16 KB (an error then reads only `…`). Hewn checks what a call gives back for the stored secrets of the apps its chain may reach up to a limit per call, set by the length of the text and how many apps' secrets it's checked for, whatever they are, and until the chain's deadline; past either, text reads `[hidden: too much to check]`, and a result is withheld.

### Calls

- The input is validated against the operation's `inputSchema` before the handler runs, and the output against `outputSchema` after it returns.
- A call chain (a call and every `ctx.call` it makes) has 30 seconds. Time spent waiting on `ctx.model` is added back, up to 120 seconds per chain. A widget's run has 15 seconds. Past it the call's code is stopped, and so is anything a call leaves pending when it returns.
- A call may not work for more than 10 seconds without a pause (an `await` on a fetch, `ctx.call` or `ctx.model`). Code that never yields holds up every app, so the host restarts them; the call fails, and a build that does it fails naming the operation.
- An agent's call to a `destructive` operation runs only once the owner confirms it.
- A `hitl` operation (since 2.9, a write or destructive operation with `"hitl": true`) acts in the owner's name. It runs at once only when the owner started the chain (Hewn's Run, the CLI, or the app's own page, as its first call), and so does every call inside it. Every other call of one waits for the owner to confirm it, each time. A `hitl` call the owner allowed runs the `hitl` calls inside it on that yes; two `hitl` calls side by side under a call that isn't `hitl`, in a chain the owner didn't start, are asked for one by one. A destructive `hitl` operation waits by this rule alone, once. It can't be scheduled.
- **Read-only runs** (since 2.3): a widget's operation runs read-only. `ctx.db` refuses any statement that would write before it runs, secret updates are dropped, `ctx.call` reaches read operations only, and there is no `ctx.model`.

### State

The database schema is `migrations/NNN_name.sql`, applied in order, each atomically, and recorded in the `_hewn_migrations` table. Migrations are append-only (a new version never edits or removes a shipped one) and never destroy data: no `DROP TABLE`, `DROP COLUMN`, `DELETE FROM` or `TRUNCATE`, and no transaction statements (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`). Before a version is promoted they are dry-run on a copy of live state. As it goes live, live state is copied first, and the data goes back to that copy if the version fails to go live after its migrations ran.

## Discovery

App discovery operates on deterministic manifest metadata. Agents see a catalog of the Apps visible to them (name, id, purpose, operations, widgets, readiness), and may filter by:

- ID or name
- operation
- tag

Semantic discovery may later rank Apps using purpose and descriptive metadata.

Semantic discovery should be additive.

<a id="capability-to-capability-composition"></a>

## App-to-App composition

An App may invoke another App only through the platform and through the callee's public interface.

Example:

```text
App A
   |
   | invoke operation
   v
Platform
   |
   | authorization check
   v
App B
```

App A must not receive direct database or filesystem access to App B.

## Connection

A **Connection** (since 2.1) is written like an App (the same manifest, ABI and checks). It wraps one external service (GitHub, Notion, a self-hosted server)
and exposes that service's API as generic operations. It is not a new entity: it has operations,
grants, versions and rollback like an App.

- **Only connections hold credentials.** Apps reach a credentialed service only
  through a connection's operations, under the usual per-operation grants. What may be done is
  expressed by which operations exist: a blog connection without `publish` can't publish.
- Credentials live in the platform's secret store, never in state; refreshed tokens go back there.
- Non-secret settings (a site URL) are config, not secrets.
- Each connection reports its health, and may have an owner-only sign-in step for a login (a username and password, and a code if the service sends one). There is no OAuth for services yet: one that only lets apps in through its own "Allow access" page can't be connected.
- Use-case logic (a weekly review) belongs in the Apps that use the connection.

## Natural-language invocation

Natural-language invocation is not part of ABI 2. A future version may let an App expose an optional natural-language interface.

Example conceptual envelope:

```ts
interface NaturalLanguageInvocation {
  message: string;

  context?: {
    locale?: string;
    timezone?: string;
  };

  attachments?: ArtifactRef[];

  expectedOutput?: {
    format?: "text" | "json" | "artifact";
    schema?: unknown;
  };
}
```

The key principle is:

> Structure the envelope, not the meaning.

The Agent is intelligent enough to formulate the request.

The platform should standardize interoperability, authority, logging, and return shape.

## Events

Events are part of the long-term conceptual model but are not part of ABI 2.

Examples:

```text
run_recorded
invoice_overdue
artifact_created
```

Events may eventually support subscriptions and reactive Apps.

## Invariants

The following should be treated as architectural invariants unless explicitly reconsidered:

<a id="capability-identity--implementation-version"></a>

### App identity != implementation version

An App survives implementation replacement.

<a id="capability-state--implementation"></a>

### App state != implementation

State remains attached to the durable identity.

<a id="capability--ui"></a>

### App != UI

UI is optional.

<a id="capability--runtime"></a>

### App != runtime

An App may move between runtimes.

<a id="capability--builder"></a>

### App != builder

A different Builder can modify the same App.

### Agent != platform

Agents are clients.

<a id="agent--capability-owner"></a>

### Agent != App owner

The user owns the App.

### Internal state is private

External callers use public contracts.

### Public operations are stable contracts

Breaking changes are explicit.

### Builders cannot self-promote

Candidate implementations pass through platform validation and promotion.

### No actor can expand its own authority

Authority is delegated, never self-created.

<a id="capability-composition-uses-public-interfaces"></a>

### App composition uses public interfaces

No hidden shared database coupling.

These invariants matter more than any initial implementation detail.
