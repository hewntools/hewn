// SPDX-License-Identifier: Apache-2.0
// Issue Tracker: follows issues on GitHub through the GitHub connection (it reads; nothing here
// writes to GitHub). Each issue is kept as GitHub last gave it and as the owner last saw it, so
// what changed can be told; the owner's priority and note live in a table a refresh never touches.
import type { DatabaseSync } from "node:sqlite";

/** `sample` is true on a sample replay's calls (ABI 2.9): the follows, issues and login they write are marked, for Remove sample data. */
type Ctx = { db: DatabaseSync & { transaction<T>(fn: () => T): T }; call: (capability: string, operation: string, input: unknown) => Promise<unknown>; sample?: boolean };

type Priority = "urgent" | "high" | "normal" | "low";
/** An issue as the GitHub connection gives it (list_issues gives the milestone's title; get_issue the milestone). */
type GitHubIssue = {
  number: number;
  title: string;
  state: string;
  state_reason?: string | null;
  author?: string | null;
  labels?: string[];
  milestone?: string | { title: string } | null;
  /** list_issues: how many comments. get_issue: the comments themselves (and comment_count, how many). */
  comments?: number | Comment[];
  comment_count?: number;
  body?: string | null;
  pull_request?: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  closed_at?: string | null;
  url?: string | null;
};
/** A comment as the GitHub connection's get_issue gives it. */
type Comment = { author?: string | null; body?: string | null; created_at?: string | null };
type Row = {
  key: number;
  repo: string;
  number: number;
  title: string;
  state: string;
  state_reason: string | null;
  author: string | null;
  labels: string;
  milestone: string | null;
  comments: number;
  updated_at: string | null;
  url: string | null;
  seen_state: string | null;
  seen_title: string | null;
  seen_labels: string | null;
  seen_comments: number | null;
  seen_at: string | null;
  priority: Priority | null;
  note: string | null;
  pull_request: number;
  needs_why: string | null;
  needs_at: string | null;
};
type Change = { kind: "new" | "closed" | "reopened" | "comments" | "labels" | "title"; text: string };

const GITHUB = "github";
/** A repository brings at most this many pages of 100 open issues; issues gone from them are read one by one, at most this many. */
const PAGES = 3;
const RECHECK = 20;
/** A refresh starts no more follows after this long: a call has 30 s in all. */
const BUDGET_MS = 20_000;
/** A repository's fetch reads the comments of at most this many issues whose count changed; the rest wait for the next. */
const TALK = 10;
const RANK: Record<string, number> = { urgent: 0, high: 1 };

const now = () => new Date().toISOString();
/** GitHub's names don't care about case: kept in lower case, so one repository is one. */
const repoKey = (repo: string) => repo.toLowerCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What changed in an issue since the owner last saw it. */
function changes(r: Row): Change[] {
  if (r.seen_at === null) return [{ kind: "new", text: "New" }];
  const out: Change[] = [];
  if (r.seen_state === "open" && r.state === "closed") out.push({ kind: "closed", text: r.state_reason === "not_planned" ? "Closed as not planned" : r.state_reason === "merged" ? "Merged" : "Closed" });
  if (r.seen_state === "closed" && r.state === "open") out.push({ kind: "reopened", text: "Reopened" });
  const more = r.comments - (r.seen_comments ?? r.comments);
  if (more > 0) out.push({ kind: "comments", text: plural(more, "new comment") });
  const was: string[] = JSON.parse(r.seen_labels ?? "[]");
  const is: string[] = JSON.parse(r.labels);
  const added = is.filter((l) => !was.includes(l));
  const removed = was.filter((l) => !is.includes(l));
  const said = [added.length ? `labelled ${added.join(", ")}` : "", removed.length ? `unlabelled ${removed.join(", ")}` : ""].filter(Boolean).join(" and ");
  if (said) out.push({ kind: "labels", text: said[0].toUpperCase() + said.slice(1) });
  if (r.seen_title !== null && r.seen_title !== r.title) out.push({ kind: "title", text: "Retitled" });
  return out;
}

const SELECT = `SELECT i.key, i.repo, i.number, i.title, i.state, i.state_reason, i.author, i.labels, i.milestone, i.comments, i.updated_at, i.url,
  i.seen_state, i.seen_title, i.seen_labels, i.seen_comments, i.seen_at, n.priority, n.note, i.pull_request, i.needs_why, i.needs_at
  FROM issues i LEFT JOIN notes n ON n.repo = i.repo AND n.number = i.number`;

