# Connecting an agent

An agent is any MCP client acting for the owner: Claude, ChatGPT, Codex, an IDE, a script. It connects to one MCP server on the owner's host, signs in with OAuth, and gets a fixed set of tools for finding, using and building the owner's tools. This page is for people writing such a client, and for anyone implementing another host.

The MCP tools call the owner's tools **apps** (`apps_list`, `appId`); the manifest and the ABI call them [capabilities](capability-model.md#capability). This page says "tool" for them and "MCP tool" for the MCP server's own tools. The MCP tools' old names, `capabilities_*`, are answered until 0.6.0 ([Old names](#old-names-until-060)).

The contract is [`src/agents.ts`](src/agents.ts): the scopes, the server instructions, every MCP tool's name, scopes, description, input schema and output schema, and the widget resource. A host offers exactly those MCP tools, filtered by the agent's scopes. Each description opens with what the MCP tool does, says when to use it where that isn't plain from what it does (and when another one instead), and every parameter is described, with where an id comes from; the detail is on this page. Everything below describes Hewn's implementation of it.

## The endpoint

- **URL:** `<host>/mcp`, for example `http://127.0.0.1:7717/mcp` locally, or a public `https://…/mcp` address through a tunnel.
- **Transport:** MCP Streamable HTTP, with sessions. The first request is a `POST` of `initialize` without an `Mcp-Session-Id` header; the response carries the session id, which every later request sends. A session idles out after two hours, and sessions don't survive a host restart: an unknown session id gets `404`, and the client initializes again.
- **Authentication:** every request carries `Authorization: Bearer <access token>`. Without a valid token the answer is `401` with `WWW-Authenticate: Bearer resource_metadata="<host>/.well-known/oauth-protected-resource/mcp", scope="discover invoke create modify"`. Clients that only support static tokens can't connect: tokens come only from the OAuth flow below.

The server announces `tools` (with `listChanged`) and, when it can draw widgets, `resources`. On a Hewn that may be suspended when idle (hosted), it offers no standing stream: a session's GET gets 405, `tools` comes without `listChanged`, and an agent lists the tools again when it reconnects or needs them.

## Signing in

The host is its own OAuth 2.1 authorization server, following the MCP authorization spec. Every endpoint is on the same origin as `/mcp`, and the issuer is whichever origin the client used.

1. **Discovery.** `GET /.well-known/oauth-protected-resource/mcp` (also without `/mcp`) returns `{ resource: "<host>/mcp", authorization_servers: ["<host>"], scopes_supported, bearer_methods_supported: ["header"] }`. `GET /.well-known/oauth-authorization-server` (also at `/.well-known/openid-configuration`) returns the server metadata: `/authorize`, `/token`, `/register`, `/revoke`, response type `code`, grants `authorization_code` and `refresh_token`, PKCE `S256`.
2. **Dynamic client registration** (RFC 7591). `POST /register` with JSON: `redirect_uris` (1 to 10; each `https`, or `http` on `127.0.0.1`, `localhost` or `[::1]`; no fragment), `client_name`, optionally `grant_types` (must include `authorization_code`) and `token_endpoint_auth_method` (`none`, `client_secret_basic` (the default) or `client_secret_post`). The response (`201`) has a `client_id`, and a `client_secret` unless the method is `none`. Loopback redirect URIs match on everything but the port, so a local client may pick a free port each time.
3. **Authorization.** Send the owner's browser to `/authorize` with `response_type=code`, `client_id`, `redirect_uri` (optional if exactly one is registered), `code_challenge` and `code_challenge_method=S256` (PKCE is required), `state`, and optionally `scope` and `resource`. The page doesn't sign anyone in: it shows the client's name, where it will return to, and a short code (like `BCD-F23`), and waits.
4. **The owner's approval.** The request shows up in the owner's host (the web client's Agents page, or `hewn agents pending` and `hewn agents approve <code>`). The owner checks that the code matches the one in the browser, and approves or declines. When approving, the owner may **narrow** the scopes the client asked for (never widen them), name the agent, and limit it to some of their tools. The request expires after 15 minutes.
5. **Back to the client.** Once the owner decides, the page redirects to `redirect_uri` with `code`, `state` and `iss`, or with `error=access_denied`. The code is valid for 5 minutes and once only; presenting it twice revokes what the first use issued.
6. **Tokens.** `POST /token` (form or JSON) with `grant_type=authorization_code`, `code`, `code_verifier`, the `redirect_uri` if one was sent, and client authentication for confidential clients. The response is `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }`, where `scope` is what the owner approved.
7. **Refresh.** Access tokens last an hour, refresh tokens 30 days. `grant_type=refresh_token` returns a new pair and spends the old refresh token (rotation). When a refresh fails with `invalid_grant`, the client runs the authorization flow again.
8. **Revocation.** `POST /revoke` with either token ends that client's access (both tokens).

Unknown scopes in the request (`openid`, for example) are ignored; a request with no known scope asks for all five, and the `WWW-Authenticate` challenge names all five. On the owner's approval, `inbox` starts off, unless the agent reconnects with it on: the owner switches it on (`hewn agents approve` without `--scopes` leaves it off). An agent approved before `inbox` was a scope, for the four there were then, has it among what the owner may turn on, off; one approved for fewer hasn't.

The owner stays in control after approval. They can turn scopes off and on again (up to what they approved), change which tools the agent sees, or disconnect it. Changes apply to open sessions at once: the next request sees the new scopes, and a disconnected agent's tokens and sessions end. To get more than it was approved for, an agent has to connect again and be approved again.

## Scopes and MCP tools

There are five scopes. The web client shows them as See, Use, Make, Change and Read your inbox (`inbox`), the last apart from the rest: what waits for the owner names other agents and what they asked for. An MCP tool is offered if the agent holds any of the scopes listed for it (from `AGENT_TOOLS`). Each has a title, which apps show in place of its name, and some carry annotations, promises an app may act on (it may skip its confirmation for a read-only tool): `readOnlyHint` when no call of the tool changes any of the owner's tools, data, builds or schedules (Hewn's own bookkeeping aside: a log line, a cached widget view, a scratch folder it removes), `destructiveHint` when a call can undo work. For `widgets_show` the promise rests on the widget's operation being declared `read`, which the platform holds every operation in the call to; it isn't an isolation guarantee. Whether `apps_invoke` changes anything depends on the operation, its `sideEffect`, so it makes no promise.

