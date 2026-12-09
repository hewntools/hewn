// SPDX-License-Identifier: AGPL-3.0-or-later
// The changelog the owner is sent to (About's "What's new ›", the Inbox's notice after an upgrade) is the project's
// site, at the release's heading where it can be; no page or doc links the GitHub file instead.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const links = (await import(join(ROOT, "packages/host-workerd/web/app/links.js"))) as { CHANGELOG_URL: string; changelogAt: (v?: string) => string };

test("the changelog link is the project's site, at the release's heading", () => {
  assert.equal(links.CHANGELOG_URL, "https://hewn.tools/changelog");
  assert.equal(links.changelogAt("0.4.14"), "https://hewn.tools/changelog#v0-4-14");
  assert.equal(links.changelogAt("v0.4.13"), "https://hewn.tools/changelog#v0-4-13");
  assert.equal(links.changelogAt("0.4.14-rc.1+abc"), "https://hewn.tools/changelog#v0-4-14", "a pre-release: its release's heading");
  for (const v of ["unknown", "", undefined]) assert.equal(links.changelogAt(v), "https://hewn.tools/changelog", String(v));
});

test("nothing the owner reads links the changelog on GitHub (the raw file About reads its notes from stays)", () => {
  const files = [
    "README.md",
    ...readdirSync(join(ROOT, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`),
    ...readdirSync(join(ROOT, "packages/host-workerd/web/app")).map((f) => `packages/host-workerd/web/app/${f}`),
    "packages/host-workerd/web/kit.js",
  ];
  for (const f of files) assert.doesNotMatch(readFileSync(join(ROOT, f), "utf8"), /github\.com\/hewntools\/hewn\/blob\/[^)\s"]*CHANGELOG|\]\(CHANGELOG\.md\)/, f);
});
