// SPDX-License-Identifier: Apache-2.0
// A connection to GitHub. With its token it only reads: issues, one issue or pull request with its comments, and whose
// token it holds, each a GET to api.github.com. With the optional secret for posting (GITHUB_POST), signed in for
// through the Hewn Feedback GitHub App's device sign-in on github.com, create_issue posts an issue on hewntools/hewn:
// a hitl operation, which runs only when the owner starts or confirms it. Nothing here changes or deletes anything.

type Ctx = { secrets: Record<string, string | undefined>; updateSecret: (name: string, value: string) => void };

const API = "https://api.github.com";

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
  if (!token) throw new GitHubError(0, "No GitHub secret yet.");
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
  if (r.status === 401) throw new GitHubError(401, "GitHub refused the GitHub secret (Token).");
  if ((r.status === 403 || r.status === 429) && r.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(r.headers.get("x-ratelimit-reset"));
    const minutes = Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil((reset * 1000 - Date.now()) / 60_000)) : 0;
    throw new GitHubError(r.status, `The GitHub rate limit is used up${minutes ? ` for ${minutes} more minute${minutes === 1 ? "" : "s"}` : ""}.`);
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

/**
 * The Hewn Feedback GitHub App, whose device sign-in gives the secret for posting. Its client id is public: the device
 * sign-in, and renewing what it gives, take no client secret, and none is kept here.
 */
const CLIENT_ID = "Iv23liRF15WCc6WT2HEB";
const WEB = "https://github.com";
const DEVICE_PAGE = "https://github.com/login/device";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const UA = "hewn-github/1 (+https://github.com/hewntools/hewn)";
/** A secret for posting that runs out within this long is renewed first (post_access). */
const RENEW_MS = 5 * 60_000;
const PENDING = "GitHub doesn't have the code yet.";
const RAN_OUT = "The code ran out.";
const DENIED = "GitHub didn't let the sign-in through.";
/** GitHub's codes for a sign-in that didn't go through, in words. */
const SIGN_IN_ERRORS: Record<string, string> = {
  expired_token: "The sign-in ran out.",
  incorrect_device_code: "The sign-in ran out.",
  access_denied: "GitHub turned down the sign-in.",
  device_flow_disabled: "GitHub turned down the sign-in.",
  incorrect_client_credentials: "GitHub turned down the sign-in.",
};
const SIGN_IN_AGAIN = "GitHub refused the GitHub secret (Post).";

/**
 * The secret for posting, as kept: GitHub's user token and its refresh token, and when each runs out (milliseconds
 * since 1970, numbers: never a string Hewn would look for in what a call returns). Which account it is comes from
 * GitHub each time (post_access), so a long login is never a stored value.
 */
type Post = { access_token: string; refresh_token: string | null; expires_at: number | null; refresh_expires_at: number | null };

function readPost(ctx: Ctx): Post | null {
  try {
    const p = JSON.parse(ctx.secrets.GITHUB_POST ?? "") as Partial<Post>;
    return typeof p.access_token === "string" && p.access_token ? { access_token: p.access_token, refresh_token: typeof p.refresh_token === "string" ? p.refresh_token : null, expires_at: typeof p.expires_at === "number" ? p.expires_at : null, refresh_expires_at: typeof p.refresh_expires_at === "number" ? p.refresh_expires_at : null } : null;
  } catch {
    return null;
  }
}

/** What GitHub's token answer keeps, its times from now. */
function postOf(t: Record<string, unknown>, now: number): Post {
  const at = (s: unknown) => (typeof s === "number" && s > 0 ? now + s * 1000 : null);
  return { access_token: String(t.access_token), refresh_token: typeof t.refresh_token === "string" ? t.refresh_token : null, expires_at: at(t.expires_in), refresh_expires_at: at(t.refresh_token_expires_in) };
}

