# Connections

A **connection** is a [tool](concepts.md#tools) that wraps one service you have an account with: Todoist, GitHub, Notion, YNAB, a server at home. It's the only kind of tool that holds credentials. Other tools reach the service through the connection's [operations](concepts.md#tools), so a tool can do exactly what those operations allow: a GitHub connection without `delete_repo` can't delete a repository.

Connections are on **Accounts**.

## Getting one

Mention the service when you ask for a tool:

> Put my overdue Todoist tasks on Home.

The proposal says it **needs a new connection**, and Hewn builds the connection first, then the tool that uses it. Or start from the connection: **Accounts → Add a connection**, name the service, and describe what you want from it.

Two ship with Hewn: [GitHub](#hewns-github-connection) and [Garmin](#hewns-garmin-connection), under **+ New** › **Or install** › **One of Hewn's tools**.

An agent you let make new tools can make a connection too. While it waits for [your approval](building-tools.md#your-approval), it's on Accounts with the icon its build drew and the words **waits for your approval**, and in the [Inbox](using-hewn.md#the-inbox). Click it to open its build page, where you allow it or not.

When it's built, the connection asks you for what it needs (its [grants](concepts.md#grants)):
- **hosts** it may reach, such as `api.todoist.com`
- **a key** (API token), with where to find it in the service
- **settings** that aren't secret, such as your server's address
- **a sign-in**, for services you sign in to with a username and password instead of a key: Hewn walks you through it step by step, with the code the service sends if it sends one

Not yet: services that only let other apps in through their own **Sign in with…** or **Allow access** page (OAuth), such as Google Calendar, Gmail, Spotify or Strava. Hewn can't connect to those. Ask for one, and the intake says so and offers what works, such as a calendar's secret iCal address or an export to import.

Keys are stored encrypted, with the secrets key in your Keychain (macOS) or keyring (Linux), and passed to the connection per call. No tool or agent ever sees them, and a result that contains one is withheld.

Hewn hides a key where a connection hands it out in a result, an error or a log line, within [limits](threat-model.md#what-isnt-protected): a key of 8 characters or more whole, and in one written as JSON (such as a key file), each of its fields of 16 characters or more other than an email address alone (a connection string with a password in it is looked for) or a field that holds something public and looks so (a token set's scopes, a Google key file's addresses). A shorter one isn't looked for: it would match ordinary text by accident. A key is at most 64 KB, a connection's keys at most 256 KB together, and at most 16 of the values Hewn hides. For a certificate bundle, store only the certificate the service needs. Keys stored before these limits keep working.

## Hewn's GitHub connection

Hewn's own GitHub connection reads issues and writes nothing to GitHub:
- **list_issues:** a repository's issues, open, closed or all of them, and only those one person opened if you name them (pull requests are left out)
- **get_issue:** one issue with its state, labels, milestone and comments
- **get_account:** whose token it holds

It asks to reach `api.github.com` and for a fine-grained token. Make one at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new): under **Repository access** choose **Public repositories**, and leave every permission off. GitHub then lets it read every public repository, and nothing else. Paste it in the connection's **Set up** on Accounts. A token GitHub refuses (wrong, expired or revoked) shows as **expired** there, with where to make a new one.

On its own it shows nothing on Home. Ask for a tool that uses it ("Show the open issues of hewntools/hewn on Home"), or let an agent call it.

## Hewn's Garmin connection

Hewn's own Garmin connection reads your own Garmin Connect data through Garmin's Personal API, and writes nothing to Garmin. Each operation takes a range of days, by default the last week up to today wherever you are:
- **get_sleep:** sleep per night, up to 31 nights at a time
- **list_activities:** your activities, newest first, with their kind, start, duration, distance, calories and heart rate
- **get_steps:** steps per day, with the day's goal and distance, up to 28 days at a time
- **get_recovery:** overnight heart rate variability and the daily Body Battery report, up to 31 days at a time

It asks to reach `personal.connectapi.garmin.com` and for a Personal API key. Make one in Garmin Connect on the web, at [connect.garmin.com/app/settings/personalApiToken](https://connect.garmin.com/app/settings/personalApiToken), and paste it in the connection's **Set up** on Accounts: Garmin shows it only once. No password is typed into Hewn. The connection trades the key for a short-lived token by itself and makes a new one when it runs out; that token stays in memory and is never stored.

Garmin lets a key last a year at most. When it has run out (or you revoked it), the connection shows as **expired** on Accounts, with where to make a new one. Open the connection from Accounts and **Replace** its key with the new one: it works again without installing it again.

Trading the key for a token is a POST, so with `HEWN_NETWORK=get` ([trying a backup](data.md#trying-a-backup-without-it-acting-for-you)) the connection can't read.

On its own it shows nothing on Home. Ask for a tool that uses it ("Show last night's sleep from Garmin on Home"), or let an agent call it.

## Health

Each connection reports its health: **connected**, **expired** (sign in again) or **broken**. Accounts shows it for each, with the tools that use the connection. When one needs you, it's in the [Inbox](using-hewn.md#the-inbox) too.

![Accounts with two connections: Photo Library, expired and used by nothing yet, and Todo Service, connected and used by Tasks Today](images/accounts.png)

## A connection's page

Click a connection on Accounts:
- **Operations:** run any of them from a form, including `health`
- **Used by:** the tools that call it
- **Settings**, when it has any: sign in again, and its settings, with one Save

The page's head shows the connection's health and what it still needs (a key, a setting), with **Set up** when you have to approve something or fill in a setting.

![Todo Service's page: connected and checked just now, its operations (list_tasks, complete_task, health) and the tool that uses it](images/connection-page.png)

**Change…** works as for any tool ([Building tools](building-tools.md#changing-a-tool)). A change that an agent asks for to a connection waits for [your approval](building-tools.md#your-approval) while the agent is on Checking required. On Full auto it goes live once the automated checks pass, unless it reaches a new host or asks for a new key or setting: that waits for you.

## From the terminal

```
hewn accounts                  connections, their health, and what uses them
hewn connect <id>              give a tool its settings, keys and approval; sign in if it needs to
hewn connect <id> --again      sign in anew
hewn secrets list|set|rm <id> [NAME] [--from <path>]
hewn config <id> [NAME value]  a tool's settings that aren't secret
```

`hewn secrets set` asks for the value with a hidden prompt, or reads it from a file with `--from`, so it never lands in your shell history.

`hewn config <id> NAME` (and `hewn connect`) asks for a value, offering a suggested one in brackets: Enter takes it.
