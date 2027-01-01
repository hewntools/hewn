// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's own docs for agents and the intake: the pages the hosts serve, the search over them,
// hewn_docs over MCP, and the intake's "answer" to a question about Hewn.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DOC_PAGES, type DocPage, docExcerpts, docSections, docsReader, docsText, findPage, OLD_ANCHORS, OLD_PAGE_NAMES, readDocs, searchDocs, sectionText, slug } from "@hewntools/core/docs.ts";
import { hewnDocs, sourceAsset } from "@hewntools/cli/assets.ts";
import { intakePrompt, looksLikeQuestion, parseIntake, SCHEMA } from "@hewntools/cli/intake.ts";
import { serverUrl } from "@hewntools/test-host/server.ts";
import { serve, setup, TOKENS } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");

const PAGES: DocPage[] = [
  {
    name: "docs/garden.md",
    text: "# Garden\n\nIntro about the garden.\n\n## Watering\n\nWater the plants every morning. Watering in the evening works too.\n\n### Rain\n\nSkip it when it rains.\n\n## Compost\n\n```sh\n# not a heading: a shell comment about watering\n```\n\nKitchen scraps go in the compost. Plants like compost.\n",
  },
  { name: "spec/apps.md", text: "# Writing a tool\n\n## Widgets (since 2.3)\n\nA widget is a card. Its sizes: small, medium, large.\n\n## Grants\n\nThe owner approves each grant: hosts, secrets, plants.\n" },
];

describe("docs: the pages", () => {
  test("DOC_PAGES is every page of docs/ and spec/ (not docs/internal/, nor the short files at the old names); the CLI serves them and nothing else there", async () => {
    const md = (dir: string) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")).map((f) => `${dir}/${f}`);
    assert.deepEqual([...DOC_PAGES].sort(), [...md("docs"), ...md("spec")].filter((p) => !(p in OLD_PAGE_NAMES)).sort());
    const pages = await hewnDocs();
    assert.deepEqual(pages.map((p) => p.name), DOC_PAGES);
    assert.equal(pages[0].text, readFileSync(join(ROOT, "docs", "README.md"), "utf8"));
    for (const path of ["docs/internal/architecture.md", "docs/images/spec-proposal.png", "spec/src/agents.ts", "spec/package.json", "docs/../README.md", "docs/"]) assert.equal(await sourceAsset(path), undefined, path);
    assert.ok(await sourceAsset("spec/agents.md"));
  });

  test("readDocs: what the host's asset lookup finds, in reading order", async () => {
    const pages = await readDocs(async (p) => (p === "spec/agents.md" || p === "docs/README.md" ? new TextEncoder().encode(`# ${p}`) : undefined));
    assert.deepEqual(pages, [{ name: "docs/README.md", text: "# docs/README.md" }, { name: "spec/agents.md", text: "# spec/agents.md" }]);
  });

  test("docsReader: read once; again next time while pages are missing", async () => {
    let reads = 0;
    let all = false;
    const docs = docsReader(async (p) => (reads++, all || p === "docs/README.md" ? new TextEncoder().encode(`# ${p}`) : undefined));
    assert.equal((await docs()).length, 1);
    all = true;
    assert.equal((await docs()).length, DOC_PAGES.length, "read again: one was missing");
    const after = reads;
    await docs();
    assert.equal(reads, after, "then kept");
  });
});

