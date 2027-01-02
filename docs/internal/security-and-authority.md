# Security and Authority Model

This document defines the intended trust and authority boundaries. The terms (capability, agent, builder, [grant](../../spec/app-model.md#grant)) are defined in the [app model](../../spec/app-model.md); [`architecture.md`](architecture.md) says how Hewn enforces them today.

It does not prescribe a particular IAM or authorization product.

## Root authority

The user is the root authority of the personal Capability environment.

All authority exercised by Agents, Capabilities, Builders, and other clients derives from explicit or previously established user delegation.

Conceptually:

```text
User
  |
  | delegates
  v
Agent
  |
  | requests
  v
Platform
  |
  | authorizes and mediates
  v
Capability
```

## Agent authority

Agents should receive explicit scopes.

Initial conceptual scopes:

```text
discover
invoke
create
modify
manage
delete
```

Examples:

```text
Claude Code
  discover
  invoke
  create
  modify

Codex
  discover
  invoke
```

In Hewn the owner sets an agent's scopes when approving it, and may narrow them later; Hewn implements `discover`, `invoke`, `create`, `modify` and `inbox` ([Connecting an agent](../../spec/agents.md#scopes-and-mcp-tools)).

**`inbox`** gives one read-only tool, `inbox_list`: the owner's Inbox ("Needs you"). An Agent limited to some tools (`capabilities` a list, or `except` not empty) gets only the rows whose tool it may see (`canSee`). Every other row is in the counts only: one about another tool, and one about none (an Agent waiting to connect, a setting, the spend), since a row about no tool is about the owner's Hewn as a whole, not the tools that Agent was given. So the answer never carries another tool's title, detail or link: a row about its own tool whose detail names one it may not see (a grant or connection row: "Wants to read <tool>") says "another tool" there, the words the Inbox uses for an ask with no target. When it lists fewer rows than the Inbox has, the answer links to Home (`more`), where the owner sees them all. It still names other Agents on rows about its own tools: who asked for a schedule, a change or a confirmation there, or is locked out after building one. A cut key-lock row (below) is decided without its tool, which it hides: the locked Agent gets its own, and any other limited Agent only the count. Its `etag` hashes that Agent's own answer, so a change to a row it doesn't get shows only where a count moves. Its rows name other Agents and their requests, so it is a permission apart: every client is offered it (a request that names no scope, and the `WWW-Authenticate` challenge, ask for it), and the owner's approval starts with it off (`suggestedScopes`, `core/agents.ts`), so neither `hewn setup --yes` nor `hewn agents approve` without `--scopes` grants it. Agents approved before it was a scope, for the four there were then, had it added once to what the owner may switch on (`max_scopes`), off (the `offer-inbox` step in `AgentStore`). The surface makes the authority decision, not core: `inbox_list` checks the scope (`mcp.ts`), then `inboxList` (`surface/web.ts`) reads the Inbox as the owner and hands on only each row's kind, title, detail, severity, time and a link, never an action. A key-lock row never names the secrets, and says no more than the rest of the list: where the build it's about is a row of its own (failed, or waiting for review), which names that build's tool and time already, the lock's row has that tool, that build's time, Home as its link (the lock is released from the Inbox there) and its place in the Inbox's order; otherwise it is cut to the Agent's name and that it waits ("can't build until you look at the Inbox": no tool, no time, and last among the danger rows, so its place doesn't tell the time either), so it adds nothing to what `KEY_LOCKED` and the list's other rows tell the locked Agent (see "Secrets in a tool's files, and who learns of them" below).

The important invariant is:

> An Agent cannot grant itself additional authority.

**Approval mode.** What an Agent with `create` or `modify` makes goes live by the mode the owner chose for it (`agents.approval_mode`; `validation.ts` `promote`):

- **Checking required** (`wait`, the default): every new tool and change it makes is held for the owner.
- **Auto Mode** (`live`): it goes live once it passes validation, with warnings too, a new or changed screen or an added operation. Held for the owner: any change to a connection, live or with the candidate, and a new connection (`review.connectionHeld`: every connection, Official or not, whether its secret is stored or not), a candidate that asks for what the version it replaces doesn't (a new tool: anything it asks for), new access (a host, a secret, another tool's operations, a model: `askedGrants`) or a new setting (`asksOf`, `review.asks`), and any change to a tool that acts in the owner's name (#845, `review.hitl`): it has a hitl operation, live or in the candidate, or may call one of another tool, asked for or granted, in the tool that answers for it. A callee the agent can't see, or one not installed, is left out, so whether a change waits says nothing of the owner's other tools; a call to it from the page waits for the owner anyway. When the reach comes with a change to the tool, its page then runs code that is Official, the owner's own, or reviewed. Whether a change waits is by what the agent can see; once it waits, the card has the whole answer, and what comes only from a tool the agent can't see is left out of its reason (`review.unseen`). A change that makes a tool act in the owner's name for the first time, on a tool an agent's version of went live without review (read from the builds and `build_approved`, `agentVersionUnreviewed`), waits for the owner's review of all of it, listed as a new tool's (`review.whole`), the owner's own change too; an install or an update from Official Apps doesn't. Known gaps (the owner's pick C for 0.5.0), where the reach comes outside any build of the tool, so neither rule 2 nor a review of all of it looks at its code: an optional dependency on a hitl operation of a tool not installed, or not offering it yet (the grant comes later, `pendingGrants`, the owner's Allow naming the operation and the tool); an optional dependency on a hitl operation of a tool installed but one the agent can't see (`askedGrants` leaves an optional grant out while it isn't offered to the tool as the agent sees it, `cut` leaves it out of rule 2, and the owner's readiness Allow grants it later); a required grant to a tool the agent can't see that the live version already names and the owner hasn't approved, declined say (a first ask is held: `askedGrants` keeps a needed grant whoever can see the tool; once the live version names it, `asksOf` asks it no more, `cut` leaves it out of rule 2, and the owner's readiness Allow grants it later); and an update of the callee that makes a granted operation act in the owner's name (an operation deprecated for a hitl one, as Gift Ideas `delete_person@1` → `@2`). A review of all of the tool at the grant or at the callee's update is planned for 0.5.1. The threat model says so. Another tool's operations it marks optional (ABI 2.9) count only while that tool offers them: a change that names an optional tool that isn't installed goes live, and its grants are asked for once the tool is installed (readiness), and a no to them holds nothing back.

In both, a failing check fails the build, the reader's findings never hold one, and every grant still waits for the owner (readiness), so the invariant above holds in both. The owner's retry of an Agent's build counts as that Agent's, as does the owner's change that carries an Agent's words: every path that carries an Agent's request, code or input into a build the owner starts carries a mark, and `approvalOf` follows the marks to the Agents' modes, the strictest of them (an Agent Hewn no longer knows: Checking required):

- Retry, and Continue of a paused build: `retryOf`.
- "Ask builder to fix" on a failed build (`fixFailed`): `retryOf`.
- Hewn's own retry after a restart, as the requester it had: `retryOf` and `autoRetryOf`.
- "Ask builder to fix" on a held build (a change, or a new tool: `carriesOn: "held"`): `fixOf`, `fixFrom`. Held whatever the mode: the owner hasn't allowed what it carries on from.
Known edges, without a mark:
- No page offers "Ask builder to fix this" on a failure an Agent's call met (the tool's screen, a widget, a schedule and the Run view do, all the owner's own). Were one added, its box would carry the Agent's input, and the build from it would need that Agent's mark.
- "Ask builder to fix this" puts the failure's error and the tool's last log lines in the box: on a tool an Agent wrote, that is the Agent's code talking. The owner reads the box before Send; the build is the owner's.

An Agent's build view shows why one is held (its mode, what it asks for) only for its own builds; another Agent's says only that it waits for the owner.

The versions a build is built on don't count: they went live under the owner's say already.

## Source access

Source code access is separate from normal Capability discovery and invocation.

An Agent that can invoke a Capability should not automatically receive its source.

A Builder may receive source as part of a scoped build job.

An Agent with `modify` scope receives a tool's source through the pack (`apps_pack`), for a tool its grant shows it: writing a change itself, it is that change's Builder. An Agent that can only discover and invoke never does.

The pack also carries what Hewn's own Builder is told of the owner's standing instructions for building: their rules for every tool to an Agent with `create` or `modify`, and a tool's own rules with a change's pack, for a tool its grant shows it. Never the owner's conversations with the intake (their words), nor another build's request.

Source access should eventually be independently authorizable.

## State access

Raw Capability state is not part of the public interface.

Agents do not query internal databases or files.

Another Capability does not access internal state directly.

All state access occurs through explicit public operations.

This boundary is strict by design.

## Capability authority

A Capability may need access to:

- another Capability
- an Artifact
- an external API
- an external account
- a user-owned resource

Such access should be represented as explicit grants.

Conceptually:

```text
Capability A
    |
    | explicit grant
    v
Platform
    |
    v
Capability B
```

A Capability should not inherit broad user authority merely because the user owns it.

## External account connections

Connections to external services belong to the user.

Example:

```text
User
  |
  +-- Google account connection
  +-- GitHub account connection
  +-- banking connection
```

A Capability receives only the scope it needs.

Example:

```text
Finance Capability
  -> may read transaction history

Photo Capability
  -> no banking access
```

Deleting or disabling a Capability should not necessarily delete the user's underlying external account connection.

### A site from a setting is allowed by name

Since 0.5.1:

- A host that comes from a setting (`requires.hosts: ["config:NAME"]`, grant `host:config:NAME`) covers the host the value named when the owner allowed it.
  - It counts only while the setting names a host (`Grants.granted`, which readiness and the Allow sheet's rows read). An Allow given before any host was named covers none, so the site waits on its row once one is. A grant kept from before 0.5.1 is read the same way.
  - No such Allow is given while the setting names no host (`Grants.notThereYet`, through `unnamedSite`): `approveGrant` refuses it, and `approveGrants`, the Allow card and a quick change leave it waiting. The site's row has no Deny or Allow until the address is set.
  - A setting's value has one writer, `Grants.writeConfig`: `Grants.setConfig` (the web client and the CLI) and an update's Allow card (`Builds.allowWith`) both go through it, and nothing else calls `registry.setConfig`.
  - It takes the grant off when a saved value names another host, or names one for the first time while such a grant is kept. Otherwise that grant would start to count with a host the owner never saw. The owner's no goes with it: a no to one site isn't a no to another.
  - The same host with another path or scheme keeps both.
  - The Allow card writes its settings first, then records its answers: a row left on is allowed for the site the card showed, a row switched off stays a no, and a grant the card didn't list waits.
- Readiness is the one gate on which hosts a call gets: every declared host is a required `host:` grant, so a ready tool has them all.
  - One gate, read twice: `visibleActive` and readiness as a call starts, and again right before its code gets its settings, sites and secrets, with nothing async between. A grant taken off or a site moved meanwhile (a wait for the owner's yes, a late run, its code loading) refuses it with `not_ready`, naming what's missing, before its code runs.
  - A call the owner said yes to and refused there leaves one line in its log that names what waits, so Activity shows why the yes didn't run it.
  - A call's hosts are fixed as its code starts (`resolveHosts`, the isolate's egress list). A grant taken off during a call takes effect from the next one.

## Grant expansion

A new Capability version may continue using existing grants.

If a new version requires broader authority, that authority must not be silently added.

Example:

```text
v4:
  read calendar

v5:
  read calendar
  send email
```

`send email` is a new authority request and requires separate approval.

## Builder authority

A Builder's job is to create a candidate implementation.

This does not imply authority to:

- promote the version
- access production secrets
- mutate live state
- expand grants
- access unrelated Capabilities

A Builder should receive only the information needed for its build job.

**Hewn's Docker image downloads the builder from its publisher.** The package comes from npm with no install script run. Claude Code's and OpenCode's own script then runs in bubblewrap, which fetches the program for this machine. It has the network, writes only that package's folder, and sees neither the secrets key, the home and the backups, nor the builders' sign-ins. Builds and requests for a tool run the builder inside the builder sandbox. Hewn also runs the publisher's own code as the hewn user, outside a sandbox, to ask whether it's signed in and which models it has (Claude Code's sign-in check runs sandboxed). That user can read the secrets key, so the owner who picks a builder trusts its publisher as they would on their own machine (the owner, 2026-12-23). The builders' folder is the hewn user's and holds their three commands only (`linkBuilders`): no package can put a name there that Hewn runs, such as `bwrap` or `npm`. It's never on root's PATH.

An Agent that writes a tool itself (`apps_submit`) is held to the same: it promotes nothing (its files go through the same validation as any build, and it goes live or is held by its approval mode, above), and it never receives the owner's data or secrets: only a connection's code gets its secrets, and an agent's change to a connection always waits for the owner (above).

**Secrets in a tool's files, and who learns of them (owner, 2026-11-21).** Validation scans a candidate's own files for key shapes (binary files and npm's lockfile too), which fail it, and long random strings (not in the lockfile, whose integrity hashes all look random), which warn; and, in a pass of its own, for the owner's stored secrets (every tool's secrets and the model providers' secrets; never settings' values, never the personal-data patterns), one of which fails every build. What's said, and to whom, is set so that the scan is never an oracle on the owner's secrets:

- An Agent's `apps_check`, and Hewn's builder's `check` on a build an Agent asked for, never look for the owner's secrets. A check is cheap, silent and up to 30 an hour, and an answer naming a line would test thousands of guesses at once against a weak value stored as a secret (a password, a PIN). Key shapes and long random strings are reported in full: they depend on the Agent's own text only.
- Any build holding one, the owner's too, fails with one line, `OWN_KEY_FOUND` ("a file holds one of the owner's stored secrets; the owner's build log says where"): a build's log and failure are what an Agent that can see the tool may read (its build ids reach Agents), and "Ask builder to fix" carries them into the next request. The file, the line and which secret go to the builder's transcript only, which is the owner's, written even when the build fails earlier on a key shape.
- What's said of key shapes doesn't depend on the owner's secrets: they're found without them, so a shape that is one of the owner's secrets is listed like any other.
- The owner's own builder learns the file, the line and which secret from its `check`, to take it out, unless an Agent had a hand in the work at any remove (`behind`: the build's requester, every build it retries or fixes, and the builds that made the versions it's built on) or a version in it came from files (an install from a file, a link, a folder or files given as they are): an Agent could follow the chain and read what the builder did. The walk goes breadth first, and one cut short (past 2000 builds) counts as foreign, so it fails blind, never aware of the secrets; while any Agent is locked out (below), it counts as that Agent's work too, and a secret found in it locks every Agent that built the tool. Then its check stays blind too, and the owner reads where in the transcript.
- Never the value, to anyone, not even masked.

**Every Agent whose work a build carries on from is locked out when the build holds one** (owner, 2026-11-21, "Lock the agent out"): its own build or submission, and the owner's build on its work too (a retry, a fix, a change to a version it made), since the Agent can read how that one went. The lock is set before anything awaits, so of builds validating at once one at most finds one; every build of that work validated after that (in flight, queued, waiting for a slot, the owner's too) fails with `KEY_LOCKED` ("the owner needs to look at your last build first"; the owner's say `OWNERS_WORK_LOCKED`, "an agent that worked on this tool is locked out: look at the Inbox first", and are refused before their builder runs: when asked for (a change, widgets, sample data, a widget's delete, a model's change, a retry, a fix of a held change or new tool), and when the turn comes of one that waited, behind another build or for a place to run; an Agent's build on such work stops the same way, with `KEY_LOCKED`) whatever its files hold, and the Agent's queued and running builds are cancelled (their log says `KEY_LOCKED`, not who stopped them); the build that found it ends there, with no further attempt or pass; the Agent's new builds, retries and submissions are refused with `KEY_LOCKED`; all until the owner acknowledges the Inbox item that names the Agent, the tool and the secrets found (`keylocks` in the platform's KV, so it holds across restarts and after the Agent is disconnected; `DELETE /api/agents/:id/key-lock`). Its checks still run: they never look for the owner's secrets. A build no Agent had a hand in locks nobody. An Agent also starts at most 30 builds and submissions an hour (`BUILDS_PER_HOUR`, in memory).

What's left is a bound, not nothing. A lock answers one question, which of the Agent's builds found one first, so each acknowledgement gives it about log2(n+1) bits for n builds it had going (at most 30 an hour), and the order it sends them in can tell it more. That's inherent in telling a build it failed, so the Inbox item says to change the secret that turned up, wherever it came from: a hit can be a full confirmation of a guess.

Conceptually:

```text
Builder
  |
  +-- current source
  +-- current manifest
  +-- desired change
  +-- test fixtures
  +-- SDK/runtime documentation
```

The Platform remains responsible for promotion.

## Runtime authority

Runtime execution should occur using Capability-specific grants.

A runtime should not simply execute code with all user privileges.

Eventually, runtime credentials should be derived from or mediated by the platform's grant model.

What the runtime gives a tool's code is checked, not assumed. Tool isolates run with workerd's `experimental` flag (for the size limit of their data) and, in the tools' process, V8's `--expose-gc` (for that process's own release of replaced isolates). The guard (`capability-guard.ts`, evaluated before the tool's bundle) takes away what those add: the flag's test hooks and storage methods, and `gc`. Two stay, on a socket only: `protocol` (read only) and `proxyTo` (on workerd 1.20261201.1). Only a socket reaches them, so the guard would have to open one to take them, and `proxyTo` only joins two sockets the tool already holds. `gc` matters beyond CPU: a GC at a moment of the caller's choosing is a known aid to exploiting V8 memory bugs. V8 makes it non-configurable, so the guard leaves the global undefined and read-only, and fails closed: a tool that can still see a `gc` (own or inherited) doesn't start. `test/workerd-experimental.test.ts` compares what a tool's code can reach with an isolate started in a workerd without the flag, the guard or `--expose-gc`; `test/workerd-isolates.test.ts` checks a tool can't reach `gc` by name or through `globalThis`, by assigning or redefining it, through `eval` or `new Function` at load (where workerd still allows them), `ShadowRealm` or `node:vm`.

## Side effects and risk

Operation manifests should classify side effects.

Initial conceptual classes:

```text
read
write
destructive
```

Future policy may become richer.

Examples:

```text
get_summary -> read
record_run -> write
delete_account -> destructive
```

Side-effect metadata informs authorization and approval behavior.

## What the terminal shows

The owner decides in the terminal too (`hewn review approve`, `hewn grants approve`, `hewn agents approve`), so what the terminal shows is what the owner decides on. Every `hewn` command that prints text an agent, an app, a connection or another program wrote passes it through one helper, `printable` in `packages/cli/src/printable.ts`, since 0.5.1:
- No control characters (C0, DEL, C1) and no format characters (bidi controls, zero-width spaces, tag characters). The zero-width non-joiner and joiner (U+200C, U+200D) stay: they move no cursor and reorder nothing.
- A line break in such a text becomes one space, so the text stays on the line the CLI put it on. A tab becomes one space too.
- The error a command ends with, a build's transcript (`hewn watch`) and `hewn serve`'s log keep their line breaks. `hewn logs`, `hewn watch` and the serve log keep tabs.
- A suggested value the terminal can't show as it is isn't offered at the prompt (`hewn config`, `hewn connect`): it's typed.
- What is data stays exact: `hewn export`, the `--json` output, a shared app's file.

The commands it covers, for example: `review`, `review approve`, `grants`, `grants approve`, `config`, `secrets`, `connect`, `connections`, `logs`, `agents`, `setup`'s approval step, `status`, `schedules`, `feedback`, `models`, `install`, `share`, `rollback`, `data reset`, `backup restore`, `tunnel`, `watch`, `doctor`, every command's error and `hewn serve`'s log. A new print of such text uses `printable` too.

## Intent guard

The target architecture may include an intent guard that checks whether an operation appears consistent with the user's current intent.

An intent guard is defense in depth.

It is not sufficient authorization by itself.

For destructive or critical operations, platform policy should require stronger explicit approval even when an intent model believes the action is appropriate.

## Acting in the owner's name (hitl)

An operation that acts in the owner's name (posting, messaging people, deleting what the owner keeps) is declared `hitl` (ABI 2.9). The platform enforces the rest of this list, whatever the tool's code or page does:
- It runs at once only when the owner starts the chain themselves: their own first call (Run in Hewn, the CLI, or the tool's own page), and every call inside it. A hitl call inside a hitl call the owner allowed runs on that yes too: one yes covers the whole call (`invocation.ts` `hitlStart`). Two hitl calls side by side under an agent's call that isn't hitl are two to answer.
- The tool's own page is trusted as the owner's start (the owner's ruling, 2026-12-28), as for its destructive calls, with authority over its own tool only. Asking first is the page's job, and the platform doesn't check it.
  - So the code of a page that can reach a hitl operation is code the owner stands behind: from Official Apps, the owner's own (an install, a file, a link, Change…, a quick change, a restore), or reviewed by the owner.
  - An agent's change to an app with a hitl operation, or allowed to use one, waits for the owner's review, Auto Mode included (`validation.ts` `decide`, #942). The known gaps, where a tool comes to reach one without a change to it, are under **Approval mode** above.
  - Through its own tool's operations, the page reaches the hitl operations of other tools that tool may call, as the owner's start.
  - `capability_versions.owner_ok` is still written as a version goes live, and nothing reads it for a call.
- Every other start waits for the owner, each call by itself: an agent's call, at the first hitl call in its chain, a schedule's run of an operation that reaches one (a schedule can't run one itself), and another tool's page. Allow all never covers it.
- A deprecated operation whose replacement is hitl counts as hitl (`actsInOwnersName`): an agent's call to the old version of a delete made hitl waits each time too.
- The owner answers in the Inbox, from the platform's record of the call, never from a page's words.
- An allow that comes after an agent's hitl call stopped waiting runs that call, once (`grants.ts` `runAllowed`). It grants no more than an allow in time:
  - An agent's hitl call keeps the agent's own call it was reached in (`confirmations.root`, with its code). The late allow runs that call. A waiting call reached through another tool takes its yes when the run reaches it.
  - A record is found only by the route it was reached on (`confirmations.route`) and from the same agent's call (`root`): a call reached through a tool never takes the yes of one the agent made itself, nor the other way round, nor one reached from another call.
  - A waiting call reached through another tool keeps its own code (`confirmations.code_hash`): its yes isn't taken by code that changed since.
  - It runs as the agent's call: the agent as caller and origin, with the yes for the waiting call on that code and for the hitl calls after it. A destructive call that isn't hitl is asked for as the agent's calls are.
  - It runs only on the code the call was asked for: checked before it runs, and again if a version goes live while it loads (`expectCode`, carried through the restart). Code that changed is refused, with nothing run.
  - It isn't run when the agent or the tool is gone. The tool's log keeps the outcome with the waiting call's id, for the agent to read.
  - Nothing runs twice. A hitl call that ran on a yes keeps its result (status `done`, `keepDone`) until the agent's call goes through with none of its calls still waiting. While it's kept, a run that reaches that hitl call again (a late allow of another of its calls, the agent's call again) gets the result, and the call isn't run or asked for again (`findDone`). It's kept while another hitl call of the agent's call waits or is allowed (a day at most), else 30 minutes from the yes. Once lapsed, a call asked for again is a new ask. Each kept result goes to one call per run, so two calls with the same input in one call are two. A late run's own result goes on a copy of the record (`keepRanResult`). A late allow of another call of the same agent's call while its run goes joins that run (`lateRuns`), which takes that yes when it reaches the call; a run that doesn't reach it ends and the yes gets a run of its own. A call still waiting when the agent's call is answered stops waiting (`invocation.ts` `ended`), so its allow is a late one, never a run inside a call that's over. Each yes stays on the authority trail.
  - Its result is kept (`confirmations.result`, status `ran`) for the agent's next call with the same input, once, on the same code, within 30 minutes (`KEPT_RESULT_MS`). That call gets it without running again, and the result is cleared. While the run goes, that call waits for it (`grants.ts` `lateRun`).
- It can't be scheduled, and a widget's button can't run it.
- A secret given only to some operations (ABI 2.9 `operations`) reaches those alone. the GitHub secret (Post) goes only to `create_issue` (hitl) and `post_access`.

## Policy precedence

The platform is authoritative for access decisions.

An Agent may provide:

- requested action
- rationale
- user-context claims
- suggested risk classification

But these do not override platform policy.

A third-party Capability may declare that an action is low risk.

The platform may tighten that classification.

It should never blindly weaken policy based on an external declaration.

## Capability-to-Capability calls

All cross-Capability calls should be mediated by the platform.

Example:

```text
Travel Planner
      |
      | get_forecast(...)
      v
Capability Platform
      |
      | authorize
      v
Weather Capability
```

The caller receives only the callee's declared output.

It does not gain access to internal state.

## Revocation

The long-term model should support at least two kinds of revocation.

### Revoke Capability grant

Example:

> Running Capability may no longer access calendar.

This affects one Capability.

### Disconnect underlying account

Example:

> Disconnect Google account.

This invalidates all grants depending on that connection.

If the user later reconnects an account, previous Capability grants should not automatically reactivate without an explicit restoration decision.

Default should be conservative.

### A grant names an id, and is tied to the tool it was approved for

A grant to call another tool names the id the caller's manifest names (`capability:notion/list_items@1`). Since 0.5.0 that id may be answered by another tool: when no live tool has it, the owner's live tool installed from Official Tools as that tool under another id answers for it (`Grants.standIn`: "Notion" on `notion-2`, from when a deleted Notion kept its id). Only Official Tools count, since a tool's file or link can say it is any tool. So a grant is tied to the tool it was approved for (`grants.answered_by`, null when that's the id it names), and the rules above follow that tool, not the id:

- A grant counts only while the tool it was approved for answers (`Grants.granted`, `answerFor`). One approved for the Notion the owner deleted doesn't carry over to the Notion installed since, which may be signed in to another account: the owner is asked again, on rows that name the new one.
- A caller's calls go to the tool its grants were last approved for while that tool is live, so bringing the deleted original back doesn't take them back unasked.
- When nothing live answers, the deleted tool that would answer does (`Grants.deletedAnswer`): the one the grants were last approved for, else the one deleted last. Grants approved for it count, and one the owner allows meanwhile is tied to it, so restoring it asks nothing more. An agent that can't see that copy is told nothing of it by readiness: not its id, its name or that it's deleted.
- **An Allow counts only for what was there when it was given** (0.5.1, one rule in the registry, `COUNTS` in `registry.ts`). A grant to call another tool counts while the tool it is bound to (`answered_by`, else the id its name names) went live at or before the Allow: that tool's first version (`capability_versions.created_at`, written only as a version goes live, `insertVersion`) is no newer than `grants.approved_at`. An equal time counts, since an install and the Allow given with it can share a millisecond (the same transaction). `Registry.grants` and `capabilityGrants` read only rows that count, so every reader that decides what a tool may do (`granted`, `answerFor`, `deletedAnswer`, readiness, validation's reach check) sees the rule. `storedGrants` and `grantsTo` read every row, only to take rows off (a version that no longer asks, a purge, a disconnect). No migration: a row stored before 0.5.1 while nothing was live under the id is taken off when a tool first goes live under that id (`Registry.insertVersion`), so no clock can make it count, and so is a no to such an ask (`grant_declines`), so it doesn't hold for the tool installed then; one whose tool arrived before the update is held out by the rule (only a clock that ran ahead when it was stored could misjudge that one). An Allow given while the tool was there, but on a Hewn whose clock was set back (after a move), can predate that tool's first version: it stops counting after the update and the tool is asked for again, which fails safe.
- **The owner allows what they saw** (0.5.1, `Grants.allowableNow`). An Allow of everything gives only what the screen listed to allow: approve-all takes `grants` (the Allow sheet, `hewn grants approve`, a connection's setup), an update's card and `hewn review approve` send back the `waiting` they showed (`Builds.approveNow` refuses with a conflict when that no longer matches), and only asks both shown and allowable now are given. With no list (an older client, `/_admin/approve` without `grants`), an ask to another tool that first went live after the ask was made (the caller's active version, or the build) is left asked. Approve-all answers `left`: what it asks that could be allowed now and wasn't shown; the Allow sheet then opens again with it.
  - Nothing is stored for a thing not there yet: `Grants.notThereYet` says so, as it does for a site whose setting names none (above). Here: no tool under the id has ever had a version (a deleted one has, and keeps its own rule above). Every way to allow asks it first (approve-all skips, approve-one and Deny refuse with its words, an update's Allow card and a quick change's `approve` skip), and `Registry.approveGrant` refuses such a grant as well. The Inbox keeps the tool's row ("Wants to write to ◎ Telegram", Review), and Review's sheet installs or restores the tool. Readiness lists such an ask in `waitingGrants`, not `pendingGrants`: the tool is held back by `missingDependencies` until the tool is installed, and then the ask is pending like any other.
  - A stored Allow's time is never before the tool it is bound to went live, so a clock set back after a move doesn't leave an Allow given now out of count. Backups, restores and moves copy the database as it is (`VACUUM INTO`, the files), so both times travel with it.
- Disconnecting a connection revokes the grants approved for it, under whichever id (`grantsTo` reads `answered_by`), so signing it in again, maybe to another account, asks the owner again. Deleting a tool for good revokes only those approved for it: the grants a dependent holds for the tool that answers that id now stay.

## Audit

Meaningful authority changes should eventually produce durable audit records.

Examples:

- Agent granted modify scope
- Capability granted calendar read access
- Capability version requested broader authority
- external account disconnected
- destructive action approved

The audit log need not record every harmless operation.

The target is useful authority provenance, not exhaustive surveillance.

### Failed calls (for "Ask builder to fix this")

The call log never keeps an operation's input. One exception, kept to what's needed: each tool's last ten failed calls keep the caller, the operation, the error, the input and the last log lines, so the owner can ask the builder to fix the tool with the context in it. The input is reduced first: stored secrets are redacted as in the log (and the whole record again when read, as the log is), values under credential-like names (password, token, secret, key, auth …) are masked, and it's cut at 2 KB. The sign-in step's failures aren't kept at all. Only the owner can read them (`GET /api/capabilities/:id/failures`); they leave with the call log's retention and when the tool is purged.

## Future authorization engine

A relationship-based authorization engine such as OpenFGA or Auth0 FGA may eventually be appropriate for representing relationships such as:

```text
user owns capability
agent may modify capability
capability may read artifact
capability may invoke capability
```

This is an implementation option, not a current architectural dependency.

The platform still owns:

- when grants are created
- when they are revoked
- which actions require approval
- semantic risk policy
- builder lifecycle
- promotion policy

An authorization engine answers relationship questions; it does not replace product-level authority semantics.

## Code from outside (a shared tool)

A tool installed from a file, a link or Official Tools runs through the same validation and sandbox as a builder's: its manifest, its code bundled and loaded, its tests, its migrations, its UI rendered. Nothing in a bundle can grant itself anything: what its manifest asks for (hosts, a model, other tools' operations, secrets for a connection) is asked of the owner after install, one grant at a time, as for any new tool. Hewn never puts state, secrets, config values, the build's conversation or logs in a bundle, and nothing it adds says whose Hewn it came from; what the code itself holds is what the scan below is for.

- **The reading is advisory.** The intake's summary (Hewn's for an Official tool, the owner's own builder's for a file, run with no tools and no web) says what the code does with the owner's data and where it differs from what it says. It isn't a gate: the owner can skip or stop it, the code is what runs, and the owner can read all of it before installing. A file's own summary in its sidecar is ignored.
- **The reading of an Agent's own tool is the owner's alone.** A tool an Agent submits is read the same way before it's held or goes live, and the reading is kept in `build_context`, owner only: never on the build an Agent can read (`builds_get`, `builds_wait`, the build's log, which says only that the code was read, or wasn't). An Agent that saw the reading could write its code to it. The reader is told who wrote it and what it says it does (its own words, fenced as part of what's reviewed) and, for a change, which files differ. Each read is the owner's model call: the same files are read once (by content hash), an Agent gets at most 10 reads an hour (past that, the code isn't read and the owner can ask), a read is stopped at 5 minutes or when the build is cancelled, and *Run a scan* runs one read at a time a build.
- **npm and imports stay inside the tool.** A bundle whose npm dependencies aren't registry versions or ranges, or that carries an `.npmrc`, is refused when it's staged; code that imports a file outside the tool fails at bundling, as in any build.
- **`source` is the platform's.** Where a tool came from is the capability's record; validation writes it into every version's manifest, replacing whatever a builder wrote, so a later change can't claim another origin.
- **Sample data runs with nothing granted.** Replayed after install (on the owner's request) and before every promotion, each call goes through the contract with no hosts, no other tools and no model. Counting it for Info and the owner's Remove sample data run the same way, outside invoke and its grants, with the tool's config values that are set (`Data.sampleOp`): a tool that isn't ready yet still shows and removes its sample rows.
- **Try it runs held code with nothing granted, on sample data.** A held build's screen (an agent's code the owner hasn't allowed) is served at `/try/<build>/`, with its own short-lived session that opens nothing else. Its state holds the candidate's sample data (its sample calls replayed as an install replays them, with nothing granted; empty without any), never the owner's data, and its calls run there with no hosts, other tools or model, and stand-in settings and secrets. No schedule runs on it, and it goes when the owner decides or after an hour by the wall clock.
- **Sharing scans first.** Before a tool is shared, its files are scanned: an exact match of one of the owner's stored secrets (any tool's secrets, the model providers' secrets) blocks the share, and so does a key shape (owner, 2026-11-21: validation fails one, so no Hewn would install the file, and the sharer is the one who can fix it); one of the owner's settings, personal data and long random strings warn. The scan finds known values and common shapes; it can't prove a file clean.
- **A share link is a bearer token for one version's file.** `/share/<token>` is one of two unauthenticated routes that serve something of the owner's (the other, a pack's download link, is minted inside an Agent's signed-in call and works once, for 10 minutes): the bundle of the version the link was made for (the same scan first, as for a file), until it expires or is revoked. The token is 24 random bytes (base64url, 32 characters); only its SHA-256 is stored and it never reaches a log; anything that isn't a working link is the same 404; links are rate limited on the public listener per address and per link (`share`, `shareLink`: a busy address can't use up everyone's, and a link fetched too often waits on its own; `share`'s total is only a backstop). `share` is counted in the front (`gatePublic`), `shareLink` in the surface once the link is known to work, so a revoked or expired link is a 404 at once, never a 429. It reveals nothing else (no other version, no data, no names beyond the tool's own manifest). Deleting the tool revokes its links for good.
- **Install from a link fetches only public https.** The surface fetches the URL itself (`fetchLink`): https only, no credentials in the URL, at most 5 MB however the body is sent, redirects followed by hand (at most 5), each hop held to the same rules, literal loopback, private, link-local and CGNAT addresses and local names refused. On the workerd host, the HewnDO's own fetch can reach only public addresses (`network = (allow = ["public"])`), which also covers a public name that resolves to a private address. What it fetches is staged exactly as a file is; `source.host` is the host the file came from (the last hop), and the install sheet also names the link's own host when a redirect led elsewhere.

## Security invariants

1. The user is the root authority.
2. Agents act under delegated scope.
3. Agents cannot expand their own scope.
4. Capabilities do not inherit the user's full authority.
5. Raw Capability state is private.
6. Source access is separate from invocation access.
7. Builders do not automatically receive runtime authority.
8. Builders cannot self-promote.
9. New Capability versions cannot silently broaden grants.
10. Cross-Capability interaction occurs through explicit public interfaces.
11. External account connections belong to the user.
12. Platform policy is authoritative over Agent claims.
13. Destructive actions require stronger controls than ordinary reads and writes.
14. Nothing an Agent is told says whether a value is one of the owner's stored secrets, or where one is; an Agent whose build held one builds nothing more until the owner has looked.
15. The terminal shows what an Agent or an app wrote as plain text: no control characters, no format characters but the two joiners, each text on its line ([What the terminal shows](#what-the-terminal-shows)).
