// SPDX-License-Identifier: Apache-2.0
// A connection to GitHub that only reads: issues, one issue or pull request with its comments, and whose
// token it holds. Every request is a GET to api.github.com; nothing here creates, changes or deletes.

type Ctx = { secrets: Record<string, string | undefined> };

const API = "https://api.github.com";
const NEW_TOKEN = "Make a fine-grained token at github.com/settings/personal-access-tokens/new (Repository access: Public repositories, no permissions) and paste it under Connections.";

/** What went wrong with a request, with what to do about it. */
class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A GET to GitHub's API with the token; the response when it's 2xx, else a GitHubError that says what to do. */
async function get(ctx: Ctx, path: string, what: string): Promise<Response> {
  const token = ctx.secrets.GITHUB_TOKEN;
  if (!token) throw new GitHubError(0, `No GitHub secret yet. ${NEW_TOKEN}`);
  const r = await fetch(`${API}${path}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "hewn-github/1 (+https://github.com/hewntools/hewn)" },
  });
  if (r.ok) return r;
  const said = await r.text().catch(() => "");
  const message = (() => {
    try {
      return String((JSON.parse(said) as { message?: unknown }).message ?? "");
    } catch {
      return said.slice(0, 200);
    }
  })();
  // Hewn's own refusal (a host not approved, the network off) isn't GitHub's answer.
  if (r.status === 403 && said.startsWith("egress denied")) throw new GitHubError(403, `The request wasn't sent: ${said.slice("egress denied: ".length)}.`);
  if (r.status === 401) throw new GitHubError(401, `GitHub refused the secret. It's wrong, expired or revoked. ${NEW_TOKEN}`);
  if ((r.status === 403 || r.status === 429) && r.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(r.headers.get("x-ratelimit-reset"));
    const minutes = Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil((reset * 1000 - Date.now()) / 60_000)) : 0;
    throw new GitHubError(r.status, `GitHub's rate limit for this secret is used up${minutes ? `. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}` : ""}.`);
  }
  if (r.status === 404) throw new GitHubError(404, `${what} isn't there, or this secret can't read it.`);
  throw new GitHubError(r.status, `GitHub answered ${r.status} for ${what}${message ? `: ${message}` : ""}.`);
}

/** The page after this one, from GitHub's Link header; null on the last. */
function nextPage(r: Response): number | null {
  const next = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get("link") ?? "")?.[1];
  const page = next ? Number(new URL(next).searchParams.get("page")) : NaN;
  return Number.isInteger(page) && page > 0 ? page : null;
}

type User = { login: string } | null;
type Label = string | { name?: string };
type Milestone = { number: number; title: string; state: string; due_on: string | null } | null;
type Issue = {
  number: number;
  title: string;
  state: string;
  state_reason?: string | null;
  user: User;
  body?: string | null;
  labels: Label[];
  milestone: Milestone;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  html_url: string;
  pull_request?: { merged_at?: string | null };
};
type Comment = { user: User; body?: string | null; created_at: string; html_url: string };

const labelNames = (labels: Label[]) => labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean);
const repoPath = (repo: string) => repo.split("/").map(encodeURIComponent).join("/");

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    if (!ctx.secrets.GITHUB_TOKEN) return { status: "broken", detail: `No secret yet. ${NEW_TOKEN}` };
    try {
      const r = await get(ctx, "/user", "the secret's account");
      // A status line only when it needs you: the expiry once it is two weeks off or closer.
      const days = Math.ceil((Date.parse(r.headers.get("github-authentication-token-expiration") ?? "") - Date.now()) / 86_400_000);
      return days <= 14 ? { status: "connected", detail: days <= 1 ? "The secret expires within a day." : `The secret expires in ${days} days.` } : { status: "connected" };
    } catch (e) {
      if (e instanceof GitHubError && e.status === 401) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  async "get_account@1"(_input: unknown, ctx: Ctx) {
    const r = await get(ctx, "/user", "the secret's account");
    const u = (await r.json()) as { login: string; name?: string | null; html_url: string };
    return { login: u.login, name: u.name ?? null, url: u.html_url, expires: r.headers.get("github-authentication-token-expiration") };
  },

  async "list_issues@1"(input: { repo: string; state?: "open" | "closed" | "all"; creator?: string; page?: number; per_page?: number }, ctx: Ctx) {
    const q = new URLSearchParams({ state: input.state ?? "open", sort: "created", direction: "desc", per_page: String(input.per_page ?? 30), page: String(input.page ?? 1) });
    if (input.creator) q.set("creator", input.creator);
    const r = await get(ctx, `/repos/${repoPath(input.repo)}/issues?${q}`, `The repository ${input.repo}`);
    const issues = ((await r.json()) as Issue[])
      .filter((i) => !i.pull_request)
      .map((i) => ({ number: i.number, title: i.title, state: i.state, author: i.user?.login ?? null, labels: labelNames(i.labels), milestone: i.milestone?.title ?? null, comments: i.comments, created_at: i.created_at, updated_at: i.updated_at, url: i.html_url }));
    return { repo: input.repo, issues, next_page: nextPage(r) };
  },

  async "get_issue@1"(input: { repo: string; number: number }, ctx: Ctx) {
    const what = `#${input.number} in ${input.repo}`;
    // GitHub's issues API reads a pull request as an issue too, with `pull_request` set: it is read the same way.
    const i = (await (await get(ctx, `/repos/${repoPath(input.repo)}/issues/${input.number}`, what)).json()) as Issue;
    const comments: Comment[] = [];
    // At most three pages of 100: a call has 30 seconds.
    for (let page = 1; page <= 3 && i.comments > comments.length; page++) {
      const r = await get(ctx, `/repos/${repoPath(input.repo)}/issues/${input.number}/comments?per_page=100&page=${page}`, `${what}'s comments`);
      comments.push(...((await r.json()) as Comment[]));
      if (nextPage(r) === null) break;
    }
    return {
      repo: input.repo,
      number: i.number,
      title: i.title,
      state: i.state,
      // A merged pull request is closed as merged; GitHub gives a pull request no reason of its own.
      state_reason: i.pull_request?.merged_at ? "merged" : (i.state_reason ?? null),
      pull_request: !!i.pull_request,
      author: i.user?.login ?? null,
      body: i.body ?? "",
      labels: labelNames(i.labels),
      milestone: i.milestone ? { number: i.milestone.number, title: i.milestone.title, state: i.milestone.state, due_on: i.milestone.due_on } : null,
      comment_count: i.comments,
      comments: comments.map((c) => ({ author: c.user?.login ?? null, body: c.body ?? "", created_at: c.created_at, url: c.html_url })),
      created_at: i.created_at,
      updated_at: i.updated_at,
      closed_at: i.closed_at,
      url: i.html_url,
    };
  },
};
