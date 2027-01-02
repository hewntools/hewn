# The web client

`hewn open` opens Hewn in your browser, signed in, and `hewn open <tool>` opens it at that app's page. The web client runs only on the machine Hewn runs on, unless you've set up [a public URL](remote-access.md).

The top bar has Search, **Home**, **Agents**, **Connections** and **Settings**, then **?** and the **Inbox** on the right.

On every other page the Hewn mark at the far left goes Home. **Back** sits beside it and goes to the page you came from, such as Info from **Versions**. When Back would only go Home, it isn't shown.

## Pages and sheets

What you change in a page's sheet shows on the page once the sheet closes. If you've already gone on to another page, that page is left as it is. If you leave and come back before the change is saved (a backup still running, say), open the page again to see it. A sheet you open meanwhile stays open when the page under it shows the change.

An action that ends on another page, such as a build it starts, a version restored or an app deleted, takes you there only if you're still where you started it.

The back button at the top left goes to the page you came from, and says where when that's the page above it, such as an app's name on its Versions. Versions and a version's own page also start with the app's name, which goes to its Info. A page you opened from a link, with nothing before it in the tab, goes to the page above it.

Another page opens at its top, wherever the one before it was scrolled to. While a sheet is open on a phone, a drag over it scrolls the sheet, never the page behind it.

## Home

