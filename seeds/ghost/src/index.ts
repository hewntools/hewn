// SPDX-License-Identifier: Apache-2.0
// A connection to a Ghost site's Admin API: it lists posts, reads one and creates drafts.
// It never publishes, schedules, changes or deletes a post: create_draft sends status "draft" whatever it's given,
// and there is no PUT or DELETE here.

type Ctx = { secrets: Record<string, string | undefined>; config: Record<string, string | undefined> };


/** What went wrong with a request, with what to do about it. */
class GhostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The site's API address from the setting, without a trailing slash; an error that says what to set when it's missing or odd. */
export function siteUrl(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) throw new GhostError(0, "No Ghost site yet, so set the site address on the connection page.");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new GhostError(0, `"${s}" isn't a web address, so use the address of your site, e.g. https://example.ghost.io.`);
  }
  if (u.protocol !== "https:") throw new GhostError(0, "The site address needs https://.");
  // Ghost Admin's own address (".../ghost/") pasted for the site address is the site it belongs to.
  return `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\/ghost$/i, "")}`;
}

/** A 404 for the site's posts: no Ghost site's Admin API at that address. */
const NO_SITE = "No Ghost site answers at this address. Check the site address in the connection settings.";

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

/** The Admin API key ("id:secret", the secret in hex) checked, then a short-lived token signed with it (HS256, 5 minutes). */
export async function adminToken(key: string | undefined, now = Date.now()): Promise<string> {
  const k = (key ?? "").trim();
  if (!k) throw new GhostError(0, "No Ghost secret yet.");
  const [id, secret] = k.split(":");
  if (!id || !secret || !/^[0-9a-f]+$/i.test(secret) || secret.length % 2) throw new GhostError(0, "That isn't the Ghost secret, which is an id, a colon and a long hex part.");
  const bytes = new Uint8Array(secret.match(/../g)!.map((h) => parseInt(h, 16)));
  const iat = Math.floor(now / 1000);
  const head = `${b64urlText(JSON.stringify({ alg: "HS256", typ: "JWT", kid: id }))}.${b64urlText(JSON.stringify({ iat, exp: iat + 300, aud: "/admin/" }))}`;
  const cryptoKey = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(head)));
  return `${head}.${b64url(sig)}`;
}