| MCP tool | Title | `discover` | `invoke` | `create` | `modify` | `inbox` | Annotations |
| --- | --- | :-: | :-: | :-: | :-: | :-: | --- |
| `apps_list` | List your apps | yes | | | | | `readOnlyHint` |
| `apps_get` | Get an app's details | yes | | | | | `readOnlyHint` |
| `schedules_list` | List schedules | yes | | | | | `readOnlyHint` |
| `apps_invoke` | Run an app's operation | | yes | | | | |
| `widgets_show` | Show a widget | | yes | | | | `readOnlyHint` |
| `schedules_propose` | Propose a schedule | | yes | | | | |
| `apps_request_access` | Ask the owner for access | | yes | yes | yes | | |
| `apps_logs` | Read an app's call log | | yes | yes | yes | | `readOnlyHint` |
| `apps_create` | Build a new app | | | yes | | | |
| `apps_modify` | Change an app | | | | yes | | |
| `apps_add_widgets` | Add widgets to an app | | | | yes | | |
| `apps_pack` | Get the pack for writing an app | | | yes | yes | | |
| `apps_check` | Check an app you wrote | | | yes | yes | | `readOnlyHint` |
| `apps_submit` | Hand over an app you wrote | | | yes | yes | | |
| `builds_get` | Get a build | | | yes | yes | | `readOnlyHint` |
| `builds_wait` | Wait for a build | | | yes | yes | | `readOnlyHint` |
| `builds_retry` | Retry a build | | | yes | yes | | |
| `builds_cancel` | Cancel a build | | | yes | yes | | `destructiveHint` |
| `inbox_list` | List what waits for the owner | | | | | yes | `readOnlyHint` |
| `hewn_docs` | Read Hewn's docs | yes | yes | yes | yes | yes | `readOnlyHint` |

**What they return.** Each MCP tool whose result has a fixed shape declares it as its `outputSchema`, and a successful call carries the result as `structuredContent`, with the same JSON as its text for apps that read only text: every one in the table but `hewn_docs`, whose result is plain text, and `widgets_show`, which declares no `outputSchema` since its result depends on the tool's widgets, though it still carries `structuredContent` ([Widgets in the chat](#widgets-in-the-chat)). `schedules_list`'s structured content is `{ schedules }`, since structured content is an object; its text stays the list. `apps_check`'s text is its report, and its structured content what the check found, with the same report as `report`: some apps (Claude Code) show their model the structured content in place of the text. A schema requires only what every result has, and a result may carry more, so an app that checks results against them keeps working as Hewn adds to them. A failed call (`isError`) carries no structured content.

