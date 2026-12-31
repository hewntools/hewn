### Changes

- **Agents call apps by app names.** The MCP tools `capabilities_list` to `capabilities_logs` are now `apps_list` to `apps_logs`, and they take and return `appId`. The tools that kept their names take `appId` too. An agent that calls an old name gets the same answer as before until Hewn 0.6.0, with a note to use the new name. See [Agents](docs/agents.md#mcp-tools) and [the agent spec](spec/agents.md#old-names-until-060).
- **An allow rule for an old name doesn't cover the new one.** If you allowed a tool such as `mcp__hewn__capabilities_invoke` in an agent's own settings, allow `mcp__hewn__apps_invoke` too. A rule for all of Hewn (`mcp__hewn`) covers both.
