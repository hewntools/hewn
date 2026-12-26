# Building tools

You don't write tools by hand. You ask for one in plain words, and an AI agent writes it: the coding agent you already work in (Claude Code, Codex, OpenCode), in a folder of its own, or Hewn's own builder, from a conversation in the web client. Either way Hewn checks the tool before it goes live, and a tool an agent makes waits for your approval, unless you've put that agent on [Full auto](#your-approval).

![An agent writes a tool itself: 1, you ask Claude Code for a reading list in Hewn. 2, it takes the pack, a bundle of your rules and descriptions of your other tools. 3, it writes the tool in its own folder. 4, it asks Hewn to check its work until it passes: the tests, and screenshots at 1280 and 390 px, light and dark. 5, it submits. 6, Hewn checks it again (24 of 24 tests pass, migrations validated) and you approve it. 7, Reading List v1 is live.](images/diagrams/agent-build.png)

## Tools an agent writes itself

Ask the agent you're working with:

> Make me a reading list in Hewn.

An agent can write the tool in its own folder and hand it to Hewn, instead of asking [Hewn's builder](#asking-hewns-builder): Claude Code in a repo of yours, say, or an agent on another computer.

It needs the **Make** [scope](agents.md#what-agents-can-do) for a new tool, **Change** for a change, and the Skill **build a Hewn tool** ([below](#the-skill)). Hewn checks its work exactly as it checks its own builder's, so the agent never decides what goes live.

Three steps:

1. **The pack** (`capabilities_pack`): what Hewn's builder would find in its workspace, besides your request.
   - Your [instructions for building](#instructions), your other tools' contracts and looks (only tools the agent may see), and Hewn's design system.
   - For a change, the tool's current files and its schedules.
   - Never your conversations with Hewn or your data.

   An agent with a shell downloads it as a zip (the link is made inside its signed-in call and works once, for 10 minutes); one without reads it a page at a time.

2. **The check** (`capabilities_check`), as often as it likes, up to 30 an hour: the checks a build gets, with what failed and screenshots at 1280 and 390 px, light and dark. Nothing goes live. Migrations run on a copy of your data only once it submits.

3. **The submission** (`capabilities_submit`): a build like any other, marked "submitted by" the agent. Once it passes, your builder reads its code ([below](#what-the-code-does)), and it waits for [your approval](#your-approval).

### The Skill

The Skill **build a Hewn tool** is the brief Hewn's own builder works from, with these three steps in place of its folder. To get it:

- An agent you [set up from Hewn](agents.md#claude-code-codex-and-opencode-on-the-same-machine) has it already.
- Any connected agent finds it through `hewn_docs`.
- Any agent that reads Agent Skills can install it with `npx skills add hewntools/hewn`.
- Its source is on [GitHub](https://github.com/hewntools/hewn/tree/main/skills/build-a-hewn-tool).
- It's also at `<your Hewn>/_platform/skills/build-a-hewn-tool/SKILL.md`, and in the npm package (`dist/skills/`).

### What a submission may carry

The tool's own files only. Files a tool never keeps (a builder's settings such as `.claude/`, `CLAUDE.md` or `AGENTS.md`, other dotfiles, the pack's files, screenshots) are refused with the rule named, never dropped quietly. Limits: 5 MB of files, 8 MB as sent (base64 adds about a third, so send text files as text). A change is refused while another change to the tool is on its way, or if the tool has moved on since the pack.

If one of the keys you stored in Hewn turns up in a tool an agent hands over or asks for (or in your own build of its work), the build fails, and the agent can't build or hand over anything more until you've looked:

- The Inbox names the agent, the tool and the key, and **Let it build again** lifts it. Until then your own changes to work it had a hand in wait too.
- Change that key where you got it: a key turning up there can be how an agent confirms a guess.
- The agent is told only that a file held one of your keys, and then that you need to look. Where it was is in the builder's log on the build's page, for you.

An agent also starts at most 30 builds and hand-overs an hour.

### What the code does

Once a tool an agent wrote itself passes its checks, the agent that builds your tools reads its code, as for a [tool from a file](sharing.md#installing-a-tool-someone-shared), and says what it does with your data. Its card has that in a section of its own, **What the code does**, folded to one row: who read it and when, and how many warnings it found, or **All clear** (**Read in part** when it left files out, with how many). **Show** opens it: what the tool does, what it keeps and where data goes, and each warning with why. It stays open until you reload the page.

- The reading is yours: the agent that wrote the tool never sees it.
- A read that fails, or **Reading code: When I ask** in Settings › AI ([models](models.md#building-tools)), leaves the card saying the code wasn't read, with **Read the code**. Either way nothing waits on it.
- Once it's live, its build's page shows the reading too, with **Read the code** if the code wasn't read.

### Your approval

A new tool an agent makes, or its change to one you have, waits for you once it passes its checks (the [Inbox](using-hewn.md#the-inbox), or `hewn review`) while the agent is on **Checking required**, whether the agent wrote it or asked Hewn's builder. On **Full auto**, only what asks for new access or a new setting waits (below). Its card shows:

- any **warnings** its checks found ([The build](#the-build)), always in view: its file and line open the file there. A check that finds worse (a key, say) fails the build, so nothing waiting for you has one
- for a tool the agent wrote itself, [What the code does](#what-the-code-does)
- what it adds, what else changes, the screen after the change (desktop and phone, light and dark), and the files it changes, which open in a wide sheet, as a tool's source code does before you install it

**Allow** makes it live; **Don't allow** leaves the tool as it is. Opening the tool shows the card too.

One **Allow** does it all. The card has the rows the tool's **Allow** sheet has: under **Fill in**, what it needs a value for; under **It wants to**, what it may do.

- A row for each host, other tool's operation (what it does there) and model (its tier, about what a call costs) it asks for, each with a switch, on. Switch one off and it's a no, as on the Allow sheet: it goes live without it, and won't run until you allow it on its Info page.
- A host that comes from a setting reads as the setting's value gives it, as you type it, and an address on your own network says so. Where a name points isn't looked up.
- A field for each setting it needs (its suggested value in it) and each key (always empty). Allow waits until they're filled in, then takes them with it, so nothing goes live half set up. A key you've stored is named under It wants to, with no field; a connection's sign-in comes after Allow.
- Allow gives what's switched on and sets the values in the same step as the version goes live: if that fails, nothing is given or set.
- Beside **Allow**, a warning says what won't work: a switch you turned off ("won't run until you allow it to reach …"; for a change to a tool you use, "stops working until": a tool that isn't ready takes no calls), or a field still empty, which is why Allow waits. After Allow, a tool that's live but not ready says on its build page what it still needs, in one line ("Allow api.example.com and add the API token."), with **Allow…** to give it. A connection's says **Set up…**.
- Anything you said no to on the version it replaces, and the card doesn't name, stays said no to.
- To take access back later, use the tool's Info page. A change you make yourself goes live at once, and what it asks for is on the tool's **Allow** sheet. That sheet opens on the build's page once it's live. If you've left the page by then, it doesn't open, and the tool's Info page has it.

**Try it** (when it has a screen), the play tile at the start of its row and the screenshots open a preview of that screen in a new tab, marked with the version it would be, on the tool's sample data, never yours, to use before you decide. A tool without sample data starts empty, and the card says so.

- What you do in the preview stays there.
- The tool's code reaches nothing else: no sites, other tools or model. Settings and keys it needs are stand-ins.
- No schedule runs on it.
- It goes when you decide or after an hour, whichever comes first.

With warnings, **Ask builder to fix** opens the tool's Change drawer (for a new tool, the New page) with them in the box, Hewn's and the reading's. Add to it and send: what you build from it is made on that tool's or change's own files, then comes back to the card for you to allow.

Each agent has one of two modes, on its sheet on Agents (**New tools and changes**):

- **Checking required** (the default): everything it makes or changes waits for you, as above.
- **Full auto**: it goes live once the automated checks pass, with warnings too (they stay in the build's log). New access (a host, a key, another tool's operations, a model) and new settings still wait for you, on the same card, which says what it asks for.

In both, a check that fails fails the build, and what a tool asks for still needs your grant. Your Retry, Continue or **Ask builder to fix** on an agent's failed build counts as that agent's build, and follows its mode.

## Asking Hewn's builder

In the web client: the **New** tile on Home, or press `n`. Describe it:

> A habit tracker. Ask me each evening which habits I did, and show the streak.

Paste or drop a screenshot, a sketch, a script to port or data to import, or use **Attach**: up to 5 images and text files up to 256 KB each, per message. They go to the intake and the builder, and stay with the build.

The agent that [builds your tools](concepts.md#hewns-two-jobs) (Settings › AI) first talks it through. Each question comes with the default it would assume, so "ok" answers them all; **Draft now** skips ahead with those assumptions. Where the row under the box (**Attach**, **Draft now**, the model, **Send**) doesn't fit on one line, as in a tool's change panel or on a phone, it goes on to a second.

Then it proposes a **spec**: a short brief of what the tool is for, what it keeps, what you decided, what it needs (its [grants](concepts.md#grants)) and how it should feel, plus any [widgets](using-hewn.md#home) or [schedules](concepts.md#schedules). The builder designs the operations and the screen from it and from your words; **Show brief** has the whole brief.

A big request can become a few small tools; untick the ones you don't want. Reply to change it, or press **Build**.

![A spec proposal for one tool, Bike Care, under the request and the intake's reply: what it's for, that it needs api.open-meteo.com, what it keeps and what's decided, a weekly schedule to approve and a widget, with Keep talking and Build 1 tool; the box below has Attach](images/spec-proposal.png)

On New, the conversation stays where you left it in that browser tab, unsent text and last proposal included, until you build or start another with **+ New**. Opening the box with text already in it starts a new one. A tool's own conversation is its [thread](#the-tools-thread), kept in Hewn. While the intake answers, **Send** is a stop button.

You can ask the box about Hewn too ("can a tool read my calendar?"): it answers from these docs, and says when they don't cover it. Anything Hewn doesn't build (a browser extension, say) gets a line saying so.

On Claude Code the intake can also open a page you paste in and search the web, to check a service you mention: whether it exists and what it offers. Those are the only tools it has there. It reaches the internet only through Hewn, and only public sites, never your machine (Hewn itself included) or your network: see [What's protected](threat-model.md#whats-protected).

An agent can ask Hewn's builder too, instead of writing the tool itself. It waits for [your approval](#your-approval) the same way.

## The build

The builder (Claude Code, Codex or OpenCode on your machine, in a [sandbox](threat-model.md#the-builder), on however it's signed in) writes the tool from the spec and, for a tool you asked for in the chat, your conversation: where they differ, what you said wins, within your [instructions](#instructions) and Hewn's rules.

The screen gets the most care. The builder works out when you'll open the tool and what you want to see first, and puts that big at the top.

A new screen gets a look of its own: a palette from its subject (green for plants, purple for sleep) on a neutral page, its own type and layout, and your data drawn as a picture (a timeline, a ring) rather than a form. It records the look in `ui/look.json`; a change keeps it unless you ask.

It also gets your other tools' colours and looks, so the new one looks clearly different, and a tool whose subject has no colour gets a hue well away from the others on Home. It draws the tool's icon first, so Home shows it while it builds, and while a tool an agent made waits for your approval. And it gets each tool's operations, so it can build on them (a Weekly Review reading Running Log's runs) instead of keeping copies. What another tool's maker wrote (its name, purpose, descriptions and look) comes quoted, as that maker's words, never as instructions; the same goes for the intake, which reads your tools' names and purposes and the manifest of the one you're changing.

As it works, its `check` tool runs Hewn's checks without making anything live, and shows it its screen on a desktop and a phone, light and dark, with problems measured on it (overflow, cut-off text, overlaps). It fixes them and checks again, up to 10 times an attempt; the build's log shows each check.

Then Hewn:

1. checks the manifest and the contracts
2. **looks for keys** in its files (not its npm packages):
   - Anything shaped like a key (an API key, a GitHub, Slack or AWS token, a JWT, a private key) fails it, and so does one of the keys you stored in Hewn (never your settings).
   - A long random string is a warning, since a hash looks the same.
   - Each is named by its file and line, never by what it says. A build only says one of your keys is there, since agents may read builds; the builder's log on the build's page says where, and your own builder's check tells it, to take it out.
3. **checks its npm packages**, if any, against the npm registry's advisories: a known vulnerability at high or critical fails it, naming the package. One below that, or advisories the registry couldn't be asked for, is a warning.
4. runs the tool's tests, and its database migrations on a copy of your data, checking that **no row of your data goes missing**. If one would, the build stops before it goes live and says what would have been lost ("2 rows of runs would have been lost"). An agent's own check, which never sees your data, does this on the old version filled with its sample data. The tool's reads are also compared before and after; one that returns more than 500,000 values isn't compared (the build's log says so), so on a very big tool only the rows themselves are checked.
5. **tries unusual inputs:** on the tool's sample data (never yours), it calls each operation with inputs it accepts (empty, very long, null, emoji, 0 and -1). A crash, an answer in a shape it didn't promise, or a read that adds or removes rows when asked twice stops the build, naming the operation and the input.
6. renders its screen, empty and with [sample data](sharing.md#sample-data) (a new tool with a screen needs some), on a desktop and a phone, and checks it loads without errors
7. for a new tool with a screen, has the builder take a second look (below)
8. makes it live if all of that passes

**Nothing goes out to the internet** during any of these checks. A site its code tries to reach in its tests, on its sample data or on its screen (never on the copy of your data) that it doesn't name among its hosts is a warning, naming the site and what tried it. It never fails the tool, since a site it isn't allowed is refused when it runs anyway (at most 20 sites are named).

A **warning** is something worth your look that doesn't fail the tool. A tool waiting for [your approval](#your-approval) shows each one on its card.

**The second look.** On full-page screenshots with sample data, desktop and phone, light and dark, two passes (a build's page shows them as *Reviewing the design* and *Fixing details*):

- **Critique:** the builder lists the five biggest problems a demanding designer would see, against what you asked and your other tools, and fixes them.
- **Craft:** fresh screenshots with Hewn's measurements; it fixes those without redesigning.

Each pass goes through the checks again, with a second try. If it still fails, the build fails like any other: **Retry** builds it again, or **Ask builder to fix** puts why it failed in the box for you to send. Changes and installs don't get a second look; [Polish](#polishing-a-tool) gives one to a tool you have.

**Settings › AI › Second look for new tools** sets which passes a new tool gets: **Critique and craft** (both, the default), **Critique only** or **Off** ([Models](models.md#building-tools)). A Polish always gets both.

Who made a tool decides what it gets and when it goes live:

| Made by | Hewn's checks | Its code read for you | Second look | Goes live |
| --- | --- | --- | --- | --- |
| You, asking Hewn's builder | yes | no | a new tool with a screen | right after the checks |
| An agent, asking Hewn's builder | yes | no | a new tool with a screen | once [you approve it](#your-approval); on Full auto, right after the checks |
| An agent, [writing it itself](#tools-an-agent-writes-itself) | yes | [by your builder](#what-the-code-does) | no | once [you approve it](#your-approval); on Full auto, right after the checks |
| Someone else, as a [file or link](sharing.md#installing-a-tool-someone-shared) | yes, with no builder | by your builder | no | when you install it |
| Hewn, as [one of its own tools](sharing.md#official-tools) | yes, with no builder | by Hewn, already | no | when you install it |

Changes get the checks but no second look. Whoever made a tool, what it asks for (a host, a key, a model, another tool) waits for you; on Full auto, a new tool or change that asks for it waits too.

A build takes a few minutes; the second look adds about as much again, in time and builder usage. Builds show in [Activity](using-hewn.md#activity) and the Inbox while they run. The build page keeps **Spec agreed**, the **Conversation** and the builder's log, with the version, for the tool's life.

![Activity › Builds: a change to Reading List in progress (spec done, code being written, tests and you still to come), a failed change to Plant Log with Retry, and earlier builds with their versions](images/build-in-progress.png)

Once it's live, the tool may still need you: it isn't ready until you authorize its [grants](concepts.md#grants) (**Allowed to** on its Info, and the Inbox). A setting may come with a suggested value in its field; nothing is saved until you save.

Within a week of a build, the tool asks once: **Got what you asked for?** **Not quite** opens a change. A tool you installed doesn't ask, as no builder made it for you. Answers stay in your Hewn. `hewn feedback` lists recent builds with your answers and how they worked out (retried, fixed within a day, restored, deleted).

## Changing a tool

**Change…** (the tool's bar, its menu, or Info's **Change it** box) opens a panel next to the tool. The tool keeps running while the change builds; then **Reload** shows the new version and **Undo** goes back. The page never reloads by itself. Come back to its tab while the change builds and only the panel catches up, so what's on the tool's screen stays. A change made elsewhere shows **v3 is ready** at its foot.

### The tool's thread

The panel is the tool's thread: one per tool, kept in this Hewn. In it are what you said, what the intake answered, and each build with the version it made, in order. It's the same in every tab and on every device you sign in on, and after Hewn restarts.

- Each day starts with its date. A version shows as one line, **v3 · live** on the one in use, with **Details**.
- A build runs in the thread, then says **v4 is ready** there, with **Reload** and **Undo**. The box stays under it: a message you send while it builds asks for a change after it.
- The intake knows the changes still on their way to the tool, so it builds on them: yours by what you asked, an agent's only by the agent's name, never its words.
- A message goes on from the conversation since the last build. The chat also reads the thread's last 20 entries before that conversation, the same ones a build of yours gets, so you don't explain the tool again.
- A build you ask for gets the conversation that asked for it, and the thread's last 20 entries before that conversation: your messages, the intake's replies, and each change asked for, with who asked and how it went. Your own changes come with what you asked; an agent's change shows only that the agent asked and how it went, never its words. So does your **Ask builder to fix** on an agent's change: what you typed for the fix is there as your message. From a conversation in a panel (a Polish, a fix, held work, or one picked up from a version), only your messages go, not the intake's replies. So "like the last one" is there for the builder. An entry older than that isn't sent; it stays in the thread for you. A change an agent asks for gets none of it.
- **Start over** sets the conversation aside, once you confirm: it stays in the thread, and your next message starts a new one.
- Text you type and don't send stays in that tab.
- One reply at a time: while a reply is on its way, in this tab or another, **Send** is **Stop**, and **Build** waits until it comes.
- A reply on its way goes on if you reload or close the tab, and shows in the thread when it comes. **Stop** stops it, and your message goes back in the box.
- The thread keeps its newest 1,000 entries: past that, the oldest go.
- The thread stays in this Hewn: a tool you [share](sharing.md), as a file or a link, carries none of it. **Delete** keeps it, so a tool you restore has its thread back. **Delete forever** deletes it with the tool.
- Opened on a Polish, new widgets, held work or a failed build (**Ask builder to fix**), only that conversation is in the panel. Once you build from it, that conversation and its build go into the thread, where they happened.
- A change an [agent](agents.md) asked for goes into the thread too, also one it made with its own files: **Claude Code asked**, with what it asked, then its build. A **Polish** and an **Ask builder to fix** show the same way, with what you sent.
- Such a change doesn't end a conversation you're in: it shows where it happened, and your next message goes on from what you'd said before it.
- Retrying a build adds nothing: the build's line says how the retry went. Official Tools updates, quick changes (a rename, a new icon) and going back to an earlier version stay out of the thread; the tool's [versions](#versions) list them.

A tool made before Hewn 0.5 starts its thread with the conversations its versions kept.

The proposal is a short brief: what changes, what must keep working, what you decided. The builder must keep existing operations working; Hewn's checks refuse a version that breaks one.

A change can build a [connection](connections.md) first, then wait for it. It can't build a separate new tool (say, a Weather tool this one would read): the chat says so and offers **Start it in New tool**, which opens New with that tool's draft in the box, to send when you're ready. Back in the tool's thread, the note says once the new tool is built: send a message and the change goes on, with the new tool to use. A conversation outside the thread (one on held work or a failed build, or picked up from an earlier build) says instead to ask for the change again once the new tool is built.

Changes to one tool take turns: a second one waits, then starts from whatever version the first leaves. An agent's change waiting for approval doesn't hold the next one up.

Text Hewn puts in the box for you ("Polish it.", what failed, why a build failed) waits for you to send it. A tool without a screen shows its operations as forms; **Give it a proper screen** asks for one. Some changes need no builder (another model [tier](models.md#tiers), a widget deleted, **Allow** on a blocked site, sample data you write yourself) and are live at once. One at a time: while one is on its way, a second is refused until the first is done, so try it again then. One that fails has no **Retry**: make the same change again (it says which). A widget you delete leaves Home when the version without it goes live, so one whose deletion fails stays where it was.

A change an agent makes, or asks Hewn's builder for, waits for [your approval](#your-approval).

## Polishing a tool

**Polish…**, in the menu of a tool with a screen, gives a tool you have the [second look](#the-build) a new tool gets. It's for tools built before 0.4.10. The tool keeps what it does and its character (concept, colour, palette), though a tinted page turns neutral.

It opens the change panel with "Polish it." in the box: add what you'd like ("the count should lead") and send. The intake proposes a **Polish**; **Build polish** starts it. Ask for something that changes what the tool does and you get a change instead. The builder gets your past conversations about the tool (kept since 0.4.6), with this one last.

A tool without sample data gets some first. A Polish takes about as long as a new tool's second look.

**Show the builder my own data**, off unless you tick it, puts a copy of your entries in the screenshots instead of sample data. The builder's model then sees them; it's told to keep them out of the tool's files, and your data isn't touched.

If a pass fails, nothing goes live and the tool stays as it was: **Retry** polishes it again, or **Ask builder to fix** puts why it failed in the box for you to send. Only you can start a Polish: it costs more than a change, and the choice about your data is yours.

## Instructions

Standing rules the builder reads on every build: for every tool ("Swedish copy in every screen") or one ("keep it to a single screen"). Tell the intake a rule while you talk and it proposes it under its reply. Press **Keep** to save it, or **Not now**; nothing is saved until you press Keep. A rule you ask it to drop works the same way, with **Remove**. A saved rule shows **Undo**.

Edit them, one rule per line, in Settings › AI › **Instructions for building** and a tool's Info › **Instructions**. Each build records the instructions it ran with. An agent that writes a tool itself gets them in its pack.

## When a build fails

The build says why (a failing test, an invalid manifest, an error on its screen, with a screenshot), with its log open. A tool you already had keeps running its version.

- **Ask builder to fix** opens the change panel (for a new tool, New) with why it failed in the box. Add to it or cut it; nothing starts until you send it. It can't once you've discarded the build, or once the tool has another version: ask for the change again then.
- What you send, and **Retry**, carry on from the build's files for a day after it failed, with the failure as context, so they take a fraction of the first attempt. A Polish carries on the same way. A build you stopped carries on too.
- A build gets up to three attempts on its own (Settings › AI › Build attempts).
- **Discard** puts a failed build aside: it leaves the Inbox, Activity keeps it, nothing about the tool changes.
- A retried build's card says by which build and how that went.

An attempt has no time limit. A builder that does nothing for 15 minutes (no output, no file written) is resumed where it was; one that never starts fails the attempt. `builderIdleMinutes` in `platform.json` changes the 15.

![A failed build: 1 of 3 tests didn't pass, the test that failed, the Conversation and Spec agreed expanders, Ask builder to fix, Retry and Discard, and the log open below with what the test expected and what it got](images/build-failed.png)

A host's builder can **pause** a build with its work kept, for example once it has used its allowance. It waits in the Inbox with **Continue** and **Stop**, and changes to that tool queue behind it. Only you can continue it.

![A paused change to Plant Care: the host's note that it has used its allowance and its work is kept, with Continue and Stop](images/build-paused.png)

If the builder can't work (signed out, out of usage), Hewn stops instead of retrying. Sign it in again (`hewn builder sign-in claude`, `codex login` or `opencode auth login`), then retry.

A new tool that failed or was cancelled doesn't keep its name: ask again and the new build takes it.

## Versions

Every change is a new version, and your data moves forward with it. Info shows the last two; **All versions** lists every one. **Restore…** on a version makes it active again, data kept, unless a newer version changed the data in a way the older code can't read.

A version's page has its conversation, spec, log and **Files**: **Changes** as diffs against the version before, and **Source** for every file. **Continue from here** opens a change with that conversation, so you don't explain the tool again.

![A version's Files: what changed since the version before, as a diff with both line numbers](images/version-files.png)

Operations are versioned too (`list_runs@1`). A breaking change adds `list_runs@2` next to the old one, so whatever uses `@1` keeps working.

## Deleting a tool

**Delete…** removes a tool from Hewn and your agents but keeps its data. Its schedules stop until you restore it, with no notices about them meanwhile. Settings › Data › Deleted tools can **Restore** it (its schedules run again), or **Delete forever** (code, versions, data, logs and secrets; only a [backup](data.md#backups) brings it back). Its name is free meanwhile: install it again, and the new one takes its name. One installed from Official Tools is found by the tools that need it, which ask you again before they call it. Restore puts the deleted tool back beside it, with the same name, and the tools that call the new one stay with it.

## From the terminal

```
hewn status [--json]           tools, and whether Hewn is idle
hewn watch [buildId]           follow a build live
hewn feedback [--days N]       how recent builds worked out (--json for the data)
hewn review                    agents' changes waiting for you
hewn rollback <id> [version]   an earlier version, active again
hewn restore <id>              bring back a deleted tool
hewn purge <id>                delete a deleted tool forever
hewn install <dir | file | url>  install a tool from a folder, or a file or link someone shared
hewn share <id>                a tool as a file to give someone (see Sharing tools)
hewn data reset <id>           Start over: empty a tool's data, keep the tool
```

To read or write a tool's code yourself, see [Writing tools](capabilities.md).
