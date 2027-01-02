# Connections

A **connection** is an [app](concepts.md#tools) that wraps one service you have an account with: Todoist, GitHub, Notion, YNAB, a server at home. It's the only kind of app that holds credentials. Other apps reach the service through the connection's [operations](concepts.md#tools), so an app can do exactly what those operations allow: a GitHub connection without `delete_repo` can't delete a repository.

They have a page of their own: **Connections** in the top bar.
- A small square left of each connection shows the status of the connection:
  - green when the connection is connected;
  - amber when the connection needs you;
  - red when the service refused the secret or the connection isn't working;
  - pulsing while the connection is being built.
- On a computer, hold the pointer on the square, or press Tab to reach the row, to read the status line from the top of the connection's page.

## Getting one

Six ship with Hewn, under **+ New** › **Install** › **Official Apps**: [GitHub](#hewns-github-connection), [Telegram](#hewns-telegram-connection), [Todoist](#hewns-todoist-connection), [Garmin](#hewns-garmin-connection), [Notion](#hewns-notion-connection) and [Ghost](#hewns-ghost-connection).

To let an app use your account with a service, mention the service when you ask for the app:

> Put my overdue Todoist tasks on Home.

- **A service with a connection that ships with Hewn**, such as Todoist: if you haven't installed it, the answer names it, with a link to its page in **Official Apps**. Install it there, then ask again: the proposal builds an app that uses it. The same goes for a whole app that ships with Hewn, such as [Issue Tracker](#issue-tracker) when you ask to follow GitHub issues. To build your own instead, say so ("build my own Todoist connection"). If you already have your own connection to that service, the proposal uses yours, and no Official one is named.
- **Any other service:** the proposal says it **needs a new connection**, and Hewn builds the connection first, then the app that uses it.

Or start from the connection: **Connections → Add a connection**. Pick one of the Official connections to open its page in [Official Apps](sharing.md#official-tools), where it installs without a build. For another service, name it and describe what you want from it.

An agent you let make new apps can make a connection too. While it waits for [your approval](building-apps.md#your-approval), it's on Connections with the icon its build drew and the words **waits for your approval**, and in the [Inbox](using-hewn.md#the-inbox). Click it to open its build page, where you allow it or not.

When it's built, the connection asks you for what it needs (its [grants](concepts.md#grants)):
- **hosts** it may reach, such as `api.todoist.com`
- **a secret**, such as an API token, with numbered steps for getting it in the service. Each step's link shows its site after it, such as **BotFather ↗** t.me, so you see where it goes before you open it
- **settings** that aren't secret, such as your server's address
- **a sign-in**, for services you sign in to with a username and password instead of a secret: Hewn walks you through it step by step, with the code the service sends if it sends one

Not yet: services that only let other apps in through their own **Sign in with…** or **Allow access** page (OAuth), such as Google Calendar, Gmail, Spotify or Strava. Hewn can't connect to those. Ask for one, and the intake says so and offers what works, such as a calendar's secret iCal address or an export to import.

Secrets are stored encrypted, with the secrets key in your Keychain (macOS) or keyring (Linux), and passed to the connection per call. Only the connection's own code gets them, and a result that contains one is withheld. An agent's change to that code waits for your approval, in Auto Mode too.

Hewn hides a secret where a connection hands it out in a result, an error or a log line, within [limits](threat-model.md#what-isnt-protected): a secret of 8 characters or more whole, and in one written as JSON (such as a key file), each of its fields of 16 characters or more other than an email address alone (a connection string with a password in it is looked for) or a field that holds something public and looks so (a token set's scopes, a Google key file's addresses). A shorter one isn't looked for: it would match ordinary text by accident. A secret is at most 64 KB, the secrets of a connection at most 256 KB together, and at most 16 of the values Hewn hides. For a certificate bundle, store only the certificate the service needs. Secrets stored before these limits keep working.

## Hewn's GitHub connection

The GitHub connection that comes with Hewn reads issues with the read-only secret. It creates one thing on GitHub, an issue on hewntools/hewn, and only with a second secret you add yourself:
- `list_issues`: a repository's issues, open, closed or all of them, and only those one person opened if you name them (pull requests are left out)
- `get_issue`: one issue or pull request with its state, labels, milestone and comments
- `get_account`: which account the secret belongs to
- `create_issue`: posts an issue on hewntools/hewn with the GitHub secret (Post). It's a `hitl` operation: it runs at once only when you start it (Post on the Hewn Feedback page), and any other call waits for you to confirm it ([agents](agents.md#what-agents-can-do)).
- `post_access`: whether the GitHub secret (Post) works, and which account it posts as. It renews the secret when it runs out soon and keeps the new one, so it's a write.

It asks to reach `api.github.com` and `github.com`, and for the GitHub secret (Token): a fine-grained token. Make one at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new): under **Repository access** choose **Public repositories**, and leave every permission off. GitHub then lets it read every public repository, and nothing else. Paste it in **Set up** on the connection's page in Connections. A secret GitHub refuses (wrong, expired or revoked) shows as **refused** on Connections; where to make a new one is on its page.

**GitHub secret (Post)** is optional: GitHub works without it. It's what lets [Hewn Feedback](#hewn-feedback) post your issues from Hewn. On the connection's page in Connections, press **Sign in…** on its row:
- A code shows, with a link to GitHub's device page. Sign in to GitHub there, type the code, and choose **Authorize hewntools**.
- Back in Hewn, press **Continue**. It renews itself.
- Only `create_issue` and `post_access` are given it. The GitHub secret (Token) stays as you pasted it, and still only reads.

What the GitHub secret (Post) can do is set by the Hewn Feedback GitHub App on GitHub, not by you:
- Its permissions are Issues (read and write) and Metadata (read), nothing else.
- It's installed on hewntools/hewn only, and can't be installed anywhere else.
- So the secret can create, comment on, edit and close issues on hewntools/hewn, as you, and nothing more. In Hewn it only creates them: `create_issue` is the one operation that posts, and it posts only on hewntools/hewn.

On its own it shows nothing on Home. Install [Issue Tracker](#issue-tracker), ask for an app that uses it ("Show the open issues of hewntools/hewn on Home"), or let an agent call it.

### Issue Tracker

Issue Tracker, in Official Apps, follows issues on GitHub through this connection. Install the connection first: Issue Tracker's page in Official Apps says it needs it, and its button goes to this connection's page.
- **Follow:** a repository (`owner/name`, its open issues) or one issue or pull request (`owner/name#12`), or paste its GitHub link. What was said before you start following doesn't need you.
- **Refresh:** at the foot of the page, reads what you follow again. The page reads it when you open it, if the last read was over a day ago. Schedule `refresh` on its Info page (say hourly) to keep its widget up to date. When GitHub can't be read, a notice above the lists says why, with **Try again** and **Go to GitHub connection**, and what was read last stays under it.
- **Sample data:** two made-up repositories, saved in Issue Tracker and never fetched from GitHub.
  - They fill Needs you, the widget and the list from the start, and the foot of the page says they're sample issues until GitHub is read.
  - Refresh leaves them out, as they aren't on GitHub.
  - Daily Brief leaves them out too, so no made-up line reaches Telegram.
  - **Remove sample data** on the Info page deletes them, and nothing you followed.
- **Needs you:** an open issue or pull request needs you when someone mentions you, or replies after your last comment. Bots don't count.
  - "You" is the GitHub account the connection's secret belongs to.
  - The conversation's comments count, the first 300 of them. A pull request's reviews and review comments aren't read.
  - Your own comment on GitHub clears it, and so does its **✓** (**Mark as seen**) in the list. A new mention or reply brings it back.
  - The ones you marked urgent or high come first. A priority on its own doesn't put an issue there.
  - Its page, the widget, Daily Brief's line and your agents (`needs_attention`) get the same list.
  - When the account can't be read, mentions and replies aren't checked. The page, the widget and Daily Brief's line say so instead of "nothing needs you", and **Following** says to check the GitHub secret (Token) under **Connections**.
- **Open:** the other open issues, under Needs you. Each row's GitHub button opens it on GitHub in a new tab.
- **Yours:** a priority (urgent, high, normal, low) and a note on each issue. A tap on an issue opens them under it. The note saves when you leave it. They stay in the app: GitHub never sees them.
- **Closed** and **Following:** below the lists. Closed lists what was closed. Following lists what you follow. **Unfollow…** is in each one's **⋯** menu, and asks first.

It writes nothing to GitHub.

### Hewn Feedback

Hewn Feedback, in Official Apps, is for feedback on Hewn itself: you write it, post it as an issue on hewntools/hewn on GitHub, and follow it. It works with this connection but doesn't need it. Without it, the app says that your issues show there once the GitHub connection is installed and allowed, with **Open Info** to do both. A fresh install starts empty.
- **Write:** a **Subject** and a **Body**, as on GitHub. What you type is kept as a draft until you post it, and a draft opens again into the boxes. **Delete draft** deletes the draft in the boxes, with **Undo**. An agent can write one for you (`add_draft`).
- **Post:** two ways, by whether the GitHub connection has the [GitHub secret (Post)](#hewns-github-connection). Issues on GitHub are public: anyone can read what you post.
  - With it, **Post** posts the issue from Hewn, and the line under it says which account posts. The app asks you first, with the title and the whole text, and **Post** there posts it. The box clears, and the new issue heads the list.
  - Without it, a line under the box says what's missing, each a link to where you do it: **Sign in** on the GitHub connection, and **allow posting** in Info when that was turned down at install. Until then, **Post on GitHub** opens GitHub's own page for a new issue in a new tab, with the subject and body filled in, and you press **Submit** there, and the boxes start a new draft. A text too long to fill in on that page goes on your clipboard when you press the button, and the page asks you to paste it.
- **Follow:** the app reads which GitHub account the GitHub secret (Token) belongs to, then the issues that account opened on hewntools/hewn: open or closed, labels, milestone, and who wrote the last new comment. A draft you posted becomes its issue. It's matched by its title to an issue opened after it was written, wherever you posted it from. It reads GitHub when you open it, at most every hour, and each time you come back in the half hour after you post. **Refresh**, at the foot of the page, reads it at any time. When GitHub can't be read, a notice above the issues says why, with **Try again** and **Go to GitHub connection**. Its page in Official Apps suggests an hourly schedule for `refresh`, so its widget shows what changed.
- **Since you last looked:** each issue says what changed, and the widget shows how many of your issues are open and what changed last. The tick on a row, or opening the issue, clears it. **Mark all as seen** clears all. Closed issues are folded under one line, "3 closed": click it to see them.

An agent can post a draft too (`post_issue`), but each post waits for you to confirm it in Hewn. Without the GitHub secret (Post), nothing is posted from Hewn.

## Hewn's Telegram connection

Hewn's own Telegram connection sends messages to you, and does nothing else:
- `send_message`: a message to your own chat with your bot, as plain text, or with `html` in Telegram's formatting (bold, italics, quotes and links). A link has to show its own web address: a message with a link that hides it isn't sent, and any other tag in it shows as written. It takes no destination, so it can't reach any other chat. `silent` sends it without a sound.
- `pairing_code`: the one-time code that sets your chat, and the link that sends it (only for you).
- `forget_chat`: forgets your chat and makes a new code, for when it should send to another Telegram account. It's HITL: a call from an agent waits for you each time.

It asks to reach `api.telegram.org` and for a secret: the token of a bot. To set it up:
1. On Connections, open Telegram and choose **Set up**. Its steps take you from getting Telegram to making a bot with [@BotFather](https://t.me/BotFather): you write `/newbot`, then give your bot a name and a username. The step for the username offers one that's likely free to copy, such as `hewn_family_k7q2m_bot`.
2. Paste the token BotFather gives you, and choose **Save**.
3. Click the connection on Connections. Its health, under its name, shows a link with a pairing code in full (`t.me/<your bot>?start=<code>`). Open it in Telegram and press **Start**, or write `/start <code>` to your bot.
4. Open the connection's page again. Your bot tells you in Telegram that it sends there now, and the page says **Sends to** and your name in Telegram ("Sends to Ada Lovelace (@ada), as @your_bot").

Anyone can find a bot by its name and write to it, so only a message with the code sets your chat: any other is ignored and not kept. Only you see the code: an agent or another app that asks for it gets none, and no error carries it. The name after **Sends to** is who it sends to.

The health check is what finds the code: it reads the bot's messages, and when one carries the code it keeps that chat. It is the one time this check changes anything: it keeps your chat, marks the bot's messages read at Telegram and sends your chat one message saying it sends there. It also makes more than one request then. Once your chat is set it makes one, reads no more messages and changes nothing. Telegram keeps a message for a day, so open the connection's page within a day of pressing **Start**.

If you paste the secret of another bot, the connection shows **refused** and names both bots: paste the secret of the bot your chat is with, or forget the chat (`forget_chat`, in Info) and pair your chat with the new bot.

Install [Daily Brief](#daily-brief), ask for an app that uses it ("Message me on Telegram when a build fails"), or let an agent call it.

### Daily Brief

With Daily Brief, in Official Apps, you get one short message a day through this connection, with a line or two from the Official Apps you have. Install the connection first: Daily Brief's page in Official Apps says it needs it, and its button goes to this connection's page.
- **Its lines:** how yesterday's habits went and your streaks, from [Habits](sharing.md#official-tools), how many issues need you, from [Issue Tracker](#issue-tracker), your overdue tasks and today's, from [Todoist Today](#todoist-today), last night and the training and recovery trend, from [Garmin Trend](#garmin-trend), and what's open in your backlog, from [Notion Backlog](#notion-backlog). Each is optional: an app you don't have, haven't allowed it to read yet, or have from before Hewn 0.5 (which has no lines to give) is left out with no error. On the page, each of those apps has a group of its own, with a line that links to it in Official Apps and to **Allowed to** on Daily Brief's Info page, where you allow Daily Brief to read it. If your Habits is from before 0.5, update it on Habits' page first, then allow it on Daily Brief's Info page as above.
- **The message:** each app's name in bold, with its lines under it. A web address in a line is a link.
- **Its page:** the brief as it would go now, **Send now**, a switch for each line, and every brief it sent, with why when one didn't go.
- **Schedule:** the brief goes when you press **Send now** or a schedule runs it. Its install sheet suggests a daily 07:00 schedule for `send_brief`, on unless you turn it off, so the brief comes each morning. Change or add one in **Info › Schedules**.

Apps you build yourself aren't in the brief. To add your own apps to it, press **Suggest lines…** on the Daily Brief page, or open **Change…** and describe what you'd like. An app gives lines through an operation `brief_lines@1`, which takes no input and returns up to five lines, each `{ "id", "label", "text" }`, and Daily Brief names it in its `requires.apps` as optional.

## Hewn's Garmin connection

Hewn's own Garmin connection reads your own Garmin Connect data through Garmin's Personal API, and writes nothing to Garmin. Each operation takes a range of days, by default the last week up to today wherever you are:
- `get_sleep`: sleep per night, up to 31 nights at a time. Each night has its seconds asleep, napping, in deep, light and REM sleep and awake, how many times you woke, the sleep score, when it started and ended (in UTC and by the clock where you slept), and the night's average heart rate, breathing rate and stress
- `list_activities`: your activities, newest first, with their kind, start, duration, distance, calories and heart rate
- `get_steps`: steps per day, with the day's goal and distance, up to 28 days at a time
- `get_recovery`: overnight heart rate variability (last night's average and highest 5 minutes, the weekly average and Garmin's status), and how much the Body Battery charged and drained each day, up to 31 days at a time

Every value has its own name and type, and one Garmin didn't record is null (a night with no heart rate variability reading has no status). Garmin's own numbering (its ids for your profile, your device and each summary) stays out.

It asks to reach `personal.connectapi.garmin.com` and for a secret: a Personal API key. Make one in Garmin Connect on the web, at [connect.garmin.com/app/settings/personalApiToken](https://connect.garmin.com/app/settings/personalApiToken), and paste it in **Set up** on the connection's page in Connections: Garmin shows it only once. No password is typed into Hewn. The connection trades the secret for a short-lived token by itself and makes a new one when it runs out; that token stays in memory and is never stored.

The Garmin secret lasts a year at most. When it has run out (or you revoked it), the connection shows as **refused** on Connections; where to make a new one is on its page. Open the connection from Connections and press **Replace…** beside the Garmin secret to paste the new one: it works again without installing it again.

Trading the secret for a token is a POST, so with `HEWN_NETWORK=get` ([trying a backup](data.md#trying-a-backup-without-it-acting-for-you)) the connection can't read.

On its own it shows nothing on Home. Install [Garmin Trend](#garmin-trend), bring your runs into [Running Log](#running-log), ask for an app that uses it ("Show last night's sleep from Garmin on Home"), or let an agent call it.

### Garmin Trend

Garmin Trend, in Official Apps, shows how training and recovery are trending, from the last four weeks read through this connection. Install the connection first: Garmin Trend's page in Official Apps says it needs it, and its button goes to this connection's page.
- **The trend:** training time, sleep, overnight HRV, Body Battery charged overnight and steps. Each one compares the last 7 days with the 3 weeks before: up, down, or about the same (within 5%). Its 28 days are drawn as a small line beside it. Above them, one sentence sums it up ("More training than the 3 weeks before, and recovery is down.").
- **Last night:** HRV with Garmin's status, time asleep with the sleep score, and how much the Body Battery charged.
- **Week by week:** training time stacked by kind of activity, and sleep split into deep, REM and light.
- **On Home:** its widget's small size shows last night's HRV, with Garmin's status and time asleep. The medium size adds each measure's direction over the last 7 days. The large size shows the sentence that sums it up, each measure's direction and the four weeks' training time.
- **Refresh:** the page reads Garmin again when you open it, if the last read was over a day ago, and **Refresh** reads it at any time. When Garmin can't be read, a notice above the numbers says why, with **Try again** and **Go to Garmin connection**. Its install sheet suggests a schedule for `refresh` each morning at 07:00: Garmin's data comes a day at a time, so once a day has the widget ready with last night's numbers. The last 28 days read stay in the app, a row a day, without Garmin's ids: a day older than that is deleted at the next read. When part of Garmin can't be read, the rest is read and the page shows it, with a line that names the part that wasn't, or says "Part of Garmin couldn't be read." when more than one wasn't. When Garmin can't be read before anything was, the page shows only that line.
- **Your agents and Daily Brief:** `trend` gives agents you allow the same numbers the page draws. [Daily Brief](#daily-brief) gets two lines: last night, and the trend.
- **Your day:** the four weeks end on today in your time zone (Settings › General).

It writes nothing to Garmin.

### Running Log

Running Log, in Official Apps, keeps your runs, and works without Garmin. With the Garmin connection installed and allowed, your runs come in from Garmin:
- **Get runs from Garmin:** the button under your runs on Running Log's page brings them in. Until you have the connection, a **Connect Garmin** link to Connections takes its place.
- **What comes in:** your runs, trail runs, treadmill runs and track runs, each with its date, distance, time, and Garmin's name for it as its note. Rides, walks and other activities stay out. A run from Garmin has a "Garmin" chip on its row.
- **Which days:** the first time, the last 30 days. After that, from 2 days before the last time up to today, so a run you upload late still comes in.
- **No doubles:** a run that's already in comes in once. A run you typed in yourself on the same day, within 10% of Garmin's distance, counts as Garmin's and keeps your numbers.
- **Deleted stays deleted:** a run from Garmin you delete doesn't come back at the next import. **Undo** puts it back.
- **On a schedule:** to bring them in each morning, add a schedule for `import_runs` in Running Log's **Info › Schedules** with **+ Add schedule**.
- **On Home:** its widget shows this week's km and how many runs. The medium size adds a bar for each day, Monday to Sunday, and your last run's distance and pace.

It writes nothing to Garmin.

## Hewn's Todoist connection

Hewn's own Todoist connection reads your tasks, and changes them only by completing one or adding one:
- `list_tasks`: your open tasks that match a Todoist filter, `today | overdue` unless you give another (`today`, `#Work`, `p1`)
- `get_task`: one task with its description, project, labels, priority and due date
- `list_projects`: your projects, the Inbox among them
- `complete_task`: ticks a task off (a recurring one moves on to its next date)
- `reopen_task`: reopens a task ticked off; a recurring one stays on its next date
- `add_task`: adds a task, with a due date in words (`tomorrow`, `every friday`), a project, a priority and labels if you like

It has no operation that edits or deletes a task or a project. It asks to reach `api.todoist.com` and for a secret, your API token: in Todoist, **Settings › Integrations › Developer**, then **Copy API token**. The Todoist secret can do anything in your account, so the connection's operations are what limit it. Paste it in **Set up** on the connection's page in Connections. A secret Todoist refuses later (wrong, or reset) shows as **refused** on Connections; where to find it is on its page. Paste the new one with **Replace** on the connection's page.

On its own it shows nothing on Home. Install [Todoist Today](#todoist-today), ask for an app that uses it ("Put my Todoist tasks tagged @errands on Home"), or let an agent call it.

### Todoist Today

Todoist Today, in Official Apps, shows today's and overdue tasks from Todoist through this connection. Install the connection first: Todoist Today's page in Official Apps says it needs it, and its button goes to this connection's page.
- **The list:** overdue tasks first, oldest first, then today's; within a day, p1 first, then by time. Each shows its project, its time or the day it was due, and a link to the task in Todoist.
- **Tick off and add:** a tick closes the task in Todoist (a recurring one moves on to its next date there). A task ticked off today stays in **Today**, in its place, in green, until the next day. Tap its tick to put it back, unless it repeats (it has moved on to its next date in Todoist). Type a task in the box under the list and press Enter to add it in Todoist. It's due today unless you write another day in the box beside it, the one that says **When: today** (`tomorrow`, `every friday`).
- **On Home:** its widget shows how many tasks are left for today, overdue ones counted apart, with a tick on each row.
- **Refresh:** the page reads Todoist again when you open it, if the last read was over an hour ago, and **Refresh** reads it at any time. When Todoist can't be read, a notice above the tasks says why, with **Try again** and **Go to Todoist connection**. Its install sheet suggests an hourly schedule for `refresh`, so the widget keeps up without the page being opened. The last list read stays in the app, with when it was read; when Todoist can't be read, the page and the widget say so and show that list. Daily Brief uses that list only if it was read the same day; otherwise its line says Todoist couldn't be read, and when the last list is from.
- **Your agents and Daily Brief:** `list_today`, `complete` and `add` for agents you allow, and two lines for [Daily Brief](#daily-brief): overdue tasks, and what's due today.
- **Your day:** today and overdue are counted in your time zone (Settings › General).

Todoist stays where your tasks live: nothing is edited or deleted there, and a task is only ticked off or added when you or an agent you allowed does it.

## Hewn's Notion connection

Hewn's own Notion connection reads your databases, ticks items off and adds items:
- `list_databases`: the databases it can see, with their properties; a status has its groups too (To-do, In progress, Complete)
- `list_items`: a database's items, with their properties as plain values and whether each is done, by the same rule as `mark_done`; it can list only the items not done, or only those done
- `mark_done`: marks an item done, by its checkbox or its status (the first option in the status's **Complete** group), and changes nothing else on it; an item already done is left as it is
- `mark_undone`: the undo of `mark_done`: clears the checkbox, or sets the status to the option you give it (the one `mark_done` said it had before), else to the first option in its **To-do** group
- `add_item`: adds an item with its title and, if you give them, other properties; a select takes one of its options, and adds none

It has no operation that deletes or archives, and none that changes an item's other properties.

It asks to reach `api.notion.com` and for a secret, a token of either kind:
- **An internal connection token (recommended).** Make an internal connection for your workspace at [notion.so/profile/integrations](https://www.notion.so/profile/integrations) and copy its token. It sees only what you share with it: in Notion, open a database, then **•••** › **Connections**, and add the connection.
- **A personal access token, the quick way.** Make one in Notion's settings. It sees what you see, with no sharing step, and runs out within a year.

Paste it in **Set up** on the connection's page in Connections. While nothing is shared with an internal connection token, the connection shows as **connected** with how to share, and so does its list of databases: an empty answer isn't a broken connection. A secret Notion refuses (wrong, revoked or run out) shows as **refused**; where to make a new one is on its page.

On its own it shows nothing on Home. Install [Notion Backlog](#notion-backlog), ask for an app that uses it ("Show my open Notion tasks on Home"), or let an agent call it.

### Notion Backlog

Notion Backlog, in Official Apps, keeps one Notion database as a backlog, through this connection. Install the connection first: Notion Backlog's page in Official Apps says it needs it, and its button goes to this connection's page.
- **Pick a database:** its page lists the databases the connection can see. For the one you pick, choose the checkbox or status that marks an item done, and, if you like, one property to show beside each item (a select, a status, a date, a person, text or a number). A database with no checkbox or status says so. **Change database** picks another; its list starts afresh.
- **The backlog:** its open items, in Notion's order, each with a link to it in Notion. Tick one off, and its checkbox is ticked or its status set to the first option in **Complete**, in Notion; nothing else on it changes. Add one with its title, and it's added to the database in Notion. An item ticked off today keeps its card and its place in the list, in green, until the next day. Tap its tick to put it back: its checkbox is cleared, or its status is set back to the one it had before.
- **On Home:** its widget shows how many items are open and the first ones, each with a box that ticks it off.
- **Refresh:** the page reads Notion again when you open it, if the last read was over an hour ago, and **Refresh** reads it at any time. When Notion can't be read, a notice above the items says why, with **Try again** and **Go to Notion connection**. Its install sheet suggests a schedule for `refresh` every hour, so the widget keeps up with what changed in Notion. The last list read stays in the app (titles, links and the property shown); when Notion can't be read, the list stays and the page says why.
- **Your agents and Daily Brief:** `backlog`, `tick` and `add` give agents you allow the same list and the same two actions. `tick` takes only an open item of the backlog's database; any other page is refused and left as it is. [Daily Brief](#daily-brief) gets a line: how many items are open, and the next three.

It deletes and archives nothing in Notion.

## Hewn's Ghost connection

Hewn's own Ghost connection reads posts on your Ghost site and writes drafts:
- **list_posts:** your posts, newest change first, or newest published first when asked, a page at a time; drafts, published or scheduled posts, or all, by words in the title or by a tag. Each has a link on the site and in the Ghost editor, the excerpt, the tags and how many words it has, and the list says where Ghost Admin is.
- **get_post:** one post, body included, as HTML.
- **create_draft:** a draft with a title and, if you give them, a body in HTML, an excerpt and tags.

It never publishes, schedules, changes or deletes a post. A draft it writes stays a draft until you publish it in Ghost.

It asks for two things:
- **Your site address,** as a setting, such as https://example.ghost.io. That host is the one host it reaches.
- **The Ghost secret.** In Ghost Admin, open **Settings** › **Integrations**, choose **Add custom integration**, name it Hewn, and copy the **Admin API key**.

Paste both in **Set up** on the connection page in Connections. A secret Ghost refuses (wrong, or the integration deleted) shows as **refused**, and **Replace…** on the connection page has the steps for a new one.

The Ghost secret can do more than this connection does: it could publish and delete. The connection has no operation for that. If you stop using it, delete the integration in Ghost.

On its own it shows nothing on Home. Install [Ghost Deck](#ghost-deck), ask for an app that uses it ("Draft a post in Ghost from my notes"), or let an agent call it.

### Ghost Deck

Ghost Deck, in Official Apps, shows the drafts waiting on your Ghost site, how long ago the last post went out and the next scheduled one, read through this connection. Install the connection first: Ghost Deck's page in Official Apps says it needs it, and its button goes to this connection's page.
- **The deck:** the drafts waiting, drawn as a fan of cards with the count beside it, then **Last post 6 days ago.** and the next scheduled post with when it goes out.
- **Drafts:** newest change first, each with the excerpt, when it was last changed, how many words it has and the tags. A press on a draft opens it in the Ghost editor, in a new tab. **Ghost Admin**, by **Refresh**, opens the site's Ghost Admin. Ghost Deck only reads: nothing is written to Ghost.
- **On Home:** its widget shows the drafts waiting, the last post and the next scheduled one; the medium size adds the three newest drafts.
- **Refresh:** the page reads Ghost again when you open it, if the last read was over an hour ago, and **Refresh** reads it at any time. Its install sheet suggests an hourly schedule for `refresh`. The last read stays in the app. When Ghost can't be read, the widget says so, and a notice above the drafts says why, with **Try again** and **Go to Ghost connection**. Posts saved here by an agent, not read from Ghost, say so at the foot of the page.
- **Your agents:** `get_deck` gives agents you allow the drafts, the last post and the next scheduled one, and `refresh` reads Ghost again.
- **Your day:** days and times are counted in your time zone and written in your language (Settings › General).
- **Sample data:** installed with **Start with sample data**, it shows made-up posts until Ghost is read, and the first read takes their place. [Remove sample data](sharing.md#remove-sample-data) takes them away before that.

## Health

Each connection reports its health: **connected**, **refused** (the service refused its secret: replace it), **expired** (a sign-in that ran out: sign in again) or **broken**. The **Connections** page lists each connection on one line: a status square on every line, the health in words only when it needs you, and the apps that use it as their glyphs at the right. Everything else is on the connection's page. When one needs you, it's in the [Inbox](using-hewn.md#the-inbox) too, a refused secret in red with what the service said. The row opens **Connections** with that connection marked, or signs you in again for one that uses a sign-in.

![The Connections page with two connections: Photo Library, refused, and Todo Service, used by Tasks Today](images/connections.png)

## A connection's page

Click a connection on the **Connections** page. Its sections, in order:
- **Operations:** run any of them from a form. The health check isn't among them: the line under the name shows the connection's health
- **Allowed to:** its secret and the sites it reaches
  - The secret's row says when you set it, never its value. **Replace…** opens the same sheet as **Set up**, where you paste a new one. Save there allows the secret only, so the sheet doesn't list the sites. When a site still waits for you, the new secret is saved and checked once you allow it.
  - **Revoke** beside it takes the connection's use of the secret back and keeps the value: the row then says **Not allowed**, and **Allow** gives it back.
  - A site it asks for and you haven't allowed has **Deny** and **Allow** beside it, and so does an ask to use another app.
    - An ask to use an app that isn't installed has neither: its row says "The app isn't installed.", and the connection asks again once the app is installed.
  - A site that comes from a setting with no address yet has neither. Its row says "No site address is set yet.", with **Set…**, which opens the setup sheet. There you type the address and allow the site in one step.
    - When the setting holds a value that isn't a site address, the amber dot is on the site's row, where **Set…** is.
  - A secret still missing has an amber dot and "Not set yet" in amber, as a missing setting has.
    - A connection that signs in for all of its secrets marks **Sign-in** under Settings instead, and these rows have no mark.
- **Settings**, when it has any: sign in again, and its settings, each saved when you leave the box
  - Before you sign in, **Sign-in** has an amber dot and "Not signed in" in amber.
  - A setting still missing has an amber dot by the name and "Not set yet" under the box until it's saved.
  - A box with a suggested value says "Not saved yet" under it. The value is saved when you leave the box.
  - Save another site in a setting the connection reaches, and the Allow sheet opens with that site. The connection can't reach the new site until you allow it. If you close the sheet, the site's row in **Allowed to** waits with **Allow**. The same site with another path asks nothing.
- **Agents:** which of your agents can use it
- **Used by:** the apps that call it
- **Recent calls:** its last calls, as in Activity

The page's head shows the connection's health, with a link to the service's site under its name when the connection names one. **Set up** is there when you have to approve something or fill in a setting. When the service refuses the secret, the head says **Refused**, the secret's row says who refused it, and **Replace…** is that row's main button. With two or more secrets, no row says which: the head says what the check found under **Refused**, then when it ran. A check that failed otherwise says how the connection is, what the check said, and when it ran, a line each, as **Not working**, then the service's words, then *Checked 2 min ago*. An address in the service's words is a link when a "/" follows the site's name, such as `example.com/`, and an `http://` address goes to that address. The pairing link of the Telegram connection is one such link. While the connection is not working, refused or expired, **Check again** by its status checks it again. The page also checks again each time you come back to its tab or window. What you typed into a setting and haven't saved stays when you allow something, close a sheet or save another setting, and so does a **Couldn't save** until you try again. When you leave the page before a setting is saved and the save fails, a message says which setting wasn't saved, with **Try again**. While a setting holds something not saved, or a sheet is open, coming back doesn't check: **Check again** does.

![Todo Service's page: connected, its operations (list_tasks, complete_task) and the app that uses it](images/connection-page.png)

**Change…** works as for any app ([Building apps](building-apps.md#changing-an-app)). A change that an agent asks for to a connection waits for [your approval](building-apps.md#your-approval) while the agent is on Checking required. In Auto Mode it waits for you too: an agent's change to a connection, or a new connection from an agent, always waits for your approval.

## From the terminal

```
hewn connections               connections, their health, and what uses them
hewn connect <id>              give an app its settings, secrets and approval; sign in if it needs to
hewn connect <id> --again      sign in anew
hewn secrets list|set|rm <id> [NAME] [--from <path>]
hewn config <id> [NAME value]  an app's settings that aren't secret
```

`hewn secrets set` asks for the value with a hidden prompt, or reads it from a file with `--from`, so it never lands in your shell history.

`hewn config <id> NAME` (and `hewn connect`) asks for a value, offering a suggested one in brackets: Enter takes it. A suggested value with characters the terminal can't show isn't offered: the prompt says so, and you type the value.

When `hewn config` saves another site in a setting that an app or connection reaches, it prints the `hewn grants approve` line to allow it. Until you run it, it can't reach the new site.

`hewn grants approve <id>` leaves a site from a setting with no address waiting, and prints the `hewn config` line to set the address first.
