# Releasing

Users install with `npm install -g @hewntools/cli` (or `curl -fsSL https://hewn.tools/install.sh | sh`, which does the same). `hewn upgrade` installs the newest published version in their 0.x line (or prints the command when npm's global folder needs sudo), then backs up and restarts. Contributors who run Hewn from a checkout (`./install.sh`) upgrade by moving to the newest tag in their line. Either way, a release is a tag **and** a published package with the same version.

## Cut a release

1. On `main`, with CI green:
   - bump `version` in `package.json` and every `packages/*/package.json`, then `npm install --package-lock-only`
   - bump the listings' versions to match: `server.json` (both `version` fields) and `plugins/hewn/.claude-plugin/plugin.json` (`test/listings.test.ts` checks them)
   - add the `CHANGELOG.md` entry
   - commit
2. Tag that commit with the same version and a leading `v`: `git tag v0.4.1 && git push origin v0.4.1`.
3. CI runs on the tag on Linux. macOS doesn't run on the tag: it runs on the release branch after each merge (and on each pull request that touched a file on the list in `.github/workflows/macos.yml`). The release branch's last macOS run must be green before you tag. A tag cut without a release branch has had no macOS run: start one by hand on the commit first (Actions → macOS → Run workflow) and tag once it's green. CI on the tag fails if the tag and `package.json` disagree. Don't publish a tag that's red: delete it (`git push origin :v0.4.1`) and fix forward.
4. Once the tag's run is green, CI makes the GitHub release, with the version's section of `CHANGELOG.md` as its notes (`scripts/release-notes.ts`; links into the repo go to GitHub at the tag). A red tag gets none; re-running the failed job until it's green makes it. `sh scripts/backfill-releases.sh` lists the tags on GitHub without a release (the ones from before CI made them); `--go` makes theirs the same way, none marked Latest.

## Publish to npm

**Be careful with publishing:** a version can only be unpublished for 72 hours, and a version number is never reusable.

After the tag is green:

1. `npm run build:npm`: builds `build/npm/cli` (the CLI bundled to `dist/cli.js`, the workerd host prebuilt, the web client and the UI kit) and `build/npm/spec` (the contract as JavaScript with declarations, and its JSON Schemas). `test/npm-package.test.ts` checks what they contain and that they run.
2. `npm pack build/npm/cli` and install the tarball into a scratch prefix (`npm install -g --prefix /tmp/x ./hewntools-cli-<v>.tgz`), then start it on spare ports with its own home (`HEWN_HOME=/tmp/x/home HEWN_KEY_SOURCE=file HEWN_PORT=17817 HEWN_PUBLIC_PORT=17818 hewn serve`): `hewn doctor`, `hewn install seeds/running-log`.
3. `npm publish build/npm/cli` and, when the contract changed (its own version, by ABI), `npm publish build/npm/spec`.

## The listings

Hewn's entry in the [official MCP Registry](https://registry.modelcontextprotocol.io) is `server.json`, published once the same version is on npm: the registry checks that the npm package's `mcpName` (added by `npm run build:npm`) names the server. Validate it with `mcp-publisher validate`, sign in with `mcp-publisher login github --token <a token with read:org>` (the device-flow login can't see the organisation; see the registry's [authentication docs](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx)), then `mcp-publisher publish`. A version can't be published twice.

The Claude Code plugin (`plugins/hewn/`) reaches people who added this repo as a marketplace (`.claude-plugin/marketplace.json`) when its `version` changes on `main`. `glama.json` names who may maintain Hewn's Glama listing.

An npm install keeps its data in `~/.hewn` (backups in `~/.hewn-backups`; `HEWN_HOME` overrides), never in the package folder, which every upgrade replaces.

## Data format changes

Bump `DATA_FORMAT` in `packages/cli/src/supervisor/format.ts`, and make the core's start-up migration handle the old format. Older versions of Hewn refuse newer data, so say so in the changelog. From 0.4.0 on, every published version's data must keep loading in later versions.