/** A POST to github.com's sign-in endpoints (form in, JSON out). GitHub says what went wrong in the answer's `error`. */
async function signInPost(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch(`${WEB}${path}`, { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": UA }, body: new URLSearchParams(params) });
  const said = await r.text().catch(() => "");
  if (r.status === 403 && said.startsWith("egress denied")) throw new Error(`The request wasn't sent: ${said.slice("egress denied: ".length)}.`);
  let data: unknown = null;
  try {
    data = JSON.parse(said);
  } catch {
    // not JSON
  }
  if (!r.ok || !data || typeof data !== "object") throw new Error(`GitHub answered ${r.status} to the sign-in.`);
  return data as Record<string, unknown>;
}

/** A sign-in started on GitHub (connect@1's `state`): the device code, the code to type, its page and when it runs out. */
type Started = { d: string; c: string; l: string; e: number };
function startedOf(state: string | undefined): Started | null {
  try {
    const s = JSON.parse(state ?? "") as Partial<Started>;
    return typeof s.d === "string" && typeof s.c === "string" && typeof s.l === "string" && typeof s.e === "number" ? (s as Started) : null;
  } catch {
    return null;
  }
}
const waiting = (state: string, s: Started, message?: string) => ({ status: "needs_input", ...(message ? { message } : {}), inputSchema: { type: "object", properties: {} }, state, code: s.c, link: s.l });
/** GitHub's own address for its device page, when it gives one on github.com; else that page. */
const devicePage = (uri: unknown) => {
  try {
    const u = new URL(String(uri));
    return u.protocol === "https:" && u.hostname === "github.com" ? u.href : DEVICE_PAGE;
  } catch {
    return DEVICE_PAGE;
  }
};

/** Why GitHub didn't take an issue, in one plain sentence. */
async function postRefusal(r: Response, repo: string): Promise<string> {
  const said = await r.text().catch(() => "");
  if (r.status === 403 && said.startsWith("egress denied")) return `The request wasn't sent: ${said.slice("egress denied: ".length)}.`;
  if (r.status === 401) return SIGN_IN_AGAIN;
  if ((r.status === 403 || r.status === 429) && (r.headers.get("x-ratelimit-remaining") === "0" || r.headers.get("retry-after"))) return "GitHub is asking to wait a while before posting again.";
  if (r.status === 403) return `GitHub didn't let the GitHub secret (Post) create an issue on ${repo}.`;
  if (r.status === 404) return `The GitHub secret (Post) can't reach ${repo}.`;
  if (r.status === 410) return `Issues are turned off on ${repo}.`;
  if (r.status === 422) {
    const message = (() => {
      try {
        return String((JSON.parse(said) as { message?: unknown }).message ?? "");
      } catch {
        return "";
      }
    })();
    return `GitHub didn't take the issue${message ? `: ${message.slice(0, 200)}` : ""}.`;
  }
  return `GitHub answered ${r.status} to the post.`;
}

const labelNames = (labels: Label[]) => labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean);
const repoPath = (repo: string) => repo.split("/").map(encodeURIComponent).join("/");

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    if (!ctx.secrets.GITHUB_TOKEN) return { status: "broken", detail: "No secret yet." };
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

  // @2 is @1 known to read a pull request: an app that reads them requires @2, so a Hewn with a GitHub from before
  // (whose @1 refuses one) offers this update first, rather than the app missing them.
  "get_issue@2"(input: { repo: string; number: number }, ctx: Ctx) {
    return operations["get_issue@1"](input, ctx);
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

  /**
   * The owner's sign-in for the secret for posting, GitHub's device sign-in: the first call asks github.com for a code
   * and gives it with GitHub's device page; each next call asks once whether it was used. Not yet, or run out, or
   * turned down: the code again with a line saying so. Used: the token is kept as GITHUB_POST.
   */
  async "connect@1"(input: { state?: string }, ctx: Ctx) {
    const started = startedOf(input.state);
    if (!started) {
      const d = await signInPost("/login/device/code", { client_id: CLIENT_ID });
      if (typeof d.device_code !== "string" || typeof d.user_code !== "string") throw new Error("GitHub didn't give a code.");
      const s: Started = { d: d.device_code, c: d.user_code.slice(0, 32), l: devicePage(d.verification_uri), e: Date.now() + (typeof d.expires_in === "number" ? d.expires_in : 900) * 1000 };
      return waiting(JSON.stringify(s), s);
    }
    if (Date.now() > started.e) return waiting(input.state!, started, RAN_OUT);
    const t = await signInPost("/login/oauth/access_token", { client_id: CLIENT_ID, device_code: started.d, grant_type: DEVICE_GRANT });
    if (t.error === "authorization_pending" || t.error === "slow_down") return waiting(input.state!, started, PENDING);
    if (t.error === "expired_token") return waiting(input.state!, started, RAN_OUT);
    if (t.error === "access_denied") return waiting(input.state!, started, DENIED);
    // GitHub's code is an id: the known ones in words, any other left out.
    if (typeof t.access_token !== "string" || !t.access_token) throw new Error(SIGN_IN_ERRORS[String(t.error)] ?? "GitHub didn't sign in.");
    ctx.updateSecret("GITHUB_POST", JSON.stringify(postOf(t, Date.now())));
    return { status: "connected" };
  },

  /**
   * Whether the secret for posting works, and which account it posts as. It's renewed first when it runs out within
   * RENEW_MS, and GitHub's new refresh token is kept (it changes each time, and the old one stops working). A write,
   * so a secret it renews is kept: once renewed, the call returns whatever happens after, never throws, so the
   * update isn't lost with it.
   */
  async "post_access@1"(_input: unknown, ctx: Ctx) {
    const none = { ready: false, login: null, expires: null };
    let post = readPost(ctx);
    if (!post) return none;
    if (post.expires_at !== null && post.expires_at - Date.now() < RENEW_MS) {
      if (!post.refresh_token || (post.refresh_expires_at !== null && post.refresh_expires_at <= Date.now())) return none;
      const t = await signInPost("/login/oauth/access_token", { client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: post.refresh_token });
      if (typeof t.access_token !== "string" || !t.access_token) return none;
      post = postOf(t, Date.now());
      ctx.updateSecret("GITHUB_POST", JSON.stringify(post));
    }
    const expires = post.expires_at !== null ? new Date(post.expires_at).toISOString() : null;
    try {
      const r = await fetch(`${API}/user`, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${post.access_token}`, "x-github-api-version": "2022-11-28", "user-agent": UA } });
      if (!r.ok) return { ...none, expires };
      const u = (await r.json()) as { login?: unknown };
      return { ready: typeof u?.login === "string", login: typeof u?.login === "string" ? u.login : null, expires };
    } catch {
      return { ...none, expires };
    }
  },

  /** An issue on hewntools/hewn, posted with the secret for posting. Never renews it: post_access does. */
  async "create_issue@1"(input: { repo: string; title: string; body?: string }, ctx: Ctx) {
    const post = readPost(ctx);
    if (!post) throw new Error("There's no GitHub secret (Post) yet.");
    const r = await fetch(`${API}/repos/${repoPath(input.repo)}/issues`, {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "content-type": "application/json", authorization: `Bearer ${post.access_token}`, "x-github-api-version": "2022-11-28", "user-agent": UA },
      body: JSON.stringify({ title: input.title, body: input.body ?? "" }),
    });
    if (!r.ok) throw new Error(await postRefusal(r, input.repo));
    const i = (await r.json()) as { number: number; html_url: string; title: string; user?: User; created_at: string };
    return { number: i.number, url: i.html_url, title: i.title, author: i.user?.login ?? null, created_at: i.created_at };
  },
};
