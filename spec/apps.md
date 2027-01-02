<a id="writing-a-tool"></a>

# Writing an app

An app is a small program its owner keeps: typed operations over its own private SQLite database, optionally a UI and widgets. Agents, the owner's UI and other apps use it only through its operations. Until spec 2.9 (Hewn 0.5.0) an app was called a **[capability](app-model.md#app)**. Its new names are read at any declared ABI, and until ABI 3.0 (Hewn 0.6.0) the old word is left in names a host still reads or gives, among them the old names of the manifest, `ctx.caller.kind` for another app's call, and `capabilityId` beside `appId` in what a page's calls return.

This page is for writing one by hand. On Hewn, a builder agent usually writes apps from a description; it gets the same contract as a prompt, [`builder-brief.md`](builder-brief.md). The concepts and invariants behind it are in [`app-model.md`](app-model.md). The exact types are in [`src/`](src) and the JSON Schemas in [`schemas/`](schemas).

Everything here is [ABI](README.md#versions) 2.9. Anything added after 2.0 is marked with the version that added it ("since 2.1"); an app may use it only if its manifest declares at least that version.

## Layout

An app is a directory:

```
app.json               the manifest: what the app is and what it offers
src/index.ts           the implementation (TypeScript or JavaScript; the entry point the host bundles)
package.json           optional: npm dependencies (registry versions only), bundled with the code
migrations/NNN_*.sql   the database schema, append-only
tests/cases.json       test cases the host runs before it promotes a version
sample/calls.json      sample data (since 2.5): calls replayed on an empty app, on request
ui/index.html          optional: the UI of the app (with any other files under ui/)
ui/icon.svg            optional: the app icon (Hewn's convention is a 5×5 pixel glyph)
ui/widgets/NAME.html   optional (since 2.8): the layout of a widget the app draws itself
```

A card widget has no file of its own: it is declared in the manifest and backed by a read operation. A widget the app draws (since 2.8) adds its layout file (see [Widgets](#widgets-since-23)).

## The manifest

`app.json` is the app's public, machine-readable description. The host validates it before it installs or promotes any version. Its full shape is [`schemas/app.schema.json`](schemas/app.schema.json) and the `AppManifest` type in [`src/manifest.ts`](src/manifest.ts) (`capability.schema.json` and `CapabilityManifest` before 2.9).

Since 2.9 the manifest has new names:
- The file is `app.json`, `capability.json` before.
- The apps it calls are `requires.apps`, `requires.capabilities` before.
- Its `kind` is `"app"` by default, `"capability"` before.
- The schema is [`schemas/app.schema.json`](schemas/app.schema.json) and the type `AppManifest`.

Hewn reads the old names through 0.5.x, and ABI 3.0 removes them. A folder with both files, or a manifest with both `requires.apps` and `requires.capabilities`, is refused. Unlike the other additions of an ABI version, both sets of names are read by a host of ABI 2.9 or later whatever `"abi"` the manifest declares. They are names, not features: a host before 2.9 can't read the new ones at any `"abi"`, and an app moved to them keeps the ABI it runs with, so none of 2.9's stricter rules is switched on for it.

| Field | Required | Since | What |
| --- | --- | --- | --- |
| `id` | yes | 2.0 | Stable id, `^[a-z0-9][a-z0-9-]*$`. Must be the id the host installs it under. |
| `name` | yes | 2.0 | Human name. |
| `purpose` | yes | 2.0 | Why it exists, in a sentence or two. Agents use it to decide when the app is relevant. |
| `description` | no | 2.0 | Longer description. |
| `abi` | no | 2.0 | Lowest ABI it needs, `major.minor`. Missing means `"2.0"`. |
| `kind` | no | 2.1 | `"app"` (the default; `"capability"` before 2.9) or `"connection"`. See [Connections](#connections-since-21). |
| `config` | no | 2.1 | Non-secret settings the owner fills in: `[{ name, description, suggested? }]` (`suggested` since 2.6). See [Config](#config-since-21). |
| `runtime` | no | 2.0 | Leave it out. The only profile is `"isolate"`. |
| `hue` | no | 2.0 | Tile colour for the icon: an OKLCH hue, integer 0–359. |
| `saturation` | no | 2.4 | How colourful the tile is: percent of the design system's chroma, integer 0–150, default 100. `0` draws the icon black or white on grey (for a black-and-white brand). |
| `source` | no | 2.5 | Where an installed app came from: `{ id, name, version, hash, from }` (`from`: `"file"`, `"link"` with its `host`, or `"hub"`). The host writes it when it installs an app from outside and keeps it on every later version. Leave it out: a value you write is replaced. |
| `license` | no | 2.7 | The license the app is shared under: an SPDX id (`"MIT"`, `"Apache-2.0"`) or an expression of them. Missing means all rights reserved. The host writes it when the owner shares the app, with a `LICENSE` file beside the manifest; leave both as they are. |
| `tags` | no | 2.0 | Strings agents can filter on. |
| `requires` | no | 2.0 | Authority the code needs: `secrets`, `hosts`, `apps` (`capabilities` before 2.9), and `model` (since 2.2). See [Grants](#grants). |
| `operations` | yes | 2.0 | At least one. See [Operations](#operations). |
| `ui` | no | 2.0 | `{ "available": true }` if the app ships `ui/index.html`. |
| `widgets` | no | 2.3 | At most 8. See [Widgets](#widgets-since-23). |

Some rules can't be expressed in the schema. The host also checks that:

- `abi` is a version it implements (same major, minor not higher than its own), and that no field is newer than the declared `abi`.
- each `name@version` appears once, and every `inputSchema` is `"type": "object"` and both schemas compile.
- only a connection declares `requires.secrets`, and every connection follows the [connection rules](#connections-since-21).
- `config` names are unique, and every `config:NAME` host names a declared config.
- a wildcard host covers one site's subdomains: `*.example.com`, not `*.com`.
- `requires.model` has exactly one of `tier` and `model`.
- widgets follow the [widget rules](#widgets-since-23).
- `ui/index.html` exists when `ui.available` is true.

## Versions

The `abi` field says which version of the contract the app is written against. A host implements one major version and runs every minor up to its own; it refuses a manifest that declares a version it doesn't implement, or that uses a field newer than the version it declares. Minor versions only add, so an app written for 2.0 runs unchanged on a 2.4 host.

| ABI | Added |
| --- | --- |
| 2.0 | The module (`operations`), `ctx.db`, `ctx.secrets`, `ctx.updateSecret`, `ctx.call`, `ctx.caller`; operations, `requires` (`hosts`, `apps`), `ui`; `tests/cases.json` |
| 2.1 | `kind` (connections) and `requires.secrets` (connections only), deprecated operations, `config`, `ctx.config`, `config:NAME` hosts |
| 2.2 | `requires.model`, `ctx.model.generate` |
| 2.3 | `widgets`, and the view models widget operations return |
| 2.4 | `saturation` |
| 2.5 | `source`, `requires.apps[]` `hub` and `minVersion` (both the host's to write), `sample/calls.json` |
| 2.6 | `config[].suggested` |
| 2.7 | `license` (the host's to write, when the owner shares the app) |
| 2.8 | A widget's `layout` (a [widget the app draws](#a-widget-the-app-draws-since-28)), and the widget size `strip` |
| 2.9 | `requires.apps[]` `optional`: [another app it works with but doesn't need](#an-app-it-can-do-without-since-29); `requires.secrets[]` `steps` and `afterSave`: [how to get the secret](#a-secrets-setup-steps-since-29); `ctx.timeZone` and `ctx.locale`: [the owner's time zone and language](#ctx); a widget's `<time datetime data-format>`: [dates in a widget](#dates-in-a-widget-since-29); `sampleData` and `ctx.sample`: [sample data the owner can remove](#removing-sample-data-since-29); `requires.secrets[]` `label`, `optional`, `operations` and `signIn`, the step suggestion `sign_in_code` and the sign-in step's `code` and `link`: [a second secret](#a-second-secret-since-29); an operation's `hitl` and `confirm`; app names: `app.json`, `requires.apps` and `kind` `"app"` (`capability.json`, `requires.capabilities` and `"capability"` before, read through Hewn 0.5.x) |

Declare the lowest version whose features you use. The history is also in [`src/abi.ts`](src/abi.ts) (`ABI_HISTORY`).

## Operations

An operation is one typed entry point. Each has:

| Field | What |
| --- | --- |
| `name` | `^[a-z][a-z0-9_]*$` (snake_case). |
| `description` | What it does, for agents and the owner. |
| `version` | The contract's major version, an integer from 1. |
| `inputSchema` | JSON Schema (2020-12) for the input. Must be `"type": "object"`. |
| `outputSchema` | JSON Schema for the output. |
| `sideEffect` | `read`, `write` or `destructive`. |
| `hitl` | Since 2.9, optional: `true` when the operation acts in the owner's name, so only the owner may start it (see below). Only on a `write` or `destructive` operation: a `read` one with it is refused. |
| `confirm` | Since 2.9, optional, for an operation with `hitl` only: the words the owner is asked in, when a call they didn't start waits, `{ "title", "summary"?, "action"? }` (see below). Any other operation with it is refused. |
| `deprecated` | Since 2.1, optional: `{ "replacement"?: "op@N" or "app-id/op@N", "note"?: "…" }` (note at most 500 characters). |

An operation is addressed as `name@version` (`record_run@1`). Callers may leave the version out; they then get the highest version of that name.

The host validates every call's input against `inputSchema` before the code runs, and the output against `outputSchema` after it returns. A call with bad input fails with `invalid_input`; code that returns output its schema doesn't allow fails with `invalid_output`.

**Side effects** are a promise the host enforces in places:

- **`read`:** changes nothing. Only read operations can back a widget, and widget runs may call only read operations of other apps.
- **`write`:** records or changes data.
- **`destructive`:** removes or overwrites data in a way that can't be undone. When an agent calls one, the host holds the call until the owner confirms it (see [agents.md](agents.md#invoking-operations)). Destructive operations can't be scheduled. Hewn checks the one it can measure: an operation that leaves a table with fewer rows (or drops one), and adds no rows to it, in the test cases or the sample replay fails validation unless it's declared `destructive`. Swapping rows for new ones (a tag set replaced by a smaller one, delete-then-insert, `INSERT OR REPLACE`) adds rows and is a write.

**`hitl`** (since 2.9, "human in the loop") is a flag on a `write` or `destructive` operation, not a side effect of its own: `"sideEffect": "write", "hitl": true`. It marks an operation that acts in the owner's name, such as publishing, posting, messaging other people, or deleting what the owner keeps. The rule is set by who started the call chain. Only the owner's own start runs it at once: Hewn's Run or the CLI, or the app's own page (the chain's first call), and every call inside that start. The page asks first, in its own words. Every other start waits for the owner to confirm it, each time, as an agent's destructive call does, at the first `hitl` operation in its chain: an agent's call, a schedule's run of an operation that reaches one, and a page of another app. A `hitl` call the owner allowed runs the `hitl` calls inside it on that yes; two `hitl` calls side by side under a call that isn't `hitl`, in a chain the owner didn't start, are asked for one by one. A destructive `hitl` operation waits by this rule alone, once. A `hitl` operation can't be scheduled or run from a widget on Home, and a published one keeps its `hitl` as it was.

`confirm` words what the owner is asked when a call waits (on its sheet from the Inbox): a `title` (at most 80 characters, "Post issue on {repo}?"), an optional `summary` line (at most 120) and an `action` word (at most 20, "Post") for the page to use when it asks first. The button on the sheet from the Inbox stays **Allow once**. A `{name}` is the call's input property of that name, shown on one line and cut short when long. `{name|words}` shows the words instead when the value is missing or an id (a number or a UUID): "Delete {kid|a kid}?" reads "Delete Ada?" or "Delete a kid?". Each `{name}` must name an input property. Without `confirm`, the owner is asked the operation's name as a question ("Post issue?").

### Changing a published operation

A published `name@version` is a contract. A new version of the app must accept every input the old one accepted and keep every output guarantee. The host compares each operation with the active version's and refuses a new version that:

- removes a property, or changes a property's `type`,
- makes an input property required that wasn't, or starts rejecting additional input properties,
- narrows an input `enum`, or widens an output `enum`,
- stops guaranteeing a required output property,
- tightens an input constraint (a higher `minimum` or `minLength`, a lower `maximum` or `maxItems`, a new or changed `pattern`, `format`, `const` or `multipleOf`, `items` where there were none), or loosens an output one (the reverse),
- changes any composite keyword at all (`oneOf`, `anyOf`, `allOf`, `not`, `if`/`then`/`else`, `$ref`, `patternProperties`, a schema for `additionalProperties`): these aren't compared, so any change counts as breaking,
- changes `sideEffect`.

Adding an optional input property, a new output property, or loosening an input constraint is compatible: keep the version. Descriptions don't matter. Anything else is a new contract: add `name@2` next to `name@1`. The exact rules are `breakingChanges` in the host; [`app-model.md`](app-model.md#operation-contract) states the invariant.

A connection stays a connection: a new version can't drop `"kind": "connection"`.

### Retiring an operation (since 2.1)

To retire `name@N`, first mark it `deprecated` with its replacement. It keeps working, and callers see the notice: an agent's result carries a `deprecated` message. A later version may remove it, and the host allows that only if the active version already marks it deprecated and nothing it knows of still uses it (another app's `requires.apps`, or a schedule).

## The module

`src/index.ts` exports one object, `operations`, with a handler per declared operation, keyed `name@version`:

```ts
import type { Ctx } from "@hewntools/spec/ctx.ts";

export const operations = {
  "record_run@1"(input: { km: number }, { db }: Ctx) {
    db.prepare("INSERT INTO runs (km) VALUES (?)").run(input.km);
    return { ok: true };
  },
};
```

- The import is type-only: it disappears when the app is bundled, so an app has no runtime dependency on the spec. Add `@hewntools/spec` as a dev dependency for type checking.
- Every operation in the manifest must be exported; a version that doesn't is rejected. The module is loaded once to check this.
- A handler may be `async`. Its return value is the output and crosses to the host as JSON (`undefined` becomes `null`).
- A thrown error fails the call with `operation_failed` and the error's message, cut to 1,000 characters.

## `ctx`

Each handler gets `(input, ctx)`. The types are [`src/ctx.ts`](src/ctx.ts); `CTX_MEMBERS` there lists each member with its version.

| Member | Since | What |
| --- | --- | --- |
| `db` | 2.0 | The app's own SQLite database. |
| `secrets` | 2.0 | The granted values of `requires.secrets`, by name. Connections only. |
| `updateSecret(name, value)` | 2.0 | Stores a new value for a declared secret. `update_secret` is an older spelling of the same function. |
| `call(appId, "op@N", input?)` | 2.0 | Calls another app's operation. |
| `caller` | 2.0 | Who made this call. |
| `config` | 2.1 | The owner's values for the manifest's `config`, by name. |
| `model` | 2.2 | `model.generate(request)`: a language model the host runs for the app. |
| `timeZone` | 2.9 | The owner's time zone, an IANA name (`"Europe/Stockholm"`). |
| `locale` | 2.9 | The owner's language for dates and numbers, a BCP 47 tag (`"sv-SE"`). |

- **`db`:** synchronous (no `await`): `exec(sql)`, `prepare(sql)` with `run(...params)` (returns `{ changes, lastInsertRowid }`), `all(...params)` and `get(...params)`, and `transaction(fn)`, which runs `fn` atomically and nests. Use `transaction` to group writes: `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE` and `ATTACH` statements are not allowed in app code. One statement binds at most 100 values (`?` parameters; a `?N` at most `?100`), a long `IN (?, …)` built from a list in the input included: save many rows with one prepared statement run once per row, or in chunks under the limit, inside one `transaction`, so the save is all or nothing (outside one, a call that fails keeps what it wrote before). The database is the app's only state. The schema comes from [migrations](#migrations).
- **`secrets`:** only names the manifest declares, only once the owner has granted them and given values. A missing value is simply absent. A secret that names its `operations` (since 2.9) is given only to those and the sign-in step.
- **`updateSecret(name, value)`:** for a refreshed token or similar. Updates are kept only if the call succeeds, only for declared names the operation is given, and are dropped in a widget's run.
- **`call(appId, "op@N", input)`:** returns the callee's output. The operation must be listed in `requires.apps` and granted by the owner; otherwise the call fails with `forbidden` (with `not_allowed` for one marked `optional`, see [An app it can do without](#an-app-it-can-do-without-since-29), and in [sample data](#sample-data-since-25)). The callee validates the input as for any caller. Calls nest at most 3 apps deep, and a cycle (an app reached twice on one path) is refused.
- **`sample` (since 2.9):** `true` on the calls a sample replay makes, and absent on every other call. Only the host sets it. See [Removing sample data](#removing-sample-data-since-29).
- **`caller`:** `{ kind, id }`, for example `{ kind: "agent", id: "claude-code" }`, `{ kind: "capability", id: "weekly-review" }`, `{ kind: "ui", id: "ui:running-log" }`. Use it for provenance (a `source` column), not for authorization: the host has already authorized the call. Another app's call has `kind` `"capability"` through ABI 2.x, beside the app names of 2.9, and `"app"` from ABI 3.0.
- **`config`:** always present; empty when the manifest declares no config.
- **`model`:** present only when the manifest declares ABI 2.2 or later and `requires.model`, the owner has granted it, and the call isn't a widget's. See [Using a model](#using-a-model-since-22).
- **`timeZone`, `locale`:** what the owner set in Settings › General (time zone, and Dates), on every call. Count "today" in `timeZone` (`new Intl.DateTimeFormat("en-CA", { timeZone })` gives `YYYY-MM-DD`), not in the runtime's clock, which is UTC on a hosted Hewn. Write dates and numbers in words with `locale` (`toLocaleDateString(ctx.locale, …)`). Both are always valid: a bad setting falls back to `"UTC"` and `"en-US"`.

## Runtime

- **An isolate, not a process.** Code runs as JavaScript in a V8 isolate (like a Cloudflare Worker). The host bundles `src/index.ts` and its imports, including npm packages from `package.json`, into one ES module. Pick packages that run in browsers or Workers, at versions from the npm registry: a git, `file:`, `link:` or URL dependency, or an `.npmrc` (npm settings), fails the build, and so does one among your packages' own dependencies (npm asks the registry for every package, whatever a lockfile says). So does a package with a known vulnerability at high or critical in the registry's advisories (what `npm audit` reads, for `dependencies`); one below high, or advisories the registry couldn't be asked for, is a warning. Code imports only the app's own files and its packages.
- **Available:** standard web APIs (`fetch`, `crypto`, `URL`, `TextEncoder`, `Date`, …) and Node built-ins that need no host (`node:crypto`, `node:buffer`, `node:util`, …).
- **Not available:** a filesystem (`node:fs` sees an empty, throwaway disk), child processes, raw sockets, environment variables.
- **Network:** `fetch` reaches only the hosts in `requires.hosts` that the owner approved; any other request gets a `403` response. `*.example.com` matches subdomains of `example.com`, not `example.com` itself; the owner sees it as "any site ending in .example.com". A wildcard over a single label (`*.com`) is refused.
- **Logs:** `console.log`, `warn` and `error` are the app's log, which the owner sees: up to 200 lines per call, 500 characters each. Agents don't see them.
- **Time:** a call chain (an agent's call and every `ctx.call` it causes) has 30 seconds. Time spent waiting on `ctx.model` doesn't count, up to 120 seconds per chain. A widget's run has 15 seconds. When time runs out the call fails with `operation_failed` and its code is stopped, along with any other call running on the app then. Nothing a call starts outlives it: a timer or a promise still pending when it returns is stopped, so finish (and `await`) the work first. **A call may not work for more than 10 seconds without a pause** (an `await` on a fetch, `ctx.call` or `ctx.model`): code that never yields holds up the whole host, so Hewn restarts its apps, the call fails, a build fails naming the operation and its test or sample call, and an app that does it 3 times within an hour is suspended. Long work suits an operation that does what fits and reports what's left (`{ "done": 5, "remaining": 12 }`), called again or [scheduled](agents.md#schedules).

## Migrations

The database schema is `migrations/NNN_name.sql` (`001_init.sql`, `002_add_notes.sql`): three digits, then snake_case. The host applies them in order, each atomically, and records each in a `_hewn_migrations` table.

- **Append-only.** A new version adds files. It never edits or removes one that a previous version shipped.
- **Never destroy data.** `DROP TABLE`, `DROP COLUMN` (or `ALTER TABLE … DROP`), `DELETE FROM` and `TRUNCATE` are refused, comments or not.
- **Hewn's own names.** A name with `_hewn_` in it is Hewn's (its record of migrations, the no-loss check's notes); a new migration that uses one outside its strings and comments is refused. So are `ATTACH`, `DETACH` and `PRAGMA writable_schema`.
- **No transaction statements** (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`): each file already runs atomically.
- **End with the last statement's `;`.** Nothing may follow it, not a comment or a second `;`: workerd refuses the file ("SQL code did not contain a statement"), so validation does too. Comments before, between or inside statements are fine.
- Before a version is promoted, its new migrations are dry-run on a copy of the live database.
- As it goes live, the live database is copied first, and the data goes back to that copy if the version fails to go live after its migrations ran.
- **No row goes missing (since Hewn 0.4.13).** Around the new migrations, on that copy (or, where Hewn holds none of the app's data, as in `apps_check`, on the previous version filled with its sample data), Hewn measures every table's rows by primary key, compared as text (a whole number the same as an integer or a real; a table with no primary key, or whose key columns change, by its count of rows; not a virtual table such as an FTS index, nor its shadow tables). A table keeps every key, renamed too, or, merged or split, has them in new tables with the same key columns; and the rows across all tables never drop. A lost or changed key fails, naming the table and how many; for an agent's build on the owner's data only that rows would be lost, the owner's build log has which. Each `read` operation that takes no required input is also called before (read-only, twice) and after: it fails when it worked before and fails after, or returns fewer records and some it returned are gone; a read that stalled in that version's code isn't called, and one whose result has more than 500,000 values isn't compared. It catches a migration's mistakes, not code written to fool it: an `UPDATE` that blanks every row keeps every key. A dedupe or a purge is never a migration: it is a `destructive` operation the owner runs.
- **Hewn's schema fuzz (since Hewn 0.4.13).** Then, on a copy filled with the version's own sample data (empty when it has none; never the owner's data), Hewn calls every operation with inputs its `inputSchema` accepts, the edges code most often forgets: the schema's `examples`, the minimal input (required properties only), every property set, and per property `null` where allowed (through `anyOf`/`oneOf` too), the empty string, the shortest and the longest string it allows or a 10 KB one, unicode and emoji, 0, −1, the minimum and maximum, an empty list or object. At most 12 per operation; reads first, each called twice, then writes, `destructive` ones last; a widgets build fuzzes only the operations it adds, and an operation that stalled before in the same code isn't called. A version fails, naming the operation and the input, on a crash (a `TypeError`, `ReferenceError`, `RangeError` or `SyntaxError` its code didn't catch, or its isolate stopping), an output its `outputSchema` refuses, a call past its deadline, a call that works 10 seconds without a pause, or a `read` whose second call adds or removes rows or changes keys. An error the code throws itself is its refusal, and fine; so is anything once the call reaches for the network, a secret or a setting it declares, another app or the model, none of which it gets there (its errors, its output and its deadline alike; a `read` is still held to its rows). It stops at 5 seconds for an operation and 60 for the app, naming what it didn't try, and that fails nothing. A property needing more than 100 items, a string over 10 KB or a value over 1 MB, a string with a `pattern` (beyond its examples), and properties past the first 64 get no inputs of their own; the log says how many. `apps_check` runs it too.
- Rolling back to an older version runs the older code on the newer schema. The host refuses a rollback past a migration that would break that code: a `NOT NULL` column without a default, a rename, or a new unique index.

## Sample data (since 2.5)

`sample/calls.json` is what the app looks like in use: a list of operation calls, replayed in order on an empty app when the owner installs it **with sample data** (a box on the install sheet, unticked until they tick it), or starts it over with sample data. Each call gets the owner's `ctx.timeZone` and `ctx.locale`, as the owner's own calls do, so a sample dated "yesterday" is the day before the owner's today. Hewn needs it to share an app, because an app that opens empty shows nothing of what it does, and Hewn's builds need it for a new app with a UI, which isn't promoted without it (an app installed from a file comes as it is). Schema: [`schemas/sample.schema.json`](schemas/sample.schema.json); type: `SampleCall` in [`src/cases.ts`](src/cases.ts).

```json
[
  { "operation": "add_plant", "input": { "name": "Monstera", "room": "Living room", "waterEveryDays": 7 } },
  { "operation": "log_watering", "input": { "plant": "Monstera", "date": "2026-10-20" } }
]
```

Each entry has `operation`, an optional `version` (default the highest) and `input` (default `{}`). Between 1 and 200 calls. They run through the contract before anything is granted: no secrets, config values, network, other apps or model. A call to another app fails with `code` `"not_allowed"`, whether the manifest marks that app `optional` or not, so the app can keep what it would fetch as not there yet rather than as an error. Prefer local writes with made-up names and places, never the owner's own. An app with no data of its own (it reads other apps or the network) can use a local read returning an honest empty or unavailable result, without duplicating their data for a preview. A version whose sample data doesn't replay without errors isn't promoted.

### Removing sample data (since 2.9)

An owner who installed an app with sample data can take it away again in one step, on the app's Info, and keep everything they added since. An app that declares 2.9 or later and whose `sample/calls.json` adds rows does this (one whose sample data only reads, or only changes rows its migrations wrote, needs nothing): it marks the rows its sample data writes, and names two operations in its manifest:

```json
"abi": "2.9",
"sampleData": { "count": "sample_rows@1", "remove": "remove_sample_data@1" }
```

- **Marking.** On every call a sample replay makes (an install with sample data, Start over with it, and validation's replay), `ctx.sample` is `true`. Write it with each row those calls add, such as a `sample INTEGER NOT NULL DEFAULT 0` column set to `ctx.sample ? 1 : 0`. Only the host sets it, so an agent's or the owner's call never writes a marked row.
- **`count`:** a `read` with no required input, returning `{ "rows": <integer> }`: how many rows `remove` would delete now, so not a marked row it would keep. Info shows **Remove sample data** while it is above 0, and its confirm names the number.
- **`remove`:** a `destructive` operation with no required input, returning `{ "removed": <integer> }`. It deletes the marked rows, and only those, with what hangs on them alone (a widget's memory of a sample row). A marked row that the owner's own rows now hang on (a sample person they added a gift to) stays, unmarked, so nothing of theirs goes. So does one the owner edited: it is theirs from then on. Agents call it as any destructive operation, which waits for the owner's OK.
- **Sample-only operations.** Rows that only a service makes, such as a message sent, can come from an operation that records them for sample data and refuses any call where `ctx.sample` isn't `true`, so the history it records stays true. Daily Brief's `record_sample_brief` is one. It sends nothing.
- **Once.** Hewn replays sample data only into an empty app: an install, or Start over, which empties it first. So marked rows are never added twice.
- **Local only.** Hewn runs `count` and the owner's `remove` as it runs sample calls, with nothing granted (no secrets, network, other apps or model), so an app that isn't ready yet still offers the removal. They get the app's config values that are set. They read and delete the app's own rows only.
- **Kept.** Before a removal, by the owner or an agent's call of `remove`, Hewn copies the app's data aside (the newest three copies are kept), unless `count` finds none to remove.

Validation refuses a manifest whose `sampleData` names an operation it doesn't declare, a `count` that isn't a read or whose output lacks `rows`, or a `remove` that isn't destructive or whose output lacks `removed`. After the sample data replays, `count` must find rows, and `remove`, tried on a copy, must delete as many as `count` said. Then, on another copy, the first sample call that adds rows runs again without `ctx.sample`, as the owner's own, and `remove` must leave the rows it added. From 2.9, an app whose sample data adds rows needs `sampleData`.

## Tests and promotion

`tests/cases.json` is a list of cases, at least one. They run in order against one fresh database with all migrations applied, so earlier cases can set up data for later ones. Schema: [`schemas/cases.schema.json`](schemas/cases.schema.json); type: [`src/cases.ts`](src/cases.ts).

| Field | What |
| --- | --- |
| `name` | Shown when the case fails. |
| `operation` | The operation's name. |
| `version` | Its version. Default: the highest. |
| `input` | The input. Default `{}`. |
| `expect` | The output must match: see below. |
| `expectError` | `true`: the call must fail (bad input, a thrown error, a refused call). |
| `secrets` | Fake secret values for this case. |
| `config` | Since 2.1: fake config values. |
| `calls` | Fake outputs of other apps' operations, keyed `"app-id/op@N"`. |
| `model` | Since 2.2: fake model replies, served in order: `{ "text": "…" }`, `{ "json": … }` or `{ "error": "…" }`. |

`expect` is a subset match: every key in an expected object must match in the output, and other output keys are ignored. Arrays must have the same length and match element by element. The string `"$any"` matches any value that is present.

Validation never touches anything real. There is no network (`fetch` gets `403`; a host the manifest's `requires.hosts` doesn't declare is reported to the owner as a warning on the build, never a failure), secrets and config are whatever the case passes, `ctx.call` returns the case's `calls` entry (a call that isn't declared fails, and one without an entry fails the case), and `ctx.model` serves the case's `model` replies (running out fails the case). Put logic that needs the network or a model behind operations that can also run on fake data.

UI renders are offline too: test-case `calls` and `model` mocks are not reused for screenshots. Operations called on load must handle unavailable external sources with schema-valid empty/unavailable results so the page renders without failed requests or fake production data.

A host validates a new version, then promotes it. Hewn does this, in order:

1. The manifest is valid.
2. The code bundles, loads, and exports every declared operation.
3. Every operation contract is compatible with the active version (see [Changing a published operation](#changing-a-published-operation)).
4. Every operation in `requires.apps` exists.
5. Migrations are append-only and non-destructive.
6. All test cases pass. Every widget's operation needs a case, and its output must be a view a template can draw, or (since 2.8) data that fills the widget's layout. Since 2.5: if there's `sample/calls.json`, it replays in order on a fresh database, every call without an error. In both (since Hewn 0.4.11), an operation not declared `destructive` that leaves a table with fewer rows (or drops it) and adds none to it fails (`set_place leaves nights with fewer rows and adds none: declare it destructive`).
7. If there's a UI, it's rendered headlessly on an empty database, in light and dark mode, on a desktop screen (1280 px wide) and a phone's (390 px), and (since 2.5, with sample data) again on a database filled with it; an uncaught error, a `console.error` or a failed request on either screen fails the version. The owner's screenshot is the filled one. Changed card widgets are drawn in every size they offer, showing what they'd show with the sample data when there is some, whether or not the app has a UI: the owner sees that sheet beside the UI's screenshot. Since Hewn 0.5.0 the widgets on that sheet are filled from the sample data as it was before the page was drawn, so what the page writes as it opens (for example, that a refused read failed) doesn't change what they show. A widget the app draws (since 2.8) is on that sheet too, in the frame it has on Home, when its manifest entry or its layout file changed; [what validation holds it to](#a-widget-the-app-draws-since-28) is with its rules.
8. Migrations are dry-run on a copy of the live database.
9. The version is frozen (immutable). If an agent asked for a new app or a change to an existing one, or wrote and submitted it, it goes live or waits for the owner's review (build status `review`) by the agent's approval mode ([agents.md](agents.md#builds)): on Checking required it waits; in Auto Mode it waits only when it asks for new access or a new setting, or it's a connection (live or with the change, a new one too), or the app has a hitl operation or may call one of another app. The owner approves or rejects exactly this version, looking at its diff and its renders.
10. The live database is copied, migrations are applied, and the version becomes active; if that last step fails, the database goes back to the copy.

If anything fails, nothing changes: the active version keeps serving. A promoted version that asks for something new (a host, a secret, another app's operation, a model) is not ready until the owner approves it.

## Grants

Nothing in `requires` is usable until the owner grants it. Until every grant is approved and every secret and config value is set, the app is "not ready", and calls to it fail with `not_ready` and a `status` saying what's missing.

| In the manifest | The owner approves | Since |
| --- | --- | --- |
| `requires.hosts: ["api.example.com"]` | network access to that host (`config:NAME`: the host in that config value) | 2.0 (`config:` since 2.1) |
| `requires.secrets: [{ name, description }]` | the secret, and gives its value (or signs in, see `connect`) | 2.0 (only connections, which arrived in 2.1, may declare them) |
| `requires.apps: [{ id, operations: ["op@N"] }]` | each listed operation of the other app, one by one | 2.0 (`optional` since 2.9) |
| `requires.model: { tier }` or `{ model }` | spending from the model budget | 2.2 |

A new version that asks for more needs a fresh approval for the new items; what was approved before stays approved. Agents can't approve anything; they can only file a request (`apps_request_access`). Ask for as little as you can, and prefer other apps' read operations.

<a id="calling-other-tools"></a>

## Calling other apps

Use another app's operations instead of keeping a copy of its data: a weekly review reads runs from the running log rather than keeping its own table.

```json
"requires": { "apps": [{ "id": "running-log", "operations": ["list_runs@1"] }] }
```

```ts
const { runs } = (await ctx.call("running-log", "list_runs@1", { from: "2026-10-01" })) as { runs: Run[] };
```

Calls are pinned to a contract version, so the callee can evolve without breaking the caller. The callee sees `ctx.caller` as `{ kind: "capability", id: "<your id>" }`. Test with `calls` mocks. An app can't call itself.

An app you name is one it needs: it isn't ready until every one of them is installed and the owner has allowed each operation, and a version that names one that isn't there fails validation.

<a id="a-tool-it-can-do-without-since-29"></a>

### An app it can do without (since 2.9)

When the other app only adds something (a weekly review that also shows your reading, if you keep a reading list), mark it `"optional": true`:

```json
"abi": "2.9",
"requires": { "apps": [{ "id": "reading-list", "operations": ["list_books@1"], "optional": true }] }
```

- The app is ready without it, and a version that names it passes validation whether it is installed or not.
- Until it is installed, and the owner has allowed the operation, a call to it fails with an error whose `code` is `"not_allowed"`. It is the same error whether or not the app is installed, so your app can't learn which apps the owner keeps. Once the owner has allowed it, a call fails with `code` `"not_installed"` if the app has since gone. Catch those two and leave that part out; let anything else through, such as the other app's own failure or the deadline, so it isn't mistaken for an app that isn't there. Test the `code`, not the message: the words may change, the codes don't.

  ```ts
  let books: Book[] = [];
  try {
    books = ((await ctx.call("reading-list", "list_books@1", {})) as { books: Book[] }).books;
  } catch (e) {
    // Not there, or not allowed yet: the review goes on without reading. Anything else is a real failure.
    const code = (e as { code?: string }).code;
    if (code !== "not_allowed" && code !== "not_installed") throw e;
  }
  ```

- Once it is installed, Hewn asks the owner for each of its operations, as for any other, and the calls work with no new version of your app. Until then the owner isn't asked.
- Use it only for a part the app can leave out. If the app can't do its job without the other one, leave `optional` out. Give the optional part a test case with the call mocked and one without its mock: there the call fails as it does while the app isn't there (`"not_allowed"`).

## Connections (since 2.1)

A connection is written like an app (the same manifest, ABI and checks) and wraps one external service that needs credentials (GitHub, a calendar, a self-hosted server). It is the only kind that may declare `requires.secrets`. Apps reach the service by calling the connection's operations, under the usual per-operation grants, so what they can do is exactly the operations that exist: a connection without `delete_file` can't delete.

```json
{
  "abi": "2.1",
  "kind": "connection",
  "config": [{ "name": "SERVER_URL", "description": "Your server, e.g. https://cloud.example.com" }],
  "requires": {
    "secrets": [{ "name": "APP_PASSWORD", "description": "An app password from the server's security settings" }],
    "hosts": ["config:SERVER_URL"]
  }
}
```

A connection:

- **must have `health@1`:** `read`, no required input, output `{ "status": "connected" | "expired" | "broken", "detail"?: string }`. The host calls it to show the owner the connection's state. When the check fails, a `\n` in `detail` starts a new line on the page of the connection and on Connections. That is how the host draws `detail`, for an app of any ABI: a Hewn before 0.5.1 shows the `\n` as a space on both. Keep it cheap: one authenticated request, or none when credentials are missing.
- **may have a sign-in step, `connect@N`:** a `write` operation for services that need a login rather than a pasted secret. Only the owner runs it, in the host (agents never can, and it can't be scheduled). It runs before the secrets exist, signs in, stores tokens with `ctx.updateSecret`, and returns `{ "status": "connected" }`. For another step (a code sent by email), it returns `{ "status": "needs_input", "message": "…", "inputSchema": { … }, "state": "…" }`; the owner's next call carries `state` and the new fields. Mark password fields `"format": "password"`. The host doesn't keep the sign-in step's logs or error messages.
- keeps credentials only in the host's secret store: refreshed tokens go back through `ctx.updateSecret`, never into the database.
- has no UI and no widgets.

Keep connections generic (`list_issues`, `create_issue`); use-case logic belongs in the apps that call them.

### A second secret (since 2.9)

A connection can hold a second secret it works without, for some of its operations: a token that can write beside one that only reads, say. Mark it:

- **`optional: true`:** the connection is ready without it. Nothing asks for it: no grant, no setup sheet. The owner adds it on the connection's page when they choose. At least one secret stays required.
- **`operations`:** the only operations (`"name@N"`, the connection's own) given it in `ctx.secrets`, with the sign-in step. Only their `updateSecret` for it is kept.
- **`signIn: true`:** the sign-in step (`connect@N`) fills it, through Hewn's sign-in dialog, never pasted. The other secrets are pasted as before. Without any secret marked, a connection with a sign-in step signs in for all of them, as before 2.9.
- **`label`:** kept for its maker, and valid. Hewn shows it nowhere. With two or more secrets, Hewn names each from its key in words wherever it names it, the headings among them: GitHub's `GITHUB_TOKEN` and `GITHUB_POST` are "GitHub secret (Token)" and "GitHub secret (Post)". With one, it's "GitHub secret".

The sign-in dialog opens with the connection's name and the secret's `description`, then calls the sign-in step. For a device sign-in, where the owner types a code on the service's own page, `needs_input` carries `code` (shown with Copy) and `link` (an `https://` address, shown with its host). The dialog shows the secret's `steps` numbered: a step's `link` is the page (the `link` from `needs_input` in its place when there is one), and the step with `suggest: "sign_in_code"` shows the code. `message` says why it asks again (the code wasn't used yet, it ran out). Once signed in, the dialog shows `afterSave`.

A version that widens which operations get a secret, or makes one no longer optional, or adds an optional one, waits for the owner, as new access does.

### A secret's setup steps (since 2.9)

A secret can say how to get it, as `steps`: one to eight short sentences, each with an optional `link` (`https://`). Put the words the link goes on in square brackets, as in `"Open [BotFather], and press Start."`: the sheet shows them as the link, with ↗ and the link's host after them (`BotFather ↗ t.me`), so every link shows where it goes. A button on the service's own page goes in `**…**`, named as it shows there (`"Choose **Authorize hewntools** on GitHub."`): the sheet shows it bold. The sheets that ask for the secret show the steps numbered, with "Paste the token here." (or "the key") as the last, and no description above them. Keep `description` to what the secret is, for agents and for a sheet without steps.

A step can carry `suggest`, a value the sheet offers to copy at that step. `bot_username` is a fresh Telegram bot username that's likely free, such as `hewn_family_k7q2m_bot`.

`afterSave` is one sentence the sheets show under the paste box, for what's left to do once the secret is saved.

```json
"secrets": [{
  "name": "BOT_TOKEN",
  "description": "Your bot's secret, from Telegram's BotFather",
  "steps": [
    { "text": "Open [BotFather], Telegram's own bot for making bots, and press Start.", "link": "https://t.me/BotFather" },
    { "text": "Send it /newbot, then give your bot a name." },
    { "text": "Give it a username that ends in bot. This one is likely free:", "suggest": "bot_username" },
    { "text": "BotFather answers with your bot's token. Copy it." }
  ],
  "afterSave": "Once it's saved, open its page to pair your chat."
}]
```

## Config (since 2.1)

Config is non-secret settings the owner fills in, such as a server address. Declare it in `config` (names `^[A-Z][A-Z0-9_]*$`, unique) and read it as `ctx.config.NAME`. An app isn't ready until every declared config has a value. In `requires.hosts`, `"config:NAME"` means "the host in that config value", and the owner's value must then be a URL or host name. Since Hewn 0.5.1, its grant covers the host the value named when the owner allowed it: a value saved later that names another host takes the grant off, and the app waits for it again (the same host with another path or scheme keeps it). Any app may declare config; only connections hold secrets.

Since 2.6, a setting with an obvious answer (the repository almost everyone keeps, a name the owner told the builder) can carry `suggested`: the setup form opens with that value in the field, and the owner confirms it with Save or types another. Nothing is stored until they save, so the app stays not ready until then, and an agent's call still gets `not_ready` naming the setting. There is no `default`: Hewn never fills a setting in by itself (validation refuses `default` and points to `suggested`). A secret never carries one, and neither does a setting a host comes from (`config:NAME` in `requires.hosts`): the owner types the host.

```json
"config": [{ "name": "REPO", "description": "The GitHub repository to review, owner/name", "suggested": "hewntools/hewn" }]
```

## Using a model (since 2.2)

An app can ask the host to run a language model for it. It never calls a provider itself and never holds a provider secret: the owner's secrets, model choices and budget live in the host.

```json
"abi": "2.2",
"requires": { "model": { "tier": "light", "input": ["text"] } }
```

- **`tier`:** `light`, `standard`, `strong` or `max`. The owner maps each tier to a model, so the app keeps working as models change. Pick the lowest tier that does the job.
- **`model`:** instead of a tier, one pinned model, `"<provider>/<model-id>"` with provider `anthropic`, `openai` or `openrouter`. Pin only when a particular model is needed.
- **`input`:** what prompts carry, `text` and/or `image`. `image` needs a model that takes images.

```ts
const r = await ctx.model!.generate({
  system: "Explain English words in one short sentence.",
  prompt: `Explain "${word}".`,
  schema: { type: "object", required: ["explanation"], properties: { explanation: { type: "string" } } },
  maxTokens: 200,
});
// r.text, r.json (with schema), r.usage { inputTokens, outputTokens }, r.cost (USD), r.model
```

The request and result types are [`src/model.ts`](src/model.ts):

- `prompt` is one user turn: a string, or parts (`{ type: "text", text }`, `{ type: "image", data: <base64>, mediaType }` with PNG, JPEG, WebP or GIF). `messages` (`[{ role: "user" | "assistant", content }]`, user first) replaces `prompt` for a conversation.
- With `schema`, the reply is checked against it and returned parsed as `json`.
- `maxTokens` defaults to 1024, at most 16 000. A request carries at most 400 000 characters of text and 20 images (5 MB and 8000 px a side each).
- Each call is checked against the owner's budget first. A refused or failed call throws: catch it.

Don't make a write depend on the model: store the record first, and fill generated fields in a separate, best-effort operation. Treat model output as data. Text from outside (notes, web pages, images) can carry instructions, so never let the output decide what the code does next.

## Widgets (since 2.3)

A widget shows an app's data at a glance: on the owner's Home, and in agent chats. The app declares it, with a **read** operation behind it. There are two kinds:

- **A widget the app draws** (since 2.8): the app writes the widget's markup and CSS in a layout file, in its own look, and the host fills it with what the operation returns. See [A widget the app draws](#a-widget-the-app-draws-since-28). This is what Hewn's builders are told to make.
- **A card widget:** the operation returns a view model for one of five templates, and the host draws the card. The app writes no HTML for it. Supported, for a plain card. See [Views](#views).

```json
"abi": "2.8",
"widgets": [{
  "name": "week",
  "version": 1,
  "title": "This week",
  "operation": "widget_week@1",
  "layout": "ui/widgets/week.html",
  "sizes": ["small", "medium"],
  "refresh": { "every": "30m" },
  "open": "ui#week"
}]
```

| Field | What |
| --- | --- |
| `name` | `^[a-z][a-z0-9_]*$`, unique in the app. |
| `version` | Bump it when the widget's meaning changes. |
| `title` | At most 40 characters. |
| `description` | Optional, at most 200. |
| `operation` | `name@N` of a declared **read** operation. |
| `sizes` | One or more of `small` (2 × 2 of Home's cells, 158 × 158 px), `medium` (4 × 2, 338 × 158), `large` (4 × 4, 338 × 354). Each is the same box on a phone and on a desktop; the widget shows as much as fits it. Since 2.8, a widget with a `layout` may also offer `strip` (2 × 1, 158 × 60): one line. |
| `layout` | Optional, since 2.8: `"ui/widgets/<name>.html"`, the layout file of a [widget the app draws](#a-widget-the-app-draws-since-28). Without it, the widget is a card. |
| `refresh.every` | How often Home refreshes it while open: `"15m"`, `"1h"`; between 5m and 24h, default 30m. An open Home also redraws it within a few seconds of any call that writes to this app, so it needs no Refresh button for this app's own data; the timer is for what changes without a write here, like the date, or data the widget reads from another app. |
| `open` | Optional: `"ui"` or `"ui#section"`, where a tap goes. Needs `ui.available`; the UI sees `#section` as its `location.hash`. Without it, a tap opens the app's page in the host. |

A connection has no widgets.

<a id="a-widget-the-tool-draws-since-28"></a>

### A widget the app draws (since 2.8)

With a `layout`, the widget is the app's own drawing, in the app's own look. The app writes markup and CSS; the host fills them with what the widget's operation returns, and shows the result on Home in a frame the size of the widget. **No script an app wrote runs in a widget**, and nothing in it loads from an outside address.

```json
"abi": "2.8",
"widgets": [{
  "name": "nightstand",
  "version": 1,
  "title": "On the nightstand",
  "operation": "widget_nightstand@1",
  "layout": "ui/widgets/nightstand.html",
  "sizes": ["strip", "small", "medium"]
}]
```

**The layout file** is in `ui/widgets/`, named in lower-case letters, digits, `-` and `_`, and at most 64 KB. It holds:

- `<style>` elements: the widget's CSS, the same for every size.
- one `<template data-size="…">` for each size the widget offers: that size's markup.

```html
<style>
  .book { box-sizing: border-box; height: 100%; padding: 12px; color: var(--text); }
  .book b { font-size: 28px; }
</style>
<template data-size="strip"><div class="book"><b>{{percent}}%</b> {{title}}</div></template>
<template data-size="small">
  <div class="book"><b>{{percent}}%</b><p>{{title}}</p></div>
</template>
<template data-size="medium">
  <div class="book">
    <b>{{percent}}%</b>
    <p title="{{title}}">{{title}}</p>
    <ul>{{#others}}<li>{{title}}: {{percent}}%</li>{{/others}}</ul>
    {{^count}}<p>Nothing on the nightstand</p>{{/count}}
  </div>
</template>
```

**The data.** The operation returns an object; declare its `outputSchema` as `{ "type": "object" }`. Two things about it:

- `text`, a string of at most 2000 characters, is the widget in plain words: what an agent's model reads. Where a chat can't show the drawing, it shows the first 280 characters as a text card. Without `text`, both get the words of the filled markup.
- Everything else is what the layout needs, under names of the app's choosing.

**Filling.** The host fills the template of every size the widget offers:

- `{{name}}` is the value, as text. `{{book.title}}` reads into an object, and `{{.}}` is the current item. Only a string, a number or a boolean prints.
- `{{#name}}…{{/name}}` repeats its content for each item of a list, and shows it once for any other value that's set. Inside it, a name is looked up in the item first, then in what's around it: give every item every key its rows print, or a row prints the outer value.
- `{{^name}}…{{/name}}` shows its content when the value is empty: `false`, `null`, `0`, an empty string, an empty list, or a name that isn't there.

A value is always escaped, so markup in the data shows as the characters it is. Where each thing may stand:

- **A value** stands in the text or inside a quoted attribute value, and nowhere else: not in the CSS, not as a tag's or an attribute's name, not in a value without quotes, not in a comment.
- **In a `style` attribute** a value is filled in only when it is a number (`style="width:{{percent}}%"`). Anything else leaves nothing there: the CSS takes no other data.
- **A section** keeps the layout's own text or leaves it out, and closes where it opened:
  - in the text, around whole tags: `{{#others}}<li>…</li>{{/others}}`.
  - inside one tag, around whole attributes, with a space before `{{#…}}` and a space or the tag's end after `{{/…}}`: `<li {{#done}}class="done"{{/done}}>`.
  - inside one quoted value: `class="row {{#done}}done{{/done}}"`.
- **An attribute** is written `name="value"`, with nothing between the name, the `=` and the quote.
- **A template has no** `<script>`, `<style>`, `<textarea>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, `<noscript>` or `<plaintext>`, and no `<!…>` or `<?…>` but a comment. A `<title>` (an SVG shape's) holds text only. A comment takes no `{{…}}`.
- **Limits:** sections nest at most 8 deep. One size's fill takes at most 20,000 steps, where a step is one piece of text or one `{{…}}`, counted each time a row repeats it. One size's filled markup is at most 24 KB, and so is the CSS. Since 2.9, an image in an `<img>`'s `src` counts apart: a value there that is a `data:` image the frame shows (PNG, JPEG, WebP, GIF or SVG, base64 or not) is filled in escaped as any value, and a size's images come to at most 96 KB. Each size carries its own copy, so give a picture only to the sizes that show it.

A version whose layout breaks these rules fails validation. A widget whose data takes a size past a limit isn't drawn until the data fits again.

**What the frame draws.** The host copies the filled markup into the frame, and copies only:

- these HTML elements: `div`, `span`, `p`, `b`, `i`, `em`, `strong`, `small`, `s`, `u`, `br`, `hr`, `ul`, `ol`, `li`, `dl`, `dt`, `dd`, `h1`–`h4`, `time`, `sup`, `sub`, `img`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `figure`, `figcaption`.
- these SVG elements: `svg`, `g`, `path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`, `text`, `tspan`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `title`, `desc`.
- these attributes: `class`, `id`, `style`, `title`, `role`, `hidden`, `lang`, `dir`, `alt`, `width`, `height`, any `aria-*`, and SVG's geometry and paint attributes (`viewBox`, `d`, `fill`, `stroke`, `transform` and the like).
- an `<img>`'s `src` when it is a `data:` image (PNG, JPEG, WebP, GIF or SVG).

The tap attributes (`data-run`, `data-input`, `data-open`, `data-show`) never reach the frame: the host reads them when it fills the layout (see Taps below). Everything else is left out: a `<script>`, an inline handler such as `onclick`, a link, a form, a field, a frame, a `<meta>`. An attribute or the CSS may point at something inside the widget (`url(#gradient)`) or carry an image in itself (`url(data:image/…)`); an attribute that names any other address is left out, and CSS that does (`url(https://…)`, `@import`) is left out whole. Fonts are the device's.

**Fitting the box.** The frame is exactly the widget's box, and what falls outside it is cut off:

- Sizes are `strip` 158 × 60 px, `small` 158 × 158, `medium` 338 × 158 and `large` 338 × 354, the same on a phone and on a desktop.
- The host puts the app's icon in the top right corner. Keep 36 × 36 px free there: validation fails a size that draws in it.
- The background is the app's to paint. A widget that paints none sits on the host's surface.
- The frame loads the host's style sheet and follows the owner's light or dark theme, so the CSS can use its tokens (`var(--text)`, `var(--text-2)`, `var(--surface-2)`) and `light-dark()`.
- The CSS styles the layout's own elements. Name no `html`, `body` or `:root` in a rule, not even to start from (`html[data-theme="dark"] .row` fails too): an agent's chat shows the widget in a page of its own, where they are out of reach. Put a custom property or a font on the layout's outermost element instead, and for light and dark use `light-dark()` or the host's tokens.

**What validation holds it to.** A version that fails one of these fails with a line that says what to fix. The first two are checked on every version, since the operation's code decides what fills the layout. The ones that need the frame are checked when the widget's manifest entry or its layout file changed, and where the host has a Chromium-based browser to draw it in. Without one, the build's log says the widget check was skipped.

- **It fills.** The layout is filled with the test case's result, and with the sample data's when there is some. A result that can't fill it fails. Where the widget's call on the sample data fails, the test case's result fills it and the build's log says so.
- **Data stays text.** Each size is filled a second time, with markup put into every text of the data. It must come out with the same elements and attributes as the first time: no element more, no tap target more.
- **Nothing is left out.** The host draws every offered size in the frame, in light and in dark. If the frame left anything out of the layout (a script, a handler, a link, a form, a frame, an outside address), the version fails and the line names each thing and the layout file. A CSS rule that names `html`, `body` or `:root` fails the same way: an agent's chat applies no such rule, so the widget would look different there.
- **It fits.** A size whose content is cut off fails: show less at that size, or don't offer it. So does a size with a part that would scroll (`overflow: auto` or `scroll`, holding more than it shows): a widget doesn't scroll. Each part a tap shows (`data-show`) is held to this too, with that part shown.
- **Its taps work.** A tap fails the version when:
  - it runs an operation the app doesn't have, by name and version;
  - its input, filled with the data that fills the layout, isn't one the operation's `inputSchema` takes;
  - it opens the screen of an app that has none;
  - its target shows under 36 × 36 px of itself at a size, or has no words, as the widget first shows or with a part a tap shows;
  - it shows a part the widget doesn't have at that size (`data-show` with an `id` no element has);
  - the size holds more than 24 tap targets when filled with that data;
  - it opens a place that isn't one when filled with that data;
  - it shows a part whose id is empty when filled with that data.
- **The icon's corner is free.** A size fails when something of the app's shows in the top right 36 × 36 px, and the line names it:
  - text;
  - an `<img>`;
  - a shape of an `<svg>`;
  - an element with a border or a background of its own that is smaller than the widget. One that fills the widget is its background, and the icon sits on it;
  - a tap target, whatever it paints: the host lays a button over it, which would cover the icon.
- **It fits on any date.** The operation runs on the day of the check, so a date it shows is that day's. A widget whose data holds a date is drawn again with each date at its widest: each part becomes the widest of its own form, as measured in the fit's font. That is Wednesday 10 September, or 22nd with an ordinal ending; written short, Wed 10 May ("Thurs" and "Sept" for those longer short forms, MON and MAR in capitals). "May" counts as a full name unless the data's other months are written short. A size that fits that day and not with its dates at their widest fails, and the line quotes the text. Give a date room for its longest weekday, day and month, or show a short weekday at a small size. Only dates in English words are found: a weekday's name, and a month's name beside a day number, a year or a weekday or alone in its text, both with a capital; and a day of the month on its own (a number, or digits) under a `day`, `dayOfMonth`, `dom` or `mday` key. A date in digits or in another language is checked only as it is on the day. A widget that shows no date is drawn once.
- **What it can't see.** Keep these right yourself:
  - what is painted without an element of its own in the corner: a `::before` or `::after`, a shadow, the bright part of a gradient;
  - whether text can be read against its background. Nothing checks contrast.

The fit (content cut off, a part that scrolls), the size of a tap target and the corner are measured in the same fonts on every machine (the ones the card widgets are measured in, see [Rules](#rules)), whatever fonts the CSS names. On a machine with none of them, none of these is measured, and the build's log says so. The sheet's picture shows the widget in the fonts the CSS names.

**Taps.** A part of the widget can take a tap of its own. Mark the element in the layout; a tap anywhere else on the widget goes where `open` says. There are three kinds:

- **Run an operation:** `data-run="name@version"` names one of the app's own operations, and `data-input` holds its input as a JSON object. The host runs it as the owner and redraws the widget, in one step.
  - Write each `{{value}}` in the input bare, not inside quotes. The host fills it in as JSON: a text arrives as a string, a number as a number, and a name that isn't in the data as `null`.
  - `data-input` takes values only, no section. Without it the input is `{}`.
  - An operation declared `destructive` asks the owner first, with the target's words.
- **Open the app's screen:** `data-open="ui"`, or `data-open="ui#place"` for a place in it, which the screen sees as its `location.hash`. Needs `ui.available`. The place may hold a value (`ui#book-{{id}}`), and is at most 40 letters, digits, `-` and `_`. A row whose value makes it anything else (a space, a `/`) is drawn and takes no tap.
- **Show or hide a part:** `data-show="id"` toggles the element of the widget that has that `id`: a tap shows it if it is `hidden`, and hides it if it shows. Give the part `hidden` in the layout to show it on the first tap. No operation runs. A part a tap showed or hid stays so when the widget redraws.

```html
<li>
  <span class="tick" data-run="check_in@1" data-input='{"habit_id": {{id}}}' aria-label="Check in {{name}}">○</span>
  <span class="name" data-open="ui#habit-{{id}}">{{name}}</span>
</li>
```

What a tap does is the layout's own words, never the data's:

- `data-run` takes no `{{…}}`, and an element has one kind of tap. `data-tap` is the host's own mark, and a layout can't write it.
- A tag's attributes are read one way, a browser's. Write each as `name="value"` with a space before it: an attribute's name with a quote or a `<` in it fails, and so do a quote that is never closed and a tag with no `>`.
- When the host fills the layout, it takes the taps out of the markup and keeps them with the view. The page that shows the widget sends only which tap was pressed.
- The host runs a tap only if the widget's current view has it. Once the widget has been drawn again without that tap, or with it in another place, a tap from the earlier drawing is refused and the widget redraws.
- A size holds at most 24 taps. A list can grow past what a builder tried it with: a target past the 24th is drawn and takes no tap. Show only as many rows as the size has room for.

How a tap target looks and what it needs:

- The host puts a button of its own over each target. Its name is the target's `aria-label`, else its text, else its `title`: a target needs words.
- A target is at least 36 × 36 px. What counts is what shows of it: where a part with `overflow: hidden` or the widget's edge cuts a target, the button covers only what shows, and a target cut out of sight takes no tap.
- While a tap runs, the tapped part dims and the widget takes no other tap.
- A widget has no field and doesn't scroll: an `<input>`, a `<select>` and a `<textarea>` aren't drawn, and nothing in the widget takes a swipe or a wheel.
- While the owner edits Home, and in a preview, the widget takes no taps.

**In a chat.** An agent's chat shows the widget in the app's own look, under the rules Home holds it to ([Widgets in the chat](agents.md#widgets-in-the-chat)):

- It shows at the largest size it offers unless the agent names another size the widget offers.
- The model gets the plain words (`text`), never the markup.
- The CSS reaches the layout's own elements and nothing else of the chat's page. `@keyframes` work, except one named like one of the host's own; `@font-face` and `@property` are left out.
- A tap that runs an operation runs as the chat's agent, under its grants, so a destructive one waits for the owner. A tap that shows a hidden part works as on Home. A tap that opens the app's screen gets no button: a chat has no screen of the app's.

#### Dates in a widget (since 2.9)

A date or a time in a widget is a `<time>` the host writes out, so it reads the way the owner reads dates:

```html
<time datetime="{{due}}" data-format="day-month"></time>
```

- **`datetime`** holds a plain date (`"2026-12-27"`) or an instant (`"2026-12-27T17:00:00Z"`), filled from the data or written in the layout.
- **`data-format`** says how it's written. Each is shown in `en-US`, then `en-GB`:
  - `weekday`: Sunday. `weekday-short`: Sun. `weekday-narrow`: S.
  - `day-month`: Dec 27, then 27 Dec. `day-month-long`: December 27, then 27 December. `weekday-day-month`: Sun, Dec 27, then Sun 27 Dec.
  - `month-year`: Dec 2026. `date`: Dec 27, 2026, then 27 Dec 2026.
  - `time`: 6:00 PM, then 18:00. `date-time`: Dec 27, 6:00 PM, then 27 Dec, 18:00.
- **The words are the host's.** It writes them where it fills the layout, in the owner's language (`ctx.locale`), and an instant in the owner's time zone (`ctx.timeZone`). Where the widget is drawn, Hewn writes them again in the language set under Dates, on Home and in an agent's chat. What the layout puts inside the `<time>` is replaced, so leave it empty.
- **A plain date has no time zone.** It is the same day wherever it's read. Send an instant only for a moment in time, such as when a task is due.
- **Give it room.** The same date is longer in some languages ("27 déc." beside "Dec 27"). Leave space for the longest, or use a shorter format at a small size.

Validation fails a `data-format` on anything but a `<time>`, an unknown format, a `<time>` without its `datetime`, and a `datetime` written in the layout that isn't a date or an instant. A version needs `"abi": "2.9"` to use them. The plain words (`text`) are the operation's own: write their dates with `ctx.locale` and `ctx.timeZone`.

### Views

The operation returns one view, or a view per size (`{ "medium": {…}, "large": {…} }`; a size without its own view uses the nearest one). The types are [`src/widgets.ts`](src/widgets.ts). Unknown properties are refused.

| Template | Fields |
| --- | --- |
| `stat` | `value` (string or number), `unit`? (≤ 12), `caption`? (≤ 80), `reveal`? |
| `list` | `items`: up to 5 `{ title (≤ 80), detail? (≤ 80), value? }`, `empty`? (≤ 80, shown when there are none), `reveal`? |
| `chart` | `kind`? (`bar` or `line`), `labels` (≤ 31, each ≤ 16), `series`: 1–3 `{ name (≤ 24), values }` with one value per label, `unit`?, `caption`? |
| `progress` | `value`, `max` (> 0), `label`? (≤ 40), `caption`? |
| `text` | `text` (≤ 280), `caption`? (≤ 80), `reveal`? |

- **`reveal`** (≤ 280): text hidden behind a "Show" button until tapped, such as the answer on a practice card. The host shows it; nothing is written.
- **`buttons`** (any template, up to 3): `[{ "label": "Done" (≤ 24), "operation": "op@N", "input"?: { … } }]`. A button runs one of the app's own operations, writes included, as whoever pressed it: the owner on Home (the host asks first for a destructive one, and runs only a button the widget's current view declares, with its input), or the agent in a chat (where a destructive one waits for the owner's confirmation). The widget then refreshes: on Home, in the same request. Put the item's id in `input`. A label longer than its button has room for (a small widget, or three buttons on a row) ends in an ellipsis inside the button, so put the words that matter first.

Declare the widget operation's `outputSchema` loosely (`{ "type": "object" }`); the host checks each view against its template. A top-level required `template` works only for a single view, not views per size.

### Rules

- **Drawing is read-only.** The widget's operation runs with a database it can only read (a statement that would write is refused before it runs), may call only read operations of other apps, gets no `ctx.model`, and its secret updates are dropped. Compute from stored data; fetch and generate in other operations. Pressing a button is a normal call.
- **Input:** if the operation takes input (which list to show), the owner sets it when placing the widget, and it's checked against `inputSchema`. Give every property a default so `{}` works.
- **Tests:** every widget's operation needs a test case; it runs read-only and its output must be a view a template can draw. For a widget the app draws, the case's result must fill the layout: an object, with each size's filled markup and the CSS at most 24 KB each (its images apart since 2.9, at most 96 KB); the sample data must fill it too. Seed data with earlier cases so the check sees real content. Hewn also draws every offered size during validation and fails a size whose content doesn't fit. It measures text at least as wide as SF, the widest font Home is seen in (Arial's widths with a little added between letters; Liberation Sans or Arimo on Linux), so a widget's Latin, Greek or Cyrillic text gets the same verdict on every machine, and what passes isn't cut off on a Mac or an iPhone. Other scripts and emoji are drawn in the machine's own fonts. On a machine with none of those fonts, the fit isn't measured, and the build's log says so.

<a id="tool-uis"></a>

## App UIs

An app can ship a UI for the owner: static files under `ui/`, with `ui/index.html` as the entry point and `"ui": { "available": true }` in the manifest. Plain HTML, CSS and JavaScript; no build step.

**Where it runs.** The host serves it at `<host>/apps/<id>/~<key>/`, where the key is random per app, so the address can't be guessed; other paths under `/apps/<id>/` answer `404`. Before 0.5.0 the address was `/tools/<id>/~<key>/`: a page loaded there still works through 0.5.x, and the old address is gone in 0.6.0. Every response there carries a CSP `sandbox` without `allow-same-origin`, so the page gets an opaque origin of its own, whether it's opened as a page or framed by Hewn's web client. It can't read the web client, its cookies, or another app's UI. It also has no browser storage: `localStorage`, `sessionStorage`, IndexedDB and cookies throw. Keep data in the app through its operations, and view state (a tab, a filter) in memory or the URL fragment.

**What it may load.** The CSP allows scripts and styles from the UI's own files, `/_platform/` and inline; images from its own files, `/_platform/`, `data:` and `blob:`; network requests to its own API only. No CDNs, external fonts or outside APIs (an app that needs one fetches it in an operation). Link your own files with relative paths (`app.js`, not `/app.js`), since the UI lives under `/apps/<id>/~<key>/`.

**The UI kit** at `/_platform/` (Apache-2.0, [`../packages/ui`](../packages/ui)):

- `ui.css`: the design system (layout, controls, tokens, light and dark). Link it and build on it. It's all in the cascade layer `hewn`, so your page's own CSS (outside any layer) always wins over it, whatever the selectors: your own tokens, light and dark, and a plain rule for a control. The exception is ui.css's `!important` rules: `[hidden]` and reduced motion. With reduced motion on, animations end at once, and so does a transition that names its property (`transition: opacity .2s`, or `transition-property`), and its `transitionend` fires. With a `transition-duration` alone there is no transition and no `transitionend`: the property changes at once, so a box you measure right after is the new one. A token you set in plain `:root` applies in dark mode too, so give it both values: `--bg: light-dark(<light>, <dark>)`. That follows Hewn's Light or Dark as well as the browser's; `@media (prefers-color-scheme: dark)` follows only the browser's (see **Light and dark** below). Its surfaces are glass (`.card`, `.chip`, `.menu`, `dialog`, `.toast`): a see-through tint, a little blur of what is behind, a light rim, and a light from the top that the surface draws as its `background-image` (the token `--sheen`). For a surface of your own in the same glass, use the class `.glass`. To give one of them a fill of your own, set `background`, which takes the light off with it; `background-color` alone leaves the light over your colour. On a touch screen its text boxes (`input`, `textarea`, `select`) are 16 px at least, as an iPhone zooms into a smaller one when it takes the focus: a box of your own that is smaller with a mouse can keep that with `font-size: max(var(--fs-field-min), 13px)`.
- `chart.js`: `barChart(el, { labels, series, stacked?, unit? })` and `lineChart(el, { … })`.
- `session.js`: the session shim. The host injects it into the `<head>` of every HTML page it serves, before any of the page's scripts.

Link the kit's files, don't copy them into your UI. Hewn serves each with an `ETag` and `cache-control: no-cache`: a browser keeps the file, asks before each use whether it changed, and gets a short "not changed" answer until an upgrade changes it. So a page that links `ui.css` shows the new design system on its first load after an upgrade, and downloads the file once. The files go to every app's screen alike: with `access-control-allow-origin: *` (an app's screen has an opaque origin) and no `Vary`, so the copy a browser keeps for one app answers for every app.

**Signing in.** The owner opens the UI from the host, which hands the page a one-time ticket; the page gets a session token (bound to this one app) in its URL fragment. `session.js` takes it from there, keeps it for the tab, and removes it from the address bar. The token lasts 5 minutes. In the host's web client, a call that finds it has run out gets a new one through the web client and is sent again, so the page needn't do anything: an open page keeps working, also after its tab was hidden or the computer slept. A page opened on its own, outside the web client, is opened again from the host once it has run out.

**Light and dark.** In Hewn's web client, the page can follow the owner's appearance. On System, that's the browser's `prefers-color-scheme`. When they pick Light or Dark, `session.js` sets `data-theme="light"` or `"dark"` and `color-scheme` on the page's `<html>` before any style loads (a sandboxed frame can't see the choice otherwise), changes them when they switch, and takes them off on System. The page follows if it links `ui.css`, which reads `data-theme`, or reads `data-theme` or `color-scheme` itself. For colours of your own, use `light-dark(<light>, <dark>)`: it follows `color-scheme`, which `ui.css` also sets for System (without `ui.css`, declare `:root { color-scheme: light dark }`). A plain `@media (prefers-color-scheme: dark)` follows only the browser's, as does a page opened on its own, outside the web client. A `data-theme` the page puts on its `<html>` itself stays: `session.js` neither replaces nor removes it, so a deliberately dark app stays dark.

**Links.** A link to another site opens in a new tab. A link to one of Hewn's own pages (the web client: `/#/c/<id>` for an app's Info, `/#/new/apps/<id>` for an Official App's page, `/#/activity?app=<id>` for an app's activity …) opens in the web client, in its tab or a new one as the link asks (`target="_blank"`, or a modifier key), signed in (since Hewn 0.4.12). It can open a page, never put words in the owner's box (`m`) or send anything (`send`): those are dropped. Before 0.5.0 two of these were `/#/new/tools/<id>` and `/#/activity?capability=<id>`: those open the same pages until 0.6.0.

**⌘K.** In Hewn's web client, `⌘K` (`Ctrl K` on other operating systems) pressed in the page opens Hewn's command palette, as on Hewn's own pages (since Hewn 0.5.0). Only that this key was pressed leaves the page, never what was typed. A page that uses the key itself calls `preventDefault()` on it in a `keydown` listener on the document or one of its elements, and then the palette stays shut.

**Calling operations.** The UI is just another client: it calls its own app's operations, and nothing else. `session.js` patches `fetch`, so a request to `api/…` or `/api/…` goes to `<host>/apps/<id>/~<key>/api/…` with the session token (`Authorization: Hewn <token>`) and the `x-hewn-ui: 1` header the API requires. Or use the helper it defines:

```js
const out = await hewn.call("record_run", { distanceKm: 5, durationSeconds: 1680 });
if (out.error) showError(out.message);   // { error, message, details }
else render(out.result);                 // { appId, operation, result }
```

| Request | What |
| --- | --- |
| `POST api/invoke` `{ operation, input?, operationVersion? }` | Calls an operation. Without `operationVersion`, the highest version. `200` with `{ appId, operation, result }` (plus `deprecated` when it is; `capabilityId`, the same id under its name before 2.9, until 3.0); `400` with `{ error, message, details }`; `409` when the app isn't ready. |
| `GET api/manifest` | The manifest, with readiness as `status`. |

`hewn.manifest()` fetches the manifest, and `hewn.embedded` is `true` when the page is framed by the web client.

`hewn.locale` and `hewn.timeZone` are the owner's way of writing dates (`"en-SE"`) and time zone (`"Europe/Stockholm"`), from Settings › General (since Hewn 0.5.0). A page writes its dates with them, as Home and the widgets do:

- An instant: `new Intl.DateTimeFormat(globalThis.hewn?.locale, { day: "numeric", month: "short", timeZone: globalThis.hewn?.timeZone })`.
- A plain date (`2026-12-27`): made at midnight UTC with `new Date("2026-12-27")` or `Date.UTC`, and written with `timeZone: "UTC"`, so the day stays the same in every zone.

Either is `undefined` on a page that Hewn serves without its way in (the pictures Hewn takes when it checks a build) or with a value the browser can't read. `Intl` then takes the language and zone of the browser.

`hewn.ask(sheet, options?)` asks the web client to open one of its own sheets over the screen (since Hewn 0.5.0). It's for Hewn's own Get started: for any other app it resolves to `"refused"`, as it does outside the web client and in a preview (Try it), where `hewn.setup()` and `hewn.allow()` are `"refused"` too. Get started may ask, from the owner's click, for:
- `"agent"`: connect an agent
- `"modelKey"`: a model provider's secret
- `"publicAddress"`: the public address, set from a terminal
- `"passkey"`: a passkey for this device
- `"install"` with `{ app }`: one of the Official Apps (not a connection), installed with its install sheet's defaults: its name, no sample data, its suggested schedules on. Only the sheet where the owner allows what it asks for opens. When the defaults can't install it (an app it needs is missing, or its name is taken), its install sheet opens. While an install of that app is already on its way, the ask waits for it and starts no other.
- `"open"` with `{ app }`: one of the Official Apps that's installed, opened as from Home, also while another app installs. `"refused"` when it isn't installed.
- `"change"` with `{ app, text }`: one of the Official Apps that's installed, opened with `text` in its own **Change** box, as `hewn.change` puts words there: at most 500 characters, and nothing is sent. With no `text`, or an empty one, the box opens empty. With no builder chosen yet, the builder's sheet comes first, and the box opens once one is chosen. `"refused"` when the app isn't installed.
- `"usage-counts"`: the usage counts' question, which a hosted Hewn answers `"done"` without asking

These are the sheets Settings, Agents, Models and Connections open. It resolves to `"done"` once the owner chose, sent or finished the step, and `"not-now"` when they closed the sheet or the step isn't done (a secret that didn't pass, an address not set yet). The screen hears nothing of what they chose or wrote: no address or secret. The usage counts' question resolves to `"done"` once it's asked, whatever the answer, and to `"refused"` when a yes couldn't be saved. A sheet is drawn over the screen, which can't reach or press it, and one is open at a time: an ask while one is open, or one without a click, is `"refused"`. A step with nothing to do on this Hewn (on a hosted one: the address, backups and models) is `"refused"` too.

`hewn.setup()` tells Get started how far Hewn is set up (since Hewn 0.5.0): an object with `true` (done) or `false` for each of `background` (Hewn runs as a service, or in Docker), `builder` (who builds apps, chosen and signed in), `modelKey` (a provider's secret kept), `agents` (one connected), `publicAddress`, `passkey`, `backupFolder` and `usageCounts` (answered). A step with nothing to do on this Hewn is left out. Two more say how a step is done: `builderSignIn` is `true` when all the builder lacks is its sign-in, which only a terminal does, and `docker` is `true` when Hewn runs in Docker, where a terminal's command goes through `docker compose exec`. `usageAsked` is `true` once the usage counts' question was asked, in Get started or under an update's notice in the Inbox: Hewn keeps one record of it, so it's asked once. `hosted` isn't a step either: it's `true` on a Hewn run for its owner (`HEWN_HOSTED`), where Get started shows only what applies. `background` is left out when `hewn service install` in a new terminal would set up another Hewn (this one has a home or port of its own). Two say where, for the screen's words: `mac` is `true` when Hewn runs on macOS (not in Docker), and `secretsKey` names the kind of place Hewn's secrets key is kept: `"keychain"`, `"libsecret"` (the desktop keyring), `"file"` (a file in Hewn's home folder) or `"given"` (handed in at each start). `connected` lists the kinds of agent connected, as ids of Hewn's agent catalog (`"claude-code"`, `"codex"`, `"claude"` for claude.ai and Claude Desktop, `"other"` for one it doesn't know). `apps` maps each Official App installed, or on its way, by its id in Official Apps, to `"installed"` or `"installing"`. `names` gives those apps' names and glyphs as Official Apps shows them, the same on every Hewn: `{ name, glyph, hue, s }`, the glyph as five rows of five (`"..#../.###./#####/.###./..#.."`), the hue and the saturation (`1` the usual) as Home colours a tile. Each but `name` may be left out. `hewn.setup({ poll: true })` answers only `apps`, as the screen's own look again while an app installs. It never carries a value of the owner's: no secret, address or name. Like `hewn.ask`, it's for Hewn's own Get started, and resolves to `"refused"` for any other app and outside the web client.

`hewn.allow({ area, set })` asks Hewn to change some of its own settings (since Hewn 0.5.0). Hewn's own confirm opens over the screen, where the screen can't draw over it or press it. It lists each change in Hewn's words, from what it is now to what it would be. Only **Allow** sets them; **Not now** sets nothing. The one area is `"agents"` (how agents work), and `set` may hold:

- `approvalMode`: `"wait"` (Checking required) or `"live"` (Auto Mode), for each connected agent. The screen never learns which agents those are.
- `codeReading`: `"always"` (every time) or `"asked"` (when you ask).
- `secondLook`: `"both"` (critique and craft), `"critique"` or `"off"`, for new apps.

It resolves to `"done"` once all of them are set, or when none needed to change, and to `"not-now"` otherwise. When only some could be set, Hewn says which were set and which weren't, and the screen hears `"not-now"`. Anything else in the ask is `"refused"`, with no confirm. Like `hewn.ask`, it's for Hewn's own Get started, from the owner's click, and resolves to `"refused"` for any other app and outside the web client. The ask is recorded on the server first, through the screen's own session, and only for Get started as shipped with Hewn: the confirm shows that record, and **Allow** sets exactly it, once. An ask from a copy changed after it asked isn't allowed.

`hewn.change(text)` asks the web client to open the app's own **Change** box with `text` in it (since Hewn 0.5.0). It's for an Official App as shipped, one not changed since Official Apps made it, and only from the owner's click in its page. `text` is at most 500 characters. The words are only put in the box: a draft already there stays, with the words under it, and nothing is sent. Only the owner's own **Send** sends them. It resolves to `"done"`, and to `"refused"` for any other app, outside the web client, from a page that wasn't clicked, or for words that are empty or too long. It isn't page API yet.

`hewn.canChange()` tells whether `hewn.change` would open here: `true` or `false`, opening nothing. A page uses it to leave out a button that couldn't work.

The UI acts for the owner, with authority limited to its own app (`caller` is `{ kind: "ui", id: "ui:<id>" }`). The host doesn't hold a UI's destructive calls for confirmation, since the owner is the one acting: ask before you call one. A UI's own `hitl` calls (since 2.9) aren't held either: the owner's tap on the page starts them, with the calls they make. Ask first, in words on the page, before a call that posts, messages or deletes.

## Example: a running log

A complete app, adapted from [`../seeds/running-log`](../seeds/running-log). It uses only ABI 2.0. Two more examples: [`reading-list`](../seeds/reading-list) (ABI 2.8: a widget the app draws, and a `destructive` operation) and [`habits`](../seeds/habits) (ABI 2.8: a widget the app draws, whose tick runs a write operation with `data-run`). For a card widget and its buttons, see [Views](#views).

`app.json`:

```json
{
  "id": "running-log",
  "name": "Running Log",
  "purpose": "Maintain a durable personal running history that any authorized agent can record into and summarize.",
  "description": "Records runs (date, distance, duration) and summarizes training over a date range. Dates are local calendar dates, YYYY-MM-DD.",
  "abi": "2.0",
  "hue": 30,
  "tags": ["running", "training"],
  "operations": [
    {
      "name": "record_run",
      "description": "Record one run. date defaults to today.",
      "version": 1,
      "sideEffect": "write",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["distanceKm", "durationSeconds"],
        "properties": {
          "distanceKm": { "type": "number", "exclusiveMinimum": 0 },
          "durationSeconds": { "type": "integer", "exclusiveMinimum": 0 },
          "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" }
        }
      },
      "outputSchema": {
        "type": "object",
        "required": ["runId"],
        "properties": { "runId": { "type": "string" } }
      }
    },
    {
      "name": "get_summary",
      "description": "Run count, total distance and average pace (seconds per km) over an optional inclusive date range.",
      "version": 1,
      "sideEffect": "read",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "from": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" },
          "to": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$" }
        }
      },
      "outputSchema": {
        "type": "object",
        "required": ["runCount", "totalDistanceKm", "averagePaceSecondsPerKm"],
        "properties": {
          "runCount": { "type": "integer" },
          "totalDistanceKm": { "type": "number" },
          "averagePaceSecondsPerKm": { "type": ["number", "null"] }
        }
      }
    }
  ]
}
```

`migrations/001_init.sql`:

```sql
CREATE TABLE runs (
  id               TEXT PRIMARY KEY,
  date             TEXT NOT NULL,
  distance_km      REAL NOT NULL,
  duration_seconds INTEGER NOT NULL,
  recorded_at      TEXT NOT NULL
);
CREATE INDEX runs_date ON runs (date);
```

`src/index.ts`:

```ts
import type { Ctx } from "@hewntools/spec/ctx.ts";

type Range = { from?: string; to?: string };

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const operations = {
  "record_run@1"(input: { distanceKm: number; durationSeconds: number; date?: string }, { db }: Ctx) {
    const runId = crypto.randomUUID();
    db.prepare("INSERT INTO runs (id, date, distance_km, duration_seconds, recorded_at) VALUES (?, ?, ?, ?, ?)")
      .run(runId, input.date ?? today(), input.distanceKm, input.durationSeconds, new Date().toISOString());
    return { runId };
  },

  "get_summary@1"({ from, to }: Range, { db }: Ctx) {
    const r = db
      .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(distance_km), 0) AS km, COALESCE(SUM(duration_seconds), 0) AS s FROM runs WHERE date >= ? AND date <= ?")
      .get(from ?? "0000-00-00", to ?? "9999-99-99")!;
    return {
      runCount: r.n,
      totalDistanceKm: Math.round(r.km * 100) / 100,
      averagePaceSecondsPerKm: r.km > 0 ? Math.round(r.s / r.km) : null,
    };
  },
};
```

`tests/cases.json`:

```json
[
  { "name": "empty summary", "operation": "get_summary",
    "expect": { "runCount": 0, "totalDistanceKm": 0, "averagePaceSecondsPerKm": null } },
  { "name": "record a run", "operation": "record_run",
    "input": { "distanceKm": 5, "durationSeconds": 1680, "date": "2026-10-01" },
    "expect": { "runId": "$any" } },
  { "name": "record another", "operation": "record_run", "version": 1,
    "input": { "distanceKm": 10, "durationSeconds": 3300, "date": "2026-10-03" },
    "expect": { "runId": "$any" } },
  { "name": "summary in range", "operation": "get_summary", "input": { "from": "2026-10-02" },
    "expect": { "runCount": 1, "totalDistanceKm": 10, "averagePaceSecondsPerKm": 330 } },
  { "name": "summary", "operation": "get_summary",
    "expect": { "runCount": 2, "totalDistanceKm": 15, "averagePaceSecondsPerKm": 332 } },
  { "name": "rejects negative distance", "operation": "record_run",
    "input": { "distanceKm": -1, "durationSeconds": 60 }, "expectError": true },
  { "name": "rejects unknown field", "operation": "record_run",
    "input": { "distanceKm": 1, "durationSeconds": 60, "mood": "great" }, "expectError": true }
]
```

On Hewn, `hewn install <dir>` installs an app from a directory like this one. It goes through the same validation as a built one.
