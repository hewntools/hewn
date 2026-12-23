# syntax=docker/dockerfile:1
# SPDX-License-Identifier: AGPL-3.0-or-later
# Hewn's Docker image (docs/docker.md): Hewn, its sandbox (bubblewrap) and the browser for the visual check; no
# builder. Built from the repo's root: docker build -f docker/Dockerfile -t hewn .
ARG NODE=24-bookworm-slim

FROM node:${NODE} AS build
WORKDIR /src
COPY . .
RUN npm ci --no-audit --no-fund \
 && npm run build:npm \
 && mkdir /out && npm pack build/npm/cli --pack-destination /out

FROM node:${NODE}
LABEL org.opencontainers.image.source="https://github.com/hewntools/hewn" \
      org.opencontainers.image.description="Hewn: your own capabilities (small tools with their own data) that every agent you connect can use" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
# playwright-core at CI's version (ci.yml): it fetches the same headless shell, and the system libraries it needs.
ARG PLAYWRIGHT_CORE=1.62.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/hewn-browser
RUN cd /tmp \
 && npm i --no-audit --no-fund --no-save --ignore-scripts playwright-core@${PLAYWRIGHT_CORE} \
 && npx playwright-core install --with-deps chromium-headless-shell \
 && shell="$(find /opt/hewn-browser -type f \( -name chrome-headless-shell -o -name headless_shell \) | head -1)" \
 && test -n "$shell" && ln -s "$shell" /usr/local/bin/hewn-browser \
 && rm -rf /tmp/node_modules /tmp/package*.json /var/lib/apt/lists/* /root/.npm
COPY --from=build /out/ /tmp/hewn/
# No install script runs (npm 11 runs one outside --allow-scripts too, with a warning), then only esbuild's and
# workerd's own, which place their binaries for this machine; both are tried.
RUN npm install -g --no-audit --no-fund --ignore-scripts /tmp/hewn/*.tgz \
 && npm rebuild -g --allow-scripts=esbuild,workerd esbuild workerd \
 && cd /usr/local/lib/node_modules/@hewntools/cli \
 && node -e "require('esbuild').transformSync('let a = 1')" \
 && node -e "const { spawnSync } = require('node:child_process'); const r = spawnSync(require('workerd').default ?? require('workerd'), ['--version']); if (r.status !== 0) process.exit(1)" \
 && rm -rf /tmp/hewn /root/.npm
# Hewn runs as this user, never as root. A named volume takes its folder's owner from here. Its home is in the
# builders' volume: the builder Hewn downloads and the logins it keeps there outlive the container.
RUN useradd --uid 10001 --user-group --no-create-home --home-dir /hewn/builders/home --shell /usr/sbin/nologin hewn \
 && mkdir -p /hewn/home /hewn/home-backups /hewn/builders/home \
 && chown hewn:hewn /hewn/home /hewn/home-backups /hewn/builders /hewn/builders/home \
 && chmod 700 /hewn/home /hewn/home-backups /hewn/builders /hewn/builders/home
COPY --chmod=755 docker/hewn docker/hewn-health /usr/local/sbin/
# The AppArmor profile an Ubuntu or Debian host loads for it (docs/docker.md), at this image's version.
COPY --chmod=644 docker/apparmor/hewn /usr/local/share/hewn/apparmor
# The seccomp profile its compose file names (docs/docker.md): Docker's default, with what the sandbox needs.
COPY --chmod=644 docker/seccomp.json /usr/local/share/hewn/seccomp.json
# Its licence (Apache-2.0, as the profile's comment says), beside it.
COPY --chmod=644 spec/LICENSE /usr/local/share/hewn/seccomp.json.LICENSE
# The backups' default folder is beside the home (<home>-backups): its own volume. The builder Hewn downloads
# (builders/fetch.ts) is on the hewn user's PATH only, which docker/hewn sets: the image's PATH, root's, holds no folder
# the hewn user can write.
ENV HEWN_CONTAINER=docker \
    HEWN_HOME=/hewn/home \
    HEWN_BUILDER_HOME=/hewn/builders \
    HEWN_PUBLIC_LISTEN=0.0.0.0 \
    HEWN_BROWSER=/usr/local/bin/hewn-browser
VOLUME ["/hewn/home", "/hewn/home-backups", "/hewn/builders"]
EXPOSE 7718
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD ["/usr/local/sbin/hewn-health"]
# Not tini first: the script does its root steps, then starts tini as the hewn user, so nothing stays root (it).
ENTRYPOINT ["/usr/local/sbin/hewn"]
CMD ["serve"]
