// SPDX-License-Identifier: Apache-2.0
// Hewn Feedback: drafts written here, and the owner's issues on hewntools/hewn followed through the GitHub connection.
// A draft is posted one of two ways. With the GitHub secret (Post), post_issue makes the issue from Hewn
// (create_issue): both are hitl. A post from the page is the owner's own, so the page asks first; an agent's call waits for
// the owner on a sheet in Hewn, each time.
// Without it, posting is a link to GitHub's New issue page that the owner opens and submits themselves.
import type { DatabaseSync } from "node:sqlite";

/** What an operation gets: its database, calls to the connection, and `sample` on a sample replay's calls, whose drafts are marked for Remove sample data (ABI 2.9). */
type Ctx = { db: DatabaseSync; sample?: boolean; call: (capability: string, operation: string, input: unknown) => Promise<unknown> };

/** The repository feedback goes to, hewntools/hewn on GitHub. Not a setting. */
const REPO = "hewntools/hewn";
const GITHUB = "github";
/** Longer than this, GitHub's New issue address may not open with the text in it: the text goes on the clipboard. */
const MAX_URL = 7000;
/** What the issue's text says when the real text didn't fit in the address and is on the clipboard. */
const PASTE = "(The text is on your clipboard, from Hewn Feedback: paste it here, in place of this line.)";
/** A refresh reads at most this many pages of 100 issues, and at most this many issues one by one for their comments. */
const PAGES = 3;
const RECHECK = 10;
/** A refresh reads no more issues one by one after this long: a call has 30 s in all. */
const BUDGET_MS = 20_000;
/**
 * A draft matches an issue opened from this long before the draft was written: GitHub's clock and this one differ a
 * little, and a draft whose page was opened from here may have been written again since. One never opened from here
 * gets only the clocks' difference.
 */
const SLACK_MS = 10 * 60_000;
const SLACK_UNOPENED_MS = 60_000;

type GitHubIssue = {
  number: number;
  title: string;
  state: string;
  state_reason?: string | null;
  labels?: string[];
  milestone?: string | { title: string } | null;
  comments?: number;
  comment_count?: number;
  created_at?: string | null;
  updated_at?: string | null;
  closed_at?: string | null;
};
/** One issue as get_issue gives it: its comments are a list, and comment_count is how many. */
type FullIssue = Omit<GitHubIssue, "comments"> & { comment_count: number; comments: { author: string | null; created_at: string }[] };
type DraftRow = { id: number; title: string; body: string; created_at: string; updated_at: string; opened_at: string | null; issue: number | null; sample: number };
type IssueRow = {
  number: number;
  title: string;
  state: string;
  state_reason: string | null;
  labels: string;
  milestone: string | null;
  comments: number;
  created_at: string | null;
  updated_at: string | null;
  closed_at: string | null;
  comments_read: number;
  last_author: string | null;
  last_at: string | null;
  seen_state: string | null;
  seen_title: string | null;
  seen_labels: string | null;
  seen_milestone: string | null;
  seen_comments: number | null;
  seen_at: string | null;
  draft: number | null;
};
type SyncRow = { status: string; login: string | null; checked_at: string | null; error: string | null; baseline_at: string | null; poster: string | null };
type Change = { kind: "opened" | "closed" | "reopened" | "labels" | "milestone" | "comments" | "title"; text: string };

const now = () => new Date().toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Titles compared as GitHub's page might leave them: trimmed, spaces folded, case ignored. */
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

const sync = (db: DatabaseSync) => db.prepare("SELECT status, login, checked_at, error, baseline_at, poster FROM sync WHERE one = 1").get() as SyncRow;
const github = (db: DatabaseSync) => {
  const s = sync(db);
  return { status: s.status, login: s.login, checked_at: s.checked_at, error: s.error };
};

