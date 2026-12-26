# Models

Some apps think: they suggest tags, explain a word, summarise your week. Those apps call a language model themselves, through Hewn, with **your own API key**. That's separate from your coding agent, which builds your apps ([Hewn's two jobs](concepts.md#hewns-two-jobs)):

| Hewn's job | Who does it | Paid by |
| --- | --- | --- |
| Builds apps (talks it through, then builds) | Claude Code, Codex or OpenCode on your machine | however it's [signed in](#how-each-builder-is-signed-in) |
| Thinks inside apps | a model provider's API | your API key, metered |

Apps call models directly, not through an agent, so your Claude Code, Codex or OpenCode login doesn't cover them, nor does a Claude or ChatGPT subscription. Settings › AI shows both jobs and who does each.

## How each builder is signed in

- **Claude Code** signs in once for this Hewn: `hewn builder sign-in claude` in a terminal on the machine that runs Hewn. It runs Anthropic's own sign-in (it opens your browser) in a folder of Claude Code's own on this Hewn, and asks once for Anthropic's [Commercial Terms](https://www.anthropic.com/legal/commercial-terms), which running Claude Code in a product falls under. Your own Claude Code stays signed in as it is. On macOS that sign-in is kept in a keychain of its own in Hewn's home, never in your login keychain. Hewn never reads, copies or writes that login: every build and every talk with the builder runs Claude Code with it, and Claude Code renews it as it runs. A run reaches all of that sign-in: code running inside a run (Claude Code has no shell there) could use or replace it ([what isn't protected](threat-model.md#what-isnt-protected)). Until it's signed in, its builds and talks stop and say so, with the command to run; Settings › AI, the Inbox and `hewn doctor` show it too. When Hewn runs with a home other than the one the CLI finds by itself (it was started with `HEWN_HOME` set), the command starts with `HEWN_HOME=<that home>`. `hewn builder status` says whether it's signed in.
- **Codex and OpenCode** run on your own sign-in, as you use them yourself: a build gets a copy of it that runs out, never what renews it ([threat model](threat-model.md#whats-protected)).

### Runs on

Settings › AI › **Runs on** picks which login Claude Code starts with, for every build and talk on this machine, whoever asked for it:

- **Your sign-in** (the default): Claude Code's sign-in on this Hewn, on your Claude subscription.
- **Your API key**: your Anthropic key from [Models](#setting-it-up), billed by Anthropic. Greyed out until you add one. Anthropic's usage limits for a subscription assume ordinary, individual use, so builds that agents start while you're away are better on a key. The key reaches Claude Code only as a file its run alone can read, never its environment.

If the key goes later, Claude Code runs on its sign-in, and the build and Activity say "on your sign-in (no API key set)". When Anthropic refuses the key, the build stops and says to replace it under Models or switch to Your sign-in.

<a id="building-tools"></a>

## Building apps

Building uses the model you pick for it in Settings › AI (**Builds apps › Model…**), with an effort (low, medium, high, and more on some models). The list comes from the agent itself:

- **Default:** Hewn passes no model; the agent uses its own default, and follows it when that changes.
- **A family** (Claude Code's Fable, Opus, Sonnet, Haiku): the newest of it. Picked on Fable 5.1, the next build after Fable 5.5 ships uses Fable 5.5.
- **A pinned model** (a full name such as `claude-fable-5-1`, any Codex model, or an OpenCode `provider/model`): stays on that one. When it's gone, the build stops at once with "… isn't available", and the lists mark it for an hour.

**OpenCode** lists what it's signed in to (`opencode auth login`), the providers in `~/.config/opencode/opencode.json` and its free tier, as `provider/model`; efforts are the model's reasoning levels. The free tier's list can lag behind what it serves; Default lets OpenCode choose. A local model server configured there (Ollama, LM Studio) works too: the builder may reach that port and nothing else on your machine.

Hewn remembers your choice for each agent. The box where you describe an app shows the model (e.g. **Fable High ⌄**) and changes the same setting; a build goes with the model its box shows.

**Reading code** (Settings › AI): before you allow an app an agent wrote itself, or install one from a file or a link, the agent that builds your apps reads its code and says what it does with your data ([sharing](sharing.md#installing-a-tool-someone-shared), [an agent's own app](building-tools.md#what-the-code-does)). Each read is a model call: on a hosted Hewn it uses Credits, as a turn with the intake does.

- **Every time** (the default) reads each one by itself, once. An agent's checks while it works are never read, only what it hands over. The same files are read once however often they're handed over, and an agent gets at most 10 reads an hour (past that, the card says the code wasn't read).
- **When I ask** reads nothing by itself: the card or the install sheet says the code wasn't read, and **Read the code** (on the install sheet, **Check it yourself**) reads it then.

**Second look for new apps** (Settings › AI): once a new app with a page passes its checks, the agent that builds your apps looks at its page again ([the second look](building-tools.md#the-build)). Each pass is another run of it: both together add about as much again as the build, in time and builder usage (on a hosted Hewn, Credits).

- **Critique and craft** (the default): the critique (the design, against what you asked for and your other apps), then the craft (the details Hewn measured on the page).
- **Critique only:** the critique, without the craft.
- **Craft only** shows when the setting holds the craft alone, set through Hewn's settings API (`buildPasses` in `PUT /api/settings`, say by a script, before this row existed); it goes once you choose another.
- **Off:** no second look; the app is done once it passes its checks. A [Polish](building-tools.md#polishing-a-tool) you ask for still gets both.

Agents that ask Hewn's builder for a build can name a model too, but only one under **Agents may ask for** in Settings › AI (to start with: Default, and Claude Code's families when Claude Code builds). Anything else is refused, naming what's allowed. Each build says what it ran on.

## Setting it up

The first time an app asks for a model, its **Allowed to** sheet (on its [Info](using-hewn.md#a-tools-page)) asks for a provider and a key, and a monthly budget. Pick one of:

- **Anthropic:** Claude models
- **OpenAI:** GPT models
- **OpenRouter:** many vendors with one key

Paste the key; Hewn checks it before saving. Apps never see the key. You can also add keys under Settings › AI › Models.

### Replacing a key

To rotate a key, **Replace…** on the provider's row under Settings › AI › Models opens the same sheet: paste the new key. Hewn checks it first and stores it only if it works; if it doesn't, or can't be checked, the key you had stays. From the terminal, running `hewn models key <provider>` again does the same.

Providers don't tell Hewn when a key expires. If yours has a date, put it in **Expires on** (leave the key empty to change only the date; `--expires YYYY-MM-DD` in the terminal): the [Inbox](using-hewn.md#the-inbox) warns a week before, and once it has expired.

## Tiers

An app asks for a **tier**, not a model, so you can change providers without rebuilding anything:

| Tier | For |
| --- | --- |
| Light | quick, cheap work: tags, short explanations |
| Standard | most work |
| Strong | harder reasoning |
| Max | the most capable |

Settings › AI › Models shows which model each tier uses on your provider, and its price. On an app's Info, **Allowed to** has its model as a tier menu, with what it spent this month; **A specific model…** at the bottom of that menu pins one model, and the **Monthly cap** row under it sets the app's own cap.

## Spending

Hewn counts what each call costs from the provider's prices, and stops at your **monthly budget** (default is $5). Calls over the budget are refused, and the app gets an error it can show.

A call the provider doesn't answer in time counts at the most it could have cost, since the provider may still bill it. Settings › AI › Models shows this month's spend and lets you change the budget. An app can have its own cap too (Info › Allowed to › **Monthly cap**).

![Settings › AI › Models: $1.21 of the $5.00 monthly budget spent, Anthropic in use with its key working, and the model and price for each tier](images/models.png)

The Inbox tells you at 80% of the budget, and when calls were refused.

When a provider retires a model an app was pinned to, the Inbox says so.

## From the terminal

```
hewn models                          provider, tiers, budget and this month's spend
hewn models key <provider> [--from <path>] [--expires <date>] | --remove
                                     set or replace a key (checked first)
hewn models use <provider>
hewn models tier <tier> <model-id> | --suggested
hewn models cap [<tool>] <usd> | none
hewn models set <tool> <tier> | <provider/model>
                                     what a tool uses
hewn models price <provider/model> <in> <out>
                                     a model's price, USD per M tokens
hewn models list [<provider>]        the provider's models
hewn models check                    test the key
```
