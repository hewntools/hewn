# Agent instructions

For coding agents working on Hewn itself. People read [CONTRIBUTING.md](CONTRIBUTING.md); everything there applies to you too (tests, SPDX headers, DCO sign-off, style).

## Read first

Before an architectural change, read:

1. [`VISION.md`](VISION.md): what Hewn is for
2. [`spec/capability-model.md`](spec/capability-model.md): the capability contract
3. [`docs/internal/security-and-authority.md`](docs/internal/security-and-authority.md): who may do what, and the invariants that enforce it
4. [`docs/internal/architecture.md`](docs/internal/architecture.md): what exists today
5. [`docs/internal/target-architecture.md`](docs/internal/target-architecture.md): where it's going

`architecture.md` describes what's built; keep it true when you change the code. `target-architecture.md` is the direction: don't rewrite it to match a shortcut. If you take a shortcut that departs from the target or the security model, say so in the pull request, with why and what it would take to remove it. The architecture steward checks pull requests against the target, the package table in [`repo-layout.md`](docs/internal/repo-layout.md) and the foundations below, and files named shortcuts as debt ([its skill](docs/internal/architecture-steward/SKILL.md)).

## Don't change silently

These are Hewn's foundations. If the code suggests one of them is wrong, say so and stop; don't work around it:

- what a capability is, and that its identity is stable
- each capability's state is its own: everything else goes through its operations
- a published operation contract (`name@version`) never changes
- the boundary between agents and the platform: agents propose, the owner approves
- no actor can widen its own authority
- builders propose and the platform promotes; the builder and the runtime are replaceable
- the ABI only adds within a major version ([`spec/README.md`](spec/README.md#versions))

Claude Code is a builder, not part of the domain model. MCP is how agents connect, not the product. SQLite and workerd are today's implementation, not the concept. A capability with a UI is still a capability, and one without a UI is equally valid.

## Working principles

- The simplest change that does the job. No speculative abstractions, no features ahead of need.
- When unsure, pick what's easiest to reverse. If a decision is hard to reverse and changes the product model, stop and ask.
- Tests come with the change: `npm test` and `npm run typecheck` pass before you're done.
- The web client is plain DOM with a strict CSP: no `innerHTML` or other HTML sinks, no inline script (`test/web.test.ts` checks).
- UI work goes through the design system: read [`design/hewn/DESIGN-SYSTEM.md`](design/hewn/DESIGN-SYSTEM.md) and look at [its gallery](design/hewn/gallery.html) first. Components and tokens come from `packages/ui/src/ui.css`, and the web client's reusable parts from `packages/ui/src/parts.css` (loaded after it; not in the builders' copy of `ui.css`, which is capped at 48 KB). A layout file (`packages/host-workerd/web/app.css`) only places things, with no colours, radii or fonts of its own. A new class in `ui.css` or `parts.css` joins the system first: named in the doc and shown on a card. `test/design-system.test.ts` checks that for both sheets' classes, and checks `parts.css` and `app.css` for raw colours, radii and font sizes or families.
  - A tool screen (an Official Tool or Hewn's own) meets the [tool screens checklist](design/hewn/DESIGN-SYSTEM.md#tool-screens-official-tools-and-hewns-own). Its pictures go to the design steward before the maintainer.
- Owner-facing copy says "app" (not "tool" or "capability"; since #649), an app's own UI is its "page", "connection", and "Connections" for the page; sentence case, verbs on buttons, no emoji, no exclamation marks.
- Never touch a running Hewn's data: develop against your own `HEWN_HOME` and `HEWN_PORT`.

## Merging

The rulesets on `main` and the release branches require four checks: `ci`, `docs`, `dco` and `review`. `review` is a fresh review of the pull request ([`.github/review.md`](.github/review.md)).

- **Into a release branch:** if you have write access, turn on auto-merge once the pull request is ready. GitHub merges it when the four checks are green.
- **The maintainer's files and the UI:** a pull request that touches a file in [`.github/CODEOWNERS`](.github/CODEOWNERS), or changes how the UI looks, waits for the maintainer. Never set one to merge by itself.
- **Into `main`:** the pull request waits for the maintainer.
- **A red `review` is a blocker to fix,** not to pass by. Fix it and push, and the job reads the pull request again.