function shape(r: Row) {
  return {
    key: r.key,
    repo: r.repo,
    number: r.number,
    title: r.title,
    state: r.state,
    state_reason: r.state_reason,
    author: r.author,
    labels: JSON.parse(r.labels) as string[],
    milestone: r.milestone,
    comments: r.comments,
    updated_at: r.updated_at,
    // Always built from repo and number: a stored link was given by whoever saved it (an agent may), not by GitHub.
    url: `https://github.com/${r.repo}/issues/${r.number}`,
    priority: r.priority ?? null,
    note: r.note ?? "",
    changes: changes(r),
    pull_request: !!r.pull_request,
    // Needs you (#681): open, and someone mentioned the owner or replied after the owner's last comment.
    needs: r.state === "open" && r.needs_why ? { why: r.needs_why, at: r.needs_at } : null,
  };
}
type Issue = ReturnType<typeof shape>;

function issueRow(db: DatabaseSync, repo: string, number: number): Row {
  const r = db.prepare(`${SELECT} WHERE i.repo = ? AND i.number = ?`).get(repoKey(repo), number) as Row | undefined;
  if (!r) throw new Error(`${repo}#${number} isn't kept here, so follow the repository or the issue first`);
  return r;
}

/** The owner's GitHub login, in lower case: kept, or asked of the connection once (null when it can't say). */
async function login(ctx: Ctx): Promise<string | null> {
  // A login the sample data gave is made up: a fetch from GitHub asks the connection for the real one.
  const kept = (ctx.db.prepare("SELECT value FROM settings WHERE key = 'me' AND sample = 0").get() as { value: string } | undefined)?.value;
  if (kept) return kept;
  try {
    const me = String(((await ctx.call(GITHUB, "get_account@1", {})) as { login?: string }).login ?? "").toLowerCase();
    if (!me) return null;
    setLogin(ctx.db, me);
    return me;
  } catch {
    return null;
  }
}
// A follow's error is told apart by this text (unread, below). Its step is a line of the page, not part of it.
const LOGIN_UNKNOWN = "Your GitHub account couldn't be read.";
/** The words a row kept before 0.5.0 (one line with its step), counted as the same until the row is read again. */
const LOGIN_UNKNOWN_BEFORE = "Your GitHub account couldn't be read, so check the GitHub secret under Connections.";
/** Follows whose mentions and replies weren't checked, the account's login unknown: the widget says so, never "All caught up". */
const unreadCount = (db: DatabaseSync, ownOnly = false) =>
  Number((db.prepare(`SELECT COUNT(*) AS n FROM follows WHERE error IN (?, ?)${ownOnly ? " AND sample = 0" : ""}`).get(LOGIN_UNKNOWN, LOGIN_UNKNOWN_BEFORE) as { n: number }).n);
const setLogin = (db: DatabaseSync, me: string, sample = false) =>
  db.prepare("INSERT INTO settings (key, value, sample) VALUES ('me', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, sample = excluded.sample").run(me.toLowerCase(), sample ? 1 : 0);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether an issue needs the owner, from its text and comments: someone (not a bot) mentioned them, or replied after
 * the owner's last comment (opening the issue counts as one). Only what came after the owner's last comment, and
 * after they last took it off by hand, counts. Kept with the comment count it was read at.
 */
function readTalk(db: DatabaseSync, repo: string, i: GitHubIssue, talk: Comment[], me: string) {
  const row = db.prepare("SELECT cleared_at FROM issues WHERE repo = ? AND number = ?").get(repo, i.number) as { cleared_at: string | null } | undefined;
  const mine = (a?: string | null) => !!a && a.toLowerCase() === me;
  const bot = (a?: string | null) => !a || /\[bot\]$/i.test(a);
  // Times as GitHub and now() write them differ in their milliseconds: compared as times, not as text.
  const ms = (t?: string | null) => (t ? Date.parse(t) || 0 : 0);
  const said = [{ author: i.author ?? null, body: i.body ?? "", created_at: i.created_at ?? "" }, ...talk].map((c) => ({ author: c.author ?? null, body: c.body ?? "", at: c.created_at ?? "", t: ms(c.created_at) }));
  let last = 0;
  for (const c of said) if (mine(c.author) && c.t > last) last = c.t;
  const after = Math.max(last, ms(row?.cleared_at));
  const others = said.filter((c) => !mine(c.author) && !bot(c.author) && c.t > after).sort((a, b) => a.t - b.t);
  const at = new RegExp(`(^|[^\\w.-])@${escapeRe(me)}(?![\\w-])`, "i");
  const mention = others.filter((c) => at.test(c.body)).at(-1);
  const why = mention ? `${mention.author} mentioned you` : last && others.length ? "Replied after you" : null;
  const when = mention ? mention.at : why ? others.at(-1)!.at : null;
  db.prepare("UPDATE issues SET talk_read = ?, needs_why = ?, needs_at = ? WHERE repo = ? AND number = ?").run(i.comment_count ?? talk.length, why, when, repo, i.number);
}

