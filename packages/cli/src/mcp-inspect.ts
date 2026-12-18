// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn mcp --inspect`: Hewn's agent tools over stdio, for a directory that starts a server and reads its tool list.
// It makes no home folder, reads no owner data, opens no port and needs no sign-in: initialize and tools/list only,
// and a tool call is refused. It is not a way to run Hewn (mcp-inspect.Dockerfile says the same).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { inspectServer } from "@hewntools/host-workerd/mcp.ts";
import { VERSION } from "./supervisor/format.ts";

export const MCP_USAGE = `usage: hewn mcp --inspect

Lists Hewn's agent tools over stdio (initialize and tools/list), for directories that read an MCP server's tools.
It runs no Hewn and reaches none: to use the tools, connect your agent to your own Hewn (hewn agents).`;

/** Runs until stdin closes; the exit code. */
export async function mcpCommand(args: string[]): Promise<number> {
  if (args.length !== 1 || args[0] !== "--inspect") {
    console.error(MCP_USAGE);
    return args.includes("--help") || args.includes("-h") ? 0 : 2;
  }
  const server = inspectServer(VERSION);
  const closed = new Promise<void>((r) => process.stdin.once("end", r).once("close", r));
  await server.connect(new StdioServerTransport());
  await closed;
  await server.close().catch(() => {});
  return 0;
}
