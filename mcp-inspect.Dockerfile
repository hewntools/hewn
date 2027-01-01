# SPDX-License-Identifier: AGPL-3.0-or-later
# NOT an image for running Hewn. It only lists Hewn's agent tools over stdio (`hewn mcp --inspect`), for MCP
# directories that start a server in a container and read its tool list. It has no home folder, opens no port, signs
# nobody in and refuses tool calls. To use Hewn, install it on your machine (https://docs.hewn.tools/quickstart/) and
# connect your agent to it (https://docs.hewn.tools/agents/).
#
#   docker build -f mcp-inspect.Dockerfile -t hewn-mcp-inspect .
#   docker run -i --rm hewn-mcp-inspect
FROM node:24-slim
# The published CLI, from the first version with `hewn mcp --inspect` on; pass another npm spec (a version, or a
# tarball's URL) to try one before it's published.
ARG HEWN_CLI=@hewntools/cli@>=0.4.16
RUN npm install --global --no-fund --no-audit "$HEWN_CLI" && npm cache clean --force
USER node
ENTRYPOINT ["hewn", "mcp", "--inspect"]