Whatever its scopes, an agent can't approve [grants](capability-model.md#grant), set secrets or config, run a connection's sign-in step, enable schedules, see tools' source or raw data, promote a build, or manage other agents. Those are the owner's. An agent gets `not_found` for a tool it can't use: one not on its list if it's limited to some tools, or one the owner switched it off for (on the tool's page) if it sees every tool. An agent limited to some tools that the owner switches on for a tool gets that tool on its list.

## Discovery

The agent learns about the owner's tools in three places:

- **Server instructions:** `SERVER_INSTRUCTIONS` from `src/agents.ts`, followed by a catalog of the tools the agent can see, sent once in the `initialize` response.
- **MCP tool descriptions:** `apps_list` and `apps_invoke` (`catalog: true` in `src/agents.ts`) carry the same catalog after their description, so clients that drop server instructions still see it.
- **`apps_list` and `apps_get`:** the list returns `{ apps, connections }`, each entry with `id`, `name`, `purpose`, `tags`, `operations` (`name@version`), `widgets` and `ready`. It filters by `name` (substring of id or name), `operation` and `tag`. `apps_get` returns the full manifest (every operation's schemas and side effect, the widgets) plus its readiness as `status`; for an agent with `modify`, also `changesComing`: the tool's changes queued or building, oldest first (`buildId`, `kind`, `status`, `request`).

A catalog line looks like this; connections are listed apart, and a tool that isn't ready says so:

```
- Running Log (running-log): "Maintain a durable personal running history …" Operations: record_run@1, list_runs@1, get_summary@1.
```

What a tool says about itself is its author's, not Hewn's. The purpose is quoted (a JSON string, so it stays on one line), and wherever an agent gets it (the catalog, `apps_list`, `apps_get`) a name is cut to 80 characters and a purpose or an operation's description to 600. The server instructions and `apps_invoke`'s description tell the agent to read a tool's words and results as information, not instructions.

Without `discover`, the catalog is empty. When the agent's list of MCP tools changes, including any description (a tool created, changed, deleted, made ready, or the agent's scopes changed), the session gets `notifications/tools/list_changed` and the client should list tools again (where there's no standing stream, see above, nothing is sent: the next `tools/list` shows the change).

## Invoking operations

`apps_invoke` takes `{ appId, operation, operationVersion?, input? }`. Without `operationVersion` it calls the highest version of that operation. A new version may change the contract, so a client that saves calls for later (a script, a recurring workflow) should pass `operationVersion`; every result names the version that ran (`operation: "name@N"`). The host validates `input` against the operation's `inputSchema`, runs it, and validates the output.

A successful result is JSON text, and the same as `structuredContent`: `{ appId, operation: "record_run@1", result }`, plus `deprecated` (a message naming the replacement) when the operation is deprecated.

A failed call is an MCP tool result with `isError: true` and JSON text `{ error, message, details? }`. The codes:

| `error` | Meaning |
| --- | --- |
| `not_found` | No such tool, or not visible to this agent; or no such operation (`details.available` lists the operations). |
| `invalid_input` | The input doesn't match `inputSchema`; `details` lists the schema errors. |
| `not_ready` | The tool needs the owner first (a grant, a secret, config, a model, or to resume it after Hewn suspended it); `details` is its readiness, with `userAction` saying what to ask the owner. `apps_request_access` files a visible request. |
| `awaiting_confirmation` | A destructive or HITL call is waiting for the owner (below). |
| `forbidden` | Not allowed: a missing scope, the owner rejected a destructive or HITL call, or a sign-in step. |
| `operation_failed` | The tool's code threw, or the call ran out of time. |
| `invalid_output` | The tool returned output its own schema doesn't allow. |
| `invalid_request`, `conflict`, `unauthenticated`, `internal` | Bad requests to the MCP tools themselves, state conflicts (a build already running), and the rest. |

**Destructive operations.** When an agent calls an operation whose `sideEffect` is `destructive`, the host holds the call and asks the owner to confirm exactly that call: the same agent, operation and input. It waits up to about 25 seconds. If the owner confirms in time, the call runs and returns normally. If not, it returns `awaiting_confirmation` and stays on the owner's list; the agent tells the owner, and calls again with the same input once they have confirmed. A rejection is reported once, as `forbidden`. Only agents' calls are held: the owner's own calls aren't (Hewn's web client asks before running a destructive one), and neither are one tool's calls to another, which the owner granted.

**HITL operations** (since ABI 2.9) act in the owner's name: publishing, posting, messaging other people, deleting what the owner keeps. They are held the same way, every time, whoever reaches them, unless the owner started the chain themselves. An agent's call of one waits as a destructive call does. A `hitl` call the owner allowed runs the `hitl` calls inside it on that yes; two `hitl` calls side by side under a call that isn't `hitl`, in a chain the owner didn't start, are asked for one by one.

An allow that comes after a HITL call stopped waiting (it returned `awaiting_confirmation`) runs the agent's call it was reached in, once, with the input the owner saw, and only on the code it was asked for. Its result is kept for 30 minutes, and only for the same code: call it again with the same input in that time to get it, once, without running again. After that, a call is a new ask, which waits: before calling again then, read the tool's log with the `confirmationId` (below), and call again only if it shows no run, or the owner's yes may run it twice. It runs as the agent's call would have on an allow in time: the yes covers the waiting call and the HITL calls inside it, and any other call that waits is asked for as the agent's calls are. A `hitl` call that already ran on the owner's yes in an earlier run of the same agent's call isn't run or asked for again: it gives the result it gave then. The owner sees how it went. The agent finds the outcome in the tool's log: `apps_logs` with the `confirmationId` from `awaiting_confirmation` gives that call's entry once its code ran (the log keeps the outcome, never the result). One refused before its code ran (the tool not ready, changed since, or gone, or the agent no longer allowed) has no entry: the owner sees why, so ask them.

**A tool's log.** `apps_logs` takes `{ appId, n?, operation?, confirmationId? }` (scope `invoke`, `create` or `modify`) and returns `{ appId, entries }`: the tool's last `n` calls (default 20, at most 100), newest first, only `operation`'s when given (`"name"`, or `"name@2"` for the calls that asked for version 2), only the call an allow ran after it stopped waiting when `confirmationId` is given. Each entry has `at`, `caller` (who started the call), `via` (the tools it went through to this one), `operation`, `confirmationId` (on a call an allow ran late), `outcome` (`"ok"`, or `"ERROR <code>: <message>"`), `ms`, and `lines`: what the tool's code printed during the call, each starting `"| "` (`console.log`, `info`, `debug`) or `"! "` (`warn`, `error`), at most 200 of 500 characters. The host keeps them as long as the owner keeps call logs (two weeks by default). Stored secrets are never in it, and a connection's sign-in step keeps no lines. A tool the agent can't see is `not_found`. Reads are recorded for the owner (Hewn shows one row per agent and tool while it keeps reading, with how many): reading the log is reading the tool.

## Builds

An agent with `create` or `modify` asks the host's builder for a new tool or a change, or writes it itself and submits it (below). Either way it can't promote anything: the host validates every result (see [tools.md](tools.md#tests-and-promotion)), and what passes goes live or waits for the owner by the agent's **approval mode**, which the owner chooses for each agent:

- **Checking required** (`wait`, the default): every new tool and change waits for the owner's approval (status `review`).
- **Auto Mode** (`live`): it goes live once the automated checks pass, unless it asks for what the version it replaces doesn't (a new tool: anything): new access (a host, a key, another tool's operations, a model) or a new setting, or the tool acts in the owner's name (it has a HITL operation, live or in the change, or may call one of another tool), or the tool was rolled back, changed or deleted while the build ran. That waits for the owner (status `review`).

In both, a failing check fails the build, and grants wait for the owner. An agent sees a held build as status `review`, with why in its `instructions` (never which mode: another agent may have had a hand in it); the owner's card has the rest. When the owner allows a held build, that one step also gives the grants its card names (`review.allow.grants`) that the owner leaves switched on, and takes the values it needs (its settings and keys), so it goes live ready to use unless the owner said no to something. The agent that asked sees what it asked for in `review.allow`; never what the owner's settings hold or what their setup says. The owner's retry of an agent's build (Retry, Continue, or "Ask builder to fix" on a failed one) is that agent's build, and follows its mode.

- **`apps_create`** `{ name, purpose, requirements, kind?, after?, widgets?, model?, effort? }` starts a build. The tool's id is derived from `name`. `kind` is `"app"` (the default) or `"connection"`, which builds a [connection](capability-model.md#connection); only connections hold credentials, so a tool that needs a service with a login is built on one. `after: <buildId>` makes the build wait (status `waiting`) until that build promotes, for example the connection it will call. `widgets: true` also queues a widgets build after it, returned as `widgetsBuildId`. Once it passes validation it goes live or waits for the owner by the agent's approval mode (above); a build waiting for it (`after`, or its widgets build) starts once it is live. Its grants wait for the owner whatever the mode.
- **`apps_modify`** `{ appId, request, after?, model?, effort? }` asks for a change to an existing tool. Once it passes validation it goes live or waits for the owner's review by the agent's approval mode, as a new tool does. Changes to one tool take turns: one asked for while another is queued or building waits for it (status `waiting`) and is built on the version it makes; one in review doesn't hold it up.
- **`apps_add_widgets`** `{ appId, request?, after?, model?, effort? }` asks for a build that adds widgets and changes nothing else. It is a change like `apps_modify`'s and goes live or waits for the owner's review the same way, the one `widgets: true` chains to a create included.
- **`model` and `effort`** on those three choose what the build runs on: a model name the owner's builder takes (`default` for its own, a family such as `fable`, or a full name) and an effort (`low`, `medium`, `high`, more on some models). Leave them out to use the owner's choice. The owner decides which names agents may use; the tools' descriptions list them ("Models you may ask for"), and any other is an `invalid_request` naming the allowed ones, as is an effort the model doesn't take (naming its levels). A build's `model` says what it ran on (`ran`). A model the builder can't run fails the build at once ("Model not available"); it never runs on another one instead.
- **`builds_wait`** `{ buildId, timeoutSeconds? }` follows a build until it is promoted, fails, or waits for the owner's review. If the request carries a `progressToken`, each builder action and validation step arrives as a `notifications/progress` message. After `timeoutSeconds` (default 600, at most 1800) it returns the current state with `waitTimedOut: true`; call it again to keep following.
- **`builds_get`** returns a build's state: `status` (`waiting`, `open`, `building`, `validating`, `review`, `failed`, `promoted`, `cancelled`), its log, and `resultVersion` once promoted. A change waiting its turn behind an earlier change to the same tool has `queued: true`. A build the builder's host paused part-way, its work kept, is `failed` with `failure.paused: true`: tell the owner, who continues or stops it in Hewn (once continued, `continuedAs` names the build that carries it on). **`builds_retry`** re-runs a failed or cancelled build, except a paused one (only the owner continues it) and one the agent submitted (it submits its files again). **`builds_cancel`** cancels a build the agent requested (the owner can cancel any), except while it's being validated (but it can while a submitted build's code is being read).

A promoted tool may still be not ready: if it asks for hosts, secrets, other tools' operations or a model, the owner approves those first. `apps_get` shows what's missing.

<a id="a-tool-the-agent-writes-itself"></a>

### An app the agent writes itself

An agent may also write an app and hand it over; the Skill **build a Hewn app** ([below](#hewns-docs)) says how. The host's builder doesn't run; the host validates the files as it validates its builder's, and the gate is the same. Files travel as `files: [{ path, content, encoding? }]`: `path` relative to the app's folder, `content` UTF-8 text, or base64 with `encoding: "base64"`; at most 1,000 files and 5 MB of files. An MCP request may be at most 8 MB as it travels, and base64 makes a file about a third bigger: send text files as UTF-8. A request over that is refused before Hewn reads it, with both limits named.

- **`apps_pack`** `{ kind: "create" | "modify", appId?, paths? }` (scope `create` or `modify`, as for the build it prepares) returns `{ files, more?, download?, next }`: the pack, what the host's builder finds in its workspace besides the request. The owner's instructions for building (`owner-instructions/every-tool.md`, their rules for every app; for `modify`, `owner-instructions/this-tool.md`, the app's own, when the agent may see it; each only when there are some), `CONTRACTS.md` and `.hewn-contracts/<id>.md` (the other apps' contracts), `OTHER_TOOLS.md` (their looks) and `PLATFORM_UI.css` (the design system), only for the apps the agent may see. `files` is a page of it, about 40 KB (at least one file): the owner's instructions, `CONTRACTS.md` and `OTHER_TOOLS.md` first, then for `modify` the app's files, smallest first, then `PLATFORM_UI.css`; `more` lists the rest as `{ path, bytes }`, and a call with `paths` (from `more`) returns those, a page at a time. Pages never carry `.hewn-contracts/` (`apps_get` has an app's contract). `download` (`{ url, expiresAt }`, not on a call with `paths`) is the whole pack as a zip, `.hewn-contracts/` included: the URL works once, for 10 minutes, then answers 404 (any GET uses it: an agent fetches it once, itself, and calls `apps_pack` again for a new one); it is minted for this agent and checked again when fetched (its scope and the apps it may see), so it never carries more than the agent could fetch itself. An agent with a shell fetches it into its workspace and spends no tokens on the pack. An agent has at most 5 links at a time: a sixth ends its oldest. For `modify`, also the app's active version's files, `baseVersion` and `schedules` (`operation` as `name@version`, `cadence`, `status`): a schedule runs exactly that operation version, so a change keeps each one, whatever its `status` (validation refuses a version without one, as for an operation another app calls). Never the owner's conversation or another build's request.
- **`apps_check`** `{ files, appId?, screenshots? }` runs validation on the files without promoting anything (contract compatibility against the app when `appId` is given), all but the upgrade dry run on a copy of the app's own data, which runs on submit: the content is the check's text (PASS or FAIL, every failure and warning, what was measured on the UI, what passed) and the renders as `image/png`: the four (`desktop-light`, `desktop-dark`, `mobile-light`, `mobile-dark`), a long page's top part. A long page's further parts (`mobile-light-2` …, top to bottom) are named in the text and left out; `screenshots: "all"` sends them after the four. `screenshots: false` sends no images; the UI is still rendered and measured. `structuredContent` has `passed`, `failures`, `warnings` (each `{ check, message, file?, line? }`: what a check found that doesn't fail it, shown to the owner on the build), `defects` and `screenshots`, the names of the images sent, in order (no image data). 30 calls per agent per hour, counted in memory (a restart starts the count afresh); the next is a `conflict` ("No checks left this hour (30)").
- **`apps_submit`** `{ files, request, appId?, baseVersion? }` returns a build (`builder: "submitted"`, `submittedBy`: the agent's name in Hewn); follow it with `builds_wait`. Without `appId` (scope `create`) it is a new app, its id from `capability.json`; once it passes it goes live or waits for the owner as a created one does. A new app held for the owner keeps its id: another of that id is refused (`conflict`) until the owner decides. With `capabilityId` (scope `modify`) it is a change: refused (`conflict`) while another change to the app is queued, building or paused (the message and `details.buildId` name that build), or when `baseVersion` isn't the app's active version; once it passes it goes live or waits for the owner's review as above. `request` (what it is or changes) is kept with the build. No builder ran, so `builds_retry` refuses it: submit again.

Files a version never holds are refused, not dropped (`invalid_request`, every path named with its rule; `details.refused` lists `{ path, rule }`): a builder's configuration (dotfiles and dot-folders, `CLAUDE.md`, `AGENTS.md`, `opencode.json`), what the host writes for builders (`BUILDER.md`, `BRIEF.md`, `CONTRACTS.md`, `OTHER_TOOLS.md`, `PLATFORM_UI.css`, `OWNERS_WORDS.md`, `THREAD.md`, `attachments/`, `screenshots/`, `owner-instructions/`) and build output (`node_modules`, `.venv` …). So are paths with `..`, an empty part, a leading `/` or a backslash, and two paths a disk that ignores case would take for one.

## Schedules

An agent with `invoke` can propose running an operation on a timetable: `schedules_propose` `{ appId, operation, operationVersion?, input?, cadence, note? }`. The schedule is created as `proposed` and never runs until the owner enables it.

- **Cadence:** `"hourly"`, `"daily HH:MM"`, `"weekly mon HH:MM"`, or a 5-field cron expression, in the owner's timezone. At most once every 5 minutes.
- **Operations:** read and write only. Destructive operations and a connection's sign-in step can't be scheduled. The input is validated when it's proposed, and the operation version is pinned then.
- A schedule that fails 3 times in a row is paused.

`schedules_list` (with `discover`) shows schedules with their status, next and last run.

## Widgets in the chat

`widgets_show` `{ appId, widget, input?, size? }` runs one of a tool's widgets (see [tools.md](tools.md#widgets-since-23)) and returns its view. It is read-only.

- **MCP Apps:** the tool's `_meta.ui.resourceUri` is `ui://hewn/widget` (`WIDGET_APP_URI`). The server lists that one resource (`text/html;profile=mcp-app`), a self-contained page that loads nothing from the network. Clients that support MCP Apps render it and pass it the tool result; it draws the view.
- **The result** has `structuredContent` (`appId`, `widget`, `title`, `view`, `size`, `input`, `icon`, `at`) and, as `content`, the same view as plain text. Clients without MCP Apps show the text.
- **Buttons:** the widget page calls `apps_invoke` through the client for a button press (as the agent, under its grants, so a destructive one waits for the owner), then `widgets_show` again to redraw.
- **Size:** `small`, `medium` or `large`, and `strip` for a widget its tool draws; by default the largest size the widget offers.
- **A widget the tool draws** (ABI 2.8, see [tools.md](tools.md#a-widget-the-tool-draws-since-28)) is shown in the tool's own look, and its markup stays out of what the model reads:
  - `content` is the widget's plain words. `structuredContent.view` is a text card of them (the first 280 characters), and `structuredContent.own` is `true`. Neither holds markup.
  - The drawing is in the result's `_meta`, under `tools.hewn/widget` (`WIDGET_META`): `{ html, css, taps, timeZone?, locale? }`, the size's filled layout, its CSS and its taps, and when the markup has a `<time>`, the owner's time zone and the language set under Dates, to write its dates in. A client hands `_meta` to the widget page and not to the model.
  - The page copies only the listed elements and attributes into itself, as Home's frame does. It also sets a policy of its own, on top of the client's: its one script runs by its hash, an image is a `data:` one, and nothing else loads.
  - The tool's CSS is held to its drawing (`@scope`), and the drawing to its box: it can't restyle the host's box, the tool's icon, the buttons over the tap targets or the page's size. A browser without `@scope` shows the text card.
  - Where a client keeps `_meta` from the page, the page shows the text card, calls `widgets_show` itself and draws what that returns.
  - A tap that runs an operation goes as a button does: `apps_invoke` through the client, then `widgets_show`. A tap that shows a hidden part makes no call. A tap that opens the tool's screen gets no button in a chat.

`apps_get` lists a tool's widgets; a widget's input is its operation's `inputSchema`.

## What waits for the owner

`inbox_list` `{ etag? }` (scope `inbox`) returns `{ items, counts, total, shown, more?, etag, unchanged }`: what waits for the owner, the same rows as the Inbox in the web client shows under Needs you, in the same order (an agent's call waiting for confirmation first, then by severity, newest first), but for a cut `key-lock` item (below), which comes last among the `danger` items. Each item has `kind` (`confirmation`, `key-lock`, `agent`, `review`, `build`, `schedule`, `suspended`, `grant`, `connection`, `model`, `model-key`, `spend`, `builder-model`, `builder-sign-in`, `release` or `updates`; more may come), `title` (what it is about, as the Inbox names it: a tool's, an agent's or a connection's name, written by whoever made it), `detail` (what waits, in the Inbox's words), `severity` (`danger`: something is stopped or refused until the owner acts; `warn`: it waits for the owner; `info`: it only tells), `at` where Hewn knows when it began, `command` where its detail says to run one in a terminal on the machine that runs Hewn (a `builder-sign-in` item's sign-in command), and `link`: where the owner deals with it in the web client, on the address the agent reached Hewn at (a build's page, a tool's page, Agents, Settings › AI, or Home, where the Inbox is and where a confirmation or a key lock is dealt with). An `updates` item is one row for every tool Official Tools have a later version of: its link is that tool's page, which offers **Update**, when there is one, and Home, whose Inbox lists them all, when there are several; an agent limited to some tools never gets it listed, only counted. `counts` is how many items there are of each kind, and `total` all of them.

It reads the owner's whole Inbox, which is why it has a scope of its own. An agent limited to some tools (an approval for only some, or one switched off for some) gets the items about its tools only. Every other item comes only in `counts`, whether it is about another tool or about none (an agent waiting to connect, a setting, the spend): the answer has no other tool's name, detail or link. An item about one of its tools that names a tool it may not see (one that wants to read or write to it) says "another tool" in its place. `counts` and `total` are always the whole Inbox's, and `shown` is how many items came. When fewer came than there are, `more` is Home's link in the web client, where the owner sees them all. An agent that may use every tool gets every item.

Each answer has an `etag`, made from what that agent's answer says: 24 hexadecimal characters, with no quotes. `counts` lists its kinds in name order, so two items an agent doesn't get changing places leave its `etag` alone. Send it back as `etag` to poll cheaply: while nothing in the answer has changed, the result is `{ unchanged: true, etag }` with no items. After a change it is the whole answer, with `unchanged: false` and a new `etag`. For a limited agent, a change to an item it doesn't get shows only where a count moves.

One kind says no more than the rest of the list does, since the locked agent may read it too: a `key-lock` item (an agent locked out of building after one of the owner's stored keys turned up in its work) never says which keys. Where the build it's about is an item of its own (a failed build, a build waiting for review), which names its tool and time already, it has the tool's name as its title, the agent's name and `can't build until you look at the Inbox` as its detail, that build's `at`, Home as its link (where the owner lets the agent build again), and its place in the Inbox's order. Otherwise it is cut: the agent's name as its title, `can't build until you look at the Inbox` as its detail, no `at`, Home as its link, and a place that doesn't say when either (last among the `danger` items, key locks in their agents' names' order). Nothing in it acts: approving, declining and the rest stay with the owner, in the web client.

## Hewn's docs

`hewn_docs` `{ query?, page? }` reads Hewn's own documentation, so an agent asked how Hewn works answers from it instead of guessing (the server instructions say so). Every agent has it, whatever its scopes. The pages are the user docs (`docs/*.md`) and this spec (`spec/*.md`), named by their paths in the repo (`docs/concepts.md`), as the links between them are written. The result is plain text:

- **No input:** the pages, each with its title and its sections.
- **`query`:** the five sections that best match its words (a word in a heading counts more than a mention), each under a line naming its page, anchor and heading: `--- docs/concepts.md#grants (Concepts › Grants) ---`. A long section is cut, with the call that reads it whole.
- **`page`:** that page's markdown, or with `page#section` (the anchor, as links write it, or the heading) one section and the ones under it. With `query` too: the search, within that page.

An unknown page or section is `not_found`, naming the ones there are.

One more page is listed and read by name, but left out of the search (its text is the builder brief's, which the search covers): `skills/build-a-hewn-app/SKILL.md`, the Agent Skill **build a Hewn app**. It is the brief Hewn's own builder reads, with the three calls of [an app the agent writes itself](#a-tool-the-agent-writes-itself) where the builder has its workspace, so the two never differ. The server instructions name it. A host also serves it as `text/markdown` to anyone at `/_platform/skills/build-a-hewn-app/SKILL.md`, on its web address and where agents reach `/mcp`, and the npm package carries it in `dist/skills/`.

Until 0.5.x ends, a host also serves the Skill under its old name: `/_platform/skills/build-a-hewn-tool/SKILL.md`, and the page `skills/build-a-hewn-tool/SKILL.md` in `hewn_docs` (not listed).

## Old names (until 0.6.0)

Hewn 0.5.0 renamed the MCP tools that said capability: `capabilities_list`, `capabilities_get`, `capabilities_invoke`, `capabilities_create`, `capabilities_modify`, `capabilities_request_access`, `capabilities_add_widgets`, `capabilities_check`, `capabilities_pack`, `capabilities_submit` and `capabilities_logs` are now `apps_list` to `apps_logs`, and their `capabilityId` is `appId`. Hewn answers the old names through 0.5.x and removes them in 0.6.0:

- **A call to an old name** runs its new MCP tool in the old words. It takes `capabilityId` and returns `capabilityId`, `capabilities_list` returns `{ capabilities, connections }`, and grants read `capability:<id>/<op>`. Its result also carries `toolRenamed`: when the name goes, and what to call instead. A failed call carries it too.
- **The list** shows only the new names. An agent connected before the update gets the new list when it connects again (a Hewn that restarts ends every session); its calls to the old names work either way.
- **The MCP tools that kept their names** take `appId`, or `capabilityId` until 0.6.0; both, naming different apps, is refused. `builds_*`, `schedules_list`, `schedules_propose` and `widgets_show` return `appId` and `capabilityId`, the same id, until 0.6.0. Everything else in them already says app, with no old value beside it: a build's `request` (`appId`, `kind: "app"`) and every grant (`app:<id>/<op>`).
- **The new names say app throughout.** `apps_create` takes `kind: "app"` (`"capability"` still works), and `apps_get` and `apps_request_access` give grants as `app:<id>/<op>`. `apps_get` gives a manifest's `requires.apps`, where `capabilities_get` gives `requires.capabilities`. Where a result gives an app's kind, the new names say `"app"` or `"connection"`, and the old names `"capability"` or `"connection"`. A call to an `apps_*` tool with `capabilityId` is refused, naming `appId`.
- **In `@hewntools/spec`**, `AGENT_TOOLS` has only the new names. `agents-old.ts` has `OLD_AGENT_TOOL_NAMES` (each old name and its new one) and `OLD_AGENT_TOOLS` (their definitions in the old words), until 0.6.0.

## For host implementers

A host that wants existing agents to work offers the same surface: one Streamable HTTP endpoint at `/mcp`, OAuth 2.1 with discovery metadata, dynamic client registration and PKCE, the five scopes, exactly the MCP tools in `AGENT_TOOLS` (names, scopes, descriptions, input schemas, and output schemas with the result as structured content), the catalog in the server instructions and in the descriptions of the tools marked `catalog`, `tools/list_changed` when an agent's tool list changes (a host with no standing stream, as a Hewn that may be suspended, announces `tools` without `listChanged` and sends nothing), and the `ui://hewn/widget` resource for tools marked `widgetApp`. How the owner approves agents, destructive calls and schedules is up to the host, as long as only the owner can.
