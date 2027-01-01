// SPDX-License-Identifier: AGPL-3.0-or-later
// Links out of the web client to the project's public site (no DOM here: the tests read it).

/**
 * The docs, on the project's docs site: one base, so the docs move by changing it. A page there is docs/<file>.md's
 * `<file>/`, at a heading's anchor as GitHub writes it, and docs/README.md is the base itself: `docsAt("concepts.md#agents")`.
 * Get started's own copies (seeds/get-started/ui/app.js) change with these.
 */
export const DOCS_BASE = "https://docs.hewn.tools/";
export const docsAt = (path) => DOCS_BASE + path.replace(/^README\.md/, "").replace(/\.md(?=#|$)/, "/");
/** The docs' first page: what each part of Hewn is, and where its page is. */
export const DOCS_URL = docsAt("README.md");

/** The project's repository on GitHub: the code, issues and releases. */
export const REPO_URL = "https://github.com/hewntools/hewn";

/** The changelog, on the project's site: newest release first, each under an id like `v0-4-13`. */
export const CHANGELOG_URL = "https://hewn.tools/changelog";

/** The changelog at a release's heading ("0.4.14", "0.4.14-rc.1" → …#v0-4-14); the page's top for anything else. */
export const changelogAt = (version) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "").trim());
  return m ? `${CHANGELOG_URL}#v${m[1]}-${m[2]}-${m[3]}` : CHANGELOG_URL;
};