function draftRow(db: DatabaseSync, id: number): DraftRow {
  const r = db.prepare("SELECT id, title, body, created_at, updated_at, opened_at, issue, sample FROM drafts WHERE id = ?").get(id) as DraftRow | undefined;
  if (!r) throw new Error(`There's no draft ${id}.`);
  return r;
}
const draftOut = (r: DraftRow) => ({ id: r.id, title: r.title, body: r.body, created_at: r.created_at, updated_at: r.updated_at, opened_at: r.opened_at, issue: r.issue, sample: !!r.sample });

/** What post_link and post_issue say for a draft the sample data wrote and the owner hasn't changed: made up, never for the public repository. */
const SAMPLE_DRAFT = "Change this sample draft before posting it, or remove the sample data.";

const SELECT = `SELECT i.*, (SELECT d.id FROM drafts d WHERE d.issue = i.number ORDER BY d.id LIMIT 1) AS draft FROM issues i`;

/** What changed in an issue since the owner last looked at it. */
function changes(r: IssueRow, login: string | null): Change[] {
  if (r.seen_at === null) return [{ kind: "opened", text: r.draft !== null ? "Posted from here" : "Opened" }];
  const out: Change[] = [];
  if (r.seen_state === "open" && r.state === "closed") out.push({ kind: "closed", text: r.state_reason === "not_planned" ? "Closed as not planned" : "Closed" });
  if (r.seen_state === "closed" && r.state === "open") out.push({ kind: "reopened", text: "Reopened" });
  const more = r.comments - (r.seen_comments ?? r.comments);
  if (more > 0) {
    const from = r.last_author && (!login || r.last_author.toLowerCase() !== login.toLowerCase()) ? `, the last from @${r.last_author}` : "";
    out.push({ kind: "comments", text: `${plural(more, "new comment")}${from}` });
  }
  const was: string[] = JSON.parse(r.seen_labels ?? "[]");
  const is: string[] = JSON.parse(r.labels);
  const added = is.filter((l) => !was.includes(l));
  const removed = was.filter((l) => !is.includes(l));
  if (added.length) out.push({ kind: "labels", text: `Labelled ${added.join(", ")}` });
  if (removed.length) out.push({ kind: "labels", text: `Unlabelled ${removed.join(", ")}` });
  if ((r.seen_milestone ?? null) !== (r.milestone ?? null)) out.push({ kind: "milestone", text: r.milestone ? `In milestone ${r.milestone}` : "Taken out of the milestone" });
  if (r.seen_title !== null && r.seen_title !== r.title) out.push({ kind: "title", text: "Retitled" });
  return out;
}

function issueOut(r: IssueRow, login: string | null) {
  return {
    number: r.number,
    title: r.title,
    state: r.state === "closed" ? "closed" : "open",
    state_reason: r.state_reason,
    labels: JSON.parse(r.labels) as string[],
    milestone: r.milestone,
    comments: r.comments,
    last_comment: r.last_at ? { author: r.last_author, at: r.last_at } : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    closed_at: r.closed_at,
    // Always built from the number on hewntools/hewn: never a link from GitHub's data.
    url: `https://github.com/${REPO}/issues/${r.number}`,
    draft: r.draft,
    changes: changes(r, login),
  };
}
type Issue = ReturnType<typeof issueOut>;

/** Every issue, what changed first, then the newest change. */
function issues(db: DatabaseSync): Issue[] {
  const login = sync(db).login;
  return (db.prepare(SELECT).all() as IssueRow[])
    .map((r) => issueOut(r, login))
    .sort((a, b) => Number(b.changes.length > 0) - Number(a.changes.length > 0) || String(b.updated_at ?? b.created_at ?? "").localeCompare(String(a.updated_at ?? a.created_at ?? "")) || b.number - a.number);
}

/**
 * Keep an issue as GitHub gave it. `baseline`: the first look at GitHub, so the issues already there count as seen.
 */