/** A request to the Admin API; its JSON when it's 2xx, else a GhostError that says what to do. */
async function request<T>(ctx: Ctx, method: "GET" | "POST", path: string, what: string, body?: unknown): Promise<T> {
  const base = siteUrl(ctx.config.GHOST_API_URL);
  const token = await adminToken(ctx.secrets.GHOST_ADMIN_API_KEY);
  const r = await fetch(`${base}/ghost/api/admin${path}`, {
    method,
    headers: { authorization: `Ghost ${token}`, "accept-version": "v5.0", accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.ok) return (await r.json()) as T;
  const said = await r.text().catch(() => "");
  // Hewn's own refusal (a host not allowed, the network off) isn't Ghost's answer.
  if (r.status === 403 && said.startsWith("egress denied")) throw new GhostError(403, `The request wasn't sent: ${said.slice("egress denied: ".length)}.`);
  if (r.status === 401 || r.status === 403) throw new GhostError(r.status, "Ghost refused the secret, so replace it in Connections.");
  // `what` is a thing ("That post") or, ending in a full stop, the whole sentence.
  if (r.status === 404) throw new GhostError(404, what.endsWith(".") ? what : `${what} isn't there.`);
  if (r.status === 429) throw new GhostError(429, "Ghost asks to slow down for a minute.");
  const message = (() => {
    try {
      return String((JSON.parse(said) as { errors?: { message?: string }[] }).errors?.[0]?.message ?? "");
    } catch {
      return "";
    }
  })();
  throw new GhostError(r.status, `Ghost couldn't take the request${message ? `: ${message}` : ""}. Try again in a moment.`);
}

type GhostPost = {
  id: string;
  uuid?: string;
  title: string;
  slug: string;
  status: string;
  url?: string;
  excerpt?: string | null;
  custom_excerpt?: string | null;
  html?: string | null;
  plaintext?: string | null;
  feature_image?: string | null;
  tags?: { name: string }[];
  created_at?: string;
  updated_at?: string | null;
  published_at?: string | null;
};
type Posts = { posts: GhostPost[]; meta?: { pagination?: { page: number; pages: number; total: number } } };

/** How many words a post's text has (Ghost's plain text format); null when Ghost didn't send it. */
const wordsIn = (text: string | null | undefined) => (typeof text === "string" ? text.split(/\s+/).filter(Boolean).length : null);

/** A post as plain JSON, its tags as names; the editor's link for the owner. `counted`: with its words (list_posts). */
function post(p: GhostPost, base: string, full = false, counted = false) {
  return {
    id: p.id,
    title: p.title ?? "",
    slug: p.slug,
    status: p.status,
    url: p.url ?? null,
    edit_url: `${base}/ghost/#/editor/post/${p.id}`,
    excerpt: p.custom_excerpt ?? p.excerpt ?? null,
    tags: (p.tags ?? []).map((t) => t.name),
    updated_at: p.updated_at ?? null,
    published_at: p.published_at ?? null,
    ...(counted ? { words: wordsIn(p.plaintext) } : {}),
    ...(full ? { html: p.html ?? "", feature_image: p.feature_image ?? null } : {}),
  };
}

const STATUSES = ["draft", "published", "scheduled"] as const;
/** Ghost's filter syntax wants a quoted string with quotes escaped. */
const quoted = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    try {
      const base = siteUrl(ctx.config.GHOST_API_URL);
      await request<Posts>(ctx, "GET", "/posts/?limit=1&fields=id", NO_SITE);
      const site = await request<{ site?: { title?: string } }>(ctx, "GET", "/site/", "The site").catch(() => null);
      // The page already says Connected: the detail is which site.
      const host = new URL(base).host;
      const title = site?.site?.title?.trim();
      return { status: "connected", detail: title && title !== host ? `${title} (${host})` : host };
    } catch (e) {
      const err = e as GhostError;
      if (err.status === 401 || err.status === 403) return { status: err.message.startsWith("The request wasn't sent") ? "broken" : "expired", detail: err.message };
      return { status: "broken", detail: err.message };
    }
  },

  async "list_posts@1"(input: { status?: string; search?: string; tag?: string; limit?: number; page?: number; order?: string }, ctx: Ctx) {
    input = input ?? {};
    const base = siteUrl(ctx.config.GHOST_API_URL);
    const filters: string[] = [];
    if (input.status && input.status !== "all") {
      if (!(STATUSES as readonly string[]).includes(input.status)) throw new GhostError(0, `Status is draft, published or scheduled (or all), not "${input.status}".`);
      filters.push(`status:${input.status}`);
    }
    if (input.search?.trim()) filters.push(`title:~${quoted(input.search.trim())}`);
    if (input.tag?.trim()) filters.push(`tag:${quoted(input.tag.trim())}`);
    const limit = Math.min(50, Math.max(1, Math.round(input.limit ?? 15)));
    const page = Math.max(1, Math.round(input.page ?? 1));
    // The plain text is read only to count the words: it isn't passed on.
    // The newest change first, or the newest published first (#848): Ghost lists by the last edit otherwise.
    if (input.order !== undefined && input.order !== "changed" && input.order !== "published") throw new GhostError(0, `Order is changed or published, not "${input.order}".`);
    const order = input.order === "published" ? "published_at desc" : "updated_at desc";
    const q = new URLSearchParams({ limit: String(limit), page: String(page), order, include: "tags", formats: "plaintext" });
    if (filters.length) q.set("filter", filters.join("+"));
    const r = await request<Posts>(ctx, "GET", `/posts/?${q}`, NO_SITE);
    const pg = r.meta?.pagination;
    return { posts: r.posts.map((p) => post(p, base, false, true)), page: pg?.page ?? page, pages: pg?.pages ?? 1, total: pg?.total ?? r.posts.length, admin_url: `${base}/ghost/` };
  },

  async "get_post@1"(input: { id: string }, ctx: Ctx) {
    const base = siteUrl(ctx.config.GHOST_API_URL);
    if (!/^[0-9a-f]{24}$/i.test(input?.id ?? "")) throw new GhostError(0, "A post id is 24 hex characters, as list_posts gives it.");
    const r = await request<Posts>(ctx, "GET", `/posts/${input.id}/?formats=html&include=tags`, "That post");
    return post(r.posts[0], base, true);
  },

  async "create_draft@1"(input: { title: string; html?: string; excerpt?: string; tags?: string[] }, ctx: Ctx) {
    const base = siteUrl(ctx.config.GHOST_API_URL);
    const title = (input?.title ?? "").trim();
    if (!title) throw new GhostError(0, "A draft needs a title.");
    if (title.length > 255) throw new GhostError(0, `The title is ${title.length} characters long: Ghost takes 255 at most.`);
    // Always a draft: whatever else comes in, nothing here publishes or schedules.
    const draft = {
      title,
      status: "draft",
      ...(input.html ? { html: input.html } : {}),
      ...(input.excerpt?.trim() ? { custom_excerpt: input.excerpt.trim().slice(0, 300) } : {}),
      ...(input.tags?.length ? { tags: input.tags.filter((t) => t.trim()).map((name) => ({ name: name.trim() })) } : {}),
    };
    const r = await request<Posts>(ctx, "POST", "/posts/?source=html", "The draft", { posts: [draft] });
    return post(r.posts[0], base);
  },
};
