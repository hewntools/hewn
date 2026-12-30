# Your data

Everything lives in the Hewn home folder, `~/.hewn` (or wherever `HEWN_HOME` pointed when you ran `hewn service install`). Each [app](concepts.md#tools) has its own SQLite database there. The log is `~/.hewn/logs/hewn.log`. The short-lived files the secrets key reaches workerd through are kept elsewhere where they can be: on Linux in your runtime folder (in memory), or wherever `HEWN_SECRETS_DIR` says ([details](remote-access.md#0-hewn-and-a-builder-on-the-server)).

Settings › Data has most of this page in one place:

![Settings › Data: a warning that backups are on the same disk as the data; Backups, last made just now, every night, keeping 7 daily and 4 weekly, with Back up now; the backup folder, ~/.hewn-backups, with Change; Keep call logs, 2 weeks; Data per app, 100 MB; Install from a file or link; and Deleted apps, Gift Ideas, with Delete forever and Restore](images/settings-data.png)

## Backups

A backup is made every night: one zipped snapshot of all apps' data and Hewn's own state (agents, grants, settings). The last 7 days are kept, and one a week for 4 weeks before that. A backup never contains secrets in plain text or usable agent tokens.

Backups go to `~/.hewn-backups` (next to the home, named after it). Put them somewhere safer, such as a synced folder or another disk:

```sh
hewn backup dir ~/Library/Mobile\ Documents/com~apple~CloudDocs/hewn-backups
```

Or in Settings › Data: **Change** beside the folder, and **Save**. The folder must be an absolute path (one that starts with `~/` is in the home folder of the account Hewn runs as) that Hewn can write to. It can't be:
- `/` or a folder the Hewn home is in
- a system or tool folder, such as `/usr/local` or `/opt/homebrew`, or one that holds one

A folder that can't be used isn't saved, and the reason shows, such as a disk that isn't connected or a folder macOS keeps private (System Settings › Privacy & Security). `hewn backup dir` says it too, with the system's own error on the next line. A warning shows in Settings › Data when backups are on the same disk as the data: if that disk fails, both are lost.

A backup can be read only by the account Hewn runs as. When that's a separate `hewn` account ([Running Hewn as a separate user](threat-model.md#running-hewn-as-a-separate-user)), pick a folder that account syncs, or a disk. Your own account can't read them, so a folder it syncs won't do. Copy or restore one with `sudo -iu hewn`.

```
hewn backup now                 a backup right away (also Settings › Data › Back up now)
hewn backup list
hewn backup restore <date|file>
```

Restoring replaces the data and keeps Hewn running: it stops and starts its runtime itself. What was replaced is kept next to the data. A backup is also made before every upgrade.

<a id="trying-a-backup-without-it-acting-for-you"></a>

### Test restore

To look at a backup in a second Hewn (another home, another machine) while yours keeps running, restore it there and start that one with [schedules](concepts.md#schedules) and the network off, so it can't run a schedule twice or post anything in your name:

```sh
HEWN_HOME=~/hewn-try HEWN_PORT=7727 hewn backup restore ~/hewn-backups/hewn-backup-2026-11-18.zip
HEWN_HOME=~/hewn-try HEWN_PORT=7727 HEWN_SCHEDULES=off HEWN_NETWORK=off hewn serve
```

`HEWN_NETWORK=get` lets your apps read from the sites they're allowed (GET and HEAD only).

The restore gives the new home a secrets key of its own first, so it starts. The backup's secrets were stored with your Hewn's key, so there they count as not set, and [connections](connections.md) need signing in again: skip that to keep it from touching your accounts.

With `HEWN_SCHEDULES=off`, a build that was running when the backup was made stays stopped there, saying so, and one waiting behind another doesn't start: either would run on your builder and your plan. Without it, they start again.

`HEWN_HOME=~/hewn-try hewn status` shows the switches: `schedules off · network off` (or `network GET only`).

## Export

**Export data** in an app's menu, or **Export** in Info › Data, downloads all its data as JSON. Or `hewn export <id> --out file.json`. The file names the app as `app`, and as `capability` too until 0.6.0. Info › Data also has how many rows the app keeps and when it last wrote.

Export is your data, for you. A backup is all of Hewn, and **Share…** is the app, for someone else ([Sharing apps](sharing.md)):

| | [Backup](#backups) | Export | [Share…](sharing.md) |
| --- | --- | --- | --- |
| **For** | you: restoring, or [a new machine](#moving-to-a-new-machine) | you: one app's data | someone else: one app |
| **Your data** | every app's | that app's, as JSON | never |
| **Code** | every app, with its versions | no | one version's code, tests, migrations and pages |
| **[Sample data](sharing.md#sample-data)** | yes | no | yes |
| **Secrets** | encrypted, with the key kept outside the backup | no | never |
| **Everything else** (agents, grants, settings, call logs) | yes, with agent tokens only as hashes | no | never |

<a id="how-big-a-tools-data-can-get"></a>
<a id="how-big-an-apps-data-can-get"></a>

## Size limit

Each app's data has a size limit: 100 MB unless you change it (Settings › Data › Data per app). A write past it fails, with the call that made it ("Plant Log's data is at its 100 MB limit…"). Reading and deleting still work.

The limit applies to the test copies too, so an app whose tests or sample data write past it doesn't install. An app already over a new, lower limit keeps its data but can't add more.

From the terminal:

```
hewn data limit                 each app's limit, and the apps with their own
hewn data limit 250             every app's limit, in MB
hewn data limit <id> 1000       one app's own (default: back to every app's)
```

In the settings API (`PUT /api/settings`), the limits are `appDataLimitMB` and `appDataLimitsMB` (`{ "plant-log": 1000 }`). Their old names, `toolDataLimitMB` and `toolDataLimitsMB`, work too until 0.6.0. A change that gives one limit under both names, with different values, takes the one that differs from the limit as it is. If neither is the limit as it is, the change is refused. A `platform.json` that holds both, with different values, is read by the old name (only a Hewn before 0.5.0 writes it after 0.5.0 has), and `hewn doctor` says which line to delete.

When the disk with the Hewn home is nearly full (less than 1 GB free, or a tenth of a small disk), no app can add data: a call that would fails with "Plant Log can't save more: the disk with Hewn's data has less than 1 GB free." Reading still works, and Hewn keeps running. Free some space and apps can save again within seconds.

## Start over

Info › Data › **Start over** empties an app's data and keeps the app. `hewn data reset <id>` from the terminal. See [Sharing apps](sharing.md#start-over).

## Versions and rollback

Every change to an app is a new version, and your data moves forward with it. Restore an earlier version from **Versions** (Info) or `hewn rollback <id> [version]`. See [Building apps](building-tools.md#versions).

<a id="deleted-tools"></a>

## Deleted apps

Deleting an app keeps its data. In Settings › Data › Deleted apps, **Restore** brings it back, and **Delete forever…** deletes it for good. See [Building apps](building-tools.md#deleting-an-app).

## Call logs

Every call to an app is logged: who called it, when, how it went, up to 200 of its log lines (500 characters each) and a failed call's error. Stored secrets are never in them.

Set how long in Settings › Data › Keep call logs (two weeks by default). Builds, [grants](concepts.md#grants) and access changes are always kept. See them with `hewn logs <id>` or in [Activity](using-hewn.md#activity). Agents can read them too ([An app's log](agents.md#a-tools-log)).

## The secrets key

Your stored secrets (connections' sign-ins included) are encrypted with one key, kept outside the Hewn home. `hewn doctor` says where:
- **macOS:** in your login Keychain.
- **Linux with a desktop keyring** (GNOME Keyring, KWallet): in the keyring.
- **Linux without one** (a server, WSL): in a file, `master.key`, in the Hewn home, readable by you alone.
- **Handed in at start:** in a file you give Hewn each time it starts, as a container does with its secrets ([Hewn in Docker](docker.md) always does). Hewn reads it once, keeps it in memory, and never writes it to its data.

To hand the key in, make one with `hewn secrets-key new <file>`, outside the Hewn home, and set `HEWN_SECRETS_KEY_FILE` to that file in `hewn serve`'s environment. This is meant for a container or `hewn serve`: `hewn service install` doesn't carry the variable into the service. `HEWN_SECRETS_KEY` can hold the key itself, but other programs running as you can read a process's environment, so use the file where you can. The file is then the only copy of the key: without it, your stored secrets can't be read, so keep it as safe as they are.

workerd reads the key from a short-lived file at each start. With a handed-in key, that file is never in the data folder: on Linux it goes to your runtime folder (in memory), and where there's none (a container), set `HEWN_SECRETS_DIR` to a folder in memory (tmpfs) outside the Hewn home. macOS has no folder in memory Hewn will use: there, set it to a folder of yours outside the Hewn home, which only you can open. Hewn doesn't start otherwise ([details](remote-access.md#0-hewn-and-a-builder-on-the-server)).

A home that keeps its key in `master.key` moves to a handed-in key with the same key: copy `master.key` outside the home, hand that copy in, and Hewn removes `master.key` at its next start. A different key is refused.

A home started with a handed-in key notes that it was, in `secrets-key.json` (a check value made with the key, never the key itself), so its commands look for the key handed in, and a later start knows the key again. A key that isn't the home's doesn't start: one that opens none of the secrets the home holds, or another than the home started with. If it's meant to be the home's new key (a backup tried somewhere new, say), hand it in and run `hewn secrets-key new --yes`: the secrets the home holds then count as not set.

Hewn makes a new key only for a home that holds no secrets yet. If a home holds secrets and its key isn't where it's kept (the home folder was moved or copied to another machine, or the key file is gone), Hewn doesn't start, and says why. Bring the key back (below). If the key is lost for good, `hewn secrets-key new --yes` makes a new one: the secrets the home holds stay unreadable, and each app asks for its secrets again.

## Moving to a new machine

Backups never contain the secrets key, so secrets restored on another machine (or in another home folder) can't be read. Hewn starts anyway: `hewn doctor` and the restore list them, and each app asks for its secrets again. A Hewn that's handed its key at start (in [Docker](docker.md#the-key), say) doesn't start on a key that opens none of them, until `hewn secrets-key new --yes` makes that key the home's. A restore into a home that has no key yet gives it one first, before the backup's secrets come in.

To keep them, bring the old key across before you restore:
- **macOS:** on the old Mac, `security find-generic-password -s hewn-master -a <old home path> -w`. On the new one, `security add-generic-password -U -s hewn-master -a <new home path> -w <key>`. 
- **Linux or WSL with a key file:** copy `<old home>/master.key` to the new home (mode 600).
- **Linux with a desktop keyring:** `secret-tool lookup service hewn-master home <old home path>`, then `secret-tool store --label="Hewn secrets key" service hewn-master home <new home path>` and paste it.
- **A key handed in at start:** hand the new Hewn the same file.

Then `hewn backup restore <file>` and `hewn service restart`. Keep the key as safe as the secrets themselves.
