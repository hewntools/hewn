// SPDX-License-Identifier: AGPL-3.0-or-later
// Gift Ideas shows only web links as links: a gift's row draws its link through ui/link.js.
import { test } from "node:test";
import assert from "node:assert/strict";

const { linkHtml } = (await import(new URL("../seeds/gift-ideas/ui/link.js", import.meta.url).href)) as { linkHtml: (link: string | null) => string };

test("a web link is a link", () => {
  assert.equal(linkHtml("https://example.com/mug"), ` <a href="https://example.com/mug" target="_blank" rel="noopener noreferrer">Link</a>`);
  assert.match(linkHtml("HTTP://example.com/a?b=1&c=2"), /^ <a href="HTTP:\/\/example\.com\/a\?b=1&amp;c=2"/);
});

test("anything else shows as plain text", () => {
  assert.equal(linkHtml("javascript:alert(1)"), ` <span class="sub">javascript:alert(1)</span>`);
  assert.equal(linkHtml(" https://example.com"), ` <span class="sub"> https://example.com</span>`, "only what starts with http(s)://");
  assert.equal(linkHtml(`data:text/html,<b>"x"</b>`), ` <span class="sub">data:text/html,&lt;b&gt;&quot;x&quot;&lt;/b&gt;</span>`);
});

test("no link, nothing", () => {
  assert.equal(linkHtml(null), "");
  assert.equal(linkHtml(""), "");
});