/**
 * Keep an issue as GitHub gave it. `baseline`: the first fetch of what was just followed, so it
 * counts as seen (following a repository doesn't make every issue in it new).
 */
function upsert(db: DatabaseSync, repo: string, i: GitHubIssue, baseline: boolean, me: string | null = null, sample = false) {
  keep(db, repo, i, baseline, sample);
  // get_issue (or save_issues) gave the comments themselves: what they say decides whether it needs the owner.
  if (Array.isArray(i.comments) && me) readTalk(db, repo, i, i.comments, me);
}

/** `sample`: written by a sample replay. An issue kept again by any other call is the owner's from then on. */
function keep(db: DatabaseSync, repo: string, i: GitHubIssue, baseline: boolean, sample = false) {
  const milestone = typeof i.milestone === "string" ? i.milestone : (i.milestone?.title ?? null);
  const labels = JSON.stringify(i.labels ?? []);
  const comments = i.comment_count ?? (Array.isArray(i.comments) ? i.comments.length : i.comments) ?? 0;
  const state = i.state === "closed" ? "closed" : "open";
  const at = now();
  const known = db.prepare("SELECT state, state_reason FROM issues WHERE repo = ? AND number = ?").get(repo, i.number) as { state: string; state_reason: string | null } | undefined;
  if (known) {
    // list_issues doesn't say why an issue was closed: what get_issue said stays while the state does.
    const reason = i.state_reason !== undefined ? i.state_reason : known.state === state ? known.state_reason : null;
    db.prepare(
      "UPDATE issues SET title = ?, state = ?, state_reason = ?, author = ?, labels = ?, milestone = ?, comments = ?, created_at = COALESCE(?, created_at), updated_at = ?, closed_at = ?, url = COALESCE(?, url), fetched_at = ?, sample = MIN(sample, ?) WHERE repo = ? AND number = ?",
    ).run(i.title, state, reason, i.author ?? null, labels, milestone, comments, i.created_at ?? null, i.updated_at ?? null, i.closed_at ?? null, i.url ?? null, at, sample ? 1 : 0, repo, i.number);
    if (i.pull_request !== undefined) db.prepare("UPDATE issues SET pull_request = ? WHERE repo = ? AND number = ?").run(i.pull_request ? 1 : 0, repo, i.number);
    return;
  }
  db.prepare(
    `INSERT INTO issues (repo, number, title, state, state_reason, author, labels, milestone, comments, created_at, updated_at, closed_at, url, fetched_at,
       seen_state, seen_title, seen_labels, seen_comments, seen_at, sample)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    repo, i.number, i.title, state, i.state_reason ?? null, i.author ?? null, labels, milestone, comments, i.created_at ?? null, i.updated_at ?? null, i.closed_at ?? null, i.url ?? null, at,
    ...(baseline ? [state, i.title, labels, comments, at] : [null, null, null, null, null]),
    sample ? 1 : 0,
  );
  if (i.pull_request) db.prepare("UPDATE issues SET pull_request = 1 WHERE repo = ? AND number = ?").run(repo, i.number);
}

/** Whether a follow has never been fetched (its first fetch is the baseline). */
const firstFetch = (db: DatabaseSync, repo: string, number: number) =>
  ((db.prepare("SELECT refreshed_at FROM follows WHERE repo = ? AND number = ?").get(repo, number) as { refreshed_at: string | null } | undefined)?.refreshed_at ?? null) === null;

/**
 * A follow's `sample`: 0 for the owner's, 1 for one the sample data followed with follow_repo or follow_issue (a real
 * repository, fetched like any), 2 for one it saved with save_issues (made up, so never fetched). One the owner makes
 * again is theirs from then on.
 */
const FOLLOWED = 1;
const MADE_UP = 2;
const follow = (db: DatabaseSync, repo: string, number: number, sample: 0 | 1 | 2 = 0) =>
  db.prepare("INSERT INTO follows (repo, number, added_at, sample) VALUES (?, ?, ?, ?) ON CONFLICT (repo, number) DO UPDATE SET sample = MIN(sample, excluded.sample)").run(repo, number, now(), sample);
/** Whether a follow came from the sample data: what a fetch keeps for it is sample data too. */
const sampleFollow = (db: DatabaseSync, repo: string, number: number) =>
  ((db.prepare("SELECT sample FROM follows WHERE repo = ? AND number = ?").get(repo, number) as { sample: number } | undefined)?.sample ?? 0) > 0;

/**
 * What Remove sample data deletes: the issues, follows and login the sample data wrote. A sample follow with an issue
 * of the owner's in its repository stays, unmarked, as that issue hangs on it.
 */
const SAMPLE_FOLLOWS = "follows WHERE sample > 0 AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.repo = follows.repo AND i.sample = 0)";

/** What the GitHub connection said when a call failed, its own words. */
const said = (e: unknown) => ((e as Error)?.message ?? String(e)).slice(0, 300);

/**
 * Why a call to the GitHub connection failed, as the one plain line kept on the follow and shown with it, maybe hours
 * later (so no "try again in N minutes"). The connection's own words go to the log.
 */
const why = (e: unknown) => {
  const m = said(e);
  if (/^github is not ready/.test(m)) return "The GitHub connection isn't set up yet.";
  console.log(`GitHub couldn't be read: ${m}`);
  // The GitHub connection's words: "GitHub refused the secret…" (401), "…rate limit for this secret is used up…",
  // "… isn't there, or the GitHub secret (Token) can't read it." (404), "GitHub answered 403 for …", "The request wasn't sent: …".
  // A status is matched only in those words: an issue's own number (#401 in o/r) is in the message too.
  if (/refused the (GitHub )?secret(?! \(Post\))|bad credentials/i.test(m)) return "GitHub refused the GitHub secret (Token).";
  if (/rate limit/i.test(m)) return "GitHub is asking to wait a while before it's read again.";
  if (/isn't there/i.test(m)) return "It isn't on GitHub, or the secret can't read it.";
  if (/GitHub answered 403\b|can't read it/i.test(m)) return "GitHub didn't let the secret read it.";
  if (/timed? ?out|fetch failed|network|ENOTFOUND|ECONNRE|request wasn't sent/i.test(m)) return "GitHub couldn't be reached.";
  return "GitHub couldn't be read.";
};

/** Fetch one follow through the GitHub connection. Its issues stay as they were when it fails; the error is kept with it. */
async function fetchFollow(ctx: Ctx, repo: string, number: number, deadline = Date.now() + BUDGET_MS): Promise<{ repo: string; number: number | null; issues: number; error: string | null }> {
  const { db } = ctx;
  const baseline = firstFetch(db, repo, number);
  // A follow from the sample data: the issues it brings are sample data too, and go with it.
  const mark = sampleFollow(db, repo, number);
  try {
    let count = 0;
    let me: string | null = null;
    if (number) {
      const i = (await ctx.call(GITHUB, "get_issue@2", { repo, number })) as GitHubIssue;
      if (baseline) {
        // What was said before it was followed doesn't count, as for a repository.
        keep(db, repo, i, true, mark);
        db.prepare("UPDATE issues SET talk_read = comments, cleared_at = ? WHERE repo = ? AND number = ?").run(now(), repo, number);
      } else {
        me = await login(ctx);
        upsert(db, repo, i, false, me, mark);
      }
      count = 1;
    } else {
      const seen = new Set<number>();
      // Cut off: GitHub has more pages than are read. (Not a count: the connection leaves pull requests out of a page.)
      let cut = false;
      for (let page = 1; page <= PAGES; page++) {
        const r = (await ctx.call(GITHUB, "list_issues@1", { repo, state: "open", per_page: 100, page })) as { issues: GitHubIssue[]; next_page: number | null };
        for (const i of r.issues) (upsert(db, repo, i, baseline, null, mark), seen.add(i.number));
        if (r.next_page === null) break;
        if (page === PAGES) cut = true;
      }
      count = seen.size;
      // Kept as open but no longer among the open ones: closed, moved or deleted. Read again, a few at a time; only
      // when the list was whole, or every refresh would read the same old ones past its end.
      const gone = cut ? [] : (db.prepare("SELECT number FROM issues WHERE repo = ? AND state = 'open' ORDER BY updated_at DESC").all(repo) as { number: number }[]).filter((x) => !seen.has(x.number)).slice(0, RECHECK);
      me = baseline ? null : await login(ctx);
      for (const { number: n } of gone) {
        try {
          upsert(db, repo, (await ctx.call(GITHUB, "get_issue@2", { repo, number: n })) as GitHubIssue, false, me, mark);
        } catch (e) {
          // Deleted (404) or gone (410): it goes, unless it's followed on its own. Anything else: the next refresh reads it again.
          if (!/isn't there|answered 410/.test(said(e))) break;
          if (!db.prepare("SELECT 1 FROM follows WHERE repo = ? AND number = ?").get(repo, n)) db.prepare("DELETE FROM issues WHERE repo = ? AND number = ?").run(repo, n);
        }
      }
      if (baseline) {
        // What was said before the repository was followed doesn't count: like its issues, it isn't new.
        db.prepare("UPDATE issues SET talk_read = comments, cleared_at = ? WHERE repo = ? AND talk_read IS NULL").run(now(), repo);
      } else if (me) {
        // The comments of issues whose count changed (or that are new), newest change first, a few per fetch.
        const talk = db.prepare("SELECT number FROM issues WHERE repo = ? AND state = 'open' AND (talk_read IS NULL OR talk_read != comments) ORDER BY updated_at DESC LIMIT ?").all(repo, TALK) as { number: number }[];
        for (const { number: n } of talk) {
          if (Date.now() > deadline) break;
          try {
            upsert(db, repo, (await ctx.call(GITHUB, "get_issue@2", { repo, number: n })) as GitHubIssue, false, me, mark);
          } catch {
            break; // the next refresh reads it again
          }
        }
      }
    }
    // Without the account's login, mentions and replies can't be told: the issues are kept, and the follow says why.
    const unknown = !baseline && !me ? LOGIN_UNKNOWN : null;
    db.prepare("UPDATE follows SET refreshed_at = ?, error = ? WHERE repo = ? AND number = ?").run(now(), unknown, repo, number);
    return { repo, number: number || null, issues: count, error: unknown };
  } catch (e) {
    // Not allowed: GitHub is a dependency, so only its sample data (replayed before anything is allowed) gets this.
    // The follow stays as not fetched yet, with no error to show; the first refresh fetches it.
    if ((e as { code?: string })?.code === "not_allowed") return { repo, number: number || null, issues: 0, error: null };
    const error = why(e);
    db.prepare("UPDATE follows SET error = ? WHERE repo = ? AND number = ?").run(error, repo, number);
    return { repo, number: number || null, issues: 0, error };
  }
}

/** Something is followed, and none of it was fetched or failed yet: its sample data, before the first refresh. */
const unfetched = (db: DatabaseSync, ownOnly = false) => {
  const own = ownOnly ? " AND sample = 0" : "";
  return !!db.prepare(`SELECT 1 FROM follows WHERE 1${own}`).get() && !db.prepare(`SELECT 1 FROM follows WHERE (refreshed_at IS NOT NULL OR error IS NOT NULL)${own}`).get();
};

const changedCount = (db: DatabaseSync) => (db.prepare(SELECT).all() as Row[]).filter((r) => changes(r).length > 0).length;

function attention(db: DatabaseSync) {
  const rows = (db.prepare(SELECT).all() as Row[]).map(shape);
  const out = rows
    // Something changed since the owner looked; a priority only orders them.
    .map((i) => ({ ...i, reasons: i.changes.map((c) => c.text) }))
    .filter((i) => i.reasons.length > 0)
    .sort((a, b) => (RANK[a.state === "open" ? (a.priority ?? "") : ""] ?? 9) - (RANK[b.state === "open" ? (b.priority ?? "") : ""] ?? 9) || String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")) || a.key - b.key);
  return out;
}

/**
 * What needs the owner (#681): open, and someone mentioned them or replied after them. Urgent, then high, then newest.
 * `ownOnly`: none of the sample data, nor one in a repository it made up, even an issue a note or a priority kept
 * (its `sample` goes, its made-up follow stays).
 */
function needsYou(db: DatabaseSync, ownOnly = false) {
  const own = ` AND i.sample = 0 AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.repo = i.repo AND f.sample = ${MADE_UP})`;
  return (db.prepare(`${SELECT} WHERE i.state = 'open' AND i.needs_why IS NOT NULL${ownOnly ? own : ""}`).all() as Row[])
    .map(shape)
    .map((i) => ({ ...i, why: i.needs!.why }))
    .sort((a, b) => (RANK[a.priority ?? ""] ?? 9) - (RANK[b.priority ?? ""] ?? 9) || String(b.needs?.at ?? "").localeCompare(String(a.needs?.at ?? "")) || a.key - b.key);
}

const TONE: Record<Change["kind"], string> = { new: "new", closed: "closed", reopened: "new", comments: "talk", labels: "label", title: "label" };

export const operations = {
  async "follow_repo@1"(input: { repo: string }, ctx: Ctx) {
    const repo = repoKey(input.repo);
    follow(ctx.db, repo, 0, ctx.sample ? FOLLOWED : 0);
    const r = await fetchFollow(ctx, repo, 0);
    return { follows: [r], changed: changedCount(ctx.db) };
  },

  async "follow_issue@1"(input: { repo: string; number: number }, ctx: Ctx) {
    const repo = repoKey(input.repo);
    follow(ctx.db, repo, input.number, ctx.sample ? FOLLOWED : 0);
    const r = await fetchFollow(ctx, repo, input.number);
    return { follows: [r], changed: changedCount(ctx.db) };
  },

  "unfollow@1"(input: { repo: string; number?: number }, { db }: Ctx) {
    const repo = repoKey(input.repo);
    const number = input.number ?? 0;
    const gone = db.prepare("DELETE FROM follows WHERE repo = ? AND number = ?").run(repo, number).changes > 0;
    // Its issues go unless something still follows them: the repository, or the issue on its own.
    const whole = !!db.prepare("SELECT 1 FROM follows WHERE repo = ? AND number = 0").get(repo);
    if (!whole) db.prepare("DELETE FROM issues WHERE repo = ? AND number NOT IN (SELECT number FROM follows WHERE repo = ?)").run(repo, repo);
    return { unfollowed: gone };
  },

  async "refresh@1"(input: { repo?: string }, ctx: Ctx) {
    const repo = input.repo ? repoKey(input.repo) : null;
    // The stalest first, and none started once the time is mostly spent: a call has 30 s, and the ones not reached
    // are the first the next refresh reads.
    // A repository the sample data saved is made up, and isn't on GitHub: it isn't fetched, so it shows no error.
    const all = ctx.db.prepare(`SELECT repo, number FROM follows WHERE sample != ${MADE_UP} ORDER BY refreshed_at IS NOT NULL, refreshed_at, number = 0 DESC, repo, number`).all() as { repo: string; number: number }[];
    const wholes = new Set(all.filter((f) => f.number === 0).map((f) => f.repo));
    const out = [];
    const started = Date.now();
    let left = 0;
    for (const f of all) {
      if (repo && f.repo !== repo) continue;
      if (Date.now() - started > BUDGET_MS) {
        left++;
        continue;
      }
      // An issue in a followed repository comes with it, unless it's closed and so not among the open ones.
      if (f.number && wholes.has(f.repo) && (ctx.db.prepare("SELECT state FROM issues WHERE repo = ? AND number = ?").get(f.repo, f.number) as { state: string } | undefined)?.state === "open") continue;
      out.push(await fetchFollow(ctx, f.repo, f.number, started + BUDGET_MS));
    }
    return { follows: out, left, changed: changedCount(ctx.db) };
  },

  // @1 takes each issue's comments as a count only. @2 also takes the comments themselves and `me`.
  "save_issues@1"(input: { repo: string; issues: GitHubIssue[] }, ctx: Ctx) {
    return operations["save_issues@2"](input, ctx);
  },

  "save_issues@2"(input: { repo: string; issues: GitHubIssue[]; me?: string }, { db, sample }: Ctx) {
    const repo = repoKey(input.repo);
    follow(db, repo, 0, sample ? MADE_UP : 0);
    const baseline = firstFetch(db, repo, 0);
    if (input.me) setLogin(db, input.me, sample);
    // A login the sample data gave counts only for the sample data.
    const me = (db.prepare("SELECT value FROM settings WHERE key = 'me' AND (sample = 0 OR ?)").get(sample ? 1 : 0) as { value: string } | undefined)?.value ?? null;
    for (const i of input.issues) upsert(db, repo, i, baseline, me, sample);
    db.prepare("UPDATE follows SET refreshed_at = ?, error = NULL WHERE repo = ? AND number = 0").run(now(), repo);
    return { saved: input.issues.length, changed: changedCount(db) };
  },

  "set_note@1"(input: { repo: string; number: number; priority?: Priority | null; note?: string }, { db }: Ctx) {
    const repo = repoKey(input.repo);
    issueRow(db, repo, input.number);
    const was = (db.prepare("SELECT priority, note FROM notes WHERE repo = ? AND number = ?").get(repo, input.number) as { priority: Priority | null; note: string } | undefined) ?? { priority: null, note: "" };
    const priority = input.priority === undefined ? was.priority : input.priority;
    const note = input.note === undefined ? was.note : input.note.trim();
    // A sample issue with your priority or note on it is yours from then on: Remove sample data leaves it.
    // In a made-up repository it stays out of the daily brief (needsYou), as that repository's follow keeps its mark.
    db.prepare("UPDATE issues SET sample = 0 WHERE repo = ? AND number = ?").run(repo, input.number);
    db.prepare("INSERT INTO notes (repo, number, priority, note, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (repo, number) DO UPDATE SET priority = excluded.priority, note = excluded.note, updated_at = excluded.updated_at").run(
      repo, input.number, priority, note, now(),
    );
    return shape(issueRow(db, repo, input.number));
  },

  "mark_seen@1"(input: { repo?: string; number?: number }, { db }: Ctx) {
    if (input.number !== undefined && !input.repo) throw new Error("An issue number needs the repository too.");
    const where = input.repo ? (input.number !== undefined ? "WHERE repo = ? AND number = ?" : "WHERE repo = ?") : "";
    const args = input.repo ? (input.number !== undefined ? [repoKey(input.repo), input.number] : [repoKey(input.repo)]) : [];
    // Looked at, and off Needs you: only a mention or a reply after now brings it back.
    const at = now();
    const marked = db.prepare(`UPDATE issues SET seen_state = state, seen_title = title, seen_labels = labels, seen_comments = comments, seen_at = ?, cleared_at = ?, needs_why = NULL, needs_at = NULL ${where}`).run(at, at, ...args).changes;
    return { marked: Number(marked) };
  },

  "sample_rows@1"(_input: unknown, { db }: Ctx) {
    const n = (from: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${from}`).get() as { n: number }).n);
    // Follows and issues, as the page shows them: the made-up login goes with them, uncounted.
    return { rows: n("issues WHERE sample = 1") + n(SAMPLE_FOLLOWS) };
  },

  "remove_sample_data@1"(_input: unknown, { db }: Ctx) {
    return db.transaction(() => {
      const issues = Number(db.prepare("DELETE FROM issues WHERE sample = 1").run().changes);
      // A sample follow with an issue of yours in its repository stays. One the sample data followed is yours from
      // then on. A made-up one keeps its mark, so a refresh still doesn't fetch it, but no count or removal takes it.
      db.prepare(`UPDATE follows SET sample = 0 WHERE sample = ${FOLLOWED} AND EXISTS (SELECT 1 FROM issues i WHERE i.repo = follows.repo)`).run();
      const follows = Number(db.prepare(`DELETE FROM ${SAMPLE_FOLLOWS}`).run().changes);
      db.prepare("DELETE FROM settings WHERE sample = 1").run();
      return { removed: issues + follows, follows, issues };
    });
  },

  "list_follows@1"(_input: unknown, { db }: Ctx) {
    const follows = db.prepare("SELECT repo, number, added_at, refreshed_at, error, sample FROM follows ORDER BY repo, number").all() as { repo: string; number: number; added_at: string; refreshed_at: string | null; error: string | null; sample: number }[];
    return {
      follows: follows.map(({ sample, ...f }) => ({
        ...f,
        // From the sample data: a repository it made up, or a real one it followed (read from GitHub once refreshed).
        ...(sample === MADE_UP ? { sample: "made_up" } : sample === FOLLOWED ? { sample: "followed" } : {}),
        number: f.number || null,
        unread: f.error === LOGIN_UNKNOWN || f.error === LOGIN_UNKNOWN_BEFORE,
        issues: Number((db.prepare(`SELECT COUNT(*) AS n FROM issues WHERE repo = ? AND state = 'open'${f.number ? " AND number = ?" : ""}`).get(...(f.number ? [f.repo, f.number] : [f.repo])) as { n: number }).n),
      })),
    };
  },

  "list_issues@1"(input: { repo?: string; state?: "open" | "closed" | "all" }, { db }: Ctx) {
    const state = input.state ?? "open";
    const where = [input.repo && "i.repo = ?", state !== "all" && "i.state = ?"].filter(Boolean);
    const args = [input.repo && repoKey(input.repo), state !== "all" && state].filter((x): x is string => typeof x === "string");
    const rows = db.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY i.updated_at DESC, i.key`).all(...args) as Row[];
    return { issues: rows.map(shape) };
  },

  "get_issue@1"(input: { repo: string; number: number }, { db }: Ctx) {
    return shape(issueRow(db, input.repo, input.number));
  },

  "needs_attention@1"(_input: unknown, { db }: Ctx) {
    const issues = attention(db);
    return { count: issues.length, issues };
  },

  // A line for the daily brief (seeds/daily-brief): the same list as needs_attention, told in one line.
  // Sample follows and issues are left out: Daily Brief sends to the owner's real chat.
  "brief_lines@1"(_input: unknown, { db }: Ctx) {
    const following = Number((db.prepare("SELECT COUNT(*) AS n FROM follows WHERE sample = 0").get() as { n: number }).n);
    if (following === 0) return { lines: [] };
    const all = needsYou(db, true);
    const top = all[0];
    const text = top
      ? `Issues: ${plural(all.length, "needs you", "need you")}. First: ${top.repo.split("/")[1]}#${top.number} ${top.title} (${top.why}).`
      : unfetched(db, true)
        ? "Issues: not fetched from GitHub yet."
        : unreadCount(db, true) > 0
          ? "Issues: mentions and replies couldn't be checked."
          : "Issues: nothing needs you.";
    return { lines: [{ id: "attention", label: "Issues that need you", text: text.slice(0, 300) }] };
  },

  "widget_attention@1"(_input: unknown, { db }: Ctx) {
    const all = attention(db);
    const following = Number((db.prepare("SELECT COUNT(*) AS n FROM follows").get() as { n: number }).n);
    const failed = Number((db.prepare("SELECT COUNT(*) AS n FROM follows WHERE error IS NOT NULL").get() as { n: number }).n);
    const pending = Number((db.prepare("SELECT COUNT(*) AS n FROM follows WHERE refreshed_at IS NULL AND error IS NULL").get() as { n: number }).n);
    const row = (i: Issue & { reasons: string[] }) => ({
      key: i.key,
      title: i.title,
      at: `${i.repo.split("/")[1]}#${i.number}`,
      why: i.reasons[0],
      more: i.reasons.length > 1 ? `+${i.reasons.length - 1}` : "",
      tone: i.state === "open" && i.priority === "urgent" ? "urgent" : i.state === "open" && i.priority === "high" ? "high" : TONE[i.changes[0]?.kind ?? "new"],
    });
    const rows = all.map(row);
    const count = all.length;
    const waiting = count === 0 && unfetched(db);
    // Nothing needs you as far as was read, but mentions and replies weren't checked: not "All caught up".
    const unread = following > 0 && count === 0 && !waiting && unreadCount(db) > 0;
    const text =
      following === 0
        ? "Issue Tracker: nothing followed yet."
        : waiting
          ? "Issue Tracker: nothing fetched from GitHub yet. Open the app to fetch it."
          : unread
          ? "Issue Tracker: mentions and replies couldn't be checked."
          : count === 0
          ? `Issue Tracker: nothing needs your attention.${failed ? ` ${plural(failed, "follow")} couldn't be fetched.` : ""}${pending ? ` ${plural(pending, "follow")} not fetched yet.` : ""}`
          : `Issue Tracker: ${plural(count, "issue needs", "issues need")} your attention. ${all
              .slice(0, 8)
              .map((i) => `${i.repo}#${i.number} ${i.title} (${i.reasons.join(", ")}).`)
              .join(" ")}${count > 8 ? ` And ${count - 8} more.` : ""}`;
    return {
      count,
      // The number shown: none while nothing is fetched yet.
      shown: waiting || unread ? "–" : String(count),
      word: count === 1 ? "needs you" : "need you",
      none: following > 0 && count === 0 && !waiting && !unread,
      unread,
      nothing: following === 0,
      unfetched: following > 0 && waiting,
      failed: failed > 0,
      top: rows[0] ?? null,
      m: rows.slice(0, 2),
      mMore: count > 2 ? `+${count - 2} more` : "",
      l: rows.slice(0, 6),
      lMore: count > 6 ? `+${count - 6} more` : "",
      text: text.slice(0, 2000),
    };
  },

  "needs_attention@2"(_input: unknown, { db }: Ctx) {
    const issues = needsYou(db);
    return { count: issues.length, issues };
  },

  "widget_attention@2"(_input: unknown, { db }: Ctx) {
    const all = needsYou(db);
    const following = Number((db.prepare("SELECT COUNT(*) AS n FROM follows").get() as { n: number }).n);
    const failed = Number((db.prepare("SELECT COUNT(*) AS n FROM follows WHERE error IS NOT NULL").get() as { n: number }).n);
    const row = (i: Issue & { why: string }) => ({
      key: i.key,
      title: i.title,
      at: `${i.repo.split("/")[1]}#${i.number}`,
      why: i.why,
      tone: i.priority === "urgent" ? "urgent" : "needs",
    });
    const rows = all.map(row);
    const count = all.length;
    const waiting = count === 0 && unfetched(db);
    // Nothing needs you as far as was read, but mentions and replies weren't checked: not "All caught up".
    const unread = following > 0 && count === 0 && !waiting && unreadCount(db) > 0;
    const text =
      following === 0
        ? "Issue Tracker: nothing followed yet."
        : waiting
          ? "Issue Tracker: nothing fetched from GitHub yet. Open the app to fetch it."
          : unread
            ? "Issue Tracker: mentions and replies couldn't be checked."
            : count === 0
            ? `Issue Tracker: nothing needs you.${failed ? ` ${plural(failed, "follow")} couldn't be fetched.` : ""}`
            : `Issue Tracker: ${plural(count, "needs you", "need you")}. ${all
                .slice(0, 8)
                .map((i) => `${i.repo}#${i.number} ${i.title} (${i.why}).`)
                .join(" ")}${count > 8 ? ` And ${count - 8} more.` : ""}`;
    return {
      count,
      shown: waiting || unread ? "–" : String(count),
      word: count === 1 ? "needs you" : "need you",
      none: following > 0 && count === 0 && !waiting && !unread,
      unread,
      nothing: following === 0,
      unfetched: following > 0 && waiting,
      failed: failed > 0,
      top: rows[0] ?? null,
      m: rows.slice(0, 2),
      mMore: count > 2 ? `+${count - 2} more` : "",
      l: rows.slice(0, 6),
      lMore: count > 6 ? `+${count - 6} more` : "",
      text: text.slice(0, 2000),
    };
  },
};
