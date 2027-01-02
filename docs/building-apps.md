# Building apps

You don't write apps by hand. You ask for one in plain words, and an AI agent writes it: the coding agent you already work in (Claude Code, Codex, OpenCode), in a folder of its own, or Hewn's builder, from a conversation in the web client. Either way the app is checked before it goes live, and an app an agent makes waits for your approval, unless you've put that agent in [Auto Mode](#your-approval).

![An agent writes an app itself: 1, you ask Claude Code for a reading list in Hewn. 2, it takes the pack, a bundle of your rules and descriptions of your other apps. 3, it writes the app in its own folder. 4, it asks Hewn to check its work until it passes: the tests, and screenshots at 1280 and 390 px, light and dark. 5, it submits. 6, Hewn checks it again, the card says it passed the checks, and you allow it. 7, Reading List v1 is live.](images/diagrams/agent-build.png)

<a id="tools-an-agent-writes-itself"></a>

## Apps an agent writes itself

Ask the agent you're working with:

> Make me a reading list in Hewn.

An agent can write the app in its own folder and hand it to Hewn, instead of asking [Hewn's builder](#asking-hewns-builder): Claude Code in a repo of yours, say, or an agent on another computer.

It needs the **Make** [scope](agents.md#what-agents-can-do) for a new app, **Change** for a change, and the Skill **build a Hewn app** ([below](#the-skill)). Its work gets exactly the checks a build by Hewn's builder gets, so the agent never decides what goes live.

Three steps:

1. **The pack** (`apps_pack`): what Hewn's builder would find in its workspace, besides your request.
   - Your [instructions for building](#instructions), your other apps' contracts and looks (only apps the agent may see), and the design system.
   - For a change, the app's current files and its schedules.
   - Never your conversations in Hewn or your data.

   An agent with a shell downloads it as a zip (the link is made inside its signed-in call and works once, for 10 minutes). One without reads it a page at a time.

2. **The check** (`apps_check`), as often as it likes, up to 30 an hour: the checks a build gets, with what failed and screenshots at 1280 and 390 px, light and dark. Nothing goes live. Migrations run on a copy of your data only once it submits.

3. **The submission** (`apps_submit`): a build like any other, marked "submitted by" the agent. Once it passes, your builder reads its code ([below](#what-the-code-does)), and it waits for [your approval](#your-approval).

### The Skill

The Skill **build a Hewn app** is the brief Hewn's builder works from, with these three steps in place of its folder. To get it:

- An agent you [set up from Hewn](agents.md#claude-code-codex-and-opencode-on-the-same-machine) has it already.
- Any connected agent finds it through `hewn_docs`.
- Any agent that reads Agent Skills can install it with `npx skills add hewntools/hewn`.
- Its source is on [GitHub](https://github.com/hewntools/hewn/tree/main/skills/build-a-hewn-app).
- It's also at `<your Hewn>/_platform/skills/build-a-hewn-app/SKILL.md`, and in the npm package (`dist/skills/`).

<a id="what-a-submission-may-carry"></a>

### Submission limits

The app's own files only. Files an app never keeps (a builder's settings such as `.claude/`, `CLAUDE.md` or `AGENTS.md`, other dotfiles, the pack's files, screenshots) are refused with the rule named, never dropped quietly. Limits: 5 MB of files, 8 MB as sent (base64 adds about a third, so send text files as text). A change is refused while another change to the app is on its way, or if the app has moved on since the pack.

If one of the secrets you stored in Hewn turns up in an app an agent hands over or asks for (or in your own build of its work), the build fails, and the agent can't build or hand over anything more until you've looked:

- The Inbox names the agent (one you've since disconnected by the name it had), the app and the secret, and **Let it build again** lifts it. Until then your own changes to work it had a hand in wait too.
  - An app with two or more secrets says which one turned up by its name in words, without the app name in front: TALLY_WEBHOOK_TOKEN is "your Tally secret (Webhook token)".
  - **Look…** says to change it where you got it, or to disconnect the agent on Agents.
- Change that secret where you got it: a secret turning up there can be how an agent confirms a guess.
- The agent is told only that a file held one of your secrets, and then that you need to look. Where it was is in the builder's log on the build's page, for you.

An agent also starts at most 30 builds and hand-overs an hour.

### What the code does

Once an app an agent wrote itself passes its checks, the agent that builds your apps reads its code, as for an [app from a file](sharing.md#installing-a-tool-someone-shared), and says what it does with your data. Its card has that in a section of its own, **What the code does**, folded to one row: who read it and when, and how many warnings it found, or **All clear** (**Read in part** when it left files out, with how many). **Show** opens it: what the app does, what it keeps and where data goes, and each warning with why. It stays open until you reload the page.

- The reading is yours: the agent that wrote the app never sees it.
- A change that waits for a review of all of an app (HITL after an agent changed it without your review) is read the same way, your own change too.
- A read that fails, or **Reading code: When I ask** in Settings › AI ([models](models.md#building-tools)), leaves the card saying the code wasn't read, with **Run a scan**. Either way nothing waits on it.
- Once it's live, its build's page shows the reading too, with **Run a scan** if the code wasn't read.

### Your approval

A new app an agent makes, or its change to one you have, waits for you once it passes its checks (the [Inbox](using-hewn.md#the-inbox), or `hewn review`) while the agent is on **Checking required**, whether the agent wrote it or asked Hewn's builder. In **Auto Mode**, only these wait: what asks for new access or a new setting, a new connection or a change to one, and a change to an app with HITL operations (below). Its card shows:

- any **warnings** its checks found ([The build](#the-build)), always in view: its file and line open the file there. A check that finds worse (a secret, say) fails the build, so nothing waiting for you has one
- for an app the agent wrote itself, or a review of all of an app, [What the code does](#what-the-code-does)
- what it adds, what else changes, the page after the change (desktop and phone, light and dark), and the files it changes, which open in a wide sheet, as an app's source code does before you install it

**Allow** makes it live, and **Don't allow** leaves the app as it is. Opening the app shows the card too.

In the terminal, `hewn review approve <buildId>` allows one: its build id is the first thing on the line that names each change in `hewn review`. For a change that asks for access, you see what **Allow** gives and answer a question before the change is allowed; `--yes` skips the question. A change that needs a value for a setting or a secret is allowed only in the Inbox, where you fill in the value, and the terminal says so. The terminal shows what an agent or an app wrote, such as the description of an operation or the request, with control and format characters taken out, and with line breaks in it made spaces.

One **Allow** does it all. The card has the rows the app's **Allow** sheet has: under **Fill in**, what it needs a value for, and under **It wants to**, what it may do.

- A row for each host, other app's operation (what it does there) and model (its tier, about what a call costs) it asks for, each with a switch, on. Switch one off and it's a no, as on the Allow sheet: it goes live without it, and won't run until you allow it on its Info page.
- A host that comes from a setting reads as the setting's value gives it, as you type it, and an address on your own network says so. Where a name points isn't looked up.
- A field for each setting it needs (its suggested value in it) and each secret (always empty). Allow waits until they're filled in, then takes them with it, so nothing goes live half set up. A secret you've stored is named under It wants to, with no field. A connection's sign-in comes after Allow.
- Allow gives what's switched on and sets the values in the same step as the version goes live: if that fails, nothing is given or set.
- Beside **Allow**, a warning says what won't work:
  - A switch you turned off: "won't run until you allow it to reach …", or "stops working until" for a change to an app you use, since an app that isn't ready takes no calls.
  - A field still empty, which is why Allow waits.
- After Allow, an app that's live but not ready says on its build page what it still needs, in one line, with **Allow…** to give it, or **Set up…** for a connection, as in "Allow api.github.com and github.com and add the GitHub secret (Token)."
- Anything you said no to on the version it replaces, and the card doesn't name, stays said no to.
- To take access back later, use the app's Info page. A change you make yourself goes live at once, and what it asks for is on the app's **Allow** sheet. That sheet opens on the build's page once it's live. If you've left the page by then, it doesn't open, and the app's Info page has it.

**Try it** (when it has a page), the play tile at the start of its row and the screenshots open a preview of that page in a new tab, marked with the version it would be, on the app's sample data, never yours, to use before you decide. An app without sample data starts empty, as its card shows.

- The app's code reaches no sites, other apps or model. Settings and secrets it needs are stand-ins.
- No schedule runs on it.
- It goes when you decide or after an hour, whichever comes first.

With warnings, **Ask builder to fix** opens the app's Change drawer (for a new app, the New page) with them in the box, from the checks and from the reading. Add to it and send: what you build from it is made on that app's or change's own files, then comes back to the card for you to allow.

Each agent has one of two modes, on its sheet on Agents (**New apps and changes**):

- **Checking required** (the default): everything it makes or changes waits for you, as above.
- **Auto Mode**: it goes live once the automated checks pass, with warnings too (they stay in the build's log). New access (a host, a secret, another app's operations, a model) and new settings still wait for you, on the same card, which says what it asks for.
  - A change to a connection always waits for you, and so does a new connection, whether its secret is stored or not. The card says "Changes to a connection always wait for you." or "A new connection always waits for you."
  - A change to an app with an operation tagged HITL waits for you too, and so does a change to an app allowed to use a HITL operation of another app. A change that adds such an operation, or asks to use one, waits the same way, as does a new app with one. The card says why, as in "Changes to ◎ Hewn Feedback wait for you because it has HITL operations."
  - When an agent changed an app without your review, a change that first gives it HITL, its own or the use of another app's, waits for a review of all of it, listed as new. That includes your own Change…. The card says "All of ◎ Habits waits for you because it gets HITL after an agent changed it without your review."

In both, a check that fails fails the build, and what an app asks for still needs your grant. The card of a change that takes HITL off an operation names that operation, as in "This change takes HITL off Post." **Approve** works as on any other review. Your Retry, Continue or **Ask builder to fix** on an agent's failed build counts as that agent's build, and follows its mode.

## Asking Hewn's builder

In the web client: the **New** tile on Home, or press `n`. Describe it:

> A habit tracker. Ask me each evening which habits I did, and show the streak.

Paste or drop a screenshot, a sketch, a script to port or data to import, or use **Attach**: up to 5 images and text files up to 256 KB each, per message. They go to the intake and the builder, and stay with the build.

The agent that [builds your apps](concepts.md#hewns-two-jobs) (Settings › AI) first talks it through. Each question comes with the default it would assume, so "ok" answers them all. **Draft now** skips ahead with those assumptions. Where the row under the box (**Attach**, **Draft now**, the model, **Send**) doesn't fit on one line, as in an app's change panel or on a phone, it goes on to a second.

Then it proposes a **spec**: a short brief of what the app is for, what it keeps, what you decided, what it needs (its [grants](concepts.md#grants)) and how it should feel, plus any [widgets](using-hewn.md#home) or [schedules](concepts.md#schedules). The builder designs the operations and the page from it and from your words. **Show brief** has the whole brief.

A big request can become a few small apps: untick the ones you don't want. Reply to change it, or press **Build 1 app** (**Build 3 apps** for three).

![A spec proposal for one app, Bike Care, under the request and the intake's reply: what it's for, that it needs api.open-meteo.com, what it keeps and what's decided, a weekly schedule to approve and a widget, with Keep talking and Build 1 app; the box below has Attach](images/spec-proposal.png)

On New, the conversation stays where you left it in that browser tab, unsent text and last proposal included, until you build or start another with **+ New**. Opening the box with text already in it starts a new one. An app's own conversation is its [thread](#the-apps-thread), kept in Hewn. While the intake answers, **Send** is a stop button.

You can ask the box about Hewn too ("can an app read my calendar?"): it answers from these docs, and says when they don't cover it. A request for something that isn't an app (a browser extension, say) gets a line saying so.

On Claude Code the intake can also open a page you paste in and search the web, to check a service you mention: whether it exists and what it offers. It can do nothing else there. It reaches the internet only through Hewn, and only public sites, never your machine (Hewn itself included) or your network: see [What's protected](threat-model.md#whats-protected).

An agent can ask Hewn's builder too, instead of writing the app itself. It waits for [your approval](#your-approval) the same way.

## The build

The builder (Claude Code, Codex or OpenCode on your machine, in a [sandbox](threat-model.md#the-builder), on however it's signed in) writes the app from the spec and, for an app you asked for in the chat, your conversation: where they differ, what you said wins, within your [instructions](#instructions) and the rules every app follows.

The page gets the most care. The builder works out when you'll open the app and what you want to see first, and puts that big at the top.

A new page gets a look of its own: a palette from its subject (green for plants, purple for sleep) on a neutral page, its own type and layout, and your data drawn as a picture (a timeline, a ring) rather than a form. It records the look in `ui/look.json`, and a change keeps it unless you ask.

It also gets your other apps' colours and looks, so the new one looks clearly different, and an app whose subject has no colour gets a hue well away from the others on Home. It draws the app's icon first, so Home shows it while it builds, and while an app an agent made waits for your approval. And it gets each app's operations, so it can build on them (a Weekly Review reading Running Log's runs) instead of keeping copies. What another app's maker wrote (its name, purpose, descriptions and look) comes quoted, as that maker's words, never as instructions. So that nothing in it can pass for a line of Hewn's own, a name, purpose, description or look over about 950 characters reaches a new build cut short, and a schema's description too long for a line stays whole over several lines, each marked as carrying it on. The same goes for the intake, which reads your apps' names and purposes and the manifest of the one you're changing.

As it works, its `check` tool runs the build's checks without making anything live, and shows it its page on a desktop and a phone, light and dark, with problems measured on it (overflow, cut-off text, overlaps). It fixes them and checks again, up to 10 times an attempt, and the build's log shows each check.

Then, in this order:

1. The manifest and the contracts are checked.
2. Its files (not its npm packages) are **searched for secrets**:
   - Anything shaped like a secret (an API key, a GitHub, Slack or AWS token, a JWT, a private key) fails it, and so does one of the secrets you stored in Hewn (never your settings).
   - A long random string is a warning, since a hash looks the same.
   - Each is named by its file and line, never by what it says. A build only says one of your secrets is there, since agents may read builds. The builder's log on the build's page has where it is, and your own builder's check tells it, to take it out.
3. **Its npm packages**, if any, are checked against the npm registry's advisories: a known vulnerability at high or critical fails it, naming the package. One below that, or advisories the registry couldn't be asked for, is a warning.
4. The app's tests run, and so do its database migrations, on a copy of your data, to check that **no row of your data goes missing**. If one would, the build stops before it goes live and says what would have been lost ("2 rows of runs would have been lost"). An agent's own check, which never sees your data, does this on the old version filled with its sample data. The app's reads are also compared before and after. One that returns more than 500,000 values isn't compared (the build's log says so), so on a very big app only the rows themselves are checked.
5. **Unusual inputs** are tried: on the app's sample data (never yours), each operation is called with inputs it accepts (empty, very long, null, emoji, 0 and -1). A crash, an answer in a shape it didn't promise, or a read that adds or removes rows when asked twice stops the build, naming the operation and the input.
6. Its page is rendered, empty and with [sample data](sharing.md#sample-data) (a new app with a page needs some), on a desktop and a phone, and checked to load without errors.
7. A new app with a page gets a second look from the builder (below).
8. If all of that passes, it goes live.

**Nothing goes out to the internet** during any of these checks. A site its code tries to reach in its tests, on its sample data or on its page (never on the copy of your data) that it doesn't name among its hosts is a warning, naming the site and what tried it. It never fails the app, since a site it isn't allowed is refused when it runs anyway (at most 20 sites are named).

A **warning** is something worth your look that doesn't fail the app. An app waiting for [your approval](#your-approval) shows each one on its card.

**The second look.** On full-page screenshots with sample data, desktop and phone, light and dark, two passes (a build's page shows them as *Reviewing the design* and *Fixing details*):

- **Critique:** the builder lists the five biggest problems a demanding designer would see, against what you asked and your other apps, and fixes them.
- **Craft:** fresh screenshots with the problems measured on them, which it fixes without redesigning.

Each pass goes through the checks again, with a second try. If it still fails, the build fails like any other: **Retry** builds it again, or **Ask builder to fix** puts why it failed in the box for you to send. Changes and installs don't get a second look.

**Settings › AI › Second look for new apps** sets which passes a new app gets: **Critique and craft** (both, the default), **Critique only** or **Off** ([Models](models.md#building-tools)).

Who made an app decides what it gets and when it goes live:

| Made by | Checks | Its code read for you | Second look | Goes live |
| --- | --- | --- | --- | --- |
| You, asking Hewn's builder | yes | no | a new app with a page | right after the checks |
| An agent, asking Hewn's builder | yes | no | a new app with a page | once [you approve it](#your-approval), or right after the checks in Auto Mode |
| An agent, [writing it itself](#apps-an-agent-writes-itself) | yes | [by your builder](#what-the-code-does) | no | once [you approve it](#your-approval), or right after the checks in Auto Mode |
| Someone else, as a [file or link](sharing.md#installing-a-tool-someone-shared) | yes, with no builder | by your builder | no | when you install it |
| [Official Apps](sharing.md#official-tools) | yes, with no builder | already | no | when you install it |

Changes get the checks but no second look. Whoever made an app, what it asks for (a host, a secret, a model, another app) waits for you. In Auto Mode, a new app or change that asks for it waits too, as do a new connection, a change to a connection and a change to an app with HITL operations.

A build takes a few minutes, and the second look adds about as much again, in time and builder usage. Builds show in [Activity](using-hewn.md#activity) and the Inbox while they run. The build page keeps **Spec agreed**, the **Conversation** and the builder's log, with the version, for the app's life.

![Activity › Builds: a change to Reading List in progress (spec done, code being written, tests and you still to come), a failed change to Plant Log with Retry, and earlier builds with their versions](images/build-in-progress.png)

Once it's live, the app may still need you: it isn't ready until you allow its [grants](concepts.md#grants) (**Allowed to** on its Info, and the Inbox). A setting may come with a suggested value in its field.

Within a week of a build, the app asks once: **Got what you asked for?** **Not quite** opens a change. An app you installed doesn't ask, as no builder made it for you. `hewn feedback` lists recent builds with your answers and how they worked out (retried, fixed within a day, restored, deleted).

<a id="changing-a-tool"></a>

## Changing an app

**Change…** (the app's bar, its menu, or Info's **Change it** box) opens a panel next to the app. The app keeps running while the change builds. Then **Reload** shows the new version and **Undo** goes back. The page never reloads by itself. Come back to its tab while the change builds and only the panel catches up, so what's on the app's page stays. A change made elsewhere shows **v3 is ready** at its foot.

<a id="the-tools-thread"></a>

### The app's thread

The panel is the app's thread: one per app, kept in this Hewn. In it are what you said, what the intake answered, and each build with the version it made, in order. It's the same in every tab and on every device you sign in on, and after Hewn restarts.

- Each day starts with its date. A version shows as one line: its number (green, with a square dot, on the one in use), what it changed, and **Details**.
- A build runs in the thread, then says **v4 is ready** there, with **Reload** and **Undo**. The box stays under it: a message you send while it builds asks for a change after it.
- The intake knows the changes still on their way to the app, so it builds on them: yours by what you asked, an agent's only by the agent's name.
- A message goes on from the conversation since the last build. The chat also reads the thread's last 20 entries before that conversation, the same ones a build of yours gets, so you don't explain the app again.
- A build you ask for gets the conversation that asked for it, and the thread's last 20 entries before that conversation: your messages, the intake's replies, and each change asked for, with who asked and how it went. Your own changes come with what you asked, and an agent's change shows only that the agent asked and how it went, never its words. So does your **Ask builder to fix** on an agent's change: what you typed for the fix is there as your message. From a conversation in a panel (a fix, held work, or one picked up from a version), only your messages go, not the intake's replies. So "like the last one" is there for the builder. An entry older than that isn't sent, but it stays in the thread for you. A change an agent asks for gets none of it.
- **Start over** sets the conversation aside, once you confirm: it stays in the thread, and your next message starts a new one.
- Text you type and don't send stays in that tab.
- One reply at a time: while a reply is on its way, in this tab or another, **Send** is **Stop**, and **Build** waits until it comes.
- A reply on its way goes on if you reload or close the tab, and shows in the thread when it comes. **Stop** stops it, and your message goes back in the box.
- The thread keeps its newest 1,000 entries: past that, the oldest go.
- The thread stays in this Hewn: an app you [share](sharing.md), as a file or a link, carries none of it. **Delete** keeps it, so an app you restore has its thread back. **Delete forever** deletes it with the app.
- Opened on new widgets, held work or a failed build (**Ask builder to fix**), only that conversation is in the panel. Once you build from it, that conversation and its build go into the thread, where they happened.
- A change an [agent](agents.md) asked for goes into the thread too, also one it made with its own files: **Claude Code asked**, with what it asked, then its build. An **Ask builder to fix** shows the same way, with what you sent. So does a **Polish** made before Hewn 0.5.
- Such a change doesn't end a conversation you're in: it shows where it happened, and your next message goes on from what you'd said before it.
- Retrying a build adds nothing: the build's line says how the retry went. Official Apps updates, quick changes (a rename, a new icon) and going back to an earlier version stay out of the thread. The app's [versions](#versions) list them.

An app made before Hewn 0.5 starts its thread with the conversations its versions kept.

The proposal is a short brief: what changes, what must keep working, what you decided. The builder must keep existing operations working, and a version that breaks one fails its checks.

A change can build a [connection](connections.md) first, then wait for it. It can't build a separate new app (say, a Weather app this one would read): the chat says so and offers **Start it in New app**, which opens New with that app's draft in the box, to send when you're ready. Back in the app's thread, the note says once the new app is built: send a message and the change goes on, with the new app to use. A conversation outside the thread (one on held work or a failed build, or picked up from an earlier build) says instead to ask for the change again once the new app is built.

Changes to one app take turns: a second one waits, then starts from whatever version the first leaves. An agent's change waiting for approval doesn't hold the next one up.

Text put in the box for you (what failed, why a build failed) waits for you to send it. An app without a page shows its operations as forms, and **Give it a proper page** asks for one. Some changes need no builder (another model [tier](models.md#tiers), a widget deleted, **Allow** on a blocked site, sample data you write yourself) and are live at once. One at a time: while one is on its way, a second is refused until the first is done, so try it again then. One that fails has no **Retry**: make the same change again (it says which). A widget you delete leaves Home when the version without it goes live, so one whose deletion fails stays where it was.

A change an agent makes, or asks Hewn's builder for, waits for [your approval](#your-approval).

## Instructions

Standing rules the builder reads on every build: for every app ("Swedish copy in every page") or one ("keep it to a single page"). Tell the intake a rule while you talk and it proposes it under its reply. Press **Keep** to save it, or **Not now**. A rule you ask it to drop works the same way, with **Remove**. A saved rule shows **Undo**.

Edit them, one rule per line, in Settings › AI › **Instructions for building** and an app's Info › **Instructions**. Each build records the instructions it ran with. An agent that writes an app itself gets them in its pack.

## When a build fails

The build says why (a failing test, an invalid manifest, an error on its page, with a screenshot), with its log open. An app you already had keeps running its version.

- **Ask builder to fix** opens the change panel (for a new app, New) with why it failed in the box. Add to it or cut it, then send it. It can't once you've discarded the build, or once the app has another version: ask for the change again then.
- What you send, and **Retry**, carry on from the build's files for a day after it failed, with the failure as context, so they take a fraction of the first attempt. A build you stopped carries on too.
- A build gets up to three attempts on its own (Settings › AI › Build attempts).
- **Discard** puts a failed build aside: it leaves the Inbox, and Activity keeps it.
- A retried build's card says by which build and how that went.

An attempt has no time limit. A builder that does nothing for 15 minutes (no output, no file written) is resumed where it was. One that never starts fails the attempt. `builderIdleMinutes` in `platform.json` changes the 15.

![A failed build: 1 of 3 tests didn't pass, the test that failed, the Conversation and Spec agreed expanders, Ask builder to fix, Retry and Discard, and the log open below with what the test expected and what it got](images/build-failed.png)

A host's builder can **pause** a build with its work kept, for example once it has used its allowance. It waits in the Inbox with **Continue** and **Stop**, and changes to that app queue behind it. Only you can continue it.

![A paused change to Plant Care: the host's note that it has used its allowance and its work is kept, with Continue and Stop](images/build-paused.png)

If the builder can't work (signed out, out of usage), the build stops instead of retrying. Sign it in again (`hewn builder sign-in claude`, `codex login` or `opencode auth login`), then retry.

A new app that failed or was cancelled doesn't keep its name: ask again and the new build takes it.

## Versions

Every change is a new version, and your data moves forward with it. The last two are on Info, and **All N versions** opens the list of every one. **Restore…** on a version makes it active again, data kept, unless a newer version changed the data in a way the older code can't read.

A version's page has its conversation, spec, log and **Files**: **Changes** as diffs against the version before, and **Source** for every file. **Continue from here** opens a change with that conversation, so you don't explain the app again.

![A version's Files: what changed since the version before, as a diff with both line numbers](images/version-files.png)

Operations are versioned too (`list_runs@1`). A breaking change adds `list_runs@2` next to the old one, so whatever uses `@1` keeps working.

<a id="deleting-a-tool"></a>

## Deleting an app

**Delete…** removes an app from Hewn and your agents but keeps its data. Its schedules stop until you restore it, with no notices about them meanwhile. In Settings › Data › Deleted apps:

- **Restore** brings it back, and its schedules run again.
- **Delete forever…** deletes its code, versions, data, logs and secrets, which only a [backup](data.md#backups) brings back. You type its id to confirm, as for **Start over**. It also takes the app off Home, so one installed again under its id starts with nothing there.

Its name is free meanwhile: install it again, and the new one takes its name.

- One installed from Official Apps is found by the apps that need it, which ask you again before they call it.
- A folder whose `app.json` names the deleted app's id is refused by `hewn install <dir>` until you restore it or delete it forever.
- Restore puts the deleted app back beside the new one under a free name ("Notion 2"), and the apps that call the new one stay with it.
- While no copy is installed, an app that needs it names the copy you deleted last, with **Restore**. What you allowed for that copy counts again once it's back.
- An app that works with it but doesn't need it (Daily Brief with Garmin Trend) says on Info that it was deleted, with **Restore**, and runs without it meanwhile. It says so only when you had allowed it to use the deleted one.

## From the terminal

```
hewn status [--json]           apps, and whether Hewn is idle
hewn watch [buildId]           follow a build live
hewn feedback [--days N]       how recent builds worked out (--json for the data)
hewn review                    changes from agents that wait for you
hewn review approve <buildId> [--yes]  allow one (its id starts the line that names each change in hewn review); asks before allowing a change that asks for access (--yes skips the question)
hewn rollback <id> [version]   an earlier version, active again
hewn restore <id>              bring back a deleted app
hewn purge <id>                delete a deleted app forever
hewn install <dir | file | url>  install an app from a folder, or a file or link someone shared
hewn share <id>                an app as a file to give someone (see Sharing apps)
hewn data reset <id>           Start over: empty an app's data, keep the app
```

`hewn rollback` counts an app's versions as Hewn does, from v1 at its install, not as its chips do. An installed app or a fork can show another number, so take the one at the end of the version's page address in **Versions** › **Details** (`#/c/<id>/v/<N>`). Without a version, it goes back one.

With `--json`, `hewn status` lists the apps as `apps`, and has the apps' process as `supervisor.appsPid` and `supervisor.appsRestarts`. `hewn feedback --json` names each build's app as `appId`. Until 0.6.0 each one is there under its old name too, with the same value: `tools`, `toolsPid`, `toolsRestarts` and `capabilityId`.

To read or write an app's code yourself, see [Writing apps](writing-apps.md).
