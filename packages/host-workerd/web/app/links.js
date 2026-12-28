// SPDX-License-Identifier: AGPL-3.0-or-later
// Links out of the web client to the project's public site (no DOM here: the tests read it).

/**
 * The docs, on GitHub until the project's site serves them (hewn.tools/docs answers 404 today): one base, so a page
 * of the docs is `${DOCS_BASE}<file>.md`, and the docs move by changing it.
 */
export const DOCS_BASE = "https://github.com/hewntools/hewn/blob/main/docs/";
/** The docs' first page: what each part of Hewn is, and where its page is. */
export const DOCS_URL = `${DOCS_BASE}README.md`;

/** The changelog, on the project's site: newest release first, each under an id like `v0-4-13`. */
export const CHANGELOG_URL = "https://hewn.tools/changelog";

/** The changelog at a release's heading ("0.4.14", "0.4.14-rc.1" → …#v0-4-14); the page's top for anything else. */
export const changelogAt = (version) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "").trim());
  return m ? `${CHANGELOG_URL}#v${m[1]}-${m[2]}-${m[3]}` : CHANGELOG_URL;
};
