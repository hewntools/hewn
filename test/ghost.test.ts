// SPDX-License-Identifier: AGPL-3.0-or-later
// Ghost, an Official connection (#685): a site's Admin API key and its address; it lists posts, reads one and writes drafts,
// never publishing. A tool that uses it installs against it.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { readShelf } from "@hewntools/cli/shelf.ts";
import { USER } from "@hewntools/core/auth.ts";
import { adminToken, siteUrl } from "../seeds/ghost/src/index.ts";
import { installFrom, setup } from "./helpers.ts";

const SITE = "https://blog.example.com";
// A made-up key in Ghost's shape: an id, then a 32-byte secret in hex.
const KEY_ID = "6650aa0000000000000000aa";
const KEY_SECRET = "0123456789abcdef".repeat(4);
const KEY = `${KEY_ID}:${KEY_SECRET}`;

const POST = {
  id: "6650bb0000000000000000bb",
  uuid: "u-1",
  title: "Winter notes",
  slug: "winter-notes",
  status: "published",
  url: `${SITE}/winter-notes/`,
  custom_excerpt: null,
  excerpt: "It snowed.",
  html: "<p>It snowed.</p>",
  plaintext: "It snowed, and the lake froze over.",
  feature_image: null,
  tags: [{ name: "Notes" }],
  updated_at: "2026-12-20T10:00:00.000Z",
  published_at: "2026-12-20T10:00:00.000Z",
};

/** The token's signature, checked as Ghost does: HS256 over header.payload with the secret's bytes; its claims back. */
function verify(auth: string | null) {
  const m = /^Ghost (.+)\.(.+)\.(.+)$/.exec(auth ?? "");
  if (!m) return null;
  const sig = createHmac("sha256", Buffer.from(KEY_SECRET, "hex")).update(`${m[1]}.${m[2]}`).digest("base64url");
  if (sig !== m[3]) return null;
  return { head: JSON.parse(Buffer.from(m[1], "base64url").toString()), claims: JSON.parse(Buffer.from(m[2], "base64url").toString()) };
}

