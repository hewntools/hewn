# The web client

`hewn open` opens Hewn in your browser, signed in; `hewn open <tool>` opens it at that tool's page. Hewn's web client runs only on the machine Hewn runs on, unless you've set up [a public URL](remote-access.md).

The top bar has Search, **Home · Agents · Connections · Settings**, and the **Inbox** on the right.

## Pages and sheets

What you change in a page's sheet shows on the page once the sheet closes. If you've already gone on to another page, that page is left as it is. If you leave and come back before the change is saved (a backup still running, say), open the page again to see it. A sheet you open meanwhile stays open when the page under it shows the change.

An action that ends on another page, such as a build it starts, a version restored or a tool deleted, takes you there only if you're still where you started it.

The back button at the top left goes to the page you came from, and says where when that's the page above it, such as a tool's name on its Versions. A page you opened from a link, with nothing before it in the tab, goes to the page above it.

Another page opens at its top, wherever the one before it was scrolled to. While a sheet is open on a phone, a drag over it scrolls the sheet, never the page behind it.

## Home

Home holds your tools as icons, and the widgets you've put there, in one grid of columns. How many depends on Edit Home's **Spacing** (below) and the window: at **Between**, the default, three on a phone and seven, ten or thirteen on a wider screen; a window too narrow for them gets as many as fit, so a wider window gets more of them, not bigger ones. A widget is small (2 columns by 2 rows), medium (4 × 2) or large (4 × 4), and lines up with the tools around it; a widget its tool draws can also be a strip (2 × 1). On a phone a medium or large widget covers the row's three tools, and the rows fit it, so two widgets have the gap between two rows of tools between them. Click a tool to open it: its own screen if it has one, otherwise its [operations](concepts.md#tools) as forms. A tool with a dot opens what the dot is about instead: a failed build's page (with a link to the tool), or what it waits for you on. The **New** tile asks for a new tool ([Building tools](building-tools.md)), or installs one ([below](#official-tools)).

![Home with seven tools as icons (Running Log, Reading List, Habits, Plant Log, Kid Quotes, Aurora Watch, Gift Ideas), Aurora Watch marked as waiting for you, and four widgets below them: today's habits, the book on the nightstand at 79%, a kid quote, and the plants that need water](images/home.png)

Right-click a tool for its menu. On a phone, press and hold it: the menu opens as a sheet from the bottom of the screen, and the hold selects no text.
- On top, the four you use most: **Open**, **Change**, **Info** and **Activity**.
- Then what arranges Home:
  - **← Earlier** and **Later →**: the tile's place on Home, one place at a time (not while Home is in A–Z order, where a tool's place is its name's).
  - **Move to folder**, which lists your folders and **New folder**, or **Move out of folder** for a tool in one.
  - **Edit Home**.
  - **Show on Home**, a switch: turn it off to take the tool off Home. You can still find it by searching, marked *Hidden*, and your agents can still find it as normal. **Undo** on the message that says so, Edit Home's **Hidden** or the same switch on the tool's own page puts it back. If Hewn can't save the change, the tile stays on Home and Hewn says why.
- **Manage** holds the rest, in two parts:
  - **Build:** **Widgets…** (the tool's widgets, each with the sizes it comes in as shapes) and **Versions**.
  - **Name and share:** **Rename**, **Set icon…** (draw a 5×5 glyph and pick its colour, or upload an image), **Share…** (the tool as a file or a link: [Sharing tools](sharing.md)) and **Export data**.
- **Delete…**, at the end.

The tool's own page, its Info page and its versions' pages have the same menu under **•••**. Of what arranges Home it keeps **Show on Home**, which brings back a tool you took off Home. A tool in a folder has no switch there: the line says *In a folder*, and *Home couldn't be read* when Hewn couldn't say. The menu opens at once; **Show on Home** shows its switch a moment later, once Hewn has said whether the tool is on Home, and does nothing until then.

With the keyboard, Shift+F10 opens the menu of the tile you're on. Up and down go from line to line, and a row (the four on top, **← Earlier** and **Later →**) counts as one line; left and right go along a row. The right arrow opens **Manage** or **Move to folder**, and the left arrow goes back.

Right-click a widget for its menu (on a phone, press and hold it):
- On top: **Refresh** (Hewn's loader shows over the widget until it has its answer), **Open**, **Options** (for a widget that takes options, such as which item to show: the same form as when you added it, with a preview) and **Change**.
- Its sizes as a row of shapes, for a widget that comes in more than one: click one to switch.
- **← Earlier** and **Later →**: its place on Home, one place at a time.
- **More**, for its rarer lines:
  - **Redraw in Reading List's own look…** (with its tool's name), on a card widget, one Hewn draws: it opens **Change** with the request already in the box, to have the tool draw the widget itself, in its own look. Change the words if you like; nothing goes until you press **Send**, and the widget keeps its place on Home.
  - **Ask builder to fix this…**, when it couldn't refresh.
- **Remove widget**, at the end.

**Folders** keep tools together on Home. A folder holds tools only, and a tool is in one place.

- **Make one:** drag a tool onto the middle of another and hold it there a moment. The tool under it shows as a folder, ringed; let go, and the folder stands where that tool was, with both in it and its name ready to type. Without dragging: right-click a tool, choose **Move to folder**, then **New folder**.
- **Put a tool in:** drag it onto the folder's middle, hold until the folder grows and is ringed, and let go. Or **Move to folder** in the tool's menu, then the folder.
- **Open it:** click the folder. It grows out of its tile over Home, its tools as far apart as Home's **Spacing** sets them; a click outside it, or Esc, closes it, and it shrinks back into its tile. With your system set to reduce motion, it opens and closes at once.
- **Take a tool out:** drag it out of the open folder. Past the folder's edge the folder closes and the tool is on Home: let go where you want it. Or **Move out of folder** in the tool's menu.
- **Put its tools in order:** in the open folder, drag a tool before or after another. Or use **← Earlier** and **Later →** in a tool's menu, one place at a time.
- **On a phone** the dragging is done in Edit Home, where a hold lifts a tile; a folder opens there with a tap. The menus work outside Edit Home. To get there with a tool in hand, hold it until its menu comes up, then move your finger (**Edit Home**, below). Typing a folder's name leaves Home as it is: the page doesn't zoom in, here or in any of Hewn's boxes.
- A folder's tile shows its first four tools small, in the folder's order, and carries a badge when one of its tools needs you or its last build failed.
- An open folder shows up to four tools in a row, three on a phone. A name too long for one line takes two, and the folder keeps room under it.
- Right-click the folder to **Open** it, **Rename** it, move it one place with **← Earlier** or **Later →** (in My order), use **Edit Home** (not there while Edit Home is open), or **Remove folder**, which puts its tools back on Home where the folder was. A folder left without a tool goes away by itself.
- Search finds a folder's tools by the folder's name too, and their rows say the folder.

**Edit Home:** click the faint pencil in the window's bottom right corner, or press `e`. Home leaves room under its last row for the pencil, so scrolled to the end no name is under it. A right-click on Home's empty space, or a press and hold there on a phone, opens Home's own menu: **Add widget**, **New…** and **Edit Home**. While it is open, tools and widgets have no menu, so nothing takes you out of Edit Home before **Done**; with the keyboard, Shift+F10 on a tile offers only **← Earlier** and **Later →**. A folder's menu stays. Then:

- Drag tiles to move them; the others slide out of the way. A widget lifts and follows the pointer, and a dashed gap shows where it will land. On a phone, hold a tile until it lifts, then drag it: a dashed gap shows where it will land. Outside Edit Home a hold opens the tile's menu; move your finger without lifting it, and the menu closes, Edit Home opens and the tile follows your finger. Let go where you want it, then tap **Done**. A swipe still scrolls Home, and a lifted tile held at the top or bottom of the screen scrolls it too. Without dragging: a tile's menu has **← Earlier** and **Later →**, one place at a time. In Edit Home, Shift+F10 on the tile opens it. On a phone, open that menu outside Edit Home (press and hold the tile): in Edit Home a hold lifts the tile.
- **My order** or **A–Z** sets how your tools are ordered. With **A–Z** they stay in alphabetical order, and a new tool lands in its place. A folder stands among the tools by its name. Widgets stay where they are, and you can still drag a widget. A tool can't be moved to another place, but you can still drag it onto a tool or a folder to put it in a folder, and out of an open folder. **My order** puts your tools back in your own order, as you had them before A–Z, with tools new since at the end, and tools move again. Hewn keeps your own order while A–Z is on.
- Drag a widget's bottom right corner to resize it: an outline snaps to the sizes the widget comes in. The tag under the widget shows its size as a shape; tap it to pick another. A widget that comes in one size has no corner to drag, and a tap on its tag does nothing. × removes the widget.
- **Spacing** sets how roomy Home is: **Spacious** (Home as it was in 0.4.16, with fewer, wider columns), **Between** (the default, halfway) or **Compact** (the most tools in a row). Home changes as you pick, so you can try each one, and your order stays the same. A widget lines up with the tools around it at every spacing: it is drawn larger where the columns are wider. On a phone Spacious and Between have 3 columns, Compact 4.
- × on a tool hides it from Home, and so does dragging the tool onto **Hidden** or into the open drawer of hidden tools: it is ringed while a tool is over it. Search still finds a hidden tool, marked *Hidden*. **Hidden**, with how many are hidden, opens the drawer of hidden tools at the bottom of Home: + on a tool puts it back at the end of Home (in its place with A–Z). With a mouse you can also drag it from the drawer to where you want it. **Close**, Esc or a tap on Home's empty space closes the drawer.
- **+ Add widget** shows one tool's widgets at a time: tap a tool to see its own. Each widget is drawn at each size it comes in, side by side, and a tool's widgets stand one under another. Tap the size you want, of the widget you want, then **Add to Home**. Where the sizes don't fit side by side, as on a phone, swipe them sideways: a small bar under them shows how much more there is.
- **Done** (or Esc) saves.

![Edit Home: an × on every tile and widget, each widget's size as a shape below it and a grip at its corner, and + Add widget, My order and A–Z, Hidden, Spacing and Done at the top](images/edit-home.png)

A widget shows a tool's data at a glance: today's habits, tonight's aurora forecast, a quote. Some are cards Hewn draws from the tool's data; a card that lists things shows as many rows as fit its size and counts the rest (**+3 more**), so a larger size shows more of them. Others the tool draws itself, in its own look, like those of Official Tools (Reading List's book on the nightstand, Plant Log's pots, Aurora Watch's sky tonight): Hewn fills the tool's drawing with its data, and no script a tool wrote runs in a widget. A click on one opens its tool. With the keyboard, Tab reaches a tile first, where Enter opens its tool, then each of the widget's buttons, and a screen reader names each of them. A widget's button (**Add one**, **Done**) runs in one step and the widget redraws with its answer (a label too long for its button ends in …); one that deletes or can't be undone asks first. A widget its tool draws can have parts of its own to click or tap: a tick that checks a habit off, a row that opens the tool at that book, a line that shows more. The part you tapped dims while it runs, and the widget takes no other tap until it has redrawn. In Edit Home a widget takes no taps. It redraws when its tool's data changes: at once after one of its own buttons, and within a few seconds of a change made anywhere else (an agent's call, the tool's own screen, a schedule). Only that tool's widgets redraw (a widget that also shows another tool's data catches up with that one on its timer), and reading data redraws nothing. It also refreshes on its own timer, for what changes without a write, like the date. When it couldn't refresh, it keeps the last view and says how old it is. Under a widget its tool draws, that's a mark with the time: point at it, or reach it with Tab, to see why it couldn't refresh, and click it for the widget's menu, with the reason at the top. A widget that can't be drawn at all says so, with **Ask builder to fix this**.

After you install a tool, the page that says it's ready ends with its widgets, each with **Add to Home…**, which opens Add a widget for it, where you pick its size. Once it's added, the widget shows **On Home**. While the tool has data of its own, each widget shows live.

Home keeps itself up to date while it's open: a tool being built fills in as it goes, and a tool an agent made or changed elsewhere shows up within a few seconds. While its tab is hidden, Home asks for nothing, and with **Home keeps updating** set to a time in Settings › General, neither does a Home nobody has touched for that long (no pointer, key, touch or scroll): it shows **Tap to refresh** (**Click to refresh** with a mouse), which catches up.

## Official Tools

**New** offers, under its box, **Or install**: **Official Tools**, or **A file or a link someone shared** ([Sharing tools](sharing.md#installing-a-tool-someone-shared)).

**Official Tools** ship with Hewn, so they work offline. Each card shows what the tool is for, the tools it needs ("uses GitHub"), the tools it works with but doesn't need ("works with Reading List") and whether you have it. A card for one you don't have has **Install** at its bottom right, which opens the install sheet at once; it's off while a tool it needs isn't installed yet, and pointing at it or tapping it says why, with a link to the tool to install first. The rest of the card opens the tool's page, with its screenshots, light or dark as the page is (a connection has no screen: its card shows its icon), Hewn's reading of its code, its operations, the hosts it reaches and **Source code**; the install sheet lists the hosts too. **Install** opens the install sheet ([Sharing tools](sharing.md#official-tools)); one you have already offers **Open** and **Install a copy**.

![Official Tools: search, Install from a file or link, the Official and tag filters, and eight Official Tools, each with a screenshot, what it needs and the Official mark (Running Log is Installed)](images/hewns-tools.png)

### Updates

A newer Hewn can bring a later version of an Official tool you have. When you installed it from Official Tools and haven't changed it since, its page says so ("v4 is available", with what the new version brings) and offers **Update**. **What changed** there lists what each Official version since yours brings. The Inbox has one **Updates** row for every tool that has one. That row opens a list of them, each with **Update**, and one button that updates them all.

A tool from Official Tools shows their number for it: in its top bar, on its page, in **Versions** and in its updates. When you change it, its number counts on from theirs: v3.1, then v3.2. **Versions** also says which version came from Official Tools.

- **Not now** on the Inbox's row sets it aside until Official Tools have a newer version. The tool's page still offers the update.
- **Turn off updates for this tool**, in that list, keeps one tool's updates out of the Inbox and off its page. Its page then says so, with **Turn updates on again**.

- **Update** makes the tool's next version, through the same checks as any new version. Its data, secrets, settings, grants, schedules and place on Home stay. A connection keeps its secret.
- A new version that asks for more (another host, or a tool you have) waits for you to allow it, as any new version does. One that needs a tool you don't have names it, with a link, in place of **Update**: install that tool first, and **Update** comes back.
- A tool you changed, through your builder, an agent or a quick change such as its model's tier, is yours: it gets no update. Rolled back to the version Official Tools made, it gets the update again.
- Nothing updates until you press **Update**.

## Search and commands

Press `⌘K` (or `Ctrl K`, or `/`), or click Search. Type to find a tool, a page (Activity, Models, Backups…) or an action (New tool, Edit Home, Back up now…); Enter opens it. Official Tools you don't have yet come last.

![The command palette with "run" typed: Running Log, Change Running Log… and Running Log · Info](images/command-palette.png)

## The Inbox

The **Inbox** button on the right of the top bar holds everything that needs you, with a count:
- tools waiting for your approval of what they need (a host, a key, another tool, a model)
- a tool that can also use another tool you have, once you allow it (it's optional: the tool runs without it)
- an agent's change to a tool, waiting for [your approval](building-tools.md#your-approval) (opening the tool shows it too)
- agents waiting to be approved
- schedules an agent proposed
- builds that failed, and builds a host's builder paused (**Continue** or **Stop**)
- [connections](connections.md) that need you to sign in again
- model spend at 80% of your [budget](models.md#spending), or calls refused over it
- tools Hewn suspended because they kept it from responding ([Troubleshooting](troubleshooting.md#tools))

After Hewn is updated, the Inbox also has a notice that names the new version: **Hewn is updated to 0.4.14 · What's new ›**. It asks for nothing, so it sits below the rest. Opening it shows the [changelog](https://hewn.tools/changelog) in a new tab. It counts on the Inbox's badge until you've seen it: once the Inbox has shown it, it's gone when you close the Inbox, until the next update. If Hewn is updated again while the Inbox is open, the newer notice still shows. A new Hewn doesn't get one, but if it's updated before you ever open the Inbox, you get the notice for that update. On an update from a version before 0.5.0, a row under the notice names [Get started](quickstart.md), the first screen on a new Hewn: open the row to install it from Official Tools.

Each row has one action. **Activity** in the Inbox shows what just happened, and builds in progress pulse.

![The Inbox open over Home: a failed build to show, an agent that wants to connect, a tool that wants to reach a host, and a connection to sign in to again, each a row that opens it, then what just happened](images/inbox.png)

One thing doesn't wait in the Inbox: an agent's call to a *destructive* operation (deleting runs, say). A banner shows on every page until you allow it once or stop it, and the tab's title counts the calls waiting ("(3) Hewn"). **Allow all** lets several of the same operation from one agent run.

## A tool's page

**Info** (in the tool's menu) is one page about the tool: what it's for, its status, and each part of it as a section you act on right there:
- **Operations:** each with **Run**, which opens it as a form and shows the result; the first five, then **Show all**
- **Allowed to:** the hosts, keys, other tools and model it may use: its [grants](concepts.md#grants).
  - **Authorize** or **Deny** a host, another tool or the model it asks for. A no is kept until its next version, and through a quick change such as another [tier](models.md#tiers); it can't run without it, so Info offers **Ask builder to work without it**. A tool it only works with (marked "Optional") is different: a no there holds nothing back. The Inbox names what the tool needs first (a setting, a model, an ask it can't run without), and its row shows an optional ask only once nothing else is left, as information, not a warning, since the tool runs without it.
  - **Set…** a key it asks for, **Revoke** what it has.
  - A site the tool tried to reach but wasn't built for shows here too, marked **blocked**: its name, then "Tried to reach it · 3 times today". **Allow…** saves a new version of the tool that declares the site, so its next call can reach it. The version is in its [versions](building-tools.md#versions), and going back to the one before undoes it. **Revoke** on the site's row stops the tool, as for any host it declares, so go back a version instead. Later versions keep the site like any host the tool declares. **Ignore** puts the row away (a tool keeps at most 20 of these rows, so an old ignored one can come back once all are ignored). Allow never takes a pattern, a bare `*`, an address or a name on your own network. If the tool should reach sites you pick, a setting for the site is the better fix: **Change it** and ask for one.
  - The model's row has its tier (or **A specific model…**) in a menu, what it spent this month, and its own monthly cap ([Models](models.md))
- **Agents:** a switch for each connected agent: whether it can use this tool. Off keeps an agent that sees every tool away from this one; on gives it to an agent limited to some tools ([Connecting agents](agents.md#what-agents-can-do))
- **Data:** how many rows it keeps, when it last wrote, **Export**, and **Start over** (empty it, keep the tool: [Sharing tools](sharing.md#start-over))
- **Schedules:** a switch each, **+ Add schedule**, and **Try again** on a failed run (one run now, as the schedule runs; if it works, one paused after failing stays paused until you switch it on)
- **Widgets:** the widgets themselves, at the size they have on Home (else their largest; **S M L**, with **XS** for a strip, shows the others), and **Add to Home**
- **Instructions:** standing rules for this tool's builds, removed or added in place ([Building tools](building-tools.md#instructions))
- **Versions:** the last two, and **All versions**; a version's **Details** has its conversation, spec, log and code ([Building tools](building-tools.md#versions)), and the way back to the tool at its top left, a long name ending in … (hover it for the whole name)
- **Recent calls:** its last ten calls, each opening to the lines its code printed, as in [Activity](#activity); **All in Activity** for the rest

Anything that needs you (something to authorize, a failed change, a model to set up, a paused schedule, **Resume** for a suspended tool) sits at the top with its one button. Every section shows, with a way to add one when it's empty. In a wide window the sections sit in two columns.

Type into the **Change it** box to ask for a change ([Building tools](building-tools.md#changing-a-tool)).

**When something in a tool fails** (an operation, a widget, a schedule's run), **Ask builder to fix this** opens a change with what failed in the box (the operation, the error, its input, the last log lines). Add what you know, and send it.

![Running Log's Info page: its status and version, Change… and Share… in the top bar, the Change it box, then Operations, Allowed to and Data (with Start over) on the left, and Schedules, Widgets, Instructions and Versions on the right](images/tool-info.png)

### Schedules

A schedule runs a read or write operation hourly, daily, weekly or on a custom cadence, in your time zone (Settings › General). Info › Schedules lists them, with a switch each and when they run next. **+ Add schedule** adds one. A schedule that one of the Official Tools suggests, left on when you installed the tool, is listed here too ([Official Tools](sharing.md#official-tools)).

Agents can propose a schedule, but nothing runs until you enable it from the Inbox. A schedule that fails three times in a row pauses itself and says why. Resume it when it's fixed. While a tool waits for you to authorize what it reaches (just installed, or after an update that asks for more), its schedule's runs are skipped: they don't show as failed and don't count toward pausing it, and it runs at its next time once you've authorized it. Meanwhile **Info › Schedules** says it waits for your approval: press **View** there to allow what it reaches. Until then, an earlier failed run isn't shown, and **Try again** isn't offered.

While the machine Hewn runs on sleeps, nothing runs. When it wakes, what came due runs once, and later schedules run on time.

## Activity

Everything that happened, newest first: builds, calls, and access changes (agents approved or disconnected, grants, secrets and settings, destructive calls, an agent's change you approved or declined, signing in to a connection). Filter by kind (All, Builds, Calls, Access), by tool or by agent. Press `a` to open it.

![Activity: today's calls, builds and access changes, newest first, each with who did it and when](images/activity.png)

Builds show their milestones (spec, code, tests, and for a new tool the design review and fixing details) as they happen. Open one for its steps and its log ([A build](#a-build)).

Click a call to open it: its operation, its error if it failed, how long it took, and the lines the tool's code printed during it (`| ` for a log line, `! ` for a warning or an error). An agent reading a tool's log shows here too, as "read the call log": one row while it keeps reading, with how many times.

Call logs are kept for two weeks by default (Settings › Data).

### A build

A build's page lists its steps while it runs. So does the change panel while a change you asked for there builds; the tool keeps running its current version meanwhile.

- **Spec agreed:** click it for the [spec](building-tools.md#asking-hewns-builder) the builder works from. **Conversation**, above the steps, has what you and the [intake](concepts.md#hewns-two-jobs) said.
- **Writing code:** the builder at work, with its log below, where each check it runs on its own work shows ("Checking its work (1 of 10)", "Check: 2 problems to fix").
- **Running tests:** how many have passed so far.
- **Reviewing the design** and **Fixing details:** a new tool's second look ([The build](building-tools.md#the-build)).
- **Your authorization:** anything new it asks for (a host, a key, another tool, a model), once it's built.

![A new tool's build page, Bike Care: the builder, its model and effort, Conversation, then the steps, with Spec agreed, Writing code and Running tests done and timed, Reviewing the design running, Fixing details and Your authorization to come, and the log below](images/build-second-look.png)

Each step shows how long it took. You can leave: it keeps building. A failed build says why, with its log, **Ask builder to fix** and **Retry**; a paused one has **Continue** and **Stop** ([When a build fails](building-tools.md#when-a-build-fails)).

## Agents and Connections

- **Agents** lists the agents that use your tools, and the ones that work for Hewn. See [Connecting agents](agents.md).
- **Connections** lists your connections to other services, and their health. See [Connections](connections.md).

## Settings

- **General:** appearance (system, light or dark; a tool open in Hewn follows it too, if its screen uses Hewn's styles or handles light and dark itself: [Tool UIs](../spec/tools.md#tool-uis)), your time zone, **Home keeps updating** (how long an open Home nobody touches keeps showing changes: always, or 10 minutes, 30 minutes or 1 hour; then it stops asking Hewn for anything and shows **Tap to refresh**, or **Click to refresh** with a mouse), and whether the sandbox is on.
- **AI:** who does [Hewn's two jobs](concepts.md#hewns-two-jobs) (builds tools, on which model, and thinks inside tools), which models agents may ask for, your [instructions for building](building-tools.md#instructions), and the Models page ([Models](models.md)).
- **Remote access:** the public URL, your [passkeys](remote-access.md#4-sign-in-then-add-a-passkey) and signed-in browsers ([Using Hewn from anywhere](remote-access.md)).
- **Data:** backups and their folder, how long [call logs](data.md#call-logs) are kept, how big each tool's data can get, and deleted tools ([Your data](data.md)).
- **About:** the version, whether a newer one is out (with the command to upgrade), shortcuts, **Check for new versions**, and **Send anonymous usage counts**, off until you turn it on ([What Hewn sends](what-hewn-sends.md)).

![Settings › AI: Builds tools set to Claude Code on the default model, the models agents may ask for, Instructions for building (none yet), and Thinks inside tools with no provider yet](images/settings-ai.png)

## On a phone

On a narrow screen, Home has three columns (four at **Compact**), the menu folds into ☰ (the Inbox stays), and tools open full screen, with **•••** alone in the top bar so the tool's name has the room (**Change** and, under **Manage**, **Share…** are in it); a long name ends in …, there and on a version's page. The other pages work on a phone, but are laid out for a computer. Settings' sections wrap onto a second row, and **Appearance**'s choice sits under its name. To reach Hewn from your phone at all, see [Using Hewn from anywhere](remote-access.md).

![Home on a phone: tools in a three-column grid, the menu folded into ☰ next to the Inbox, and widgets below as wide as the tools' row](images/phone-home.png)

On a narrow screen, a tool's Info page and a connection's page stack their head: the icon and the name, then the rest at full width (the purpose and **Open**; a connection's status and **Set up**).

A tool's page in [Official Tools](#official-tools) is one column.

In Settings › AI, the choices for **Reading code** and **Second look for new tools** go under their words.

## Hewn's mark

Behind a new tool, a build and the sign-in page is Hewn's mark, drawn in dots: the thirteen pixels of the H run together into one pixel and part again, every 26 seconds. On a phone, before you start talking, a new tool's page has it below the small **New tool** and **Or install** lines. It pauses while the tab is hidden. With your system's reduce motion setting on, it rests on the H. A browser without WebGL 2 shows the H standing still.

Hewn's H moves where Hewn waits and has nothing else to show, once the wait has lasted about a third of a second:

- **Opening Hewn:** a green H in the middle of the window, until the first page is drawn.
- **Opening a tool:** a green H in the middle of where its screen will be, until the screen shows.
- **A button that is working,** such as **Install** or **Sign in**: a small H before the button's words, in their colour. The words say what the button is doing.

With reduce motion on, this H stands still too.

## Shortcuts

| Key | |
| --- | --- |
| `n` | New tool |
| `h` | Home |
| `e` | Edit Home |
| `i` | Inbox |
| `a` | Activity |
| `b` | Builds |
| `g` | Agents |
| `u` | Connections |
| `,` | Settings |
| `/` or `⌘K` | Search and commands |
| `?` | Shortcuts |
| `Esc` | Close a dialog, a menu or the Inbox |
