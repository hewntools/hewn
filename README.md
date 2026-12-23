<p align="center">
  <a href="https://hewn.tools">
    <picture>
      <source srcset="docs/images/hewn-lockup-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset="docs/images/hewn-lockup-light.svg" media="(prefers-color-scheme: light)">
      <img src="docs/images/hewn-lockup-light.svg" alt="Hewn" width="236">
    </picture>
  </a>
</p>
<h1 align="center">Your agents build software for you.<br>Give them somewhere to run it.</h1>

<p align="center"><img src="docs/images/home.png" alt="Hewn's Home: your tools and widgets" width="840"></p>

<p align="center">Hewn is a runtime for agent-built tools, reachable from all your agents.<br><a href="https://hewn.tools"><b>hewn.tools</b></a></p>

| Where | Which agents | Requirements | |
| --- | --- | --- | --- |
| **Your laptop** | Claude Code, Codex, OpenCode | Node 24 and one of them, signed in | `curl -fsSL https://hewn.tools/install.sh \| sh` |
| **A machine that stays on** | The same, and claude.ai, ChatGPT, your phone | A public address or a tunnel | [Using Hewn from anywhere](docs/remote-access.md), [in Docker](docs/docker.md) |
| **Hewn Cloud** | All of them, from anywhere | Invite-only alpha, invites in small waves. The price isn't set yet. | [Join the waitlist](https://hewn.tools/?source=readme#cloud) |

<p align="center">
  <a href="https://www.npmjs.com/package/@hewntools/cli"><img alt="npm" src="https://img.shields.io/npm/v/@hewntools/cli?style=flat-square"></a>
  <a href="https://github.com/hewntools/hewn/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/hewntools/hewn/ci.yml?style=flat-square&branch=main"></a>
  <a href="LICENSING.md"><img alt="Licence" src="https://img.shields.io/badge/licence-AGPL--3.0%20%7C%20Apache--2.0-blue?style=flat-square"></a>
  <a href="https://glama.ai/mcp/servers/hewntools/hewn"><img alt="Hewn MCP server on Glama" src="https://glama.ai/mcp/servers/hewntools/hewn/badges/score.svg"></a>
</p>

Hewn keeps small [tools](docs/concepts.md#tools) of your own (a running log, a reading list, a word quiz) on a machine of yours, each with its own data. Describe a tool, and your coding agent builds it in a sandbox; Hewn tests it on a copy of your data before it goes live. Claude, ChatGPT, Codex, OpenCode and any MCP client can then use it, once you've approved them: what you record in one, you can read in another.

<p align="center">
  <picture>
    <source srcset="docs/images/agents-share-dark.png" media="(prefers-color-scheme: dark)">
    <source srcset="docs/images/agents-share-light.png" media="(prefers-color-scheme: light)">
    <img src="docs/images/agents-share-light.png" alt="Claude Code records a run with a Hewn tool; ChatGPT, asked how the running is going, shows the same tool's weekly chart" width="600">
  </picture>
</p>

### Installation

```sh
curl -fsSL https://hewn.tools/install.sh | sh   # or: npm install -g @hewntools/cli

hewn service install   # run in the background, start at login
hewn open              # connect an agent, build your first tool
```

You need Node.js 24 and Claude Code, Codex or OpenCode, signed in. macOS, Linux and Windows (WSL). See the [quickstart](docs/quickstart.md).

You also need a machine that stays on, for agents in the cloud: they call when you're not there, and schedules run on Hewn's clock. Your laptop is the place to try it. See [Which box](docs/which-box.md), and [Hewn in Docker](docs/docker.md) for a server or a NAS.

Rather not install it, or keep a machine running? [Hewn Cloud](https://hewn.tools/?source=readme#cloud), the hosted version, is an invite-only alpha. Invites go out in small waves, to people on the waitlist. The price isn't set yet.

An agent can also write a tool itself and hand it to Hewn to check: `npx skills add hewntools/hewn` installs the Skill that shows it how, for any agent that reads Agent Skills. See [Tools an agent writes itself](docs/building-tools.md#tools-an-agent-writes-itself).

**What Hewn sends:** nothing, unless you turn on anonymous usage counts. On its own, Hewn only checks for a newer release, at most twice a day: it asks npm (or a git checkout's remote) which versions are out, and reads the changelog on GitHub once a newer one is. You can turn that off in Settings › About. If you turn on **Send anonymous usage counts** there, it also sends a few usage counts once a day, numbers only; every field is listed in [What Hewn sends](docs/what-hewn-sends.md). Builds and model calls go to the providers you set up.

### Documentation

- [Quickstart](docs/quickstart.md)
- [Concepts](docs/concepts.md)
- [Building tools](docs/building-tools.md)
- [Connecting agents](docs/agents.md)
- [Connections](docs/connections.md)
- [Sharing tools](docs/sharing.md)
- [Models](docs/models.md)
- [Your data](docs/data.md)
- [Using Hewn from anywhere](docs/remote-access.md)
- [Which box](docs/which-box.md)
- [Hewn in Docker](docs/docker.md)
- [All the docs](docs/README.md), and what changed in the [changelog](https://hewn.tools/changelog)

### Support

Hewn is pre-1.0 and maintained in spare time. Upgrades migrate your data forward, and the tool contract ([the ABI](spec/README.md#versions)) only adds within a major version.

- **Bugs:** an [issue](https://github.com/hewntools/hewn/issues) with `hewn doctor` output and steps to reproduce.
- **Security:** privately, see [SECURITY.md](SECURITY.md).
- **Ideas:** [discussions](https://github.com/hewntools/hewn/discussions). We'll say no to most, to keep Hewn small.

### Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md): setup, layout, how the contract is versioned, and the DCO sign-off.

### Licence

- Hewn: AGPL-3.0-or-later
- The tool spec (`spec/`), the UI kit (`packages/ui`) and the example tools (`seeds/`): Apache-2.0

Details are in [LICENSING.md](LICENSING.md).
