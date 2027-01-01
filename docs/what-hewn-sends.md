# What Hewn sends

Nothing about you, your apps or how you use them, unless you say yes to usage counts. Then a few numbers, once a day, and nothing else.

## On its own: the release check

At most twice a day, Hewn checks for a newer release. It asks npm which versions are out (a git checkout asks its remote instead), and once a newer one is out, it reads the release notes from GitHub for the upgrade card in Settings › About. Those requests say nothing about you beyond what any download does: npm and GitHub see your IP address, under their own privacy policies.

You can turn the release check off in Settings › About. A Hewn started with `HEWN_NETWORK=off` doesn't make it.

## Usage counts, only after a yes

The question whether Hewn may send a few usage counts to hewn.tools comes once, wherever it comes first: in Get started, or under the Inbox's notice of an update while it's still unanswered. Once it's been asked in one, the other doesn't ask. You can also turn them on yourself in Settings › General. If you say no, or don't answer, it sends nothing.

If you say yes, once a day it sends this, and only this:

| Field | What it is |
| --- | --- |
| `id` | A random ID your Hewn made for itself, kept in its home folder. It says nothing about you or your machine. |
| `version` | Hewn's version, such as `0.5.0`. |
| `runs` | How it runs: `macos`, `linux` or `docker`. |
| `ageWeeks` | Whole weeks since this Hewn's first run. |
| `apps` | How many apps it has. Called `tools` before 0.5.0. |
| `builderBuilds` | How many builds ran on Hewn's builder, failed ones included. |
| `agentBuilds` | How many apps or versions your agents handed in, failed ones included. |
| `installs` | How many installs and updates there were, from a file, a link or Official Apps, failed ones included. |
| `quickChanges` | How many quick changes there were, such as an Allow, a model or a widget, made without a builder. |
| `agents` | How many agents are connected. |
| `agentsActive7d` | Of those, how many signed in within the last 7 days. |
| `personCalls24h`, `personCalls7d` | Calls you made to apps, in the last 24 hours and the last 7 days. |
| `agentCalls24h`, `agentCalls7d` | Calls your agents made to apps, in the last 24 hours and the last 7 days. |

Get started isn't counted: not as an app, its install not as a build, and using it not as a call.

Every field is a number or one fixed word. The following are _never_ sent:

- a name
- an email
- text
- an app's code or data
- a build's feedback
- anything you typed

A report looks like this:

```json
{
  "id": "3f9c2a71-5b8e-4d06-a1c4-7e2b9d58f013",
  "version": "0.5.0",
  "runs": "macos",
  "ageWeeks": 6,
  "apps": 8,
  "builderBuilds": 15,
  "agentBuilds": 3,
  "installs": 5,
  "quickChanges": 4,
  "agents": 2,
  "agentsActive7d": 1,
  "personCalls24h": 14,
  "personCalls7d": 61,
  "agentCalls24h": 9,
  "agentCalls7d": 47
}
```

Each report your Hewn sends is also written to its log as one line: `usage counts: sent` and the report exactly as it went out, so you can check it against this list. The log is `~/.hewn/logs/hewn.log` (`<home>/logs/hewn.log` if you set `HEWN_HOME`), the terminal when you run `hewn serve` yourself, and `docker compose logs hewn` in [Docker](docker.md). The line holds your ID: leave it out when you share your log.

**What counts as a call by you:** a call from an app's form, from the terminal or from an app's own page. A schedule's run, a widget reading its data on Home and one app calling another aren't counted as calls by anyone.

**What hewn.tools does with it:** it doesn't keep the IP address a report comes from, and it never connects the ID to an email, the waitlist or an account. Each report is deleted after 31 days. Before that, the reports are added up per day into counts, which are kept, and for each ID the site keeps the day of its first report and of its first report with an app. The numbers are read only by Hewn's maintainer; there is no public page of them. The [privacy page](https://hewn.tools/privacy#usage-counts) says the same.

**Why:** they show whether people keep using Hewn a week after they start, which is how Hewn's maintainer decides what to work on next.

## Changing your answer

Change it at any time in Settings › General › **Send anonymous usage counts**. Off stops the sending.

The ID stays with your Hewn's data: a Hewn restored from a backup keeps it. A copy of your Hewn started with `HEWN_NETWORK=off` (or `get`), as in [trying a restore](data.md), never sends a report. A Hewn a host runs for you is never asked and never sends.

## Everything else

Builds and model calls go to the providers you set up: your coding agent for builds, and the model provider whose secret you gave Hewn for [apps that think](models.md). [Connections](connections.md) reach the services you connected, as your apps use them.