describe("Ghost connection (#685)", () => {
  let t: ReturnType<typeof setup>;
  let tool: string;
  const realFetch = globalThis.fetch;
  const seen: { method: string; url: string; body?: any; jwt: ReturnType<typeof verify> }[] = [];
  const invoke = async (capabilityId: string, operation: string, input: Record<string, unknown> = {}) => (await t.platform.invoke(USER, { capabilityId, operation, input })).result as any;

  before(async () => {
    t = setup();
    // A fake Ghost: the Admin API under /ghost/api/admin, refusing any token not signed with the key.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.origin !== SITE) return realFetch(input, init);
      const method = init?.method ?? "GET";
      const jwt = verify(new Headers(init?.headers).get("authorization"));
      seen.push({ method, url: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, jwt });
      if (!jwt) return Response.json({ errors: [{ message: "Invalid token" }] }, { status: 401 });
      const path = url.pathname.replace("/ghost/api/admin", "");
      if (path === "/site/") return Response.json({ site: { title: "Snow Blog" } });
      if (path === "/posts/" && method === "GET") return Response.json({ posts: [POST], meta: { pagination: { page: 1, pages: 3, total: 31 } } });
      if (path === `/posts/${POST.id}/`) return Response.json({ posts: [POST] });
      if (path === "/posts/" && method === "POST") {
        const p = JSON.parse(String(init!.body)).posts[0];
        return Response.json({ posts: [{ ...p, id: "6650cc0000000000000000cc", slug: "a-draft", url: `${SITE}/p/u-2/`, tags: p.tags ?? [], updated_at: "2026-12-26T10:00:00.000Z", published_at: null }] }, { status: 201 });
      }
      return Response.json({ errors: [{ message: "Not found" }] }, { status: 404 });
    }) as typeof fetch;
    await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "ghost"));
    t.platform.setConfig(USER, "ghost", "GHOST_API_URL", SITE);
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", KEY);
    t.platform.approveGrants(USER, "ghost");
  });
  after(() => {
    globalThis.fetch = realFetch;
    t.cleanup();
    if (tool) rmSync(tool, { recursive: true, force: true });
  });

  test("its card in Official Tools says it reaches the host the owner sets", () => {
    const card = t.platform.hubCards(USER, readShelf(join(import.meta.dirname, "..", "seeds")).tools).find((c) => c.id === "ghost")!;
    assert.equal(card.kind, "connection");
    assert.deepEqual(card.needs, { hosts: [], settingHosts: [{ name: "GHOST_API_URL", description: "Ghost site address, e.g. https://example.ghost.io" }], model: null, tools: [] });
  });

  test("the Allow sheet's site row carries its setting's description, to name the site by", () => {
    const host = (t.platform.authorization("ghost").items as { grant: string; description?: string }[]).find((i) => i.grant === "host:config:GHOST_API_URL");
    assert.equal(host?.description, "Ghost site address, e.g. https://example.ghost.io");
  });

  test("its host is the site the owner sets, and health names the site", async () => {
    assert.deepEqual(await invoke("ghost", "health"), { status: "connected", detail: "Snow Blog (blog.example.com)" });
    // Signed as Ghost wants it: the key's id, the admin audience, five minutes.
    const { head, claims } = seen[0].jwt!;
    assert.deepEqual(head, { alg: "HS256", typ: "JWT", kid: KEY_ID });
    assert.equal(claims.aud, "/admin/");
    assert.equal(claims.exp - claims.iat, 300);
  });

  test("lists posts with filters, newest change first, without their bodies but with their word counts, and where Ghost Admin is", async () => {
    seen.length = 0;
    const r = await invoke("ghost", "list_posts", { status: "published", search: "it's winter", tag: "notes", limit: 5 });
    assert.equal(r.total, 31);
    assert.equal(r.pages, 3);
    assert.deepEqual(r.posts[0], {
      id: POST.id, title: "Winter notes", slug: "winter-notes", status: "published", url: `${SITE}/winter-notes/`,
      edit_url: `${SITE}/ghost/#/editor/post/${POST.id}`, excerpt: "It snowed.", tags: ["Notes"], updated_at: POST.updated_at, published_at: POST.published_at, words: 7,
    });
    assert.equal(r.admin_url, `${SITE}/ghost/`);
    const q = new URL(seen[0].url, SITE).searchParams;
    assert.equal(q.get("filter"), "status:published+title:~'it\\'s winter'+tag:'notes'");
    assert.equal(q.get("limit"), "5");
    assert.equal(q.get("order"), "updated_at desc");
    assert.equal(q.get("formats"), "plaintext", "the text is read to count its words");
  });

  test("lists the newest published first when asked (#848), and says what an order can be", async () => {
    seen.length = 0;
    await invoke("ghost", "list_posts", { status: "published", order: "published" });
    assert.equal(new URL(seen[0].url, SITE).searchParams.get("order"), "published_at desc");
    await invoke("ghost", "list_posts", { order: "changed" });
    assert.equal(new URL(seen[1].url, SITE).searchParams.get("order"), "updated_at desc");
    // Refused before the code runs: order is changed or published.
    await assert.rejects(invoke("ghost", "list_posts", { order: "oldest" }), /inputSchema/);
  });

  test("reads one post with its body", async () => {
    const p = await invoke("ghost", "get_post", { id: POST.id });
    assert.equal(p.html, "<p>It snowed.</p>");
    assert.equal(p.feature_image, null);
  });

  test("a draft is always a draft: no status, publish date or anything else of the caller's goes out", async () => {
    seen.length = 0;
    const d = await invoke("ghost", "create_draft", { title: "A draft", html: "<p>Soon.</p>", excerpt: " Short. ", tags: ["Notes", " "] });
    assert.equal(d.status, "draft");
    assert.equal(d.edit_url, `${SITE}/ghost/#/editor/post/6650cc0000000000000000cc`);
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/ghost/api/admin/posts/?source=html");
    assert.deepEqual(seen[0].body, { posts: [{ title: "A draft", status: "draft", html: "<p>Soon.</p>", custom_excerpt: "Short.", tags: [{ name: "Notes" }] }] });
    // The schema takes nothing else: a status can't be slipped in.
    await assert.rejects(invoke("ghost", "create_draft", { title: "Now", status: "published" }), /inputSchema/);
  });

  test("a key Ghost refuses is expired, saying where to make another", async () => {
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", `${KEY_ID}:${"ff".repeat(32)}`);
    const h = await invoke("ghost", "health");
    assert.equal(h.status, "expired");
    assert.equal(h.detail, "Ghost refused the secret.");
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", KEY);
  });

  test("a tool that uses Ghost installs against it and reads through it", async () => {
    tool = mkdtempSync(join(tmpdir(), "ghost-reader-"));
    mkdirSync(join(tool, "src"));
    mkdirSync(join(tool, "tests"));
    const obj = { type: "object", additionalProperties: false, properties: {} };
    writeFileSync(join(tool, "capability.json"), JSON.stringify({
      id: "post-counter", name: "Post Counter", purpose: "Test: counts the site's drafts through Ghost.", abi: "2.8",
      requires: { capabilities: [{ id: "ghost", operations: ["list_posts@1"] }] },
      operations: [{ name: "drafts", description: "Count drafts", version: 1, sideEffect: "read", inputSchema: obj, outputSchema: { type: "object", required: ["total"], properties: { total: { type: "integer" } } } }],
    }));
    writeFileSync(join(tool, "src", "index.ts"), `// SPDX-License-Identifier: Apache-2.0
type Ctx = { call: (id: string, op: string, input?: unknown) => Promise<any> };
export const operations = {
  async "drafts@1"(_: unknown, ctx: Ctx) {
    return { total: (await ctx.call("ghost", "list_posts@1", { status: "draft", limit: 1 })).total };
  },
};
`);
    writeFileSync(join(tool, "tests", "cases.json"), JSON.stringify([{ name: "counts", operation: "drafts", calls: { "ghost/list_posts@1": { posts: [], page: 1, pages: 1, total: 4 } }, expect: { total: 4 } }]));
    await installFrom(t.platform, tool);
    assert.deepEqual(t.platform.readiness("post-counter").missingDependencies, []);
    t.platform.approveGrants(USER, "post-counter");
    assert.deepEqual(await invoke("post-counter", "drafts"), { total: 31 });
  });

  test("Ghost Deck keeps the connection's reason when Ghost can't be read: a refused key says it was refused, a broken Ghost what it said, in one sentence", async () => {
    await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "ghost-deck"));
    t.platform.approveGrants(USER, "ghost-deck");
    t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", `${KEY_ID}:${"ff".repeat(32)}`);
    try {
      const r = await invoke("ghost-deck", "refresh");
      assert.equal(r.error, "Ghost refused the secret.");
      assert.equal((await invoke("ghost-deck", "widget_deck")).failed, true);
    } finally {
      t.platform.setSecret(USER, "ghost", "GHOST_ADMIN_API_KEY", KEY);
    }
    // Ghost breaks (a 500): the connection's reason, its first sentence.
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input instanceof Request ? input.url : input)).origin === SITE ? Response.json({ errors: [{ message: "Internal error: upstream boom" }] }, { status: 500 }) : before(input, init)) as typeof fetch;
    try {
      assert.equal((await invoke("ghost-deck", "refresh")).error, "Ghost couldn't take the request.", "plain words: Ghost's own message goes to the log");
      // No Ghost site at the address (a 404): the connection says to check it.
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input instanceof Request ? input.url : input)).origin === SITE ? new Response("", { status: 404 }) : before(input, init)) as typeof fetch;
      assert.equal((await invoke("ghost-deck", "refresh")).error, "No Ghost site answers at this address.");
    } finally {
      globalThis.fetch = before;
    }
  });

  test("Ghost Deck asks Ghost for the newest published post first, so an older post edited since doesn't hide the last one out (#848)", async () => {
    seen.length = 0;
    await invoke("ghost-deck", "refresh");
    const asked = seen.map((r) => new URL(r.url, SITE).searchParams).find((q) => q.get("filter") === "status:published");
    assert.equal(asked?.get("order"), "published_at desc");
  });

  test("Ghost Deck's sample posts give way to the first read, and Remove sample data takes them while they show", async () => {
    // Installed by the test before.
    const replay = () => (t.platform as any).d.sharing.replaySample("ghost-deck", "user");
    // Shown, then taken: every sample post goes, and where Ghost Admin is stays.
    await invoke("ghost-deck", "refresh");
    const admin = (await invoke("ghost-deck", "get_deck")).admin_url;
    assert.ok(admin);
    await replay();
    const n = (await invoke("ghost-deck", "sample_rows")).rows;
    assert.ok(n > 0);
    assert.equal((await invoke("ghost-deck", "get_deck")).sample, true);
    assert.equal((await invoke("ghost-deck", "remove_sample_data")).removed, n);
    const gone = await invoke("ghost-deck", "get_deck");
    assert.deepEqual([gone.sample, gone.drafts.length, gone.admin_url], [false, 0, admin]);
    assert.equal((await invoke("ghost-deck", "remove_sample_data")).removed, 0);
    // Shown, then read: Ghost's posts take their place, and nothing is left to remove.
    await replay();
    assert.equal((await invoke("ghost-deck", "sample_rows")).rows, n);
    const read = await invoke("ghost-deck", "refresh");
    assert.equal(read.sample, false);
    assert.equal((await invoke("ghost-deck", "sample_rows")).rows, 0);
    assert.equal((await invoke("ghost-deck", "remove_sample_data")).removed, 0);
  });

  test("Ghost Deck's sample posts over a read that finds Ghost not set up: the widget shows no failure, as the page shows no notice", async () => {
    // Installed by the tests before.
    await (t.platform as any).d.sharing.replaySample("ghost-deck", "user");
    // As a quiet read before Ghost was set up keeps it (and as it was kept before 0.5.0).
    const kept = (error: string) => {
      const db = new DatabaseSync(join(t.home.capabilities, "ghost-deck", "state.db"));
      db.prepare("UPDATE deck SET error = ? WHERE one = 1").run(error);
      db.close();
    };
    for (const line of ["The Ghost connection isn't set up yet.", "Set up Ghost in Connections."]) {
      kept(line);
      assert.equal((await invoke("ghost-deck", "get_deck")).sample, true);
      assert.equal((await invoke("ghost-deck", "widget_deck")).failed, false, `the sample stays quiet in the widget too: ${line}`);
    }
    // Any other failure over the sample shows.
    kept("Ghost refused the secret.");
    assert.equal((await invoke("ghost-deck", "widget_deck")).failed, true);
    await invoke("ghost-deck", "remove_sample_data");
  });

  test("a site's address and a key are checked before anything is sent", async () => {
    assert.equal(siteUrl("https://blog.example.com/"), "https://blog.example.com");
    assert.equal(siteUrl("https://x.ghost.io/ghost/"), "https://x.ghost.io", "Ghost Admin's address is its site's");
    assert.throws(() => siteUrl("blog.example.com"), /isn't a web address/);
    await assert.rejects(adminToken("not-a-key"), /isn't the Ghost secret/);
  });
});