Home holds your apps as icons, and the widgets you've put there, in one grid of columns. How many depends on Edit Home's **Spacing** (below) and the window: at **Between**, the default, three on a phone and seven, ten or thirteen on a wider screen. A window too narrow for them gets as many as fit, so a wider window gets more of them, not bigger ones. A widget is small (2 columns by 2 rows), medium (4 × 2) or large (4 × 4), and lines up with the apps around it. A widget its app draws can also be a strip (2 × 1). On a phone a medium or large widget covers the row's three apps, and the rows fit it, so two widgets have the gap between two rows of apps between them. Click an app to open it: its own page if it has one, otherwise its [operations](concepts.md#tools) as forms. An app with a dot opens what the dot is about instead: a failed build's page (with a link to the app), or what it waits for you on. The **New** tile asks for a new app ([Building apps](building-apps.md)), or installs one ([below](#official-tools)).

![Home with seven apps as icons (Running Log, Reading List, Habits, Plant Log, Kid Quotes, Aurora Watch, Gift Ideas), Aurora Watch marked as waiting for you, and four widgets below them: today's habits, the book on the nightstand at 79%, a kid quote, and the plants that need water](images/home.png)

Right-click an app for its menu. On a phone, press and hold it: the menu opens as a sheet from the bottom of the screen, and the hold selects no text.
- On top, the four you use most: **Open**, **Change**, **Info** and **Activity**.
- Then what arranges Home:
  - **← Earlier** and **Later →**: the tile's place on Home, one place at a time (not while Home is in A–Z order, where an app's place is its name's).
  - **Move to folder**, which lists your folders and **New folder**, or **Move out of folder** for an app in one.
  - **Edit Home**.
  - **Show on Home**, a switch: turn it off to take the app off Home. You can still find it by searching, marked *Hidden*, and your agents can still find it as normal. **Undo** on the message that says so, Edit Home's **Hidden** or the same switch on the app's own page puts it back. If the change can't be saved, the tile stays on Home, with the reason.
- **Manage** holds the rest, in two parts:
  - **Build:** **Widgets…** (the app's widgets, each with the sizes it comes in as shapes) and **Versions**.
  - **Name and share:** **Rename**, **Set icon…** (draw a 5×5 glyph and pick its colour, or upload an image; the glyph at the top of an app's page opens it too), **Share…** (the app as a file or a link: [Sharing apps](sharing.md)) and **Export data**.
- **Delete…**, at the end.

The app's own page, its Info page and its versions' pages have the same menu under **•••**. Of what arranges Home it keeps **Show on Home**, which brings back an app you took off Home. An app in a folder has no switch there: the line reads *In a folder*, or *Home couldn't be read* when that isn't known. The menu opens at once. **Show on Home** shows its switch a moment later, once it's known whether the app is on Home, and does nothing until then.

With the keyboard, Shift+F10 opens the menu of the tile you're on. Up and down go from line to line, and a row (the four on top, **← Earlier** and **Later →**) counts as one line, and left and right go along a row. The right arrow opens **Manage** or **Move to folder**, and the left arrow goes back.

Right-click a widget for its menu (on a phone, press and hold it):
- On top: **Refresh** (a loader shows over the widget until it has its answer), **Open**, **Options** (for a widget that takes options, such as which item to show: the same form as when you added it, with a preview) and **Change**.
- Its sizes as a row of shapes, for a widget that comes in more than one: click one to switch.
- **← Earlier** and **Later →**: its place on Home, one place at a time.
- **More**, for its rarer lines:
  - **Redraw in Reading List's own look…** (with its app's name), on a card widget, one drawn from the app's data: it opens **Change** with the request already in the box, to have the app draw the widget itself, in its own look. Change the words if you like, and press **Send**. The widget keeps its place on Home.
  - **Ask builder to fix this…**, when it couldn't refresh.
- **Remove widget**, at the end.

**Folders** keep apps together on Home. A folder holds apps only, and an app is in one place.

- **Make one:** drag an app onto the middle of another and hold it there a moment. The app under it shows as a folder, ringed. Let go, and the folder stands where that app was, with both in it and its name ready to type. Without dragging: right-click an app, choose **Move to folder**, then **New folder**.
- **Put an app in:** drag it onto the folder's middle, hold until the folder grows and is ringed, and let go. Or **Move to folder** in the app's menu, then the folder.
- **Open it:** click the folder. It grows out of its tile over Home, its apps as far apart as Home's **Spacing** sets them. A click outside it, or Esc, closes it, and it shrinks back into its tile. With your system set to reduce motion, it opens and closes at once.
- **Take an app out:** drag it out of the open folder. Past the folder's edge the folder closes and the app is on Home: let go where you want it. Or **Move out of folder** in the app's menu.
- **Put its apps in order:** in the open folder, drag an app before or after another. Or use **← Earlier** and **Later →** in an app's menu, one place at a time.
- **On a phone** the dragging is done in Edit Home, where a hold lifts a tile, and a folder opens there with a tap. The menus work outside Edit Home. To get there with an app in hand, hold it until its menu comes up, then move your finger (**Edit Home**, below). Typing a folder's name leaves Home as it is: the page doesn't zoom in, here or in any box in Hewn.
- A folder's tile shows its first four apps small, in the folder's order, and carries a badge when one of its apps needs you or its last build failed.
- An open folder shows up to four apps in a row, three on a phone. A name too long for one line takes two, and the folder keeps room under it.
- Right-click the folder to **Open** it, **Rename** it, move it one place with **← Earlier** or **Later →** (in My order), use **Edit Home** (not there while Edit Home is open), or **Remove folder**, which puts its apps back on Home where the folder was. A folder left without an app goes away by itself.
- Search finds a folder's apps by the folder's name too, and their rows say the folder.

**Edit Home:** click the faint pencil in the window's bottom right corner, or press `e`. There's room under Home's last row for the pencil, so scrolled to the end no name is under it. A right-click on Home's empty space, or a press and hold there on a phone, opens Home's own menu: **Add widget**, **New…** and **Edit Home**. While it is open, apps and widgets have no menu, so nothing takes you out of Edit Home before **Done**. With the keyboard, Shift+F10 on a tile offers only **← Earlier** and **Later →**. A folder's menu stays. Then:

- Drag tiles to move them, and the others slide out of the way. A widget lifts and follows the pointer, and a dashed gap shows where it will land. On a phone, hold a tile until it lifts, then drag it: a dashed gap shows where it will land. Outside Edit Home a hold opens the tile's menu. Move your finger without lifting it, and the menu closes, Edit Home opens and the tile follows your finger. Let go where you want it, then tap **Done**. A swipe still scrolls Home, and a lifted tile held at the top or bottom of the screen scrolls it too. Without dragging: a tile's menu has **← Earlier** and **Later →**, one place at a time. In Edit Home, Shift+F10 on the tile opens it. On a phone, open that menu outside Edit Home (press and hold the tile): in Edit Home a hold lifts the tile.
- **My order** or **A–Z** sets how your apps are ordered. With **A–Z** they stay in alphabetical order, and a new app lands in its place. A folder stands among the apps by its name. Widgets stay where they are, and you can still drag a widget. An app can't be moved to another place, but you can still drag it onto an app or a folder to put it in a folder, and out of an open folder. **My order** puts your apps back in your own order, as you had them before A–Z, with apps new since at the end, and apps move again. Your own order is kept while A–Z is on.
- Drag a widget's bottom right corner to resize it: an outline snaps to the sizes the widget comes in. The tag under the widget shows its size as a shape: tap it to pick another. A widget that comes in one size has no corner to drag, and a tap on its tag does nothing. × removes the widget.
- **Spacing** sets how roomy Home is: **Spacious** (fewer, wider columns), **Between** (the default, halfway) or **Compact** (the most apps in a row). Home changes as you pick, so you can try each one, and your order stays the same. A widget lines up with the apps around it at every spacing: it is drawn larger where the columns are wider. On a phone Spacious and Between have 3 columns, Compact 4.
- × on an app hides it from Home, and so does dragging the app onto **Hidden** or into the open drawer of hidden apps: it is ringed while an app is over it. Search still finds a hidden app, marked *Hidden*. **Hidden**, with how many are hidden, opens the drawer of hidden apps at the bottom of Home: + on an app puts it back at the end of Home (in its place with A–Z). With a mouse you can also drag it from the drawer to where you want it. **Close**, Esc or a tap on Home's empty space closes the drawer.
- **+ Add widget** shows one app's widgets at a time: tap an app to see its own. Each widget is drawn at each size it comes in, side by side, and an app's widgets stand one under another. Tap the size you want, of the widget you want, then **Add to Home**. Where the sizes don't fit side by side, as on a phone, swipe them sideways: a small bar under them shows how much more there is.
- **Done**, Esc or a tap on Home's empty space saves. A drag that ends on the empty space doesn't. With the drawer of hidden apps open, the first tap closes the drawer. A tap beside a folder's name box keeps the name, and Edit Home stays open.

![Edit Home: an × on every tile and widget, each widget's size as a shape below it and a grip at its corner, and + Add widget, My order and A–Z, Hidden, Spacing and Done at the top](images/edit-home.png)

A widget shows an app's data at a glance: today's habits, tonight's aurora forecast, a quote. Some are cards drawn from the app's data. A card that lists things shows as many rows as fit its size and counts the rest (**+3 more**), so a larger size shows more of them. Others the app draws itself, in its own look, like those of Official Apps (Reading List's book on the nightstand, Plant Log's pots, Aurora Watch's sky tonight): the app's drawing is filled with its data. A click on one opens its app. With the keyboard, Tab reaches a tile first, where Enter opens its app, then each of the widget's buttons, and a screen reader names each of them. A widget's button (**Add one**, **Done**) runs in one step and the widget redraws with its answer (a label too long for its button ends in …). One that deletes or can't be undone asks first. A widget its app draws can have parts of its own to click or tap: a tick that checks a habit off or unchecks it, a row that opens the app at that book, a line that shows more. The part you tapped dims while it runs, and the widget takes no other tap until it has redrawn. In Edit Home a widget takes no taps. It redraws when its app's data changes: at once after one of its own buttons, and within a few seconds of a change made anywhere else (an agent's call, the app's own page, a schedule). Only that app's widgets redraw (a widget that also shows another app's data catches up with that one on its timer), and reading data redraws nothing. It also refreshes on its own timer, for what changes without a write, like the date. When it couldn't refresh, it keeps the last view and says how old it is. Under a widget its app draws, that's a mark with the time: point at it, or reach it with Tab, to see why it couldn't refresh, and click it for the widget's menu, with the reason at the top. When an app it needs was deleted or isn't installed, the mark opens **Restore** or **Install it** instead. A widget that can't be drawn at all says so, with **Ask builder to fix this**.

After you install an app, the page that says it's ready ends with its widgets, as in Add a widget:
- Each widget shows live at every size it comes in, with Medium picked. Before the app has data, the sizes show the widget empty.
- Press a size to pick another, fill in the options of the widget if there are any, and press **Add to Home**.
- Once it's added, the button turns into **On Home**, and the ring stays on the size you placed.

A widget whose app can't run yet says why in one line, with what helps. A line with an amber dot waits on you:

- **Waits for your approval.**, **Needs a secret.**, **Needs a setting.**, **Not signed in.** or **Needs a model.**, with **Set it up** to open Info for the app, where you give it what it needs.
- **Needs the Telegram connection.**, when another app it needs isn't installed (Daily Brief after you deleted Telegram), with **Restore**, which brings it back with the data. On Info the line is **The Telegram connection was deleted.**, and the ask to it says **The connection was deleted.**, each with **Restore**. Once it's deleted for good, the button is **Install it**, from Official Apps.
- **This app can't run until you allow what it asks for.**, with no dot, and **Set it up** to allow it after all.
- **Needs a newer Hewn.**, with **Update Hewn…**, for a version this Hewn can't run: upgrade Hewn, or roll the app back on Info.
- **This widget can't be drawn.**, with **Ask builder to fix this**, when it calls something an installed app no longer has, or an app that is nowhere to install from.

Once it has what it needs, the widget shows live data. The widget preview on Info says the same, and so does the form that runs an operation, with **Review** to give what it needs.

Home stays up to date while it's open: an app being built fills in as it goes, and an app an agent made or changed elsewhere shows up within a few seconds. While its tab is hidden, Home isn't updated, and with **Home keeps updating** set to a time in Settings › General, neither is a Home nobody has touched for that long (no pointer, key, touch or scroll): it shows **Tap to refresh** (**Click to refresh** with a mouse), which catches up.

<a id="official-tools"></a>

## Official Apps

Under the box in **New**, **Install** has **Official Apps** and **A file or a link someone shared** ([Sharing apps](sharing.md#installing-a-tool-someone-shared)).

**Official Apps** ship with Hewn, so they work offline. Each card shows what the app is for, the apps it needs ("Uses GitHub."), the apps it works with but doesn't need ("Works with Reading List.") and whether you have it. A card for one you don't have has **Install** at its bottom right, which opens the install sheet at once. A card for one that needs an app you don't have yet says so ("Needs the GitHub connection."), and its button goes to that one's page (**Go to GitHub connection**). The rest of the card opens the app's page in Official Apps, with:
- its screenshots, light or dark as the page is (a connection has no page: its card shows its icon)
- its **Summary**, the reading of its code
- its operations
- the hosts it reaches, which the install sheet lists too
- **Source code**

There, **Install** opens the install sheet ([Sharing apps](sharing.md#official-tools)). One you have already has **Open** and **Install a copy**.

![Official Apps: search, Install from a file or link, the Official and tag filters, and nine Official Apps, each with a screenshot, what it needs and the Official mark (Running Log is Installed)](images/hewns-tools.png)

### Deleting what an app holds

Everything an Official App keeps for you can be deleted, on its page and by an agent through its operations.

- A row, such as a run, a quote or a gift, has its ✕. It goes at once, and **Undo** in the message that follows puts it back.
- Something that holds more, such as a plant with its history or a kid with their quotes, has **Delete…** in its ⋯ menu. It asks first and says what goes with it.
  - In Kid Quotes, open **Add a kid** to see your kids, each with its ⋯ menu.
  - In Gift Ideas, an occasion of your own has its ✕ in **Coming up**, and in its person's sheet. One that isn't anyone's, such as an anniversary, is under **Shared occasions**, below People.
- To take away only the sample data, use [Remove sample data](sharing.md#remove-sample-data). What you added stays.
- To empty an app, sample data and all, use [Start over](sharing.md#start-over).

### Updates

A newer Hewn can bring a later version of an Official App you have. When you installed it from Official Apps and haven't changed it since, its page shows "v2 is available", with what the new version brings, and **Update**. **What changed** there lists what each Official version since yours brings. The Inbox has one **Updates** row for every app that has one. That row opens a list of them, each with **Update**, and one button that updates them all.

An app from Official Apps shows the Official number: in the top bar, on Info, in **Versions** and in updates. When you change the app, it becomes a fork with its own numbers, starting at v1, and **Forked** shows next to the number. In **Versions**, the fork's versions sit above the version that came from Official Apps. A fork gets no updates from Official Apps. An app you installed from a file or a link forks the same way when you change it.

- **Not now** on the Inbox's row sets it aside until Official Apps have a newer version. The update is still on the app's page.
- **Turn off updates for this app**, in that list, keeps one app's updates out of the Inbox and off its page. Its page then shows that, with **Turn updates on again**.

- **Update** makes the app's next version, through the same checks as any new version. Its data, secrets, settings, grants, schedules and place on Home stay. A connection keeps its secret.
- A new version that asks for more (another host, or an app you have) waits for you to allow it, as any new version does. One that needs an app you don't have names it, with a link, in place of **Update**: install that app first, and **Update** comes back.
- One that needs a newer version of an app you have says which, such as "Needs the update of the ◎ GitHub connection first.", with a link to the connection page.
  - **Update all** updates that app first, then the one that needs it, which starts once that update is live.
  - While that update is on its way, the one that needs it waits, and its **Update** comes back once that update is live.
  - If that update fails, both are offered again.
- An app leaves the Updates row in the Inbox once its update starts.
- An app you changed, through your builder, an agent or a quick change such as its model's tier, is a fork: it gets no update. Restored in **Versions** to the version it came with, it shows the Official number again, without **Forked**, and gets the update again. A change after that goes on from the fork's last number.

## Search and commands

Press `⌘K` (`Ctrl K` on other operating systems), or `/`, or click Search. On a Mac, `Ctrl K` is left to text boxes, where it is an editing key. The same key works on an app's page too. Type to find an app, a page (Activity, Models, Backups…) or an action (New app, Edit Home, Back up now…). Enter opens it. Official Apps you don't have yet come last.

![The command palette with "run" typed: Running Log, Change Running Log… and Running Log · Info](images/command-palette.png)

## Docs

**?**, left of the Inbox, opens these docs in a new tab. The first press of **?** opens a small menu instead:

- **Go to Docs** opens the docs. From then on, **?** opens them at once.
- **Hide this button** takes **?** off the top bar. **Settings › General › Docs button** shows it again.

Search finds the docs too, as **Documentation**. This browser keeps both choices.

## The Inbox

The **Inbox** button on the right of the top bar holds everything that needs you, with a count:
- apps waiting for your approval of what they need (a host, a secret, another app, a model)
- an app that can also use another app you have, once you allow it (it's optional: the app runs without it)
- an agent's change to an app, waiting for [your approval](building-apps.md#your-approval) (opening the app shows it too)
- agents waiting to be approved
- schedules an agent proposed
- builds that failed, and builds a host's builder paused (**Continue** or **Stop**)
- [connections](connections.md) that need you to sign in again
- model spend at 80% of your [budget](models.md#spending), or calls refused over it
- apps suspended because they kept Hewn from responding ([Troubleshooting](troubleshooting.md#tools))

After Hewn is updated, the Inbox also has a notice that names the new version: **Hewn is updated to 0.4.14**, with **What's new ›**. It asks for nothing, so it sits below the rest. Opening it shows the [changelog](https://hewn.tools/changelog) in a new tab. It counts on the Inbox's badge until you've seen it: once the Inbox has shown it, it's gone when you close the Inbox, until the next update. If Hewn is updated again while the Inbox is open, the newer notice still shows. A new Hewn doesn't get one, but if it's updated before you ever open the Inbox, you get the notice for that update. On an update from a version before 0.5.0, a row under the notice names [Get started](quickstart.md), the first app on a new Hewn: open the row to install it from Official Apps.

Each row has one action. **Activity** in the Inbox shows what just happened, and builds in progress pulse.

![The Inbox open over Home: a failed build to show, an agent that wants to connect, an app that wants to reach a host, and a connection to sign in to again, each a row that opens it, then what just happened](images/inbox.png)

Two kinds of call don't wait in the Inbox: an agent's call to a *destructive* operation (deleting runs, say), and any call to a *hitl* operation (posting an issue on GitHub, say) that you didn't start yourself. A banner shows on every page until you allow each call or stop it. It steps aside while an Inbox sheet is open, and the title of the tab counts the calls waiting ("(3) Hewn"). **Allow all** lets several destructive calls of the same operation from one agent run. You allow a hitl call one at a time.

<a id="a-tools-page"></a>
<a id="an-apps-page"></a>

## Info

**Info** (in the app's menu) is one page about the app: what it's for, its status, and each part of it as a section you act on right there:
- **Operations:** the first five, then **Show all**.
  - Each shows the first sentence of its description. The rest opens under **Full description**.
  - **Run** opens it as a form and shows the result.
  - A deprecated one has a **deprecated** tag. It still runs, until a later version of the app removes it. Where the app names the operation that replaces it, the tag says which: **deprecated, use find**.
- **Allowed to:** the hosts, secrets, other apps and model it may use: its [grants](concepts.md#grants).
  - An ask to use an app that isn't installed has nothing to allow yet. Its row says **The app isn't installed.** (or **The connection isn't installed.**). Here on Info it has **Install it** when Official Apps has the app (a connection's page has nothing to press on it), and it has no switch on the Allow sheet, where **Allow** allows the rest. Once the app is installed, the ask waits for you like any other. A deleted app can still be allowed, because restoring it brings back that same app.
  - **Allow** gives only what the sheet or card showed you. An app installed while it was open is asked for again: the sheet opens again with it, and a card is drawn again.
  - **Allow** or **Deny** a host, another app or the model it asks for. A no is kept until its next version, and through a quick change such as another [tier](models.md#tiers). The app can't run without it, so **Ask builder to work without it** is there too. An app it only works with (marked "Optional") is different: a no there holds nothing back. The Inbox names what the app needs first (a setting, a model, an ask it can't run without), and its row shows an optional ask only once nothing else is left, as information, not a warning, since the app runs without it.
  - **Set…** a secret it asks for, **Revoke** what it has, model access and a secret too. A secret revoked is kept, and the app waits until you allow it again.
  - A site that comes from a setting with no site address yet has no **Allow**: its row says "No site address is set yet.", and the setting's own row has **Set…**, which opens the setup sheet. There you type the address and allow the site in one step. After a no to such a site, its notice has **Set…** in place of **Allow**.
  - A site the app tried to reach but wasn't built for shows here too, marked **blocked**: its name, then "Tried to reach it 3 times today". **Allow…** saves a new version of the app that declares the site, so its next call can reach it. The version is in its [versions](building-apps.md#versions), and going back to the one before undoes it. **Revoke** on the site's row stops the app, as for any host it declares, so go back a version instead. Later versions keep the site like any host the app declares. **Ignore** puts the row away (an app keeps at most 20 of these rows, so an old ignored one can come back once all are ignored). Allow never takes a pattern, a bare `*`, an address or a name on your own network. If the app should reach sites you pick, a setting for the site is the better fix: **Change it** and ask for one.
  - The model's row has its tier (or **A specific model…**) in a menu, what it spent this month, and its own monthly cap ([Models](models.md))
- **Agents:** a switch for each connected agent: whether it can use this app. Off keeps an agent that sees every app away from this one, and on gives it to an agent limited to some apps ([Connecting agents](agents.md#what-agents-can-do))
- **Data:** how many rows it keeps, when it last wrote, **Export**, **Remove sample data** while some is left ([Sharing apps](sharing.md#remove-sample-data)), and **Start over** (empty it, keep the app: [Sharing apps](sharing.md#start-over))
- **Schedules:** a switch each, **+ Add schedule**, and **Why** under a failed run, which opens to the reason, **Try again** (one run now, as the schedule runs. If it works, one paused after failing stays paused until you switch it on)
- **Widgets:** the widgets themselves, at the size they have on Home (else their largest, and **S M L**, with **XS** for a strip, shows the others), and **Add to Home**
- **Instructions:** standing rules for this app's builds, removed or added in place ([Building apps](building-apps.md#instructions))
- **Versions:** the last two, and **All 5 versions ›** when there are more. A version's **Details** has its conversation, spec, log and code ([Building apps](building-apps.md#versions)), and the way back to the app at its top left, a long name ending in … (hover it for the whole name)
- **Recent calls:** its last ten calls, each opening to the lines its code printed, as in [Activity](#activity), and **All in Activity** for the rest

Under what the app is for, **Uses** names the apps it calls, **Used by** the apps that call it and **Works with** the apps it can use but doesn't need, each on a line of its own.

Anything that needs you (something to allow, a failed change, a model to set up, a paused schedule, **Resume** for a suspended app) sits at the top with its one button. Every section shows, with a way to add one when it's empty. In a wide window the sections sit in two columns.

Type into the **Change it** box to ask for a change ([Building apps](building-apps.md#changing-an-app)).

**When something in an app fails** (an operation, a widget, a schedule's run), **Ask builder to fix this** opens a change with what failed in the box (the operation, the error, its input, the last log lines). Add what you know, and send it.

![Running Log's Info page: its status and version, Change… and Share… in the top bar, the Change it box, then Operations, Allowed to, Agents and Data (with Start over) on the left, and Schedules, Widgets, Instructions and Versions on the right](images/tool-info.png)

### Schedules

A schedule runs a read or write operation hourly, daily, weekly or on a custom cadence, in your time zone (Settings › General). Info › Schedules lists them, with a switch each and when they run next. **+ Add schedule** adds one. A schedule that one of the Official Apps suggests, left on when you installed the app, is listed here too ([Official Apps](sharing.md#official-tools)).

A custom cadence written in cron reads in words when it's one of the usual kinds ("weekdays at 7:00 AM", "every 15 minutes", "monthly on the 1st at 9:00 AM"). Any other stays as written.

Agents can propose a schedule, which you enable from the Inbox. A schedule that fails three times in a row pauses itself and says why. Resume it when it's fixed. While an app waits for you to allow what it reaches (just installed, or after an update that asks for more), its schedule's runs are skipped: they don't show as failed and don't count toward pausing it, and it runs at its next time once you've allowed it. Meanwhile it shows in **Info › Schedules** as waiting for your approval: press **View** there to allow what it reaches. Until then, an earlier failed run isn't shown, and **Try again** isn't offered.

While the machine Hewn runs on sleeps, nothing runs. When it wakes, what came due runs once, and later schedules run on time.

## Activity

Everything that happened, newest first: builds, calls, and access changes (agents approved or disconnected, grants, secrets and settings, destructive calls, an agent's change you approved or declined, signing in to a connection). Filter by kind (All, Builds, Calls, Access), by app or by agent. Press `a` to open it.

![Activity: today's calls, builds and access changes, newest first, each with who did it and when](images/activity.png)

In Activity, the Inbox and an app's Info, a call reads as its app and its operation in words ("Running Log: Record run"). Builds show their milestones (spec, code, tests, and for a new app the design review and fixing details) as they happen. Open one for its steps and its log ([Builds](#builds)).

Click a call to open it: its operation, its error if it failed, how long it took, and the lines the app's code printed during it (`| ` for a log line, `! ` for a warning or an error). A call you allowed that didn't run, because something it needs was taken off while it waited, shows as failed and says what it waits for. An agent reading an app's log shows here too, as "read the call log": one row while it keeps reading, with how many times.

A call that used a model says what the model cost: in dollars, or on a hosted Hewn in the host's unit, as the app's model settings say it. A call made before the Hewn was hosted keeps its cost in dollars.

Call logs are kept for two weeks by default (Settings › Data).

<a id="a-build"></a>

### Builds

A build's page lists its steps while it runs. So does the change panel while a change you asked for there builds, and the app keeps running its current version meanwhile.

- **Spec agreed:** click it for the [spec](building-apps.md#asking-hewns-builder) the builder works from. **Conversation**, above the steps, has what you and the [intake](concepts.md#hewns-two-jobs) said.
- **Writing code:** the builder at work, with its log below, where each check it runs on its own work shows ("Checking its work (1 of 10)", "Check: 2 problems to fix").
- **Running tests:** how many have passed so far.
- **Reviewing the design** and **Fixing details:** a new app's second look ([The build](building-apps.md#the-build)).
- **Your approval:** anything new it asks for (a host, a secret, another app, a model), once it's built.

![A new app's build page, Bike Care: the builder, its model and effort, Conversation, then the steps, with Spec agreed, Writing code and Running tests done and timed, Reviewing the design running, Fixing details and Your approval to come, and the log below](images/build-second-look.png)

Each step shows how long it took. You can leave: it keeps building. A failed build says why, with its log, **Ask builder to fix** and **Retry**, and a paused one has **Continue** and **Stop** ([When a build fails](building-apps.md#when-a-build-fails)).

## Agents and Connections

- **Agents** lists the agents that use your apps, and the ones that work for Hewn. See [Connecting agents](agents.md).
- **Connections** lists your connections to other services, and their health. See [Connections](connections.md).

## Settings

- **General:** appearance (system, light or dark, which an app open in Hewn follows too, if its page uses the UI kit or handles light and dark itself: [App UIs](../spec/apps.md#app-uis)), your time zone, how dates are written (**Dates**: the language apps write dates and times in, on Home and in what they send. Until you pick one, dates are in English as your browser's region writes them), **Home keeps updating** (how long an open Home nobody touches keeps showing changes: always, or 10 minutes, 30 minutes or 1 hour, after which it gets no more updates and shows **Tap to refresh**, or **Click to refresh** with a mouse), whether the sandbox is on, **Docs button** (the [**?** by the Inbox](#docs)), and **Send anonymous usage counts**, off until you turn it on ([What Hewn sends](what-hewn-sends.md)).
- **AI:** who does [Hewn's two jobs](concepts.md#hewns-two-jobs) (builds apps, on which model, and thinks inside apps), which models agents may ask for, your [instructions for building](building-apps.md#instructions), and the Models page ([Models](models.md)).
- **Remote access:** the public URL, your [passkeys](remote-access.md#4-sign-in-then-add-a-passkey) and signed-in browsers ([Using Hewn from anywhere](remote-access.md)).
- **Data:** backups and their folder, how long [call logs](data.md#call-logs) are kept, **Data per app** (how big each app's data can get), and deleted apps ([Your data](data.md)).
- **About:** the version, whether a newer one is out (with the command to upgrade), the docs, links to Hewn on GitHub and to the Hewn Feedback app (its page in Official Apps until you install it), shortcuts, and **Check for new versions**.

![Settings › AI: Builds apps set to Claude Code on the default model, the models agents may ask for, Instructions for building (none yet), and Thinks inside apps with no provider yet](images/settings-ai.png)

<a id="on-a-phone"></a>

## Phone

On a narrow screen, Home has three columns (four at **Compact**), the menu folds into ☰ (**?** and the Inbox stay), and apps open full screen, with **•••** alone in the top bar so the app's name has the room (**Change** and, under **Manage**, **Share…** are in it). Info and **Versions** fold their bar the same way. A long name ends in …, there and on a version's page. The other pages work on a phone, but are laid out for a computer. Settings' sections wrap onto a second row, and **Appearance**'s choice sits under its name. To reach Hewn from your phone at all, see [Using Hewn from anywhere](remote-access.md).

![Home on a phone: apps in a three-column grid, Search and the menu as buttons, then ? and the Inbox, and widgets below as wide as the apps' row](images/phone-home.png)

On a narrow screen, an app's Info page and a connection's page stack their head: the icon and the name, then the rest at full width (the purpose and **Open**, or a connection's status and **Set up**).

An app's page in [Official Apps](#official-tools) is one column.

In Settings › AI, the choices for **Reading code** and **Second look for new apps** go under their words.

<a id="hewns-mark"></a>

## The H mark

Behind a new app, a build and the sign-in page is the Hewn mark, drawn in dots: the thirteen pixels of the H run together into one pixel and part again, every 26 seconds. On a phone, before you start talking, a new app's page has it below the small **New app** and **Install** lines. It pauses while the tab is hidden. With your system's reduce motion setting on, it rests on the H. A browser without WebGL 2 shows the H standing still.

The H moves during a wait with nothing else to show, once the wait has lasted about a third of a second:

- **Opening Hewn:** a green H in the middle of the window, until the first page is drawn.
- **Opening an app:** a green H in the middle of where its page will be, until the page shows.
- **A button that is working,** such as **Install** or **Sign in**: a small H before the button's words, in their colour. The words say what the button is doing.

With reduce motion on, this H stands still too.

## Shortcuts

| Key | |
| --- | --- |
| `n` | New app |
| `h` | Home |
| `e` | Edit Home |
| `i` | Inbox |
| `a` | Activity |
| `b` | Builds |
| `g` | Agents |
| `u` | Connections |
| `,` | Settings |
| `/` or `⌘K` (`Ctrl K` on other operating systems) | Search and commands |
| `?` | Shortcuts |
| `Esc` | Close a dialog, a menu or the Inbox |
