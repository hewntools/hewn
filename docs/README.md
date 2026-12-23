# Hewn docs

New to Hewn? Read the [quickstart](quickstart.md), then [concepts](concepts.md).

## Getting started

- [Quickstart](quickstart.md): install, start, upgrade, uninstall
- [Concepts](concepts.md): tools, agents, Hewn's two jobs, grants, connections, schedules, sharing and Official Tools
- [Which box](which-box.md): where Hewn runs, and what sleeps

## Using Hewn

- [The web client](using-hewn.md): Home, Official Tools, the Inbox, a tool's page, Activity, Settings, shortcuts
- [Building tools](building-tools.md): an agent writing a tool itself, asking Hewn's builder, changing one, failed builds, versions, deleting
- [Connecting agents](agents.md): Claude Code, Codex, OpenCode, claude.ai and Claude Desktop, ChatGPT, and what each may do
- [Connections](connections.md): tools that use your accounts elsewhere (Todoist, GitHub, YNAB)
- [Models](models.md): tools that think, with your own API key and a monthly budget
- [Your data](data.md): backups, export, restore, moving to a new machine
- [Sharing tools](sharing.md): a tool as a file or a link, sample data, installing one someone shared, Official Tools, starting over
- [Using Hewn from anywhere](remote-access.md): a public URL, your phone, passkeys
- [Hewn in Docker](docker.md): the image, its compose file, the key and backups

## Reference

- [Writing tools](capabilities.md): what a tool is made of, if you want to read or change one
- [The tool spec](../spec/tools.md) and [the builder brief](../spec/builder-brief.md): the full contract
- [Agents and MCP](../spec/agents.md): the MCP tools Hewn offers agents, OAuth and scopes
- [Threat model](threat-model.md): what Hewn protects, and what it doesn't
- [What Hewn sends](what-hewn-sends.md): the release check, and usage counts only after a yes
- [Troubleshooting](troubleshooting.md)

## Working on Hewn

[`internal/`](internal/) holds notes for contributors: the architecture, where it's going, the security model, the repo layout and how releases are cut. Start with [CONTRIBUTING.md](../CONTRIBUTING.md).