function upsert(db: DatabaseSync, i: GitHubIssue, baseline: boolean) {
  const milestone = typeof i.milestone === "string" ? i.milestone : (i.milestone?.title ?? null);
  const labels = JSON.stringify(i.labels ?? []);
  const comments = i.comment_count ?? i.comments ?? 0;
  const state = i.state === "closed" ? "closed" : "open";
  const known = db.prepare("SELECT state, state_reason FROM issues WHERE number = ?").get(i.number) as { state: string; state_reason: string | null } | undefined;
  if (known) {
    // list_issues doesn't say why an issue was closed: what get_issue said stays while the state does.
    const reason = i.state_reason !== undefined ? i.state_reason : known.state === state ? known.state_reason : null;
    db.prepare(
      "UPDATE issues SET title = ?, state = ?, state_reason = ?, labels = ?, milestone = ?, comments = ?, created_at = COALESCE(?, created_at), updated_at = ?, closed_at = ? WHERE number = ?",
    ).run(i.title, state, reason, labels, milestone, comments, i.created_at ?? null, i.updated_at ?? null, i.closed_at ?? null, i.number);
    return;
  }
  const at = now();
  db.prepare(
    `INSERT INTO issues (number, title, state, state_reason, labels, milestone, comments, created_at, updated_at, closed_at, comments_read,
       seen_state, seen_title, seen_labels, seen_milestone, seen_comments, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    i.number, i.title, state, i.state_reason ?? null, labels, milestone, comments, i.created_at ?? null, i.updated_at ?? null, i.closed_at ?? null,
    // Comments there at the baseline aren't new: they're not read one by one.
    baseline ? comments : 0,
    ...(baseline ? [state, i.title, labels, milestone, comments, at] : [null, null, null, null, null, null]),
  );
}

/**
 * Match drafts to the issues they were posted as: an issue with the same title, opened after the draft was written and
 * not matched yet. Any draft, whether or not its GitHub page was opened from here (#669): one posted from another
 * device, or with the page opened from somewhere else, is picked up too. Those opened from here go first.
 */
function match(db: DatabaseSync): number {
  // A sample draft is made up: a real issue with the same title isn't it.
  const waiting = db.prepare("SELECT id, title, body, created_at, updated_at, opened_at, issue, sample FROM drafts WHERE issue IS NULL AND sample = 0 ORDER BY opened_at IS NULL, opened_at, id").all() as DraftRow[];
  let matched = 0;
  for (const d of waiting) {
    const free = db.prepare("SELECT number, title, created_at FROM issues WHERE number NOT IN (SELECT issue FROM drafts WHERE issue IS NOT NULL) ORDER BY created_at DESC, number DESC").all() as { number: number; title: string; created_at: string | null }[];
    const since = Date.parse(d.created_at) - (d.opened_at ? SLACK_MS : SLACK_UNOPENED_MS);
    const hit = free.find((i) => norm(i.title) === norm(d.title) && (!i.created_at || Date.parse(i.created_at) >= since));
    if (!hit) continue;
    db.prepare("UPDATE drafts SET issue = ? WHERE id = ?").run(hit.number, d.id);
    matched++;
  }
  return matched;
}

/** Why a call to the GitHub connection failed, as a status: not there, there without its secret, or failed. */
function failure(e: unknown): { status: "missing" | "not_ready" | "failed"; error: string | null } {
  const code = (e as { code?: unknown })?.code;
  if (code === "not_allowed" || code === "not_installed") return { status: "missing", error: null };
  const message = String((e as { message?: unknown })?.message ?? e).slice(0, 300);
  if (code === "not_ready" || /^github is not ready/.test(message)) return { status: "not_ready", error: null };
  // What the owner reads: one plain line; the connection's own words go to the log.
  console.log(`GitHub couldn't be read: ${message}`);
  // The GitHub connection's own words: "GitHub refused the secret…" (401), "…rate limit for this secret is used up…",
  // "GitHub answered 403 for …" (the secret may not read the repository). A status is matched only in those words: an
  // issue's own number (#401 in hewntools/hewn) is in the message too.
  const said = /refused the secret|bad credentials/i.test(message)
    ? "GitHub refused the secret, so replace it in Connections."
    : /rate limit/i.test(message)
      ? "GitHub is asking to wait a while before it's read again."
      : /GitHub answered 403\b|can't read it/i.test(message)
        ? "GitHub didn't let the secret read your issues, so check the secret in Connections."
        : /timed? ?out|fetch failed|network|ENOTFOUND|ECONNRE|didn't send the request|request wasn't sent/i.test(message)
          ? "GitHub couldn't be reached."
          : "GitHub couldn't be read.";
  return { status: "failed", error: said };
}

/** What post_issue says when the GitHub secret (Post) isn't there or doesn't work. */
const NOT_SIGNED_IN = "Posting from here needs the GitHub secret (Post), so sign in on the GitHub connection page.";

/**
 * Why posting through the GitHub connection failed, as one plain line of this app's own (the connection's words go to
 * the log): matched on what the GitHub connection says for each case.
 */
function postFailure(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (code === "not_allowed" || code === "not_installed") return "Posting from here needs the GitHub connection, and your yes for it to post.";
  const message = String((e as { message?: unknown })?.message ?? e).slice(0, 500);
  if (code === "not_ready" || /^github is not ready/.test(message)) return "The GitHub connection isn't set up yet, so set it up in Connections.";
  console.log(`GitHub couldn't post: ${message}`);
  if (/refused the GitHub secret \(Post\)/.test(message)) return "GitHub refused the GitHub secret (Post), so sign in again on the GitHub connection page.";
  if (/no GitHub secret \(Post\)/.test(message)) return NOT_SIGNED_IN;
  if (/didn't let the GitHub secret \(Post\)/.test(message)) return "GitHub didn't let the GitHub secret (Post) create the issue, so sign in again on the GitHub connection page.";
  if (/wait a while/.test(message)) return "GitHub is asking to wait a while before posting again.";
  if (/Issues are turned off/.test(message)) return `Issues are turned off on ${REPO}.`;
  if (/didn't take the issue/.test(message)) return "GitHub didn't take the issue, so check the subject and text, then try again.";
  return "GitHub couldn't be reached to post, so try again.";
}

/** Whether the GitHub secret (Post) works, and as whom: kept for list_feedback (null: Post opens GitHub's page). */
async function lookForPoster(ctx: Ctx): Promise<void> {
  let poster: string | null = null;
  try {
    const a = (await ctx.call(GITHUB, "post_access@1", {})) as { ready: boolean; login: string | null };
    poster = a.ready ? a.login : null;
  } catch {
    // not allowed, not there, or GitHub not reached: Post opens GitHub's page
  }
  ctx.db.prepare("UPDATE sync SET poster = ? WHERE one = 1").run(poster);
}

const changedCount = (db: DatabaseSync) => issues(db).filter((i) => i.changes.length > 0).length;

function counts(db: DatabaseSync, all: Issue[]) {
  const drafts = Number((db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE issue IS NULL").get() as { n: number }).n);
  return {
    open: all.filter((i) => i.state === "open").length,
    closed: all.filter((i) => i.state === "closed").length,
    drafts,
    changed: all.filter((i) => i.changes.length > 0).length,
  };
}

const TONE: Record<Change["kind"], string> = { opened: "open", reopened: "open", closed: "closed", comments: "talk", labels: "label", milestone: "label", title: "label" };

export const operations = {
  "add_draft@1"(input: { title: string; body: string; created_at?: string }, { db, sample }: Ctx) {
    const title = input.title.trim();
    if (!title) throw new Error("A draft needs a title.");
    const at = now();
    // A draft written again (Undo) keeps when it was first written, so it's matched to its issue as before; never later than now.
    const first = input.created_at !== undefined && Number.isFinite(Date.parse(input.created_at)) && Date.parse(input.created_at) <= Date.now() ? new Date(input.created_at).toISOString() : at;
    const r = db.prepare("INSERT INTO drafts (title, body, created_at, updated_at, sample) VALUES (?, ?, ?, ?, ?)").run(title, input.body.trim(), first, at, sample ? 1 : 0);
    return draftOut(draftRow(db, Number(r.lastInsertRowid)));
  },

  "update_draft@1"(input: { id: number; title?: string; body?: string }, { db }: Ctx) {
    const d = draftRow(db, input.id);
    if (d.issue !== null) throw new Error(`This draft is posted as #${d.issue}: change the issue on GitHub.`);
    const title = input.title === undefined ? d.title : input.title.trim();
    if (!title) throw new Error("A draft needs a title.");
    const body = input.body === undefined ? d.body : input.body.trim();
    // A sample draft the owner changes is theirs from then on: Remove sample data leaves it, and it can be posted. The
    // same text kept again (the page keeps the box before Post) changes nothing.
    if (d.sample && title === d.title && body === d.body) return draftOut(d);
    db.prepare("UPDATE drafts SET title = ?, body = ?, updated_at = ?, sample = 0 WHERE id = ?").run(title, body, now(), d.id);
    return draftOut(draftRow(db, d.id));
  },

  "delete_draft@1"(input: { id: number }, { db }: Ctx) {
    return { deleted: db.prepare("DELETE FROM drafts WHERE id = ?").run(input.id).changes > 0 };
  },

  "sample_rows@1"(_input: Record<string, never>, { db }: Ctx) {
    return { rows: Number((db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE sample = 1").get() as { n: number }).n) };
  },

  "remove_sample_data@1"(_input: Record<string, never>, { db }: Ctx) {
    return { removed: Number(db.prepare("DELETE FROM drafts WHERE sample = 1").run().changes) };
  },

  "get_draft@1"(input: { id: number }, { db }: Ctx) {
    return draftOut(draftRow(db, input.id));
  },

  "post_link@1"(input: { id: number }, { db }: Ctx) {
    const d = draftRow(db, input.id);
    if (d.sample) throw new Error(SAMPLE_DRAFT);
    const base = `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(d.title)}`;
    const full = `${base}&body=${encodeURIComponent(d.body)}`;
    const fits = full.length <= MAX_URL;
    return { url: fits ? full : `${base}&body=${encodeURIComponent(PASTE)}`, fits, text: d.body };
  },

  "mark_opened@1"(input: { id: number }, { db }: Ctx) {
    const d = draftRow(db, input.id);
    if (d.sample) throw new Error(SAMPLE_DRAFT);
    db.prepare("UPDATE drafts SET opened_at = ? WHERE id = ?").run(now(), d.id);
    return draftOut(draftRow(db, d.id));
  },

  "link_issue@1"(input: { id: number; number: number | null }, { db }: Ctx) {
    const d = draftRow(db, input.id);
    if (input.number !== null) {
      if (!db.prepare("SELECT 1 FROM issues WHERE number = ?").get(input.number)) throw new Error(`#${input.number} isn't among your issues on ${REPO}: refresh first, or check the number.`);
      const other = db.prepare("SELECT id FROM drafts WHERE issue = ? AND id <> ?").get(input.number, d.id) as { id: number } | undefined;
      if (other) throw new Error(`#${input.number} is already matched to another draft.`);
    }
    db.prepare("UPDATE drafts SET issue = ?, sample = 0 WHERE id = ?").run(input.number, d.id);
    return draftOut(draftRow(db, d.id));
  },

  /**
   * A draft posted from Hewn: post_access (the GitHub secret (Post), renewed when due), then create_issue. The title and
   * body must be the draft's as they are now, and exactly those post: what the owner confirmed is what posts. The draft
   * becomes its issue, as link_issue does.
   */
  async "post_issue@1"(input: { id: number; title: string; body: string }, ctx: Ctx) {
    const { db } = ctx;
    const d = draftRow(db, input.id);
    if (d.issue !== null) throw new Error(`This draft is posted as #${d.issue} already.`);
    if (d.title !== input.title || d.body !== input.body) throw new Error("The draft changed since, so look at it again, then post.");
    if (d.sample) throw new Error(SAMPLE_DRAFT);
    let access: { ready: boolean; login: string | null };
    try {
      access = (await ctx.call(GITHUB, "post_access@1", {})) as { ready: boolean; login: string | null };
    } catch (e) {
      throw new Error(postFailure(e));
    }
    if (!access.ready) {
      db.prepare("UPDATE sync SET poster = NULL WHERE one = 1").run();
      throw new Error(NOT_SIGNED_IN);
    }
    let made: { number: number; title: string; author: string | null; created_at: string };
    try {
      made = (await ctx.call(GITHUB, "create_issue@1", { repo: REPO, title: input.title, body: input.body })) as typeof made;
    } catch (e) {
      throw new Error(postFailure(e));
    }
    // The owner's own new issue, followed from here: nothing on it is news to them yet (as at a first look).
    upsert(db, { number: made.number, title: made.title, state: "open", labels: [], milestone: null, comments: 0, created_at: made.created_at, updated_at: made.created_at, closed_at: null }, true);
    db.prepare("UPDATE drafts SET issue = ?, opened_at = ?, sample = 0 WHERE id = ?").run(made.number, now(), d.id);
    db.prepare("UPDATE sync SET poster = ? WHERE one = 1").run(made.author ?? access.login);
    // Built from the number on hewntools/hewn, as every link here is.
    return { draft: draftOut(draftRow(db, d.id)), issue: { number: made.number, title: made.title, url: `https://github.com/${REPO}/issues/${made.number}`, author: made.author, created_at: made.created_at } };
  },

  async "refresh@1"(_input: unknown, ctx: Ctx) {
    const { db } = ctx;
    const at = now();
    let login: string;
    try {
      login = String(((await ctx.call(GITHUB, "get_account@1", {})) as { login: string }).login);
    } catch (e) {
      const f = failure(e);
      db.prepare("UPDATE sync SET status = ?, error = ?, checked_at = ?, poster = NULL WHERE one = 1").run(f.status, f.error, at);
      return { github: github(db), issues: 0, changed: changedCount(db), matched: 0 };
    }
    await lookForPoster(ctx);
    const baseline = sync(db).baseline_at === null;
    try {
      const before = new Map((db.prepare("SELECT number, state FROM issues").all() as { number: number; state: string }[]).map((r) => [r.number, r.state]));
      let count = 0;
      for (let page = 1; page <= PAGES; page++) {
        const r = (await ctx.call(GITHUB, "list_issues@1", { repo: REPO, state: "all", creator: login, per_page: 100, page })) as { issues: GitHubIssue[]; next_page: number | null };
        for (const i of r.issues) (upsert(db, i, baseline), count++);
        if (r.next_page === null) break;
      }
      // Read one by one: an issue with comments not read yet (who wrote the last), or just closed (why).
      const recheck = (db.prepare("SELECT number, state, comments, comments_read FROM issues ORDER BY updated_at DESC").all() as { number: number; state: string; comments: number; comments_read: number }[])
        .filter((r) => r.comments > r.comments_read || (r.state === "closed" && before.get(r.number) === "open"))
        .slice(0, RECHECK);
      const started = Date.now();
      for (const { number } of recheck) {
        if (Date.now() - started > BUDGET_MS) break;
        const full = (await ctx.call(GITHUB, "get_issue@1", { repo: REPO, number })) as FullIssue;
        const list = Array.isArray(full.comments) ? full.comments : [];
        upsert(db, { ...full, comments: full.comment_count }, false);
        const last = list[list.length - 1];
        db.prepare("UPDATE issues SET comments_read = ?, last_author = COALESCE(?, last_author), last_at = COALESCE(?, last_at) WHERE number = ?").run(full.comment_count, last?.author ?? null, last?.created_at ?? null, number);
      }
      const matched = match(db);
      db.prepare("UPDATE sync SET status = 'ok', login = ?, error = NULL, checked_at = ?, baseline_at = COALESCE(baseline_at, ?) WHERE one = 1").run(login, at, at);
      return { github: github(db), issues: count, changed: changedCount(db), matched };
    } catch (e) {
      const f = failure(e);
      db.prepare("UPDATE sync SET status = ?, login = ?, error = ?, checked_at = ? WHERE one = 1").run(f.status, login, f.error, at);
      return { github: github(db), issues: 0, changed: changedCount(db), matched: match(db) };
    }
  },

  /**
   * Whether the GitHub secret (Post) works now, and as whom (post_access, which renews it when due), with nothing else read
   * from GitHub: the page asks this when Post can't post from here yet, so a sign-in on the GitHub connection page shows.
   */
  async "check_posting@1"(_input: unknown, ctx: Ctx) {
    await lookForPoster(ctx);
    const poster = sync(ctx.db).poster;
    return { direct: poster !== null, login: poster };
  },

  "mark_seen@1"(input: { number?: number }, { db }: Ctx) {
    const where = input.number !== undefined ? "WHERE number = ?" : "";
    const args = input.number !== undefined ? [input.number] : [];
    const marked = db
      .prepare(`UPDATE issues SET seen_state = state, seen_title = title, seen_labels = labels, seen_milestone = milestone, seen_comments = comments, seen_at = ? ${where}`)
      .run(now(), ...args).changes;
    return { marked: Number(marked) };
  },

  "list_feedback@1"(_input: unknown, { db }: Ctx) {
    const drafts = (db.prepare("SELECT id, title, body, created_at, updated_at, opened_at, issue, sample FROM drafts WHERE issue IS NULL ORDER BY updated_at DESC, id DESC").all() as DraftRow[]).map(draftOut);
    const all = issues(db);
    const poster = sync(db).poster;
    return { drafts, issues: all, counts: counts(db, all), github: github(db), post: { direct: poster !== null, login: poster } };
  },

  "widget_feedback@1"(_input: unknown, { db }: Ctx) {
    const all = issues(db);
    const c = counts(db, all);
    const g = github(db);
    const changed = all.filter((i) => i.changes.length > 0);
    const row = (i: Issue) => ({ at: `#${i.number}`, title: i.title, what: i.changes[0]?.text ?? (i.state === "closed" ? "Closed" : "Open"), tone: i.changes[0] ? TONE[i.changes[0].kind] : i.state });
    const last = changed[0] ?? null;
    const none = all.length === 0;
    const missing = g.status === "missing" || g.status === "not_ready";
    const draftWords = c.drafts ? `${plural(c.drafts, "draft")} to post` : "";
    const text = none
      ? `Hewn Feedback: no issues on ${REPO} yet.${c.drafts ? ` ${plural(c.drafts, "draft")} to post.` : ""}${missing ? " Following issues needs the GitHub connection." : ""}`
      : `Hewn Feedback: ${plural(c.open, "issue")} open on ${REPO}, ${c.closed} closed${c.drafts ? `, ${draftWords}` : ""}. ${
          changed.length ? `What changed: ${changed.slice(0, 6).map((i) => `#${i.number} ${i.title} (${i.changes.map((x) => x.text).join(", ")}).`).join(" ")}` : "Nothing changed since you last looked."
        }`;
    return {
      open: c.open,
      // The number shown: none while GitHub hasn't been read and nothing is kept.
      shown: none && g.status !== "ok" ? "–" : String(c.open),
      word: "open",
      closed: c.closed,
      drafts: c.drafts,
      draftWord: c.drafts === 1 ? "draft" : "drafts",
      none,
      missing,
      calm: !none && changed.length === 0,
      // The marks, as on the screen: one per issue (open first) and draft, at most 14.
      dots: [...all.filter((i) => i.state === "open").map(() => ({ k: "open" })), ...all.filter((i) => i.state === "closed").map((i) => ({ k: i.state_reason === "not_planned" ? "closed np" : "closed" })), ...Array.from({ length: c.drafts }, () => ({ k: "draft" }))].slice(0, 14),
      last: last ? row(last) : null,
      m: changed.slice(0, 2).map(row),
      l: (changed.length ? changed : all).slice(0, 5).map(row),
      more: changed.length > 2 ? `+${changed.length - 2} more changed` : "",
      text: text.slice(0, 2000),
    };
  },
};