describe("docs: sections and search", () => {
  test("a page is cut at every heading, not inside code blocks; anchors as GitHub makes them", () => {
    const s = docSections(PAGES[0]);
    assert.deepEqual(s.map((x) => [x.heading, x.level, x.slug]), [["Garden", 1, "garden"], ["Watering", 2, "watering"], ["Rain", 3, "rain"], ["Compost", 2, "compost"]]);
    assert.ok(s.every((x) => x.title === "Garden" && x.page === "docs/garden.md"));
    assert.match(s[3].text, /^## Compost\n\n```sh\n# not a heading/);
    assert.equal(slug("Widgets (since 2.3)"), "widgets-since-23");
    assert.equal(slug("Hewn's two jobs"), "hewns-two-jobs");
    // Text before the first heading is a section of its own, under the page's title.
    assert.deepEqual(docSections({ name: "x.md", text: "Intro.\n\n## A\n\nb" }).map((x) => [x.heading, x.level]), [["A", 0], ["A", 2]]);
    // A heading repeated on a page gets "-1" … after its anchor, and reads as that one.
    const twice = { name: "x.md", text: "# T\n\n## State\n\na\n\n## ABI\n\n### State\n\nb" };
    assert.deepEqual(docSections(twice).map((x) => x.slug), ["t", "state", "abi", "state-1"]);
    assert.equal(sectionText(twice, "state-1")?.text, "### State\n\nb");
  });

  test("search: the best sections first, a heading above a mention; no match, or only stop words: nothing", () => {
    assert.deepEqual(searchDocs(PAGES, "how do I water my plants?").map((x) => x.heading), ["Watering", "Compost", "Grants"]);
    assert.equal(searchDocs(PAGES, "compost")[0].heading, "Compost");
    assert.equal(searchDocs(PAGES, "widget sizes")[0].heading, "Widgets (since 2.3)");
    assert.equal(searchDocs(PAGES, "plants", 1).length, 1);
    assert.deepEqual(searchDocs(PAGES, "xyzzy"), []);
    assert.deepEqual(searchDocs(PAGES, "how does it work?"), []);
    assert.deepEqual(searchDocs(PAGES, ""), []);
  });

  test("pages by forgiving names; one section with the ones under it", () => {
    assert.equal(findPage(PAGES, "garden")?.name, "docs/garden.md");
    assert.equal(findPage(PAGES, "../spec/apps.md")?.name, "spec/apps.md");
    assert.equal(findPage(PAGES, "apps.md")?.name, "spec/apps.md", "the one page of that name");
    assert.equal(findPage(PAGES, "nope"), undefined);
    assert.match(sectionText(PAGES[0], "watering")!.text, /^## Watering[^]*### Rain\n\nSkip it when it rains\.$/);
    assert.deepEqual(sectionText(PAGES[1], "Widgets (since 2.3)"), sectionText(PAGES[1], "widgets-since-23"));
    assert.equal(sectionText(PAGES[1], "widget")?.slug, "widgets-since-23", "or the first whose anchor has it");
    assert.equal(sectionText(PAGES[0], "pruning"), undefined);
  });

  test("an older anchor kept above a renamed heading (<a id>) finds that section, in hewn_docs too, and isn't in its text", () => {
    const page = { name: "docs/using.md", text: '# Using\n\n## Home\n\nTiles.\n\n<a id="a-tools-page"></a>\n<a id="tool-page"></a>\n\n## An app\'s page\n\nInfo.\n\n### Data\n\nRows.' };
    assert.deepEqual(docSections(page).map((x) => [x.slug, x.ids]), [["using", []], ["home", []], ["an-apps-page", ["a-tools-page", "tool-page"]], ["data", []]]);
    assert.equal(sectionText(page, "a-tools-page")?.slug, "an-apps-page");
    assert.equal(sectionText(page, "tool-page")?.slug, "an-apps-page");
    assert.equal(sectionText(page, "A tools page")?.slug, "an-apps-page", "an older anchor read as a heading's is");
    assert.equal(sectionText(page, "a-tools-page")?.text, "## An app's page\n\nInfo.\n\n### Data\n\nRows.");
    assert.equal(sectionText(page, "home")?.text, "## Home\n\nTiles.", "the anchor lines aren't part of the section above");
    assert.match(docsText([page], { page: "using.md#a-tools-page" }), /^docs\/using\.md#an-apps-page\n\n## An app's page/);
    // Every <a id> the docs keep finds its section, so a link written before a heading was renamed still lands.
    for (const name of DOC_PAGES) {
      const doc = { name, text: readFileSync(join(ROOT, name), "utf8") };
      for (const m of doc.text.matchAll(/^<a id="([^"]+)"><\/a>$/gm)) {
        const below = /^#{1,6}\s+(.+?)\s*$/m.exec(doc.text.slice(m.index))![1];
        assert.equal(sectionText(doc, m[1])?.slug, slug(below), `${name}#${m[1]} lands on "${below}"`);
      }
    }
  });

  test("the builder's brief's anchors before 0.5.0 (capability.json, Calling other capabilities) find their sections, in hewn_docs too, and the brief keeps no <a id> for them", () => {
    const brief = { name: "spec/builder-brief.md", text: readFileSync(join(ROOT, "spec/builder-brief.md"), "utf8") };
    assert.match(docsText([brief], { page: "spec/builder-brief.md#capabilityjson" }), /^spec\/builder-brief\.md#appjson\n\n### app\.json\n/);
    assert.match(docsText([brief], { page: "builder-brief.md#capability.json" }), /^spec\/builder-brief\.md#appjson\n/, "the old heading's text, too");
    assert.match(docsText([brief], { page: "spec/builder-brief.md#calling-other-capabilities-composition" }), /^spec\/builder-brief\.md#calling-other-apps-composition\n\n### Calling other apps \(composition\)\n/);
    assert.match(docsText([brief], { page: "spec/builder-brief.md#Calling other capabilities (composition)" }), /^spec\/builder-brief\.md#calling-other-apps-composition\n/);
    assert.doesNotMatch(brief.text, /<a id=/);
    // Each old anchor points at a heading the page has now, and only on its own page.
    for (const [name, anchors] of Object.entries(OLD_ANCHORS)) {
      const doc = { name, text: readFileSync(join(ROOT, name), "utf8") };
      for (const [old, now] of Object.entries(anchors)) {
        assert.ok(docSections(doc).some((x) => x.slug === now), `${name}#${now} is a heading`);
        assert.equal(sectionText(doc, old)?.slug, now, `${name}#${old}`);
        assert.equal(sectionText({ ...doc, name: "docs/other.md" }, old), undefined, `${old} is read as ${name}'s only`);
      }
    }
    assert.equal(sectionText(brief, "constructor"), undefined);
  });

  test("excerpts for a prompt: the best sections, each under its page and heading, within the budget", () => {
    const text = docExcerpts(PAGES, "watering plants", 10_000);
    assert.match(text, /^--- docs\/garden\.md#watering \(Garden › Watering\) ---\n## Watering\n/);
    assert.ok(docExcerpts(PAGES, "watering plants", 300).length <= 300);
    assert.equal(docExcerpts(PAGES, "xyzzy", 10_000), "");
  });

  test("the real docs: questions find the page that answers them", async () => {
    const pages = await hewnDocs();
    assert.equal(searchDocs(pages, "how do grants work?")[0].page, "docs/concepts.md");
    assert.ok(searchDocs(pages, "how do I connect claude.ai?").some((s) => s.page === "docs/agents.md" && s.slug === "claudeai-claude-desktop-and-chatgpt"));
    const desktop = searchDocs(pages, "How do I connect claude desktop")[0];
    assert.deepEqual([desktop.page, desktop.slug], ["docs/agents.md", "claudeai-claude-desktop-and-chatgpt"]);
    assert.equal(searchDocs(pages, "what happens when a build fails")[0].slug, "when-a-build-fails");
  });
});

describe("docs: hewn_docs", () => {
  test("no input: the pages and their sections; a query: the best sections; a page, or one section of it", () => {
    const list = docsText(PAGES, {});
    assert.match(list, /^Hewn's docs: 2 pages/);
    assert.match(list, /docs\/garden\.md: Garden\n  Watering · Compost/);
    const found = docsText(PAGES, { query: "widget sizes" });
    assert.match(found, /best match "widget sizes"/);
    assert.match(found, /--- spec\/apps\.md#widgets-since-23 \(Writing a tool › Widgets \(since 2\.3\)\) ---\n## Widgets \(since 2\.3\)\n\nA widget is a card/);
    assert.match(docsText(PAGES, { query: "xyzzy" }), /^Nothing in Hewn's docs matches "xyzzy"\. Try other words, or read a page: docs\/garden\.md, spec\/apps\.md\.$/);
    assert.equal(docsText(PAGES, { page: "spec/apps.md" }), `spec/apps.md\n\n${PAGES[1].text.trim()}`);
    assert.match(docsText(PAGES, { page: "garden#watering" }), /^docs\/garden\.md#watering\n\n## Watering[^]*### Rain/);
    assert.match(docsText(PAGES, { page: "spec/apps.md#Widgets" }), /^spec\/apps\.md#widgets-since-23\n/);
    // Both: search that page only, or that section.
    assert.doesNotMatch(docsText(PAGES, { page: "spec/apps.md", query: "plants" }), /garden/);
    assert.match(docsText(PAGES, { page: "garden#watering", query: "rain" }), /--- docs\/garden\.md#rain /);
    assert.match(docsText(PAGES, { page: "garden#compost", query: "rain" }), /^Nothing in Hewn's docs \(garden#compost\) matches "rain"/);
    assert.throws(() => docsText(PAGES, { page: "nope.md" }), (e: any) => e.code === "not_found" && /The pages: docs\/garden\.md, spec\/apps\.md/.test(e.message));
    assert.throws(() => docsText(PAGES, { page: "garden#pruning" }), (e: any) => e.code === "not_found" && /Its sections: #watering, #rain, #compost/.test(e.message));
    assert.throws(() => docsText([], {}), (e: any) => e.code === "not_found");
  });

  describe("over MCP", () => {
    let t: ReturnType<typeof setup>;
    let server: Server;
    let url: string;
    const connect = async (token: string) => {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      return client;
    };
    const text = (r: any) => r.content[0].text as string;
    before(async () => {
      t = setup();
      server = await serve(t.platform, t.home);
      url = serverUrl(server);
    });
    after(async () => {
      await new Promise((r) => server.close(r));
      t.cleanup();
    });

    test("every agent has it, whatever its scopes; the instructions point at it; it reads the real docs", async () => {
      const store = t.platform.agentStore;
      const maker = await connect(store.issue(store.approveDirect("maker", ["create"])).access_token);
      assert.deepEqual((await maker.listTools()).tools.map((x) => x.name).sort(), ["apps_check", "apps_create", "apps_logs", "apps_pack", "apps_request_access", "apps_submit", "builds_cancel", "builds_get", "builds_retry", "builds_wait", "hewn_docs"]);
      assert.match(maker.getInstructions() ?? "", /read hewn_docs instead of guessing/);
      await maker.close();

      const agent = await connect(TOKENS.codex);
      const list = text(await agent.callTool({ name: "hewn_docs", arguments: {} }));
      assert.match(list, new RegExp(`^Hewn's docs: ${DOC_PAGES.length + 1} pages`), "the pages and the Skill");
      assert.match(list, /docs\/concepts\.md: Concepts\n  Apps · Agents · Hewn's two jobs/);
      const found = text(await agent.callTool({ name: "hewn_docs", arguments: { query: "how do grants work?" } }));
      assert.match(found, /--- docs\/concepts\.md#grants \(Concepts › Grants\) ---\n## Grants\n/);
      const page = text(await agent.callTool({ name: "hewn_docs", arguments: { page: "spec/agents.md#scopes-and-mcp-tools" } }));
      assert.match(page, /^spec\/agents\.md#scopes-and-mcp-tools\n\n## Scopes and MCP tools\n[^]*\| `hewn_docs` \| Read Hewn's docs \| yes \| yes \| yes \| yes \| yes \| `readOnlyHint` \|/);
      // A page's name before 0.5.0 still reads it through 0.5.x, and a renamed heading's old anchor its section (removed in 0.6.0).
      for (const [old, now] of Object.entries(OLD_PAGE_NAMES)) {
        assert.ok(DOC_PAGES.includes(now), now);
        for (const name of [old, old.split("/").pop()!.replace(/\.md$/, "")]) assert.match(text(await agent.callTool({ name: "hewn_docs", arguments: { page: name } })), new RegExp(`^${now.replace(/[./]/g, "\\$&")}\n`), name);
      }
      assert.match(text(await agent.callTool({ name: "hewn_docs", arguments: { page: "spec/tools.md#tool-uis" } })), /^spec\/apps\.md#app-uis\n\n<?[^]*## App UIs\n/);
      assert.match(text(await agent.callTool({ name: "hewn_docs", arguments: { page: "capability-model#capability-abi" } })), /^spec\/app-model\.md#app-abi\n/);
      const missing = await agent.callTool({ name: "hewn_docs", arguments: { page: "nope" } });
      assert.equal(missing.isError, true);
      assert.match(text(missing), /"error": "not_found"/);
      await agent.close();
    });
  });
});

describe("docs: the intake answers questions about Hewn", () => {
  test("a question reads like one: a ?, a question word first, or \"I don't get …\"", () => {
    for (const q of ["how do grants work", "Can a tool read my calendar", "what is a connection?", "a habit tracker? with streaks", "Is there a dark mode", "I don't get how grants work", "I'm not sure what a connection is"]) assert.ok(looksLikeQuestion(q), q);
    for (const r of ["a habit tracker with streaks", "track my coffee", "Show pace per km", "Isolation please"]) assert.ok(!looksLikeQuestion(r), r);
  });

  test("the prompt carries excerpts of the docs for a question only, in both modes, and offers kind answer", async () => {
    const docs = await hewnDocs();
    const ask = (mode: "create" | "modify", content: string) => intakePrompt({ mode, ...(mode === "modify" ? { capabilityId: "x" } : {}), messages: [{ role: "user", content: "a coffee log" }, { role: "intake", content: "Daily?" }, { role: "user", content }] }, { docs });
    for (const mode of ["create", "modify"] as const) {
      const q = ask(mode, "how do grants work?");
      assert.match(q, /Excerpts from Hewn's docs that match the owner's latest message[^]*--- docs\/concepts\.md#grants \(Concepts › Grants\) ---/);
      assert.match(q, /reply kind "answer"[^]*Answer from the excerpts of Hewn's docs above[^]*Never invent features/);
      const excerpts = /Excerpts from Hewn's docs[^\n]*\n([^]*?)\n\nConversation so far:/.exec(q)![1];
      assert.ok(excerpts.length <= 9000, `${excerpts.length} characters`);
      const plain = ask(mode, "ok, and a weekly chart");
      assert.doesNotMatch(plain, /Excerpts from Hewn's docs/);
      assert.match(plain, /reply kind "answer"/, "it can still answer a question the heuristic missed");
      assert.equal(plain, intakePrompt({ mode, ...(mode === "modify" ? { capabilityId: "x" } : {}), messages: [{ role: "user", content: "a coffee log" }, { role: "intake", content: "Daily?" }, { role: "user", content: "ok, and a weekly chart" }] }), "no docs, no question: the same prompt");
    }
    assert.match(ask("modify", "can it read my calendar?"), /a change to this one would do what they asked about/);
    // A follow-up is searched with the question before it.
    const followUp = intakePrompt({ mode: "create", messages: [{ role: "user", content: "how do I connect Claude Desktop?" }, { role: "intake", content: "Add Hewn as a connector." }, { role: "user", content: "and on my phone?" }] }, { docs });
    assert.match(followUp, /--- docs\/agents\.md#claudeai-claude-desktop-and-chatgpt /);
  });

  test("it sticks to Hewn: trivia gets a line, not an answer; a Claude skill gets the nearest tool", () => {
    for (const mode of ["create", "modify"] as const) {
      const p = intakePrompt({ mode, ...(mode === "modify" ? { capabilityId: "x" } : {}), messages: [{ role: "user", content: "How many r's are there in strawberry" }] });
      assert.match(p, /about neither Hewn nor an app \(general knowledge, trivia[^)]*\), don't answer it: reply kind "answer", one line/);
      assert.match(p, /something Hewn doesn't build \(a Claude skill[^)]*\), reply kind "answer": Hewn builds apps that live in Hewn[^\n]*Offer the nearest app/);
    }
  });

  test("the reply: kind answer in both modes, its message the answer; an empty answer is no reply", () => {
    assert.ok((SCHEMA.properties.kind.enum as string[]).includes("answer"));
    for (const mode of ["create", "modify"] as const) {
      const r = parseIntake(JSON.stringify({ kind: "answer", message: "Through a connection.", questions: [], name: "", request: "", remember: [], forget: [] }), mode);
      assert.deepEqual(r, { kind: "answer", message: "Through a connection." });
    }
    assert.deepEqual(parseIntake(JSON.stringify({ kind: "answer", message: "Yes.", remember: [{ scope: "global", text: "Swedish copy" }] }), "create"), { kind: "answer", message: "Yes.", remember: [{ scope: "global", text: "Swedish copy" }] });
    assert.throws(() => parseIntake(JSON.stringify({ kind: "answer", message: " " }), "create"), /answer is empty/);
    // No answer but questions back: they're asked.
    assert.deepEqual(parseIntake(JSON.stringify({ kind: "answer", message: "", questions: ["Which calendar?"] }), "create"), { kind: "questions", message: "", questions: ["Which calendar?"] });
  });
});

test("a link to a page on docs.hewn.tools ends its path with a slash, so the site answers with the page, not a redirect", async () => {
  const { spawnSync } = await import("node:child_process");
  // git grep exits 1 when nothing matches.
  const r = spawnSync("git", ["grep", "-nIE", String.raw`https://docs\.hewn\.tools/[A-Za-z0-9_-]+([^A-Za-z0-9_/-]|$)`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout || r.stderr);
});