// The words the Allow sheet, a connection's Settings and the toasts name a setting by (web/app/grants.js), read as they are.
describe("a setting by its words", () => {
  const src = readFileSync(resolve(import.meta.dirname, "../packages/host-workerd/web/app/grants.js"), "utf8");
  const body = src.slice(src.indexOf("// setting words:"), src.indexOf("// end of setting words"));
  const w = new Function("keyName", `${body}; return { settingLabel, settingExample, siteWords, inSentence };`)((n: string) => n.toLowerCase()) as Record<
    "settingLabel" | "settingExample" | "siteWords" | "inSentence",
    (a: string, b?: string, c?: string) => string
  >;

  test("its label is its description without the example, and the example is the box's placeholder", () => {
    for (const [description, label, example] of [
      ["Ghost site address, e.g. https://example.ghost.io", "Ghost site address", "https://example.ghost.io"],
      ["Your city (e.g. Umeå) to look up weather", "Your city to look up weather", "Umeå"],
      ["Your city, e.g. Stockholm. Used for the forecast", "Your city", "Stockholm"],
      ["Labels such as bug to watch", "Labels such as bug to watch", ""],
      ["Labels to watch, such as bug or help wanted", "Labels to watch", "bug or help wanted"],
      ["Who reviews", "Who reviews", ""],
      ["The feed, for example https://example.com/feed.xml.", "The feed", "https://example.com/feed.xml"],
    ]) {
      assert.equal(w.settingLabel(description, "X"), label, description);
      assert.equal(w.settingExample(description), example, description);
    }
    assert.equal(w.settingLabel("e.g. 42", "MAX_ITEMS"), "max_items", "only an example: its name in words");
    assert.equal(w.settingLabel("", ""), "A setting");
  });

  test("in a sentence: a plain first word in lower case, a name as it is; a site setting is the site", () => {
    assert.equal(w.inSentence("Who reviews"), "who reviews");
    assert.equal(w.inSentence("Feed URL"), "feed URL");
    assert.equal(w.inSentence("GitHub repository"), "GitHub repository");
    assert.equal(w.inSentence("API URL"), "API URL");
    assert.equal(w.inSentence("Todoist project", "Todoist Today"), "Todoist project");
    assert.equal(w.siteWords("Ghost site address, e.g. https://example.ghost.io", "GHOST_API_URL"), "your Ghost site");
    assert.equal(w.siteWords("Ghost site address, e.g. https://example.ghost.io", "GHOST_API_URL", "Ghost"), "your Ghost site", "a word of the tool's name keeps its capital");
    assert.equal(w.siteWords("Blog site address", "BLOG", "Ghost"), "your blog site", "a plain word starting a sentence is lower case in one");
    assert.equal(w.siteWords("Acme Corp site address, e.g. https://x.example", "ACME", "Ghost"), "your Acme Corp site", "a name of more words keeps its capitals");
    assert.equal(w.siteWords("Site API URL", "SITE_URL", "Ghost"), "your site");
    assert.equal(w.siteWords("Mail host", "MAIL_HOST", "Mailer"), "your mail host", "a host is still a host");
    assert.equal(w.siteWords("Your Ghost site's address", "GHOST_API_URL"), "your Ghost site");
    assert.equal(w.siteWords("Site URL", "SITE_URL"), "your site");
    assert.equal(w.siteWords("The feed", "FEED"), "the site in the feed");
  });
});
