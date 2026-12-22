# Your data

Everything lives in Hewn's home folder, `~/.hewn` (or wherever `HEWN_HOME` pointed when you ran `hewn service install`). Each [tool](concepts.md#tools) has its own SQLite database there. Hewn's log is `~/.hewn/logs/hewn.log`. The short-lived files the secrets key reaches workerd through are kept elsewhere where they can be: on Linux in your runtime folder (in memory), or wherever `HEWN_SECRETS_DIR` says ([details](remote-access.md#0-hewn-and-a-builder-on-the-server)).

Settings › Data has most of this page in one place:

![Settings › Data: a warning that backups are on the same disk as your data; Backups, last made just now, nightly, 7 daily and 4 weekly kept, with Back up now; the backup folder, ~/.hewn-backups, with Change; Keep call logs, 2 weeks; Each tool's data, up to 100 MB; Install from a file or link; and Deleted tools, Gift Ideas, with Delete forever and Restore](images/settings-data.png)

## Backups

Hewn backs up every night: one zipped snapshot of all tools' data and Hewn's own state. It keeps the last 7 days, and one a week for 4 weeks before that. A backup never contains secrets in plain text or usable agent tokens.

Backups go to `~/.hewn-backups` (next to the home, named after it). Put them somewhere safer, such as a synced folder or another disk:

```sh
hewn backup dir ~/Library/Mobile\ Documents/com~apple~CloudDocs/hewn-backups
```

Or Settings › Data › Folder. Settings › Data warns you when backups are on the same disk as the data: if that disk fails, both are lost.

A backup can be read only by the account Hewn runs as. When that's a separate `hewn` account ([Running Hewn as a separate user](threat-model.md#running-hewn-as-a-separate-user)), pick a folder that account syncs, or a disk; a folder your own account syncs can't read them. Copy or restore one with `sudo -iu hewn`.

```
hewn backup now                 a backup right away (also Settings › Data › Back up now)
hewn backup list
hewn backup restore <date|file>
```

Restoring replaces the data and keeps Hewn running: it stops and starts its runtime itself. What was replaced is kept next to the data. Hewn also takes a backup itself before every upgrade, and before migrating a tool's data to a new version.

### Trying a backup without it acting for you

To look at a backup in a second Hewn (another home, another machine) while yours keeps running, restore it there and start that one with [schedules](concepts.md#schedules) and the network off, so it can't run a schedule twice or post anything in your name:

```sh
HEWN_HOME=~/hewn-try HEWN_PORT=7727 hewn backup restore ~/hewn-backups/hewn-backup-2026-11-18.zip
HEWN_HOME=~/hewn-try HEWN_PORT=7727 HEWN_SCHEDULES=off HEWN_NETWORK=off hewn serve
```

`HEWN_NETWORK=get` lets your tools read from the sites they're allowed (GET and HEAD only).

Its secrets were stored with your Hewn's key, so [connections](connections.md) need signing in again there: skip that to keep it from touching your accounts.

With `HEWN_SCHEDULES=off`, a build that was running when the backup was made stays stopped there, saying so, and one waiting behind another doesn't start: either would run on your builder and your plan. Without it, they start again.

`HEWN_HOME=~/hewn-try hewn status` shows the switches: `schedules off · network off` (or `network GET only`).

## Export

**Export data** in a tool's menu, or **Export** in Info › Data, downloads all its data as JSON. Or `hewn export <id> --out file.json`. Info › Data also shows how many rows the tool keeps and when it last wrote.

Export is your data, for you. A backup is all of Hewn, and **Share…** is the tool, for someone else ([Sharing tools](sharing.md)):

| | [Backup](#backups) | Export | [Share…](sharing.md) |
| --- | --- | --- | --- |
| **For** | you: restoring, or [a new machine](#moving-to-a-new-machine) | you: one tool's data | someone else: one tool |
| **Your data** | every tool's | that tool's, as JSON | never |
| **Code** | every tool, with its versions | no | one version's code, tests, migrations and screens |
| **[Sample data](sharing.md#sample-data)** | yes | no | yes |
| **Secrets** | encrypted, with the key kept outside the backup | no | never |
| **Hewn's own state** (agents, grants, settings, call logs) | yes, with agent tokens only as hashes | no | never |

## How big a tool's data can get

Each tool's data has a size limit: 100 MB unless you change it (Settings › Data › Each tool's data). A write past it fails, with the call that made it ("Plant Log's data is at its 100 MB limit…"); reading and deleting still work.

The limit applies to the test copies Hewn makes too, so a tool whose tests or sample data write past it doesn't install. A tool already over a new, lower limit keeps its data but can't add more.

From the terminal:

```
hewn data limit                 each tool's limit, and the tools with their own
hewn data limit 250             every tool's limit, in MB
hewn data limit <id> 1000       one tool's own (default: back to every tool's)
```

When the disk with Hewn's data is nearly full (less than 1 GB free, or a tenth of a small disk), no tool can add data: a call that would fails with "Plant Log can't save more: the disk with Hewn's data has less than 1 GB free." Reading still works, and Hewn keeps running. Free some space and tools can save again within seconds.

## Start over

Info › Data › **Start over** empties a tool's data and keeps the tool; a copy of its data is kept aside first. `hewn data reset <id>` from the terminal. See [Sharing tools](sharing.md#start-over).

## Versions and rollback

Every change to a tool is a new version, and your data moves forward with it. Restore an earlier version from **Versions** (Info) or `hewn rollback <id> [version]`. See [Building tools](building-tools.md#versions).

## Deleted tools

Deleting a tool keeps its data. Settings › Data › Deleted tools brings it back (**Restore**), or deletes it forever. See [Building tools](building-tools.md#deleting-a-tool).

## Call logs

Every call to a tool is logged: who called it, when, how it went, up to 200 of its log lines (500 characters each) and a failed call's error. Stored secrets are never in them.

Settings › Data › Keep call logs sets how long (two weeks by default); builds, [grants](concepts.md#grants) and access changes are always kept. See them with `hewn logs <id>` or in [Activity](using-hewn.md#activity). Agents can read them too ([A tool's log](agents.md#a-tools-log)).

## The secrets key

Your stored secrets (a connection's keys and sign-ins) are encrypted with one key, kept outside the Hewn home. `hewn doctor` says where:
- **macOS:** in your login Keychain.
- **Linux with a desktop keyring** (GNOME Keyring, KWallet): in the keyring.
- **Linux without one** (a server, WSL): in a file, `master.key`, in the Hewn home, readable by you alone.
- **Handed in at start:** in a file you give Hewn each time it starts, as a container does with its secrets. Hewn reads it once, keeps it in memory, and never writes it anywhere.

To hand the key in, make one with `hewn secrets-key new <file>`, outside the Hewn home, and set `HEWN_SECRETS_KEY_FILE` to that file in `hewn serve`'s environment. `HEWN_SECRETS_KEY` can hold the key itself, but other programs running as you can read a process's environment, so use the file where you can. The file is then the only copy of the key: without it, your stored secrets can't be read, so keep it as safe as they are.

A home that keeps its key in `master.key` moves to a handed-in key with the same key: copy `master.key` outside the home, hand that copy in, and Hewn removes `master.key` at its next start. A different key is refused.

Hewn makes a new key only for a home that holds no secrets yet. If a home holds secrets and its key isn't where it's kept (the home was moved or restored on another machine, or the file is gone), Hewn doesn't start, and says why. Bring the key back (below). If the key is lost for good, `hewn secrets-key new --yes` makes a new one: the secrets the home holds stay unreadable, and each tool asks for its keys again.

## Moving to a new machine

Backups never contain the secrets key, so secrets restored on another machine (or in another home folder) can't be read. If Hewn was running when you restored, it starts again: `hewn doctor` and the restore list them, and each tool asks for its keys again. A home that has no key yet doesn't start on the restored secrets: see [the secrets key](#the-secrets-key).

To keep them, bring the old key across before you restore:
- **macOS:** on the old Mac, `security find-generic-password -s hewn-master -a <old home path> -w`. On the new one, `security add-generic-password -U -s hewn-master -a <new home path> -w <key>`. 
- **Linux or WSL with a key file:** copy `<old home>/master.key` to the new home (mode 600).
- **Linux with a desktop keyring:** `secret-tool lookup service hewn-master home <old home path>`, then `secret-tool store --label="Hewn secrets key" service hewn-master home <new home path>` and paste it.
- **A key handed in at start:** hand the new Hewn the same file.

Then `hewn backup restore <file>` and `hewn service restart`. Keep the key as safe as the secrets themselves.
