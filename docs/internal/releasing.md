# Releasing

Users install with `npm install -g @hewntools/cli` (or `curl -fsSL https://hewn.tools/install.sh | sh`, which does the same). `hewn upgrade` installs the newest published release in their 0.x line (or prints the command when npm's global folder needs sudo), then backs up and restarts. When a newer line is out, it prints the command to move there. Contributors who run Hewn from a checkout (`./install.sh`) upgrade by moving to the newest tag in their line. Either way, a release is a tag **and** a published package with the same version.

## Cut a release

1. On `main`, with CI green:
   - bump `version` in `package.json` and every `packages/*/package.json`, then `npm install --package-lock-only`
   - bump the listings' versions to match: `server.json` (both `version` fields) and `plugins/hewn/.claude-plugin/plugin.json` (`test/listings.test.ts` checks them)
   - add the `CHANGELOG.md` entry
   - take the screenshots for its entries that show something new or changed on screen, and add a block under each of them ([`CONTRIBUTING.md`, The changelog](../../CONTRIBUTING.md#screenshots)). `test/e2e/changelog-shots.ts` takes them from a test host: change its scenes to this release's entries, then `PLAYWRIGHT_NODE_MODULES=<playwright-core dir> node test/e2e/changelog-shots.ts docs/images/changelog/<version>`. Look at each picture before you commit it.
   - commit
   - before the tag, look at the notes as the release will have them: `node scripts/release-notes.ts <version>` prints them, and the pushed commit's `CHANGELOG.md` on GitHub shows each screenshots block folded under its entry. When the section has a block, check that the changelog page on hewn.tools also shows a block folded, not as text (its renderer is outside this repo); don't tag until it does.
2. Tag that commit with the same version and a leading `v`: `git tag v0.4.1 && git push origin v0.4.1`.
3. CI runs on the tag on Linux. When the tag's tree already passed CI on a push to main or a release branch (the usual case: the release branch's last commit, merged into a main with nothing else on it), the tag's run is light: the tag equals `package.json`'s version, and the npm package check (`test/npm-package.test.ts`). Any other tree runs the full suite first. macOS doesn't run on the tag: it runs on the release branch after each merge (and on each pull request that touched a file on the list in `.github/workflows/macos.yml`). The release branch's last macOS run must be green before you tag. A tag cut without a release branch has had no macOS run: start one by hand on the commit first (Actions → macOS → Run workflow) and tag once it's green. CI on the tag fails if the tag and `package.json` disagree. Don't publish a tag that's red: delete it (`git push origin :v0.4.1`) and fix forward.
4. Once the tag's run is green, CI makes the GitHub release, with the version's section of `CHANGELOG.md` as its notes (`scripts/release-notes.ts`; links into the repo go to GitHub at the tag, and a screenshot to its file there). Open the release's page and check that each entry's screenshots are folded under it and show when opened. A version with a `-` (`0.5.0-rc.1`) gets a pre-release, never marked Latest. A red tag gets none; re-running the failed job until it's green makes it. CI also stages the npm packages (below). `sh scripts/backfill-releases.sh` lists the tags on GitHub without a release (the ones from before CI made them); `--go` makes theirs the same way, none marked Latest.

## Publish to npm

**Be careful with publishing:** a version can only be unpublished for 72 hours, and a version number is never reusable.

CI publishes from the tag, as a staged version that a maintainer approves with 2FA ([npm's staged publishing](https://docs.npmjs.com/staged-publishing)). No npm token exists: the `publish` job in `.github/workflows/ci.yml` signs in to npm with GitHub's OIDC token ([trusted publishing](https://docs.npmjs.com/trusted-publishers)), and each package's trusted publisher allows `npm stage publish` only, never `npm publish`.

1. The tag's `package` job builds the packages (`npm run build:npm`: `build/npm/cli`, the CLI bundled to `dist/cli.js` with the workerd host prebuilt, the web client and the UI kit; `build/npm/spec`, the contract as JavaScript with declarations, and its JSON Schemas), checks them (`test/npm-package.test.ts`: what they contain, and that they run) and packs them. Its log shows each tarball's SHA-1.
2. Once `ci` is green, `publish` stages each tarball whose version isn't on npm yet: `@hewntools/cli` every release, `@hewntools/spec` when the contract's version changed. A release gets the `latest` dist-tag, a pre-release `next`. `hewn upgrade` and the check for new versions never offer a pre-release, whatever its dist-tag: they take the newest release in the user's 0.x line (`newestInLine` in `packages/cli/src/upgrade.ts`), and only `hewn upgrade --to <version>` installs a pre-release. They also tell of the newest release of a newer line (`newestNewerLine`): Settings › About shows it with the `--to` command, and a plain `hewn upgrade` prints that command without moving. A Hewn on 0.4.15 or older still offers a pre-release in its own line when it is newer than the release it runs (0.4.16-rc.1 to a Hewn on 0.4.15), so don't tag a candidate in a line whose released Hewns do that. The job's summary lists what it staged, with the stage ids. A staged version is on npm but nobody can install it.
3. Check it, then approve it with 2FA: on npmjs.com, **Staged Packages** shows each version with its dist-tag and SHASUM (compare it with the SHA-1 in the `package` job's log); **Approve** asks for 2FA. Or from a terminal signed in to npm: `npm stage list @hewntools/cli`, `npm stage download <id>` to look inside, `npm stage approve <id>`. Approved, the version is installable; **Reject** (`npm stage reject <id>`) drops it without publishing.
4. A scratch check of the approved version: `npm install -g --prefix /tmp/x @hewntools/cli@<v>`, then start it on spare ports with its own home (`HEWN_HOME=/tmp/x/home HEWN_KEY_SOURCE=file HEWN_PORT=17817 HEWN_PUBLIC_PORT=17818 /tmp/x/bin/hewn serve`): `hewn doctor`, `hewn install seeds/running-log`.

Don't re-run `publish` once it has staged: approve or reject what it staged. A tag whose run is red stages nothing.

## The listings

Hewn's entry in the [official MCP Registry](https://registry.modelcontextprotocol.io) is `server.json`, published once the same version is on npm: the registry checks that the npm package's `mcpName` (added by `npm run build:npm`) names the server. Once the version's `@hewntools/cli` is approved, start the **MCP Registry** workflow (`.github/workflows/mcp-registry.yml`) for the tag: `gh workflow run mcp-registry.yml -f tag=v<version>`, or Actions › MCP Registry › Run workflow. It checks that `server.json` and npm have the tag's version, validates it, signs in with GitHub's OIDC token (`mcp-publisher login github-oidc`: no token exists anywhere, and it can publish under the organisation's `io.github.hewntools/` namespace; see the registry's [authentication docs](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx)), then publishes. Releases only: a pre-release isn't published there. A version can't be published twice.

The Claude Code plugin (`plugins/hewn/`) reaches people who added this repo as a marketplace (`.claude-plugin/marketplace.json`) when its `version` changes on `main`. `glama.json` names who may maintain Hewn's Glama listing.

An npm install keeps its data in `~/.hewn` (backups in `~/.hewn-backups`; `HEWN_HOME` overrides), never in the package folder, which every upgrade replaces.

## Data format changes

Bump `DATA_FORMAT` in `packages/cli/src/supervisor/format.ts`, and make the core's start-up migration handle the old format. Older versions of Hewn refuse newer data, so say so in the changelog. From 0.4.0 on, every published version's data must keep loading in later versions.
