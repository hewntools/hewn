# Hewn for Claude Code

[Hewn](https://hewn.tools) keeps small tools of your own (a running log, a reading list, a word quiz) on your machine, each with its own data. Claude, ChatGPT, Codex, OpenCode and any MCP client can use them, once you've approved them.

This plugin connects Claude Code to your Hewn. It needs Hewn running first: see the [quickstart](https://github.com/hewntools/hewn/blob/main/docs/quickstart.md). If you connected Claude Code with `hewn setup`, you already have both parts and don't need the plugin.

In Claude Code:

```
/plugin install hewn --marketplace hewntools/hewn
```

## What it adds

- **Hewn's MCP server**, at the address you give when you enable the plugin. The default, `http://127.0.0.1:7717/mcp`, is a Hewn on this machine. For a Hewn on another machine, give its public URL followed by `/mcp` ([Using Hewn from anywhere](https://github.com/hewntools/hewn/blob/main/docs/remote-access.md)). Claude Code signs in with OAuth the first time, and you approve it in Hewn. See [Connecting agents](https://github.com/hewntools/hewn/blob/main/docs/agents.md).
- **The Skill "build a Hewn tool"**, which shows Claude Code how to write a tool itself and hand it to Hewn to check. See [Tools an agent writes itself](https://github.com/hewntools/hewn/blob/main/docs/building-tools.md#tools-an-agent-writes-itself).

## What it runs and sends

Nothing runs on its own: the plugin has no hooks, commands or scripts. Claude Code talks only to the Hewn at the address you gave, and only when it calls one of Hewn's tools. Hewn decides what each agent may do: you choose its scopes when you approve it, and you can disconnect it at any time.

## Licence

Apache-2.0, as the Skill is. Hewn itself is AGPL-3.0-or-later: see [LICENSING.md](https://github.com/hewntools/hewn/blob/main/LICENSING.md).
