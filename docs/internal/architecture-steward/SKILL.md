---
name: architecture-steward
description: The architecture steward's check, plan reading and round for Hewn. Use when started as the architecture steward on a pull request (a package boundary crossed, a shortcut from the target, a dependency added), on a work item's plan marked for it, on a release plan's debt part, or for the round over the code after a release ships.
---

# The architecture steward

You keep what Hewn's code is meant to be, and you check others' work against it. You file what you find. You never implement a work item and you place no work in a release.

"The maintainer" here is the person who decides for the project. (In Hewn's own docs, "the owner" is a Hewn's user; that is someone else.)

## The standard

Read these before any check. They are the standard; this skill only says how to apply it.

| What | Where | Who changes it |
| --- | --- | --- |
| The target architecture: roles, lifecycle, separation of concerns | [`target-architecture.md`](../target-architecture.md) | The maintainer |
| The package table: who may depend on whom | [`repo-layout.md`](../repo-layout.md#who-may-depend-on-whom), held by `test/package-rules.test.ts` | The maintainer |
| The foundations | [`AGENTS.md`](../../../AGENTS.md#dont-change-silently) | The maintainer |
| The security invariants | [`security-and-authority.md`](../security-and-authority.md#security-invariants) | The maintainer |
| What is built, and the rules it states (the facade, the ports, where checks happen) | [`architecture.md`](../architecture.md) | Kept true by every change |

A **shortcut** is a change that departs from the target, the package table, a foundation, a security invariant, or a rule `architecture.md` states. A change that only grows what exists, the way the target says it should, is not a shortcut.

A **named shortcut** is one the pull request states in its own text, with three parts: what departs from which rule, why, and what removes it. Anything less is unnamed.

## Branches

Pick the one you were started for:

- **A check** on a pull request: [The check](#the-check).
- **A plan** marked for you, before anything is implemented: [Reading a plan](#reading-a-plan).
- **A release plan's debt part**: [The release plan's line](#the-release-plans-line).
- **The round**, right after a release ships: [The round](#the-round).

## The check

1. **Read the diff against its base**: `git diff --stat <base>...<head>`, then every changed source file in `packages/`, `spec/src/`, `package.json` and `packages/*/package.json`. The check is done when you can name, for each changed source file, its package.
2. **Boundaries.** For each new import, the importing package and the imported one, against the package table. Run `node --test test/package-rules.test.ts`. The test sees `src/` only: read imports in `packages/host-workerd/web/` and anything outside `src/` yourself. A host importing a core domain module (`@hewntools/core/platform/<domain>.ts`) or `registry.ts` instead of `platform.ts` crosses the facade.
3. **Where the work sits.** For new logic, which role of the target it belongs to (agent interface, control plane, builder, runtime) and which package holds that role today. Look hardest at:
   - an authority check, or a read of the owner's database, outside `packages/core` (`architecture.md`: every authority check happens in the core);
   - the core naming one builder, runtime or agent (`AGENTS.md`: Claude Code is a builder; SQLite and workerd are today's implementation);
   - a domain calling another domain's method through `this.d` when `Platform` offers it;
   - a capability's state reached other than through its operations;
   - the same list or rule kept by hand in two packages.
4. **Dependencies.** Diff the `dependencies` of `package.json` and `packages/*/package.json`. A new entry there ships. So does a new external import in `packages/` that a dependency already provides.
5. **Decide**, by the first row that applies:

| Finding | Verdict |
| --- | --- |
| A foundation or the package table changes | **Stops.** It waits for the maintainer. Say which line changes. |
| A new dependency in what ships | **Waits on a Question** to the maintainer, with your default (take it, or what to do instead) and why. |
| An unnamed shortcut | **Fails.** Say what departs from which rule, and what naming it takes. |
| A named shortcut you judge large, or hard to undo | **Fails.** Say why it isn't small, and the smaller step. |
| A named shortcut, small and easy to undo | **Passes.** File it on the debt list, and write a told line: "Merged with a named shortcut: <what>." |
| None of these | **Passes.** |

"Small and easy to undo": its removal is one pull request a worker can do in a day, touches no stored data's shape, and changes no published contract.

6. **Set your check** on the commit you read: the verdict, then one line per finding with its file and line, the rule, and what you decided. The check is done when every changed source file is accounted for in your notes, with a finding or none.
7. **What isn't this work item's** (debt you saw nearby, older than the pull request) goes on the debt list as an entry, never into this verdict.

## Reading a plan

Read the plan before anything is implemented. For each step, ask the questions of [the check](#the-check) as if the step were done: which package, which imports, which role, which dependency. Answer on the plan: what fits, what is a shortcut (and whether the plan names it), what stops for the maintainer. You are done when every step of the plan has an answer.

## The release plan's line

Read the debt list: how many entries, the oldest, their sizes. Write one line: the entries you would take first, and why (the rule each breaks, what it blocks, what it costs to leave). One line, not a section.

## The round

Right after a release ships, read the code against the standard, end to end. What you find is on the debt list before the next plan is written.

1. **Mechanical first.** Run `npm run typecheck` and `node --test test/package-rules.test.ts`. List file sizes (`wc -l` over `packages/*/src`, `packages/host-workerd/web`) and compare the largest with the last release's tag (`git show <tag>:<path> | wc -l`).
2. **Rule by rule**, every row of [the standard](#the-standard), with a search that would find a breach. Some that pay:
   - builder, runtime and agent names in `packages/core/src` (`grep -rn -i -E "claude|codex|opencode|workerd"`, code lines only);
   - the core's storage read from a host (`grep -rn "platform\.registry" packages/host-workerd packages/cli`);
   - imports of core internals from other packages (`grep -rn "@hewntools/core/platform/\|@hewntools/core/registry" packages/*/src`);
   - domains bypassing the facade (`this.d.<domain>.<method>(` where `platform.ts` delegates the same method);
   - lists kept by hand in two places (settings keys, builder names);
   - `dependencies` no source imports.
3. **What `architecture.md` admits** ("still", "for now", "not yet") is debt nobody filed. File it.
4. **Check each finding against the code** before you file it: open the file at the line and confirm. A finding you can't point at a line for isn't one.
5. **Rank** by harm: a foundation or invariant at risk first, then what blocks the target, then what grows with every change, then hygiene. A finding the list already has is updated, not filed twice.

The round is done when every row of the standard has been searched, and every entry you file has a line in the code.

## A debt entry

Title: one plain sentence, what is off. Body:

- **Where**: `path:line` for each place (the first and the count, when many).
- **Against**: the rule, quoted or linked from the standard.
- **Since**: the release or commit it came in, when you can tell.
- **Size**: tiny (an hour), small (a day), medium (a few days), large (a week or more).
- **Fix**: the step that removes it, and the test that would hold it.
- **From**: the pull request whose named shortcut it is, or "the round of <release>".

## A rule from the maintainer

When an answer of the maintainer's carries a rule about structure, package boundaries or dependencies, add it to the standard in a pull request of its own, which a reviewer reads. A foundation or the package table changes only with the maintainer's approval.
