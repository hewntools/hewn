// SPDX-License-Identifier: Apache-2.0
// A connection to Todoist: it reads tasks (by a filter, or one), reads projects, completes a task and
// adds one. Nothing here edits or deletes. Every request goes to api.todoist.com, Todoist's API v1.

type Ctx = { secrets: Record<string, string | undefined> };

const API = "https://api.todoist.com/api/v1";
const NEW_TOKEN = "Copy your API token from Todoist (Settings › Integrations › Developer, app.todoist.com/app/settings/integrations/developer) and paste it on this connection's page.";

/** What went wrong with a request, with what to do about it. */
class TodoistError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A request to Todoist's API with the token; the response when it's 2xx, else a TodoistError that says what to do. */
async function request(ctx: Ctx, method: "GET" | "POST", path: string, what: string, body?: unknown): Promise<Response> {
  const token = ctx.secrets.TODOIST_TOKEN;
  if (!token) throw new TodoistError(0, `No Todoist token yet. ${NEW_TOKEN}`);
  const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${token}`, "user-agent": "hewn-todoist/1 (+https://github.com/hewntools/hewn)" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.ok) return r;
  const said = await r.text().catch(() => "");
  const parsed = (() => {
    try {
      return JSON.parse(said) as { error?: unknown; error_extra?: { retry_after?: unknown } };
    } catch {
      return null;
    }
  })();
  const message = parsed ? String(parsed.error ?? "") : said.slice(0, 200);
  // Hewn's own refusal (a host not approved, the network off) isn't Todoist's answer.
  if (r.status === 403 && said.startsWith("egress denied")) throw new TodoistError(403, `Hewn didn't send the request: ${said.slice("egress denied: ".length)}.`);
  if (r.status === 401) throw new TodoistError(401, `Todoist refused the token: it's wrong, or it was reset. ${NEW_TOKEN}`);
  if (r.status === 429) {
    const wait = Number(r.headers.get("retry-after") ?? parsed?.error_extra?.retry_after);
    throw new TodoistError(429, `Todoist's rate limit for this token is used up${Number.isFinite(wait) && wait > 0 ? `; try again in ${Math.ceil(wait)} seconds` : ""}.`);
  }
  if (r.status === 404) throw new TodoistError(404, `${what[0]!.toUpperCase()}${what.slice(1)} isn't there, or this token can't reach it.`);
  throw new TodoistError(r.status, `Todoist answered ${r.status} for ${what}${message ? `: ${message}` : ""}.`);
}

type Due = { date: string; string: string; is_recurring: boolean; timezone?: string | null } | null;
type Task = {
  id: string;
  content: string;
  description?: string | null;
  project_id: string;
  section_id?: string | null;
  parent_id?: string | null;
  labels?: string[];
  priority: number;
  due?: Due;
  checked?: boolean;
  added_at?: string | null;
};
type Project = { id: string; name: string; parent_id?: string | null; inbox_project?: boolean; is_favorite?: boolean };
type Page<T> = { results: T[]; next_cursor?: string | null };

const task = (t: Task) => ({
  id: t.id,
  content: t.content,
  description: t.description ?? "",
  project_id: t.project_id,
  section_id: t.section_id ?? null,
  parent_id: t.parent_id ?? null,
  labels: t.labels ?? [],
  priority: t.priority,
  due: t.due ? { date: t.due.date, string: t.due.string, is_recurring: t.due.is_recurring, timezone: t.due.timezone ?? null } : null,
  completed: t.checked ?? false,
  added_at: t.added_at ?? null,
  url: `https://app.todoist.com/app/task/${encodeURIComponent(t.id)}`,
});

const page = (input: { cursor?: string; limit?: number }) => {
  const q = new URLSearchParams({ limit: String(input.limit ?? 50) });
  if (input.cursor) q.set("cursor", input.cursor);
  return q;
};

export const operations = {
  async "health@1"(_input: unknown, ctx: Ctx) {
    if (!ctx.secrets.TODOIST_TOKEN) return { status: "broken", detail: `No token yet. ${NEW_TOKEN}` };
    try {
      const u = (await (await request(ctx, "GET", "/user", "the token's account")).json()) as { full_name?: string | null };
      return { status: "connected", detail: u.full_name ? `Connected as ${u.full_name}.` : "Connected." };
    } catch (e) {
      if (e instanceof TodoistError && e.status === 401) return { status: "expired", detail: e.message };
      return { status: "broken", detail: (e as Error).message };
    }
  },

  async "list_tasks@1"(input: { filter?: string; cursor?: string; limit?: number }, ctx: Ctx) {
    const filter = input.filter ?? "today | overdue";
    const q = page(input);
    q.set("query", filter);
    const r = (await (await request(ctx, "GET", `/tasks/filter?${q}`, `the filter "${filter}"`)).json()) as Page<Task>;
    return { filter, tasks: r.results.map(task), next_cursor: r.next_cursor ?? null };
  },

  async "get_task@1"(input: { id: string }, ctx: Ctx) {
    return task((await (await request(ctx, "GET", `/tasks/${encodeURIComponent(input.id)}`, `the task ${input.id}`)).json()) as Task);
  },

  async "list_projects@1"(input: { cursor?: string; limit?: number }, ctx: Ctx) {
    const r = (await (await request(ctx, "GET", `/projects?${page(input)}`, "your projects")).json()) as Page<Project>;
    const projects = r.results.map((p) => ({
      id: p.id,
      name: p.name,
      parent_id: p.parent_id ?? null,
      is_inbox: p.inbox_project ?? false,
      is_favorite: p.is_favorite ?? false,
      url: `https://app.todoist.com/app/project/${encodeURIComponent(p.id)}`,
    }));
    return { projects, next_cursor: r.next_cursor ?? null };
  },

  // The writes: a POST to close one task, one to reopen it, and one to add a task. Nothing edits or deletes.
  async "complete_task@1"(input: { id: string }, ctx: Ctx) {
    await request(ctx, "POST", `/tasks/${encodeURIComponent(input.id)}/close`, `the task ${input.id}`);
    return { id: input.id, completed: true };
  },

  /** The undo of complete_task (#682). */
  async "reopen_task@1"(input: { id: string }, ctx: Ctx) {
    await request(ctx, "POST", `/tasks/${encodeURIComponent(input.id)}/reopen`, `the task ${input.id}`);
    return { id: input.id, completed: false };
  },

  async "add_task@1"(input: { content: string; description?: string; project_id?: string; due_string?: string; priority?: number; labels?: string[] }, ctx: Ctx) {
    const { content, description, project_id, due_string, priority, labels } = input;
    const body = Object.fromEntries(Object.entries({ content, description, project_id, due_string, priority, labels }).filter(([, v]) => v !== undefined));
    return task((await (await request(ctx, "POST", "/tasks", "a new task", body)).json()) as Task);
  },
};
