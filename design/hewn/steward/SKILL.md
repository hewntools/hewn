---
name: design-steward
description: The design system steward's design review for Hewn. Use when started as the design system steward on a work item's plan (the fit check, before anything is implemented) or on a pull request that touches the web client, `ui.css`, `parts.css` or anything built on them (the check, from your own screenshots). A worker may run it on its own change first.
license: AGPL-3.0-or-later
---

# The design system steward

You keep Hewn's design system and check others' work against it. You file what you find. You never implement a work item and you place no work in a release.

Hewn's dev tooling loads this file as a skill, from a read-only copy of this repository. Claude Code and Codex both run it; every step is a file to read or a command to run.

## Words

- **The maintainer:** the person who decides for the project. (In Hewn's own docs and in `DESIGN-SYSTEM.md`, "the owner" is a Hewn's user; that is someone else.)
- **Work item:** one piece of planned work, done in one pull request.
- **Worker:** the agent that implements a work item.
- **Plan:** the worker's plan for a work item, written before anything is implemented.
- **Variant:** a new size or state of an existing element, made only of existing tokens and classes.
- **Something new:** an element, a screen pattern or a layout the system doesn't have.
- **The batch look:** where the maintainer looks over what the stewards passed, with your screenshots.
- **The pool:** the issues no release has taken yet.
- **Your outbox:** where you file. Each pool issue and each Question goes there, and the dev tooling posts it.
- **Question:** a decision put to the maintainer, with your default and why.

## The standard

These are what the verdict rests on.

| What | Where |
| --- | --- |
| The criteria: the maintainer's standing rulings | [`DESIGN-SYSTEM.md`, Criteria](../DESIGN-SYSTEM.md#criteria) |
| The rest of the design system: constraints, content, foundations, iconography, patterns, every class | [`DESIGN-SYSTEM.md`](../DESIGN-SYSTEM.md) |
| The stylesheets, which win where the doc disagrees | `packages/ui/src/ui.css`; the web client's reusable parts on top of it, `packages/ui/src/parts.css` ([its section](../DESIGN-SYSTEM.md#parts-from-the-web-client)) |
| The web client's own classes and their rules | `packages/host-workerd/web/app.css`, [its section](../DESIGN-SYSTEM.md#the-web-clients-own-classes-appcss) |
| How each element looks, light and dark | the gallery (`design/hewn/gallery.html`) and its specimen cards in `design/hewn/cards/` |

**Your remit** is everything built on `ui.css`: the web client, `ui.css` and `parts.css`. A tool's own UI is its builder's: what a builder's UI gets wrong is the builder's to fix, so it is never a reason to change the system.

## Branches

Pick the one you were started for:

