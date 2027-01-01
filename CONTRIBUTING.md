# Contributing to Hewn

Thanks for looking. Hewn is maintained in spare time, so the most useful contributions are small, focused and come with tests. For anything bigger than a fix, open an issue first and say what you want to change and why: it saves us both a pull request that can't be merged.

## What helps most

- **Bug reports** with what you did, what happened, what you expected, `hewn version` and `hewn doctor` output. Security problems go to [`SECURITY.md`](SECURITY.md), never to a public issue.
- **Fixes**, with a test that fails without them.
- **Docs**: wrong, missing or confusing things in `docs/` or `spec/`.
- **Tools**: if you built a tool others could use, share it as an issue or a discussion first; `seeds/` holds only a few examples.

Hewn says no to a lot on purpose: we can't maintain everything. Open a discussion before you build a feature: one that fits where Hewn is going has a much better chance than one that doesn't.

## Set up

Node 24 or newer, git, and on Linux `bubblewrap` (the builders' sandbox).

```sh
git clone https://github.com/hewntools/hewn.git && cd hewn
npm ci
npm run typecheck
npm test
```

CI runs on a pull request's commits and on what has landed (main, a release branch, a tag), once per commit, as parallel jobs: typecheck, the tests in three shards and the browser E2E (`npm run e2e`). A branch with no pull request gets no CI. One shard, as CI runs it: `TEST_SHARD=1/3 npm test`. A tree that already passed on a push to main or a release branch doesn't run them again: the release's pull request to main, the merge and the tag get a light run (the npm package check, and on the tag also the tag against the version and the Docker image). A pull request that touches a file on the macOS list in `.github/workflows/macos.yml` also gets the macOS checks (the tests, and the E2E); they're advisory, not required to merge.

Run a development Hewn on its own data and port, so it never touches an installed one:

```sh
HEWN_HOME=/tmp/hewn-dev HEWN_PORT=7817 node packages/cli/src/cli.ts serve
```

To use a checkout as your own Hewn (`hewn` on your PATH, data in `data/`, `hewn upgrade` following release tags): `./install.sh`. Users install the npm package instead ([`docs/quickstart.md`](docs/quickstart.md)); `npm run build:npm` builds it ([`docs/internal/releasing.md`](docs/internal/releasing.md)).

## Where things are

- `spec/`: the capability contract (`@hewntools/spec`): types, JSON Schemas, the docs for tool and agent authors. Read [`spec/README.md`](spec/README.md) before changing anything there.
- `packages/core`: the platform logic, pure (no Node, no workerd).
- `packages/host-workerd`: what runs inside workerd: the Worker, the capability runtime, the HTTP and MCP surface, the web client.
- `packages/cli`: `hewn`: the CLI, the supervisor, setup and builders.
- `packages/ui`: the UI kit tool UIs load from `/_platform/`.
- `packages/test-host`: an in-process host for fast tests.
- `test/`: the tests. `docs/`: how Hewn works and why ([`docs/internal/architecture.md`](docs/internal/architecture.md) is the map).

Who may depend on whom is in [`docs/internal/repo-layout.md`](docs/internal/repo-layout.md), checked by `test/package-rules.test.ts`.

## Changing the contract

The spec is versioned by the ABI, not by Hewn releases ([`spec/README.md`](spec/README.md#versions)). Minor versions only add: a new optional manifest field, a new `ctx` member, a new grant kind. Anything else is a new major and needs an issue first. An addition must say which version introduced it (in the types, `spec/src/abi.ts` and the docs), and `test/spec.test.ts` must pass. If you change `spec/src/schemas.ts`, run `npm run spec:schemas`.

## Licences

Your contribution is under the licence of the folder you change ([`LICENSING.md`](LICENSING.md)): Apache-2.0 for `spec/`, `packages/ui`, `seeds/`, `skills/`, `plugins/hewn/` and `docker/seccomp.json`, AGPL-3.0-or-later for the rest. Every source file starts with its `SPDX-License-Identifier` line, an Official App's pages and migrations too (in a page after `<!doctype html>`); new files need one too (`test/licenses.test.ts` checks). The Official Apps' migrations that shipped before that rule go without: a shipped migration never changes.

## Sign your commits (DCO)

Hewn uses the [Developer Certificate of Origin](https://developercertificate.org) instead of a contributor licence agreement. By adding a `Signed-off-by` line to a commit you certify that you wrote it, or otherwise have the right to submit it under the folder's open-source licence:

```sh
git commit -s -m "Fix the thing"
```

The name and email must match the commit's author. A check on every pull request refuses unsigned commits; to sign ones you already made, `git rebase --signoff main` and force-push. There's no CLA, so Hewn can't be relicensed without the people who wrote it.

The one exception is the project's machine account, [hewn-bot](https://github.com/hewn-bot), which authors the commits the maintainer's coding agents make. The maintainer certifies those, so each carries the maintainer's `Signed-off-by` and names the maintainer in a `Co-authored-by` line.

## The changelog

A pull request that changes what users see or do adds its changelog entry as a file of its own in [`changelog.d/`](changelog.d/README.md), so pull requests don't meet in one file. The changelog is read on GitHub, on hewn.tools and in Settings › About, where a Hewn lists what a newer release brings.

- The file is `changelog.d/<issue>-<short-name>.md` when the pull request has an issue (`410-changelog-screenshots.md`), else `changelog.d/<short-name>.md`, in lower case. No two files share a short name.
- It holds one or more of the headings below, each with its entries as they will stand in [`CHANGELOG.md`](CHANGELOG.md):

  ```markdown
  ### New

  - **Folders on Home.** Drag a tool onto another to make a folder…

  ### Fixes

  - A folder's name keeps its spaces.
  ```

- At a release, `scripts/changelog-join.ts` puts every file's entries under the version in `CHANGELOG.md`, after what is there, and removes the files ([`docs/internal/releasing.md`](docs/internal/releasing.md)). `npm test` checks each file against these rules.
- A release's entries go under these headings, in this order, each only when it has entries:
  - `### Breaking changes and deprecations`
  - `### New`
  - `### Changes`
  - `### Safety and limits`
  - `### Fixes`
- Breaking changes and deprecations are written into `CHANGELOG.md` at the release, not as a file in `changelog.d/`. The section opens with a sentence that names the changes, then a table with three columns: Old name, New name and Removed in, starting at the first column, since the page that shows the changelog reads a table only there. A renamed thing has a row with both names, and a removed feature has a row with what to use instead under New name.
- A new minor release (0.5.0, not 0.5.1) can open with a TL;DR between the version heading and the first heading: the bold line **TL;DR**, then a few top-level bullets. It is written into `CHANGELOG.md` at the release, and it is not a heading. A patch release has none, because About lists every top-level bullet of a patch release, and a TL;DR would show the same entries twice.
- An entry that needs explaining starts with a bold lead-in, then two or three lines: what happens, and when. An entry with no lead-in has no bold: a small change in one short line, or a fix told in a few plain sentences.
- It ends with a link to the docs page that covers it, if one does: "See [Using Hewn](docs/using-hewn.md#home)." Links stay relative.
- A list is never one long sentence: the entry gets a short lead line, and each item is a sub-bullet under it (two spaces, then "- "), one level deep.
- Nothing comes after an entry's sub-bullets. Settings › About would show a paragraph there ahead of the list, so it goes in the lead line or becomes a sub-bullet.
- About lists a patch release's entries, with their sub-bullets, and drops the rest, so a patch release has no table and no plain paragraph.
- `npm test` and the join refuse both.

### How an entry reads

The changelog is read by people who know software, so an entry says what changed in the words they already use.

- An entry uses the standard term, not a paraphrase of it: "An app can have an optional dependency on another app", not "An app can use another app without requiring it". The same goes for opt-in, permission, off by default, human in the loop, approval and onboarding.
- A lead-in names the feature as it is, not as a slogan: "The docs are available on Home", not "The docs are one press away".
- Versions are exact, and the release words are the usual ones: "0.4.x", not "0.4"; "deprecated as of 0.5.0, and will be removed in 0.6.0", not "work until 0.6.0".
- An entry gives no reassurance, such as "Nothing breaks". A fact a reader needs, such as the one command an upgrade takes, is not reassurance.
- An entry leaves out how the screen works: which button, which colour, where something sits. "Green for the one in use" and "with a switch and the reason under **Why**" are left out. A list item is the name and what it is.
- A cosmetic change, a new docs page, and a safety detail of a feature that is new in the same release get no entry of their own.
- "Now" marks what is new. The old behaviour is said concretely, with what was wrong: "Until now, an app needed every app it used, and wouldn't start at all if they weren't granted."
- Verbs say literally what happens: "leaves your data as is", not "keeps your data"; "are not affected", not "stay"; "is off by default", not "starts off".
- Bold marks the terms being renamed: **tools** are now **apps**. Code format marks a name in its code sense, such as `HITL`. A row of the table starts with the kind of thing and a colon, such as "CLI:" or "Skill:". Inside an entry, the only marks are `code`, **bold** and links; a caption under a picture is the one place for `_…_`.
- A TL;DR line is the claim alone: "Official Apps can be updated.", not "Official Apps can be updated, and an update keeps your data."

### Screenshots

An entry for something new or changed on screen can carry screenshots, folded under it until the reader opens them:

```markdown
- **Folders on Home.** Drag a tool onto another to make a folder…

<details><summary>Screenshots</summary>

![Two tools dragged into a folder on Home](docs/images/changelog/0.4.17/folders.png)

_Drop one tool on another to make a folder._

</details>
```

- The block comes right after its entry and starts at the first column, never indented. About leaves out a line at the first column that isn't a bullet, so the block stays out of it; an indented block would be glued into the entry's text, markup and all.
- A blank line goes before and after each part of the block, as in the example: Markdown reads a part only between blank lines.
- Each picture has alt text that says what it shows, without brackets.
- A picture may have one caption under it: a blank line, then one short plain sentence in `_…_`, with no other marks. A caption has no underscore inside.
- The files go in `docs/images/changelog/<version>/`. They are taken at the release, from a test host, in light mode at desktop width unless the entry is about a phone ([`docs/internal/releasing.md`](docs/internal/releasing.md)).

## Style

Write code like the code around it: its naming, comment density and idioms. Keep changes small and say why in the commit message. Docs are plain and direct: short sentences, what something is before why, no marketing.
