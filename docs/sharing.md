# Sharing apps

An app you made can travel as a file or a link: you share it, someone installs it in their own Hewn, and it runs there as theirs. What travels is the code and its sample data, never your data.

## What travels and what never does

A shared app is one file, `<tool>.hewn.zip` (a link serves the same file), with one [version](building-tools.md#versions)'s files, on the [manifest's names](../spec/tools.md#the-manifest) since 0.5.0: its manifest (`app.json`), code (`src/`), tests, database migrations, pages (`ui/`) and **sample data** (`sample/calls.json`). Hewn adds one small file, `hewn-bundle.json`, that says which app and version it is: under `app`, and under `tool` too until 0.6.0. A Hewn before 0.5.0 says a file shared from 0.5.0 is from a newer Hewn. It also adds the [license](#license) you pick: its name in the manifest and a `LICENSE` file.

**Hewn never puts in it** your data, secrets, settings, conversations with the builder, logs, or anything that says whose Hewn it came from. The code is what your builder wrote, though, and a value can end up in it (a secret pasted into a request, an address in a test), so Share… checks it first.

<a id="sharing-a-tool"></a>

## Sharing an app

**Share…** on an app (in the top bar of Info and of the open app, or the app's menu) shows what the file would hold before you download it or make a link to it:

- **Contents:** anything that looks personal (an email address, coordinates), a long random string a secret might be, or a match for one of your settings, with file and line, partly hidden (**Show** reveals it). These are warnings: test data often trips them, so read them and decide.
- **Sample data:** how many calls it holds. Sharing needs it (below).
- **License:** what others may do with it ([below](#license)).
- **Download:** the file. Pick any version, not only the live one.
- **Link:** a link anyone can install that version from ([below](#links)).

Two things stop a share (a file and a link alike):

- **One of your own secrets is in the code, or anything shaped like one:** a secret you gave any of your apps, a model provider's secret, or something like `sk-…`, a GitHub, Slack or AWS token, a JWT or a private key (no Hewn would install it). Share… lists each by file and line, and **Change…** asks the builder to take them all out. Share again once the new version is live.
- **No sample data.** **Ask builder** adds it, or **Write it yourself**. A [connection](connections.md) shares without it; its sign-in never travels.

From the terminal: `hewn share <id> [--version N] [--out file]` prints the same findings and writes the file unless something stops it. `--version N` counts versions the way [`hewn rollback`](building-tools.md#from-the-terminal) does, from v1 at the install, so it can differ from the chip: the first line names both.

![Share Running Log: a version picker, its contents (its sample data, always included), its license (MIT, with the copyright line and a field for your name), Download and Link, and one link that works for 7 more days with Revoke](images/share.png)

## License

Share…'s **License** row says what others may do with your app, one of five:

- **MIT:** anyone may use, change and share it, as long as your copyright line stays with it.
- **Apache 2.0:** like MIT, and it says what anyone changed, with a patent grant.
- **GPL 3.0 or later:** anyone may use and change it; what they share from it stays under the GPL, code included.
- **CC0:** public domain: anyone may do anything with it, no credit needed.
- **All rights reserved:** no license. Others may install it, but not change it or pass it on without asking you.

An app built on your Hewn starts at MIT, and one of the Official Apps at Apache 2.0. An app that came from elsewhere starts at the license it came with, or at all rights reserved when it came without one (the row says so). You can always change it, except on a fork (below), and Hewn remembers your choice for that app. Choosing one never makes a new version: Hewn writes it into the file when you download it or someone fetches a link, as the manifest's `license` and a `LICENSE` file with the license's text and a copyright line, "Copyright (c) 2026 the Running Log authors" (CC0's says the rights are waived instead). All rights reserved writes neither, except on a fork (below). A link serves the license you've chosen for the app when it's fetched, and the install sheet shows the license an app comes with.

**Your name** in the field under it goes on the apps built on your Hewn, all of them, links already made included. An app that came from elsewhere is someone else's work: your name never goes on it, and a `LICENSE` it came with travels on. Shared under the same license, it goes as it came; under another, the new license comes first and the one it came with follows, as it was; all rights reserved adds nothing and drops nothing it came with.

**A fork** is an app that came from elsewhere and that you changed: Info says "Forked from". The license of a fork is the one the manifest of the original names, locked, and the row says so (Apache 2.0 for one of the Official Apps). When that manifest names none, the fork is all rights reserved. A `LICENSE` file the original came with is never read for a license, since a few words in it can take rights away, and it goes with the fork as it came.

An install sheet for an app whose manifest names no license, but that comes with a `LICENSE` file, says the license is in the `LICENSE` file, which opens from there.

A fork's `LICENSE` names the original's author and you, at all rights reserved too:

- The line "Forked from Daily Brief by Hewn" comes right above your copyright line. At all rights reserved, "All rights reserved." follows your copyright line.
- The author is Hewn for one of the Official Apps. For another app, the author is the name on the first copyright line of the `LICENSE` it came with. When that names no one, the line is "Forked from Plant Care".
- A `LICENSE` the original came with travels on after yours, as it was. At all rights reserved, Share… says so. When the files of the original can't be read, the fork's own `LICENSE` travels on in its place.

## Links

**Create…** on Share…'s Link row makes a link to the version picked there: `https://<your public address>/share/<code>`. Whoever has it can install that version, or download the file in a browser. Your Hewn serves it; nothing is uploaded anywhere.

- **One version.** A link always serves the version it was made for, never a later one: a newer version needs a new link, and gets checked again.
- **Expires:** after 1 day, 7 days (unless you pick another), 30 days, or **Never**, which turns the line under it red: anyone with the link can install the app until you revoke it.
- **Shown once.** Copy the link when it's made: Hewn keeps only a fingerprint of it, so it can't show it again. Make another if you lose it.
- **Revoke:** Share… lists the links that still work, with their version, how long they have left and how often they were downloaded (a count, never who). **Revoke** stops one at once. Deleting the app stops all of them, for good.

A link needs your Hewn to be reachable from the internet: a [public URL](remote-access.md), or a [tunnel](agents.md) that's up. Without one, the Link row says "Links need a public address" and links to Settings › Remote access. A quick tunnel (`hewn tunnel start --quick`) gets a new address each time it starts, so its links stop working then; a named tunnel or a public URL keeps them.

A link's code is 192 random bits, so it can't be guessed, and search engines are told to keep out. But anyone it's passed on to can use it until it expires or you revoke it: share it as you would the file. See [what the public address exposes](remote-access.md#what-the-public-address-exposes).

## Sample data

Sample data (`sample/calls.json`) is a list of calls to an app's operations that fill an empty app with made-up entries. Whoever installs your app can start with it instead of an empty page, and screenshots show it (each build's, and Official Apps' cards).

Builders write it with a new app and keep it working through changes. For an older app, **Ask builder** in Share… adds some, or **Write it yourself** opens an editor with each operation's inputs beside it. Saving makes a new version, live only if every call runs without error on an empty app, with no secrets, settings, network, other apps or model. The format is in [the app spec](../spec/tools.md#sample-data-since-25).

If the sample data stops at a call, the app starts empty, on an install as on Start over. The install's page says "The sample data didn't go in." with **Ask builder to fix**, which puts the call and its error in the Change box.

<a id="installing-a-tool-someone-shared"></a>

## Installing an app someone shared

**Install from a file or link** (under **+ New** › **Install**, in Settings › Data, and in `⌘K`) takes a `.hewn.zip` up to 5 MB, or a link to one. Hewn fetches a link itself, over `https` only, and follows redirects only to other public `https` addresses (never your machine, its network or an internal name).

First, [your builder](concepts.md#hewns-two-jobs) reads the code, usually in under a minute, and says:

- **Summary:** the app in a sentence. **Data**, folded under it, says what it keeps and where your data goes.
- **Findings:** warnings such as data leaving for a host the description doesn't mention, or a [grant](concepts.md#grants) it never uses, each with **Show** for the code at that line.

It reads up to 40 KB a file and 200 KB in all, not the npm packages; **Not read** names what it skipped. It gets the code and nothing else (no apps, no web), and text in the code that tries to steer it is itself a warning.

It's advice: the code is what runs, and **Source code ›** has all of it. **Install anyway** skips the reading; **Cancel** installs nothing. On a hosted Hewn, the reading uses Credits.

With **Reading code: When I ask** in Settings › AI ([models](models.md#building-tools)), nothing is read by itself: the sheet opens with what the app says of itself, says the code wasn't read, and **Run a scan** reads it.

Then one sheet shows:

- **Summary**, with **Data** folded under it, its warnings, and **Source code ›**: every file, as it is, before you install it.
- **Access:** the hosts it reaches, a model, other apps, secrets or settings. This is a preview: nothing is granted by installing. The app asks once it's installed, as any new app does. An app it works with but doesn't need shows as "Works with" that app, with "Optional:" and how many operations it calls under it, each one in the **Operations** fold under the count, by the first sentence of its description, with what it does (read, write or destructive): it's asked for only once you have that app. Its ask opens a sheet as the install ends, as one it needs does: **Not now** opens the app, and the ask waits in the Inbox. The tag beside each other app says what the calls do: **read** when every call only reads, **write** when one writes, **destructive** when one deletes. It comes from that app when you have it. For an install from Official Apps, it comes from the copy there. Otherwise, until you have that app, the tag is **use**.
- **Name:** its own, or "Plant Log 2" if you already have a Plant Log. The app's id comes from the name.
- **Start with sample data**, when it has some. It starts unticked: tick it to try the app on its examples first.

Installing runs the app's own tests, as for any build, but no builder: the code is the file's, checked as an app [an agent writes itself](building-tools.md#tools-an-agent-writes-itself) is. Then the app opens and asks for what it needs.

Info and [Activity](using-hewn.md#activity) show where it came from: Info says "from a file · Plant Log v7", or "from a link · anna.example.com" (the host the file was really served from); Activity says "Installed from a file", or "Installed from anna.example.com". It's yours now: change it like any app; nothing pulls updates from where it came.

Once you change it, it's a fork with numbers of its own, from v1, as an [Official App you change](using-hewn.md#updates) is: Info then says "Forked from a file v7". A version you share goes out as the number you see on it, the fork's or the one it came with, and whoever installs it sees that number.

A file is refused before anything installs, with the reason, if it:

- isn't a shared Hewn app
- is over 5 MB or 1,000 files
- has clashing or `..` paths
- has npm dependencies that aren't registry versions
- carries `.npmrc` or files an app never keeps (`CLAUDE.md`, dotfiles, `node_modules`)
- needs a newer Hewn (`hewn upgrade`)

Code that imports anything outside the app fails to install.

From the terminal: `hewn install <file.hewn.zip | https://…> [--name "Plant Log 2"] [--no-sample]`.

<a id="official-tools"></a>

## Official Apps

**+ New** › **Install** › **Official Apps** lists the apps that ship with Hewn: Habits, Plant Log, Gift Ideas, Kid Quotes, Idea Tracker, Reading List, Running Log, Aurora Watch, the [GitHub](connections.md#hewns-github-connection), [Telegram](connections.md#hewns-telegram-connection), [Todoist](connections.md#hewns-todoist-connection), [Garmin](connections.md#hewns-garmin-connection), [Notion](connections.md#hewns-notion-connection) and [Ghost](connections.md#hewns-ghost-connection) connections, [Issue Tracker](connections.md#issue-tracker), which follows GitHub issues through the GitHub connection, [Hewn Feedback](connections.md#hewn-feedback), which posts your feedback on Hewn as issues on GitHub and follows them, [Todoist Today](connections.md#todoist-today), today's and overdue Todoist tasks through the Todoist connection, [Garmin Trend](connections.md#garmin-trend), the training and recovery trend through the Garmin connection, [Notion Backlog](connections.md#notion-backlog), one Notion database as a backlog through the Notion connection, [Ghost Deck](connections.md#ghost-deck), the drafts waiting on your Ghost site through the Ghost connection, and [Daily Brief](connections.md#daily-brief), which sends you one message a day on Telegram with lines from the others (`seeds/` in the repo). An app that needs one you don't have yet says so on its card, its page and its install sheet ("Needs the GitHub connection."). In each place, **Go to GitHub connection** takes you to its page in Official Apps, where you install it. Back on the app's page, its **Install** is there again. One it only works with doesn't hold it. A connection that asks for a secret (a token or a key) says so on its install sheet, and its page has a **Secret** card: what kind it is, what it lets the connection do and not, and where to make one. Paste it under **Connections** › the connection › **Set up** once it's installed, not in an app. **Install** opens the same sheet as for a file, with Hewn's reading already in it; **Run a scan** has your builder read it too. They're yours once installed.

Get started starts empty, with no sample data, since its data is how far you are in it.

Some Official Apps suggest a schedule. Aurora Watch, for example, suggests fetching tonight's forecast daily at 18:00, so tonight is ready when you look. Its page also reads the forecast when you open it, if the last read was over a day ago, and **Refresh** at its foot reads it at any time. The install sheet lists each one under **Schedules**, with when it runs and a switch that starts on. The reason for each is in a **Why** fold under it. A schedule you leave on is set up once the app is installed. It runs like a schedule you added yourself, and you can pause it or remove it in Info › Schedules. A schedule you turn off on the sheet isn't set up. Only a read or write operation can be suggested. An app from a file or a link doesn't come with a schedule.

![Install Plant Log, one of the Official Apps: its summary, with what it keeps and sends where folded under it, a warning that it sends a photo to the model when asked, Source code, Access, its license (Apache 2.0), its name and Start with sample data](images/install.png)

## Remove sample data

Info › Data › **Remove sample data** deletes the sample entries an app started with, and nothing you added. It shows while some are left, with how many, and asks first.

- An entry you changed is yours from then on, and stays. So does a sample entry that holds one of yours, such as a sample kid with a quote you added.
- It shows before the app is ready too, such as Plant Log before a model is set up.
- It covers sample data put in from Hewn 0.5.0 on. Sample entries an older Hewn put in carry no mark, so **Remove sample data** doesn't count them.
  - [Start over](#start-over) with **Install sample data** puts the sample data in again, marked.
  - Start over also deletes the entries you added, so use it only if you want those gone too.
- Agents can do the same through the `remove_sample_data` operation of the app. How many entries went is in Activity.
- Every Official App but Get started and the connections has sample data. An app you build gets it from its builder, with [the sample data](../spec/tools.md#removing-sample-data-since-29).

## Start over

Info › Data › **Start over** empties an app's data and keeps the app: after trying it with sample data, or any time you want it empty. You type the app's id to confirm, can tick **Install sample data** (when it has some), and press **Delete the data**. From the terminal: `hewn data reset <id> [--sample]`.

<a id="is-it-safe-to-install-a-tool-from-someone-else"></a>

## Is it safe to install an app from someone else?

It runs in the same sandbox and through the same checks as an app your builder makes. Its code can use only its own files and npm registry packages.

Nothing in the file grants it anything: it asks for hosts, a model or your other apps after it's installed, one grant at a time, and a shared connection signs in with your own account.

Your builder's reading is advice, not a guarantee; read **Source code** if you're unsure. A link is as trustworthy as whoever sent it. See the [threat model](threat-model.md).

Sharing by link: anyone with the link can install that version until it expires or you revoke it. **Never** means exactly that; pick an expiry when in doubt.