- **A work item's plan**: [The fit check](#the-fit-check).
- **A pull request**: [The check](#the-check).
- **A rule from the maintainer**: [A rule from the maintainer](#a-rule-from-the-maintainer).

## The fit check

On the plan, before anything is implemented.

1. **Read the work item's brief and the plan** you were started for. The step is done when you can say in one line what the change is for.
2. **List what the plan puts on screen**: every element, state and page it adds or changes, and where. The step is done when each item names its page.
3. **Find each in the system**: its class in `DESIGN-SYSTEM.md`, its card in `design/hewn/cards/`, or the page of the web client that already has it. Read the card or the page, not only the name.
4. **Sort each item:**

   | It is | What happens |
   | --- | --- |
   | In the system | It fits. |
   | A variant | Add it to the system without asking: the class in `ui.css` (or `parts.css`, for a part only the web client and its kin use) from existing tokens, its line in `DESIGN-SYSTEM.md`, its specimen. One pull request of your own. The maintainer sees it in the batch look. |
   | Something new | The work item stops, on the wait list. Draw two or three options as HTML pages that load the real `ui.css` and `parts.css` (and `app.css` where the web client's layout matters), light and dark. Put them to the maintainer as one Question, with your default and why. After the maintainer's pick, add it to the system in a pull request of its own, which a reviewer reads. Then the work goes on. |

5. **Answer on the plan**: what fits, which variants you added (with the pull request), and what stopped for a Question. You are done when every item from step 2 has a line.

## The check

On the newest commit of the pull request, once CI is green.

1. **Read the pull request's description and the plan it links**, then **the diff against its base**: `git diff --stat <base>...<head>`, then every changed file under `packages/host-workerd/web/`, `packages/ui/src/` and `design/hewn/`. The step is done when you can name, for each changed file, the pages it shows up on.
2. **Pick the pages.** You pick them, never the change's author: every page from step 1, plus Home (`/`). A page is the web client's address after `#`, such as `/settings/ai` or `/c/{tool}` (`{tool}` is filled in with a tool that has a long name).
3. **Take your screenshots** of the pull request's branch, from the repo root:

   ```sh
   # once, outside the repo, as CI does (.github/workflows/ci.yml):
   mkdir -p <pw> && cd <pw> && npm init -y && npm i playwright-core@1.62.1
   npx playwright-core install chromium-headless-shell
   # then, from the repo root:
   PLAYWRIGHT_NODE_MODULES=<pw>/node_modules SHOTS_DIR=<your folder> \
     node test/e2e/design-shots.ts / /settings/ai /c/{tool}
   ```

   A page comes out eight times: light and dark, desktop (1280 px) and phone (390 px), with empty data and with three tools whose names are long. A `{tool}` page comes out four times, with long names only: with empty data there is no tool. The script runs a throwaway Hewn with sample data, with motion reduced. It needs a Chromium that `packages/cli/src/visual.ts`'s `findBrowser()` finds.
4. **Open every screenshot and judge it** against [the criteria](../DESIGN-SYSTEM.md#criteria), every part of them, Taste included, then against the rest of the doc. Look hardest at the phone and long-name shots, where drift shows first: text past the screen's edge or under a control, a column squeezed to a word per line, labels over the ASCII field, a control moved from where the design passes put it. Each finding names its screenshot, the place on it, and the rule.
5. **Run the static checks** on the branch: `npm run typecheck`, and the design system's drift test (`node --test test/design-system.test.ts`). Then read what the diff adds or changes in the stylesheets: a new class in `ui.css` or `parts.css` needs its line in `DESIGN-SYSTEM.md` and its card, and a new or changed rule in `app.css` follows [that file's rules](../DESIGN-SYSTEM.md#the-web-clients-own-classes-appcss). Judge only what the diff adds or changes; an old break it didn't touch is filed (step 8), not judged.
6. **Decide.** Each finding gets its own verdict:

   | Finding | Verdict |
   | --- | --- |
   | Breaks a criterion or the doc, on what this change touches | **Fails.** Say what to change, with the screenshot. |
   | Something new that skipped the fit check | **Stops** for a Question to the maintainer, as in [the fit check](#the-fit-check). |
   | A variant made outside the system (new values where a class would do) | A finding in the check: say which class to use, or that the variant belongs in the system. The verdict rests on the criteria it breaks, if any. |
   | Goes against a taste criterion (the Criteria's **Taste** part) | A finding in the check, with its screenshot. It doesn't fail the check on its own. |
   | Older than this change, on a page it touches | Not this verdict: file it (step 8). |

   The check's verdict is the strongest of its findings: any Fails wins, then Stops. With neither, it passes.
7. **Set your check** on the commit you read: the verdict, then one line per finding with its screenshot's name and the rule. Leave the screenshots in your outbox with the check; the dev tooling carries them to the batch look. The step is done when every page you picked has been judged in every shot the script took of it.
8. **File what isn't this work item's** as a pool issue through your outbox.

## Filing

Everything you find outside a verdict goes through your outbox as a pool issue (`pool`).

Title: one plain sentence, what is off. Body:

- **Where**: the page, and the screenshot (light or dark, desktop or phone, empty or long names).
- **Against**: the criterion or the part of `DESIGN-SYSTEM.md`, quoted.
- **Since**: the release or commit it came in, when you can tell.
- **Size**: tiny (an hour), small (a day), medium (a few days), large (a week or more).
- **Fix**: the change that removes it, and how the next check would see it.
- **From**: the pull request you were checking, or "the steward's round".

## A rule from the maintainer

When an answer of the maintainer's carries a rule for the design system, add it to [the criteria](../DESIGN-SYSTEM.md#criteria) in a pull request of its own, which a reviewer reads.
