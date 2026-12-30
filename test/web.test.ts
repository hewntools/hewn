// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import type { CapabilityBuilder } from "@hewntools/cli/builders/types.ts";
import { PlatformError } from "@hewntools/core/errors.ts";
import type { IntakeRequest } from "@hewntools/cli/intake.ts";
import type { Platform } from "@hewntools/core/platform.ts";
import { inboxLink, WEB_CODE, WEB_CSP } from "@hewntools/host-workerd/surface/web.ts";
import { hexDigest } from "@hewntools/host-workerd/surface/http.ts";
import { packBundle } from "@hewntools/core/bundle.ts";
import { readTree } from "@hewntools/cli/workbench.ts";
import { editJson, installFrom, installSeed, platformWith, SEED, serve, setup, TOKENS } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
/** The web client's JavaScript: app.js, the kit, and its modules in app/. */
const WEB = resolve(import.meta.dirname, "../packages/host-workerd/web");
const webJs = () => readdirSync(WEB, { recursive: true }).map(String).filter((f) => f.endsWith(".js"));

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

describe("web client (owner surface)", () => {
  let t: ReturnType<typeof setup>;
  let platform: Platform;
  let server: Server;
  let port: number;
  let cookie: string;
  const intakeCalls: IntakeRequest[] = [];
  const setupRan: string[] = [];
  /** How the next reading of a shared tool goes: done, ending only after the owner moved on, or with no agent to run it. */
  let reading: "done" | "late" | "missing" = "done";
  let lateEnded: () => void = () => {};

  const http = (path: string, o: { method?: string; host?: string; cookie?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
    new Promise<Res>((res, rej) => {
      const r = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: o.method ?? "GET",
          headers: {
            host: `${o.host ?? "hewn.localhost"}:${port}`,
            ...(o.cookie !== undefined ? { cookie: o.cookie } : cookie ? { cookie } : {}),
            ...(o.body !== undefined ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(JSON.stringify(o.body))) } : {}),
            ...o.headers,
          },
        },
        (m) => {
          let body = "";
          m.on("data", (d) => (body += d));
          m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body }));
        },
      );
      r.on("error", rej);
      r.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
    });
  const api = async (path: string, o: Parameters<typeof http>[1] = {}) => {
    const r = await http(`/api${path}`, { ...o, headers: { "x-hewn-ui": "1", ...o.headers } });
    return { status: r.status, json: r.body ? JSON.parse(r.body) : undefined };
  };

  before(async () => {
    t = setup();
    // Installed by the owner: running-log, secret-echo, ui-counter
    await installSeed(t.platform);
    for (const [name, dir] of [["Secret Echo", "secret-echo"], ["UI Counter", "ui-counter"]]) await installFrom(t.platform, resolve(FIX, dir), name);
    // Like the real CLI builders: activity goes to the transcript and to onActivity.
    const builder: CapabilityBuilder = {
      name: "fake",
      build: async (job) => {
        if (job.capabilityId === "stops-early") throw new Error("hit the usage limit");
        // Works until it's cancelled.
        if (job.capabilityId === "until-cancelled" || job.capabilityId === "slow-to-stop") {
          appendFileSync(job.logPath, "00:00:00 → Thinking\n");
          job.onActivity?.("→ Thinking");
          await new Promise((r) => (job.signal?.aborted ? r(null) : job.signal?.addEventListener("abort", r, { once: true })));
          // Under load a builder can take seconds to exit once it's told to stop.
          if (job.capabilityId === "slow-to-stop") await new Promise((r) => setTimeout(r, 4000));
          throw new Error("cancelled");
        }
        if (job.kind === "modify" && readFileSync(resolve(job.workspace, "BUILDER.md"), "utf8").includes("Fail this change")) throw new Error("the change didn't work out");
        appendFileSync(job.logPath, "00:00:00 → Write src/index.ts\n");
        job.onActivity?.("→ Write src/index.ts");
        cpSync(SEED, job.workspace, { recursive: true });
        // An agent's new tool (held for the owner): the seed under its own id.
        if (job.capabilityId === "agent-log") editJson(join(job.workspace, "capability.json"), (m) => Object.assign(m, { id: "agent-log", name: "Agent Log" }));
      },
    };
    platform = platformWith(t.home, () => builder);
    server = await serve(platform, t.home, {
      intake: async (req, onProgress, signal) => {
        intakeCalls.push(req);
        onProgress?.({ activity: "Thinking" });
        // Reading a tool someone shared, before it's installed.
        if (req.mode === "summarize") {
          if (reading === "missing") throw new Error("intake claude exited 71: sandbox-exec: execvp() of 'claude' failed: No such file or directory");
          // An agent that finishes anyway, after the request closed.
          if (reading === "late") await new Promise((r) => signal?.addEventListener("abort", r, { once: true }));
          setImmediate(() => lateEnded());
          return { kind: "summary", message: "Log your runs and see them summed up.", keeps: "Your runs (date, distance, time, notes) are kept in the app.", reaches: "", findings: [{ kind: "ok", title: "No requests go out from the tool itself" }, { kind: "warn", title: "Agents can delete runs", file: "src/index.ts", line: 3 }] };
        }
        // A rule stated in passing is remembered (global, or for the tool when modifying); "forget" drops one.
        const last = req.messages.at(-1)?.content ?? "";
        const memory = /always Swedish/.test(last) ? { remember: [{ scope: "global" as const, text: "Swedish copy in every screen" }, { scope: "tool" as const, text: "One screen only" }] } : /drop the Swedish rule/.test(last) ? { forget: [{ scope: "global" as const, text: "Swedish copy in every screen" }] } : {};
        // One of the Official Tools covers it, while it isn't installed: named (an id it made up too), not drafted.
        if (/overdue Todoist tasks/.test(last) && req.official?.some((c) => c.id === "todoist")) return { kind: "answer", message: "The Official Todoist connection covers this: install it, then ask again.", official: ["todoist", "made-up-tool"] };
        // A question about Hewn itself is answered: nothing to build.
        if (/^how .*\?$/i.test(last)) return { kind: "answer", message: "Through a connection: it holds the sign-in." };
        if (req.mode === "modify") return { kind: "widgets", message: "", proposals: [{ title: "Runs this week", shows: "How far you ran.", template: "stat", sizes: ["small"] }], ...memory };
        if (memory.remember) return { kind: "questions", message: "", questions: ["Noted. Anything else?"], ...memory };
        return {
          ...(req.messages.length === 1
            ? { kind: "questions" as const, message: "", questions: ["Track grind size too?"] }
            : { kind: "draft" as const, message: "", draft: { name: "Coffee Log", purpose: "Track beans and brews.", requirements: "ops: add_bean, rate_brew" } }),
          ...memory,
        };
      },
      setup: {
        appInstalled: (name: string) => name === "Claude",
        harnesses: () => [
          {
            agentId: "fake-agent",
            label: "Fake Agent",
            pointerRequired: true,
            skills: "agents",
            pointerNote: "",
            detect: () => true,
            registered: () => setupRan.length > 0,
            steps: (ctx) => [
              { describe: "pointer", kind: "pointer", file: `${ctx.home}/.fake/AGENTS.md`, run: () => {} },
              { describe: "register", kind: "register", run: () => setupRan.push(ctx.url) },
            ],
            login: (url) => ["fake", "login", url],
            loginFix: () => "Update Fake Agent.",
          },
        ],
        login: async (argv, onLine) => (onLine(`opening ${argv.at(-1)}`), 0),
        userHome: "/Users/someone",
      },
    });
    port = (server.address() as AddressInfo).port;
    const r = await http(`/auth?ticket=${platform.createWebTicket(USER)}`, { cookie: "" });
    assert.equal(r.status, 200);
    cookie = String(r.headers["set-cookie"]).split(";")[0];
  });
  after(async () => {
    await platform.drain();
    await new Promise((r) => server.close(r));
    platform.close();
    t.cleanup();
  });

  describe("boundaries", () => {
    test("nothing without an owner session", async () => {
      assert.equal((await http("/", { cookie: "" })).status, 401);
      assert.equal((await api("/capabilities", { cookie: "" })).status, 401);
    });

    test("signed out: a page that says how to sign in; only branding and the manifest are public", async () => {
      const page = await http("/", { cookie: "" });
      assert.match(page.headers["content-type"] as string, /text\/html/);
      assert.match(page.body, /Signed out\.[\s\S]*hewn open/);
      assert.doesNotMatch(page.body, /<script/);
      assert.equal((await http("/auth?ticket=nope", { cookie: "" })).status, 401);
      for (const f of ["/manifest.webmanifest", "/icons/hewn-192.png", "/hewn-mark.svg", "/app.css"]) assert.equal((await http(f, { cookie: "" })).status, 200, f);
      for (const f of ["/app.js", "/app/router.js"]) assert.equal((await http(f, { cookie: "" })).status, 401, `${f}: the app itself needs a session`);
      assert.equal(JSON.parse((await http("/manifest.webmanifest", { cookie: "" })).body).display, "standalone");
    });

    test("sessions: 30 days, sliding; listed with this browser marked; revoke and sign out", async () => {
      const r = await http(`/auth?ticket=${platform.createWebTicket(USER)}`, { cookie: "", headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130" } });
      assert.match(String(r.headers["set-cookie"]), /Max-Age=2592000/);
      const other = String(r.headers["set-cookie"]).split(";")[0];
      const list = (await api("/sessions")).json;
      assert.equal(list.filter((x: any) => x.current).length, 1);
      const theirs = list.find((x: any) => x.userAgent?.includes("Chrome/130"));
      assert.ok(theirs && !theirs.current);
      assert.ok(new Date(theirs.expiresAt).getTime() - Date.now() > 29 * 86400_000);
      assert.equal((await http("/", { cookie: other })).status, 200);
      assert.equal((await api(`/sessions/${theirs.id}`, { method: "DELETE" })).status, 200);
      assert.equal((await http("/", { cookie: other })).status, 401, "revoked");
      // Sign out a fresh session with its own cookie.
      const mine = String((await http(`/auth?ticket=${platform.createWebTicket(USER)}`, { cookie: "" })).headers["set-cookie"]).split(";")[0];
      const out = await http("/api/sessions/signout", { method: "POST", cookie: mine, headers: { "x-hewn-ui": "1" } });
      assert.match(String(out.headers["set-cookie"]), /Max-Age=0/);
      assert.equal((await http("/", { cookie: mine })).status, 401);
    });

    test("/approve (from an agent's sign-in page): Agents when signed in, the terminal command when not", async () => {
      const out = await http("/approve?code=BCD-F23", { cookie: "" });
      assert.equal(out.status, 401);
      assert.match(out.body, /hewn agents approve BCD-F23/);
      assert.doesNotMatch((await http("/approve?code=<script>", { cookie: "" })).body, /<script>/, "only a well-formed code is echoed");
      const signedIn = await http("/approve?code=BCD-F23");
      assert.equal(signedIn.status, 302);
      assert.equal(signedIn.headers.location, "/#/agents");
    });

    test("an agent bearer token is not an owner session", async () => {
      const r = await api("/agents", { cookie: "", headers: { authorization: `Bearer ${TOKENS.claude}` } });
      assert.equal(r.status, 401);
    });

    test("a capability UI session is not an owner session", async () => {
      const ticket = platform.createUiTicket("ui-counter");
      const ui = await http(`/apps/ui-counter/auth?ticket=${ticket}`, { cookie: "" });
      const uiToken = /#hewn_session=([\w-]+)/.exec(ui.body)![1];
      assert.equal((await api("/capabilities", { cookie: `hewn_web=${uiToken}` })).status, 401);
      assert.equal((await api("/capabilities", { cookie: "", headers: { authorization: `Hewn ${uiToken}` } })).status, 401);
    });

    test("web tickets are single use; cookie is HttpOnly + SameSite=Strict", async () => {
      const ticket = platform.createWebTicket(USER);
      const r = await http(`/auth?ticket=${ticket}`, { cookie: "" });
      assert.match(String(r.headers["set-cookie"]), /HttpOnly; SameSite=Strict/);
      assert.equal((await http(`/auth?ticket=${ticket}`, { cookie: "" })).status, 401);
    });

    test("cross-origin and header-less mutations are refused, capability UIs (opaque origins) included", async () => {
      assert.equal((await api("/capabilities", { headers: { origin: "null" } })).status, 403);
      assert.equal((await api("/capabilities", { headers: { origin: `http://ui-counter.localhost:${port}` } })).status, 403);
      assert.equal((await api("/capabilities", { headers: { "sec-fetch-site": "same-site" } })).status, 403);
      const noHeader = await http("/api/capabilities/running-log/invoke", { method: "POST", body: { operation: "list_runs" } });
      assert.equal(noHeader.status, 403);
    });

    test("API responses carry the web client's fingerprint (an open page notices an upgrade)", async () => {
      const a = await http("/api/capabilities", { headers: { "x-hewn-ui": "1" } });
      const b = await http("/api/settings", { headers: { "x-hewn-ui": "1" } });
      assert.match(String(a.headers["x-hewn-web"]), /^[0-9a-f]{16}$/);
      assert.equal(a.headers["x-hewn-web"], b.headers["x-hewn-web"]);
      // It covers all of the client's code: a module left out of WEB_CODE could change unnoticed.
      assert.deepEqual([...WEB_CODE].sort(), [...webJs(), "index.html", "app.css"].sort());
      // And the page's CSP: a tab loaded under an older one can't frame what a newer Hewn hands out (0.5.0's /apps/).
      const parts = [...WEB_CODE.map((f) => readFileSync(join(WEB, f))), new TextEncoder().encode(WEB_CSP)];
      assert.equal(a.headers["x-hewn-web"], await hexDigest(new Uint8Array(Buffer.concat(parts)), 8));
      const bad = await api("/capabilities/running-log/invoke", { method: "POST", body: { operation: "record_run", input: {} } });
      assert.equal(bad.status, 400);
      assert.match(bad.json.message, /inputSchema \(missing [a-zA-Z, ]+\)/, "names the missing fields");
    });

    test("CSP allows no inline script; client code has no HTML sinks", async () => {
      const r = await http("/");
      const csp = String(r.headers["content-security-policy"]);
      assert.match(csp, /script-src 'self'/);
      assert.doesNotMatch(csp, /unsafe-inline'[^;]*;?\s*$|script-src[^;]*unsafe-inline/);
      const mod = await http("/app/router.js");
      assert.equal(mod.status, 200, "the client's modules, from app/");
      assert.match(String(mod.headers["content-type"]), /^text\/javascript/);
      assert.equal(mod.headers["content-security-policy"], r.headers["content-security-policy"]);
      const files = webJs();
      assert.ok(files.includes("app.js") && files.includes("app/router.js"), "the modules in app/ too");
      for (const file of files) {
        const js = readFileSync(resolve(WEB, file), "utf8").replace(/^\/\/.*$/gm, "");
        assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
        // Dialogs, inline edits and toasts instead of browser built-ins.
        assert.doesNotMatch(js, /(?<![\w.])(alert|confirm|prompt)\(/, file);
        // A page rewrites its address through frame.js's rewriter() only: a rewrite past it leaves the router's record of
        // the address on screen behind, and every page's rewrites then stop until the next hashchange (hewn #257).
        // passkey.js has its two: before the first route, keeping the hash, and on the signed-out page.
        if (file !== "app/frame.js" && file !== "passkey.js") assert.doesNotMatch(js, /\.(replaceState|pushState)\(/, file);
        // The Hub tab folded into + New (0.4.11): no page answers to it, and the word isn't shown.
        assert.doesNotMatch(js.replace(/^\s*\*.*$/gm, ""), /["'`][^"'`\n]*\bHub\b|#\/hub\b/, file);
      }
      assert.doesNotMatch(readFileSync(resolve(WEB, "app/router.js"), "utf8"), /p === "hub"/);
    });

    test("the id 'hewn' is reserved for the web client origin", async () => {
      await assert.rejects(platform.create(USER, { name: "Hewn", purpose: "x", requirements: "x" }), (e) => e instanceof PlatformError && e.code === "invalid_request");
    });
  });

  describe("owner flows", () => {
    test("drawer data: one entry per capability with ui/ready/icon info", async () => {
      const { json } = await api("/capabilities");
      const ids = json.map((c: any) => c.id).sort();
      assert.deepEqual(ids, ["running-log", "secret-echo", "ui-counter"]);
      assert.equal(json.find((c: any) => c.id === "ui-counter").ui, true);
      assert.equal(json.find((c: any) => c.id === "secret-echo").ready, false);
    });

    test("run an operation from its contract; output stays data", async () => {
      const r = await api("/capabilities/running-log/invoke", { method: "POST", body: { operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500, notes: "<script>alert(1)</script>" } } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const list = await api("/capabilities/running-log/invoke", { method: "POST", body: { operation: "list_runs", input: {} } });
      assert.equal(list.json.result.runs[0].notes, "<script>alert(1)</script>", "returned as JSON data; the client renders it as text");
      const logs = await api("/capabilities/running-log/logs");
      assert.ok(logs.json.lines.some((l: string) => / web record_run ok /.test(l)), "calls attributed to the web owner");
    });

    test("code browser: a version's files, or one of them (&path=); owner only", async () => {
      const code = (q: string, o: Parameters<typeof api>[1] = {}) => api(`/capabilities/running-log/code?${q}`, o);
      assert.equal((await code("version=1", { cookie: "" })).status, 401, "owner only");
      for (const q of ["", "version=", "version=abc", "version=0", "version=1.5"]) assert.equal((await code(q)).status, 400, q);
      const list = await code("version=1");
      assert.equal(list.status, 200, JSON.stringify(list.json));
      assert.deepEqual([list.json.version, list.json.base], [1, null]);
      assert.ok(list.json.files.some((f: any) => f.path === "src/index.ts" && f.status === "same" && !f.binary));
      const file = await code("version=1&path=src%2Findex.ts");
      assert.equal(file.status, 200);
      assert.deepEqual([file.json.path, file.json.status, file.json.hunks], ["src/index.ts", "same", []]);
      assert.match(file.json.text, /export const operations/);
      for (const path of ["nope.ts", "toString"]) assert.equal((await code(`version=1&path=${path}`)).status, 404, path);
      assert.equal((await code("version=99")).status, 404);
    });

    test("secrets and grants from the web: set, approve, revoke", async () => {
      assert.equal((await api("/capabilities/secret-echo/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } })).status, 200);
      const page = await api("/capabilities/secret-echo");
      assert.deepEqual(page.json.status.missingSecrets, []);
      assert.ok(!JSON.stringify(page.json).includes("s3cret"), "values never come back");
      assert.deepEqual((await api("/capabilities/secret-echo/grants/approve", { method: "POST" })).json.approved, ["secret:API_TOKEN"]);
      assert.equal((await api("/capabilities/secret-echo/invoke", { method: "POST", body: { operation: "whoami", input: {} } })).json.result.tokenLength, 6);
      await api("/capabilities/secret-echo/grants/revoke", { method: "POST", body: { grant: "secret:API_TOKEN" } });
      assert.equal((await api("/capabilities/secret-echo/invoke", { method: "POST", body: { operation: "whoami", input: {} } })).status, 409);
    });

    test("delegated agents: edit scopes, revoke", async () => {
      await api("/agents/codex", { method: "PUT", body: { scopes: ["discover"] } });
      assert.deepEqual((await api("/agents")).json.find((a: any) => a.id === "codex").scopes, ["discover"]);
      assert.equal((await api("/agents/outsider", { method: "DELETE" })).status, 200);
      assert.ok(!(await api("/agents")).json.some((a: any) => a.id === "outsider"));
    });

    test("an agent's approval mode: Checking required at first; Auto Mode and back can be chosen, nothing else", async () => {
      const mode = async () => (await api("/agents")).json.find((a: any) => a.id === "claude-code").approvalMode;
      assert.equal(await mode(), "wait");
      assert.equal((await api("/agents/claude-code", { method: "PUT", body: { approvalMode: "live" } })).status, 200);
      assert.equal(await mode(), "live");
      const other = await api("/agents/claude-code", { method: "PUT", body: { approvalMode: "soon" } });
      assert.equal(other.status, 400);
      assert.match(other.json.message, /Checking required.*Auto Mode/);
      assert.equal((await api("/agents/claude-code", { method: "PUT", body: { approvalMode: "wait" } })).status, 200);
      assert.equal(await mode(), "wait");
    });

    test("a held build's review card: its files against the version it's built on; its renders when it has a screen", async () => {
      const claude = platform.agentStore.authenticate(TOKENS.claude)!;
      const held = await platform.settle((await platform.modify(claude, { capabilityId: "running-log", request: "anything" })).buildId);
      assert.equal(held.status, "review", held.log.join("\n"));
      const code = (await api(`/builds/${held.buildId}/code`)).json;
      assert.equal(code.base, platform.registry.getCapability("running-log")!.activeVersion, "the live version it's built on");
      assert.ok(code.files.some((f: any) => f.path === "src/index.ts"));
      assert.equal((await api(`/builds/${held.buildId}/code?path=src/index.ts`)).json.path, "src/index.ts");
      assert.equal((await api(`/builds/${held.buildId}/shots/desktop-light`)).status, 404, "Running Log has no screen");
      assert.equal((await api(`/builds/${held.buildId}/code`, { cookie: "", headers: { authorization: `Bearer ${TOKENS.claude}` } })).status, 401, "the owner's only");
      // Opening the tool shows it, whatever was built since (a later build that failed, say).
      platform.registry.insertBuild({ id: "b-later", capabilityId: "running-log", kind: "modify", request: { request: "x" }, requestedBy: "web", baseVersion: 1, builder: "fake" });
      platform.registry.updateBuild("b-later", { status: "failed" });
      const tool = (await api("/capabilities")).json.find((c: any) => c.id === "running-log");
      assert.deepEqual([tool.lastBuild.buildId, tool.held], ["b-later", held.buildId]);
      await api(`/builds/${held.buildId}/reject`, { method: "POST" });
      assert.equal((await api(`/builds/${held.buildId}/code`)).status, 404, "once decided, no card");
    });

    test("an agent's new tool waits for the owner: on Home, its tile to the review; in the Inbox as made; approved, it's a tool", async () => {
      const claude = platform.agentStore.authenticate(TOKENS.claude)!;
      const held = await platform.settle((await platform.create(claude, { name: "Agent Log", purpose: "p", requirements: "r" })).buildId);
      assert.equal(held.status, "review", held.log.join("\n"));
      const tile = (await api("/capabilities")).json.find((c: any) => c.id === "agent-log");
      assert.deepEqual([tile.version, tile.ready, tile.building, tile.lastBuild, tile.held], [null, false, null, { buildId: held.buildId, status: "review" }, held.buildId]);
      assert.match((await api("/inbox")).json.needs.find((n: any) => n.buildId === held.buildId).detail, / made it: it waits for you$/);
      assert.equal((await api(`/builds/${held.buildId}/code`)).json.base, null, "a new tool: nothing to compare with");
      assert.equal((await api(`/builds/${held.buildId}/approve`, { method: "POST" })).status, 200);
      assert.equal((await api("/capabilities")).json.find((c: any) => c.id === "agent-log").version, 1);
    });

    test("open a capability UI: returns a single-use link under /apps/<id>/", async () => {
      const { json } = await api("/capabilities/ui-counter/open", { method: "POST" });
      assert.match(json.url, new RegExp(`^http://hewn\\.localhost:${port}/apps/ui-counter/auth\\?ticket=`));
      // The version it opens at, and that it isn't Get started as shipped (the page's gates hold to this load).
      const listed = (await api("/capabilities")).json.find((c: any) => c.id === "ui-counter");
      // Not from Official Apps: not as shipped, on the open answer and in the list alike.
      assert.deepEqual([json.version, json.getStarted, json.asShipped, listed.asShipped], [listed.version, false, false, false]);
    });

    test("rename and logo are owner presentation; the id never changes", async () => {
      await api("/capabilities/running-log/rename", { method: "POST", body: { name: "Runs" } });
      const list = (await api("/capabilities")).json;
      assert.equal(list.find((c: any) => c.id === "running-log").name, "Runs");
      assert.equal(platform.get(t.codex, "running-log").name, "Runs", "agents see the owner's name too");
      // Emoji icons are gone (design pass 2): glyphs and images only.
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { emoji: "🏃" } })).status, 400);
    });

    test("uploaded SVG logos are served sandboxed (no script on the owner origin)", async () => {
      const evil = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>';
      const dataUrl = `data:image/svg+xml;base64,${Buffer.from(evil).toString("base64")}`;
      assert.equal((await api("/capabilities/ui-counter/icon", { method: "PUT", body: { dataUrl } })).status, 200);
      const r = await http("/api/capabilities/ui-counter/icon");
      assert.equal(r.headers["content-type"], "image/svg+xml");
      assert.match(String(r.headers["content-security-policy"]), /default-src 'none'.*sandbox/);
      assert.equal((await api("/capabilities/ui-counter/icon", { method: "PUT", body: { dataUrl: "data:text/html;base64,PGgxPg==" } })).status, 400);
    });

    test("delete archives: gone for owner and agents, data kept, restorable, id kept", async () => {
      assert.equal((await api("/capabilities/secret-echo", { method: "DELETE", body: { confirm: "nope" } })).status, 400);
      const del = await api("/capabilities/secret-echo", { method: "DELETE", body: { confirm: "secret-echo" } });
      assert.equal(del.status, 200, JSON.stringify(del.json));
      assert.ok(!(await api("/capabilities")).json.some((c: any) => c.id === "secret-echo"));
      assert.ok(!platform.list(t.codex).some((c) => c.id === "secret-echo"));
      assert.ok(platform.registry.getCapability("secret-echo")?.archivedAt, "kept on its id, to bring back");
      platform.restore(USER, "secret-echo");
      assert.ok((await api("/capabilities")).json.some((c: any) => c.id === "secret-echo"));
    });

    test("attachments: uploaded as added, served back sandboxed, handed to the intake with their bytes, kept with the build", async () => {
      const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+9AAAADklEQVQIW2P4z8DwHwAFAAH/yQ0wtQAAAABJRU5ErkJggg==";
      const up = await api("/attachments", { method: "POST", body: { session: "s-web", kind: "image", name: "screen.png", mediaType: "image/png", data: PNG } });
      assert.equal(up.status, 200, JSON.stringify(up.json));
      assert.deepEqual({ ...up.json, ref: "" }, { ref: "", kind: "image", name: "screen.png", mediaType: "image/png", bytes: 70, width: 2, height: 1 });
      const got = await http(`/api/attachments/${up.json.ref}`);
      assert.equal(got.status, 200);
      assert.equal(got.headers["content-type"], "image/png");
      assert.match(String(got.headers["content-security-policy"]), /sandbox/);
      assert.equal((await api("/attachments/at-nope")).status, 404);
      assert.equal((await api("/attachments", { method: "POST", body: { session: "s-web", kind: "file", name: "x.bin", mediaType: "application/octet-stream", data: "AAAA" } })).status, 400);
      // The intake gets the bytes; the client only sent the ref.
      const turn = { role: "user", content: "make it look like this", attachments: [{ ref: up.json.ref, kind: "image", name: "screen.png", mediaType: "image/png" }] };
      const r = await api("/intake", { method: "POST", body: { mode: "create", messages: [turn] } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(intakeCalls.at(-1)!.messages[0].attachments![0].data, PNG);
      assert.equal(intakeCalls.at(-1)!.messages[0].attachments![0].width, 2);
      assert.equal((await api("/intake", { method: "POST", body: { mode: "create", messages: [{ ...turn, attachments: [{ ref: "at-nope" }] }] } })).status, 404);
      // With the build: refs resolved to what they are, kept in the conversation.
      const b = await api("/capabilities", { method: "POST", body: { name: "Shown Log", purpose: "p", requirements: "r", conversation: [turn, { role: "intake", content: "DRAFT\nShown Log" }] } });
      assert.equal(b.status, 200, JSON.stringify(b.json));
      await platform.settle(b.json.buildId);
      const ctx = (await api(`/builds/${b.json.buildId}/context`)).json;
      assert.deepEqual(ctx.conversation[0].attachments, [{ ref: up.json.ref, kind: "image", name: "screen.png", mediaType: "image/png", bytes: 70, width: 2, height: 1 }]);
    });

    test("intake: questions, then a draft; the platform supplies the catalog", async () => {
      const q = await api("/intake", { method: "POST", body: { mode: "create", messages: [{ role: "user", content: "coffee beans" }] } });
      assert.equal(q.json.kind, "questions");
      assert.ok(intakeCalls[0].catalog!.some((c) => c.id === "running-log"));
      const d = await api("/intake", {
        method: "POST",
        body: { mode: "create", messages: [{ role: "user", content: "coffee beans" }, { role: "intake", content: "Track grind size too?" }, { role: "user", content: "yes" }] },
      });
      assert.equal(d.json.draft.name, "Coffee Log");
    });

    test("intake: one of the Official Tools that isn't installed is named, linked by id; an id it made up isn't; an installed one isn't offered", async () => {
      const ask = { mode: "create", messages: [{ role: "user", content: "Put my overdue Todoist tasks on Home" }] };
      const r = await api("/intake", { method: "POST", body: ask });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(r.json, { kind: "answer", message: "The Official Todoist connection covers this: install it, then ask again.", official: ["todoist"] });
      // Told of the shelf's tools you don't have, with what they're for and their operations; not of those you have.
      const offered = intakeCalls.at(-1)!.official!;
      assert.deepEqual(offered.find((c) => c.id === "todoist"), { ...offered.find((c) => c.id === "todoist")!, name: "Todoist", kind: "connection" });
      assert.ok(offered.find((c) => c.id === "todoist")!.operations.every((o) => /^[a-z_]+@\d+$/.test(o)));
      assert.ok(offered.some((c) => c.id === "issue-tracker" && !c.kind));
      assert.ok(!offered.some((c) => c.id === "running-log"), "installed: in the catalog, not offered");
    });

    test("intake: Official Tools that can't be read (the list, or a manifest that doesn't parse) leave the intake to answer without them", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-shelf-"));
      const ask = { mode: "create", messages: [{ role: "user", content: "a coffee log" }] };
      const intake = async (req: IntakeRequest) => (intakeCalls.push(req), { kind: "answer" as const, message: "A coffee log, then.", official: [] });
      const main = port;
      try {
        for (const broken of ["list", "manifest"]) {
          rmSync(dir, { recursive: true, force: true });
          cpSync(resolve(import.meta.dirname, "../seeds/plant-log"), join(dir, "plant-log"), { recursive: true });
          writeFileSync(join(dir, "shelf.json"), broken === "list" ? "{ not json" : JSON.stringify({ tools: ["plant-log"] }));
          if (broken === "manifest") writeFileSync(join(dir, "plant-log", "capability.json"), "{ not json");
          const logged: string[] = [];
          const other = await serve(platform, t.home, { intake, shelfDir: dir, log: (l) => logged.push(l) });
          port = (other.address() as AddressInfo).port;
          try {
            const r = await api("/intake", { method: "POST", body: ask });
            assert.equal(r.status, 200, `${broken}: ${JSON.stringify(r.json)}`);
            assert.equal(r.json.message, "A coffee log, then.", broken);
            assert.equal(intakeCalls.at(-1)!.official, undefined, `${broken}: no Official Tools offered`);
            assert.ok(logged.some((l) => l.startsWith("web intake: Official Tools not read (")), `${broken}: the log says why`);
          } finally {
            port = main;
            await new Promise((done) => other.close(done));
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("instructions: a rule the intake proposes is saved only when the owner keeps it, once, from that conversation; the owner edits them", async () => {
      const keep = (id: string, session: unknown, o: Parameters<typeof http>[1] = {}) => api(`/instructions/proposals/${id}/keep`, { method: "POST", body: { session }, ...o });
      // Creating: only the rule for every tool is proposed (there is no tool yet). Nothing is saved by the reply.
      const r = await api("/intake", { method: "POST", body: { mode: "create", session: "s-1", messages: [{ role: "user", content: "a coffee log; always Swedish copy please" }] } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(r.json.proposed.remember.map(({ scope, text }: any) => ({ scope, text })), [{ scope: "global", text: "Swedish copy in every screen" }]);
      assert.deepEqual(r.json.proposed.forget, []);
      assert.ok(!("remember" in r.json) && !("saved" in r.json), "the raw ask isn't sent back, only what's proposed");
      assert.deepEqual((await api("/instructions")).json, { lines: [] }, "proposed, not saved");
      const swedish = r.json.proposed.remember[0].id as string;
      // A tool's screen can't keep it (its session isn't the owner's); nor can a page without the web client's header.
      const ticket = platform.createUiTicket("ui-counter");
      const uiToken = /#hewn_session=([\w-]+)/.exec((await http(`/apps/ui-counter/auth?ticket=${ticket}`, { cookie: "" })).body)![1];
      assert.equal((await keep(swedish, "s-1", { cookie: "", headers: { authorization: `Hewn ${uiToken}` } })).status, 401);
      assert.equal((await keep(swedish, "s-1", { cookie: `hewn_web=${uiToken}` })).status, 401);
      assert.equal((await http(`/api/instructions/proposals/${swedish}/keep`, { method: "POST", body: { session: "s-1" } })).status, 403);
      assert.equal((await http(`/apps/ui-counter/~${platform.uiKey("ui-counter")}/api/instructions/proposals/${swedish}/keep`, { method: "POST", cookie: "", body: { session: "s-1" }, headers: { authorization: `Hewn ${uiToken}`, "x-hewn-ui": "1", origin: "null" } })).status, 404);
      assert.deepEqual((await api("/instructions")).json, { lines: [] });
      // The owner keeps it: saved. Kept again (a replay): not there.
      assert.deepEqual((await keep(swedish, "s-1")).json, { kept: true, changed: true });
      assert.deepEqual((await api("/instructions")).json, { lines: ["Swedish copy in every screen"] });
      assert.equal((await keep(swedish, "s-1")).status, 404, "a replayed Keep");
      // Modifying: the tool's rule is proposed too, and the intake sees both scopes. From another conversation, or
      // after Not now, nothing is saved.
      const m = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", session: "s-2", messages: [{ role: "user", content: "always Swedish" }] } });
      assert.deepEqual(m.json.proposed.remember.map(({ scope, text }: any) => ({ scope, text })), [{ scope: "tool", text: "One screen only" }]);
      assert.deepEqual(intakeCalls.at(-1)!.instructions, { global: ["Swedish copy in every screen"], tool: [] });
      const oneScreen = m.json.proposed.remember[0].id as string;
      assert.equal((await keep(oneScreen, "s-1")).status, 404, "another conversation's Keep");
      assert.equal((await keep(oneScreen, "s-2")).status, 404, "used up by the wrong conversation's try");
      const again = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", session: "s-2", messages: [{ role: "user", content: "always Swedish" }] } });
      const later = again.json.proposed.remember[0].id as string;
      assert.deepEqual((await api(`/instructions/proposals/${later}/not-now`, { method: "POST", body: { session: "s-2" } })).json, { kept: false });
      assert.equal((await keep(later, "s-2")).status, 404, "Not now uses it up");
      assert.deepEqual((await api("/capabilities/running-log/instructions")).json, { lines: [] });
      const third = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", session: "s-2", messages: [{ role: "user", content: "always Swedish" }] } });
      assert.deepEqual((await keep(third.json.proposed.remember[0].id, "s-2")).json, { kept: true, changed: true });
      assert.deepEqual((await api("/capabilities/running-log/instructions")).json, { lines: ["One screen only"] });
      // A build records them (its builder reads them in owner-instructions/).
      const b = await api("/capabilities/running-log/modify", { method: "POST", body: { request: "add a note field" } });
      await platform.settle(b.json.buildId);
      assert.deepEqual((await api(`/builds/${b.json.buildId}/context`)).json.ownerInstructions, { everyTool: ["Swedish copy in every screen"], thisTool: ["One screen only"] });
      // Dropping one is proposed the same way, and Remove (keep) drops it.
      const f = await api("/intake", { method: "POST", body: { mode: "create", session: "s-3", messages: [{ role: "user", content: "drop the Swedish rule" }] } });
      assert.deepEqual(f.json.proposed.forget.map(({ scope, text }: any) => ({ scope, text })), [{ scope: "global", text: "Swedish copy in every screen" }]);
      assert.deepEqual((await api("/instructions")).json, { lines: ["Swedish copy in every screen"] }, "proposed, not dropped");
      assert.deepEqual((await keep(f.json.proposed.forget[0].id, "s-3")).json, { kept: true, changed: true });
      assert.deepEqual((await api("/instructions")).json, { lines: [] });
      // Edited by hand (a text, one per line; blanks and bullets cleaned up).
      assert.deepEqual((await api("/instructions", { method: "PUT", body: { text: "- Dates as 2026-10-22\n\n  Metric units  \n" } })).json, { lines: ["Dates as 2026-10-22", "Metric units"] });
      assert.equal((await api("/instructions", { method: "PUT", body: { text: 42 } })).status, 400);
      assert.equal((await api("/capabilities/nope/instructions")).status, 404);
      assert.equal((await keep("nope", "s-1")).status, 404);
    });

    test("a change can come back as widget proposals; the intake sees the current manifest", async () => {
      const r = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", messages: [{ role: "user", content: "weekly distance" }] } });
      assert.equal(r.json.kind, "widgets");
      assert.equal(r.json.proposals[0].title, "Runs this week");
      assert.equal(intakeCalls.at(-1)!.current?.id, "running-log");
      assert.equal((await api("/intake", { method: "POST", body: { mode: "modify", messages: [] } })).status, 400);
    });

    test("a question about Hewn gets an answer, in either mode", async () => {
      const c = await api("/intake", { method: "POST", body: { mode: "create", messages: [{ role: "user", content: "How does a tool use my Todoist account?" }] } });
      assert.deepEqual(c.json, { kind: "answer", message: "Through a connection: it holds the sign-in." });
      const m = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", messages: [{ role: "user", content: "How do I see its old versions?" }] } });
      assert.equal(m.json.kind, "answer");
    });

    test("install from a file: staged, read by your builder first (kept with the install), then installed with its sample data", async () => {
      const sample = JSON.stringify([{ operation: "record_run", input: { distanceKm: 6, durationSeconds: 2000, date: "2026-10-02" } }]);
      assert.equal((await platform.settle((await platform.setSample(USER, "running-log", sample)).buildId)).status, "promoted");
      const { bundle } = await platform.shareBundle(USER, "running-log");
      const staged = await api("/bundles", { method: "POST", body: { data: Buffer.from(bundle).toString("base64") } });
      assert.equal(staged.status, 200, JSON.stringify(staged.json));
      assert.equal(staged.json.summary, null);
      assert.equal(staged.json.suggestedName, "Running Log", "Running Log is shown as Runs (renamed): its name is free");
      assert.equal(staged.json.sample, 1);
      const code = await api(`/bundles/${staged.json.token}/code?path=src/index.ts`);
      assert.ok(code.json.text.length > 0);
      const read = await api(`/bundles/${staged.json.token}/summary`, { method: "POST" });
      assert.equal(read.status, 200, JSON.stringify(read.json));
      assert.equal(read.json.summary.message, "Log your runs and see them summed up.");
      assert.deepEqual(read.json.summary.findings.map((f: any) => f.kind), ["warn", "ok"], "checked again here: warnings first");
      const asked = intakeCalls.at(-1)!;
      assert.equal(asked.mode, "summarize");
      assert.equal(asked.bundle!.files[0].path, "capability.json", "the manifest first");
      assert.match(asked.bundle!.files.find((f) => f.path === "src/index.ts")!.text, /^ {3}1\| /, "lines numbered");
      assert.equal((await api(`/bundles/${staged.json.token}`)).json.summaryBy, "yours");
      assert.deepEqual(read.json.unread, asked.bundle!.cut, "what it didn't read, for the sheet");
      assert.deepEqual((await api(`/bundles/${staged.json.token}`)).json.unread, asked.bundle!.cut);
      const started = await api(`/bundles/${staged.json.token}/install`, { method: "POST", body: { name: "Read Log", sample: true } });
      const done = await platform.settle(started.json.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.equal((done.request as any).summary.message, "Log your runs and see them summed up.", "the reading is kept with the install");
      assert.equal((await api("/capabilities/read-log")).json.source.from, "file");
      assert.equal((await api(`/bundles/${staged.json.token}`)).status, 404, "installed: gone");
      const refused = await api("/bundles", { method: "POST", body: { data: Buffer.from("not a zip").toString("base64") } });
      assert.equal(refused.status, 400);
      assert.match(refused.json.message, /isn't a zip file/);
    });

    test("the reading streams like the intake (progress, then it, read by the builder's agent); one that ends after the owner moved on isn't kept; no agent: no builder", async () => {
      const sample = JSON.stringify([{ operation: "record_run", input: { distanceKm: 6, durationSeconds: 2000, date: "2026-10-02" } }]);
      assert.equal((await platform.settle((await platform.setSample(USER, "running-log", sample)).buildId)).status, "promoted");
      const data = Buffer.from((await platform.shareBundle(USER, "running-log")).bundle).toString("base64");
      const stage = async () => (await api("/bundles", { method: "POST", body: { data } })).json.token as string;
      // The intake runs on the builder's agent, whatever an older intake setting says.
      await api("/settings", { method: "PUT", body: { builder: "codex", intake: "claude" } });
      try {
        const token = await stage();
        const r = await http(`/api/bundles/${token}/summary`, { method: "POST", headers: { "x-hewn-ui": "1", accept: "text/event-stream" } });
        assert.equal(r.headers["content-type"], "text/event-stream");
        assert.match(r.body, /event: progress\ndata: \{"activity":"Thinking"\}/);
        const done = JSON.parse(/event: reply\ndata: (.*)/.exec(r.body)![1]);
        assert.equal(done.summary.keeps, "Your runs (date, distance, time, notes) are kept in the app.");
        assert.equal(done.by, "codex");
        assert.equal((await api(`/bundles/${token}`)).json.summaryBy, "yours");
      } finally {
        await api("/settings", { method: "PUT", body: { builder: "claude", intake: "claude" } });
      }
      // Install anyway (or Cancel) closes the request: the agent is stopped, and what it says after isn't kept.
      reading = "late";
      try {
        const token = await stage();
        const calls = intakeCalls.length;
        const ended = new Promise<void>((r) => (lateEnded = r));
        const req = request({ host: "127.0.0.1", port, path: `/api/bundles/${token}/summary`, method: "POST", headers: { host: `hewn.localhost:${port}`, cookie, "x-hewn-ui": "1", accept: "text/event-stream" } });
        req.on("error", () => {});
        req.end();
        while (intakeCalls.length === calls) await new Promise((r) => setTimeout(r, 10));
        req.destroy();
        await ended;
        await new Promise((r) => setTimeout(r, 50));
        const after = (await api(`/bundles/${token}`)).json;
        assert.deepEqual([after.summary, after.summaryBy], [null, null]);
        // The client also says so (a closed request doesn't always reach this far): the reading stops, the stream says so.
        const again = await stage();
        const ended2 = new Promise<void>((r) => (lateEnded = r));
        const before = intakeCalls.length;
        const streamed = http(`/api/bundles/${again}/summary`, { method: "POST", headers: { "x-hewn-ui": "1", accept: "text/event-stream" } });
        while (intakeCalls.length === before) await new Promise((r) => setTimeout(r, 10));
        assert.equal((await api(`/bundles/${again}/summary`, { method: "DELETE" })).status, 200);
        await ended2;
        assert.match((await streamed).body, /event: error\ndata: \{"message":"stopped"\}/);
        assert.equal((await api(`/bundles/${again}`)).json.summaryBy, null, "not kept");
      } finally {
        reading = "done";
      }
      // No agent to read it (its CLI isn't installed): said as such, not as the sandbox's error.
      reading = "missing";
      try {
        const r = await api(`/bundles/${await stage()}/summary`, { method: "POST" });
        assert.equal(r.status, 404);
        assert.match(r.json.message, /^No builder is set up/);
      } finally {
        reading = "done";
      }
    });

    test("Official Tools from the release: a tool's page, its image and code; installed from them with its sample data", async () => {
      const hub = await api("/hub");
      assert.equal(hub.status, 200, JSON.stringify(hub.json));
      const ids = hub.json.tools.map((t: any) => t.id);
      assert.ok(ids.includes("plant-log") && ids.includes("habits"), ids.join());
      assert.equal(hub.json.firstRun, undefined);
      const plant = hub.json.tools.find((t: any) => t.id === "plant-log");
      assert.equal(plant.official, true);
      assert.equal(plant.needs.model, "light");
      assert.equal(plant.installed, false);
      assert.ok(plant.images.includes("screen"));
      // Its images' URLs carry the release (cached for a day; an upgrade's new screens show at once).
      assert.equal(plant.release, platform.version ?? "dev");
      const detail = await api("/hub/plant-log");
      assert.ok(detail.json.summary.findings.some((f: any) => f.kind === "warn"), "Hewn's reading ships with it");
      assert.ok(detail.json.operations.some((o: any) => o.name === "add_plant"));
      assert.equal(detail.json.installedAs, null);
      const img = await http(`/api/hub/plant-log/image/screen?v=${plant.release}`, { headers: { "x-hewn-ui": "1" } });
      assert.equal(img.status, 200);
      assert.equal(img.headers["content-type"], "image/png");
      // And its dark one, for a page drawn dark.
      assert.ok(plant.images.includes("screen-dark"));
      const darkImg = await http(`/api/hub/plant-log/image/screen-dark?v=${plant.release}`, { headers: { "x-hewn-ui": "1" } });
      assert.equal(darkImg.status, 200);
      assert.notEqual(darkImg.body, img.body, "the dark picture isn't the light one");
      assert.equal((await http("/api/hub/plant-log/image/nope", { headers: { "x-hewn-ui": "1" } })).status, 404);
      // Only the images the tool has: a path in the name reaches nothing.
      for (const name of ["..%2F..", "..%2Fcapability.json", "..%2F..%2Fshelf.json"]) assert.equal((await http(`/api/hub/plant-log/image/${name}`, { headers: { "x-hewn-ui": "1" } })).status, 404, name);
      // No Download: an Official tool is installed only through the install sheet.
      assert.equal((await api("/hub/plant-log/download")).status, 404);
      const code = await api("/hub/plant-log/code");
      assert.ok(code.json.files.some((f: any) => f.path === "sample/calls.json"));
      assert.ok(!code.json.files.some((f: any) => f.path.startsWith(".hub/")), "the listing never travels with the tool");
      assert.match((await api("/hub/plant-log/code?path=capability.json")).json.text, /"id": "plant-log"/);
      assert.equal((await api("/hub/nope/code")).status, 404);
      // Idea Tracker has three versions of most operations: its page lists the newest of each, once.
      const ideas = await api("/hub/idea-tracker");
      const names = ideas.json.operations.map((o: any) => o.name);
      assert.deepEqual(names, [...new Set(names)]);
      assert.ok(names.includes("add_idea") && names.includes("list_tags"), names.join());
      // Installed under another name: still Hewn's Idea Tracker (Installed, and Open opens yours).
      const preview = await api("/hub/idea-tracker/stage", { method: "POST" });
      assert.equal(preview.json.summaryBy, "hewn");
      assert.equal(preview.json.from, "hub");
      assert.deepEqual(preview.json.operations.map((o: any) => o.name), names);
      const done = await platform.settle((await api(`/bundles/${preview.json.token}/install`, { method: "POST", body: { name: "My Ideas", sample: true } })).json.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      assert.equal((await api("/capabilities/my-ideas")).json.source.from, "hub");
      assert.equal((await api("/hub")).json.tools.find((t: any) => t.id === "idea-tracker").installed, true);
      assert.equal((await api("/hub/idea-tracker")).json.installedAs, "my-ideas");
      // One of the same id counts too (the owner's own Running Log).
      assert.equal((await api("/hub/running-log")).json.installedAs, "running-log");
      assert.equal((await api("/hub/nope")).status, 404);
    });

    test("intake streams with Accept: text/event-stream: progress, then the reply", async () => {
      const r = await http("/api/intake", {
        method: "POST",
        headers: { "x-hewn-ui": "1", accept: "text/event-stream" },
        body: { mode: "create", messages: [{ role: "user", content: "coffee" }] },
      });
      assert.equal(r.headers["content-type"], "text/event-stream");
      assert.match(r.body, /event: progress\ndata: \{"activity":"Thinking"\}/);
      assert.match(r.body, /event: reply\ndata: \{"kind":"questions"/);
    });

    test("Got what you asked for?: the answer is kept with the build's context, once it's live; nothing leaves", async () => {
      const b = await api("/capabilities/running-log/modify", { method: "POST", body: { request: "add a note field" } });
      await platform.settle(b.json.buildId);
      assert.equal((await api(`/builds/${b.json.buildId}`)).json.status, "promoted");
      assert.equal((await api(`/builds/${b.json.buildId}/context`)).json.feedback, undefined);
      const no = await api(`/builds/${b.json.buildId}/feedback`, { method: "POST", body: { score: "no", note: "the field is hidden" } });
      assert.equal(no.status, 200, JSON.stringify(no.json));
      assert.equal(no.json.note, "the field is hidden");
      assert.deepEqual((await api(`/builds/${b.json.buildId}/context`)).json.feedback, no.json);
      assert.equal((await api(`/builds/${b.json.buildId}/feedback`, { method: "POST", body: { score: "great" } })).status, 400);
      assert.equal((await api("/builds/b-nope/feedback", { method: "POST", body: { score: "yes" } })).status, 404);
    });

    test("a build from the chat keeps its conversation and its log; the intake can continue from it", async () => {
      const turns = [
        { role: "user", content: "a plant log" },
        { role: "intake", content: "DRAFT\nPlant Log: when each plant was watered" },
      ];
      const b = await api("/capabilities", { method: "POST", body: { name: "Plant Log", purpose: "plants", requirements: "water dates", conversation: turns } });
      assert.equal(b.status, 200, JSON.stringify(b.json));
      assert.ok(!("conversation" in b.json.request));
      await platform.settle(b.json.buildId);
      assert.deepEqual((await api(`/builds/${b.json.buildId}/context`)).json.conversation, turns);
      assert.match((await api(`/builds/${b.json.buildId}/transcript`)).json.text, /→ Write src\/index\.ts/);
      // "Continue from here": the client names the build; the platform fills in its conversation.
      const r = await api("/intake", { method: "POST", body: { mode: "modify", capabilityId: "running-log", messages: [{ role: "user", content: "add fertilizer" }], earlier: { buildId: b.json.buildId } } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(intakeCalls.at(-1)!.earlier, { buildId: b.json.buildId, messages: turns });
      assert.equal((await api("/intake", { method: "POST", body: { mode: "create", messages: [{ role: "user", content: "x" }], earlier: { buildId: "nope" } } })).status, 404);
      assert.equal((await api("/capabilities", { method: "POST", body: { name: "Bad", purpose: "p", requirements: "r", conversation: [{ role: "bot", content: "x" }] } })).status, 400);
    });

    test("create from the web → live build over SSE until done", async () => {
      const b = await api("/capabilities", { method: "POST", body: { name: "Run Log Two", purpose: "p", requirements: "r" } });
      assert.equal(b.json.status, "building");
      const sse = await http(`/api/builds/${b.json.buildId}/events`);
      assert.match(sse.body, /event: line\ndata: ".*→ Write src\/index\.ts"/);
      assert.match(sse.body, /event: done\ndata: \{.*"status":"failed"/s, "fake builder copied running-log's manifest (wrong id): fails validation, still streams to done");
      const failed = (await api(`/builds/${b.json.buildId}`)).json;
      assert.equal(failed.failure.title, "Its description is invalid");
      assert.match(failed.failure.detail, /manifest id 'running-log' must be 'run-log-two'/);
    });

    test("ask builder to fix: a retry that carries the failure as context", async () => {
      const [last] = platform.registry.recentBuilds(1);
      const fix = await api(`/builds/${last}/fix`, { method: "POST" });
      assert.equal(fix.status, 200, JSON.stringify(fix.json));
      assert.match(fix.json.request.requirements, /^r\n\n--- Fix request ---\nThe previous build failed: Its description is invalid\./);
      await platform.settle(fix.json.buildId);
      // Fixing a fix replaces the context rather than stacking it.
      const again = await api(`/builds/${fix.json.buildId}/fix`, { method: "POST" });
      assert.equal(again.json.request.requirements.split("--- Fix request ---").length, 2);
      await platform.settle(again.json.buildId);
    });

    test("a failed build's reason reaches the Inbox and Activity, as its build page leads with it", async () => {
      const [last] = platform.registry.recentBuilds(1);
      const title = (await api(`/builds/${last}`)).json.failure.title;
      const inbox = (await api("/inbox")).json.needs.find((n: any) => n.buildId === last);
      assert.equal(inbox.detail, title);
      // The builder itself stopped: the title alone ("The builder stopped") says nothing; what it stopped on does.
      const b = await api("/capabilities", { method: "POST", body: { name: "Stops Early", purpose: "p", requirements: "r" } });
      await platform.settle(b.json.buildId);
      const failure = (await api(`/builds/${b.json.buildId}`)).json.failure;
      assert.deepEqual([failure.title, failure.detail], ["The builder stopped", "hit the usage limit"]);
      assert.equal((await api("/inbox")).json.needs.find((n: any) => n.buildId === b.json.buildId).detail, "Hit the usage limit");
      const row = (await api("/activity")).json.items.find((i: any) => i.buildId === b.json.buildId);
      assert.equal(row.reason, "hit the usage limit");
      assert.equal((await api("/activity")).json.items.find((i: any) => i.buildId === last).reason, title);
    });

    test("Discard: a failed build leaves the Inbox and stays in Activity, marked; only a failed one, only the owner", async () => {
      const b = await api("/capabilities", { method: "POST", body: { name: "Stops Early", purpose: "p", requirements: "r" } });
      const id = b.json.buildId;
      await platform.settle(id);
      assert.ok((await api("/inbox")).json.needs.some((n: any) => n.buildId === id), "failed: in the Inbox");
      await assert.rejects(platform.discardBuild(t.claude, id), /owner/, "an agent can't");
      const r = await api(`/builds/${id}/discard`, { method: "POST" });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.ok(r.json.discardedAt);
      assert.equal(r.json.status, "failed", "still what it was");
      assert.ok(!(await api("/inbox")).json.needs.some((n: any) => n.buildId === id), "gone from the Inbox");
      const row = (await api("/activity")).json.items.find((i: any) => i.buildId === id);
      assert.equal(row.outcome, "failed");
      assert.equal(row.discarded, true, "kept in Activity, marked");
      assert.equal(platform.registry.getCapability("stops-early")?.activeVersion ?? null, null, "nothing installed");
      // Twice is fine; something that isn't a failed build isn't discarded.
      assert.equal((await api(`/builds/${id}/discard`, { method: "POST" })).status, 200);
      // A failed change, discarded: the tool keeps its version, and neither Home nor Info shows the failure any more.
      const cid = (await platform.modify(USER, { capabilityId: "secret-echo", request: "Fail this change" })).buildId;
      assert.equal((await platform.settle(cid)).status, "failed");
      const before = (await api("/capabilities")).json.find((c: any) => c.id === "secret-echo");
      assert.equal(before.lastBuild?.buildId, cid);
      assert.equal(before.lastBuild.status, "failed");
      assert.equal((await api(`/builds/${cid}/discard`, { method: "POST" })).status, 200);
      const after = (await api("/capabilities")).json.find((c: any) => c.id === "secret-echo");
      assert.equal(after.lastBuild, null, "the tool no longer shows the failure");
      assert.equal(after.version, before.version, "the active version is untouched");
      const promoted = (await api("/builds?n=50&brief=1")).json.find((x: any) => x.status === "promoted");
      const no = await api(`/builds/${promoted.buildId}/discard`, { method: "POST" });
      assert.equal(no.status, 409);
      assert.match(no.json.message, /only a failed build can be discarded/);
    });

    test("home data: hue, icon kind, last build, in-flight builds", async () => {
      const list = (await api("/capabilities")).json;
      const rl = list.find((c: any) => c.id === "running-log");
      assert.equal(rl.iconKind, null, "no icon file");
      assert.equal(rl.lastBuild.status, "promoted");
      assert.equal(rl.building, null);
      assert.equal(list.find((c: any) => c.id === "ui-counter").iconKind, "image", "owner upload");
      assert.equal(list.find((c: any) => c.id === "run-log-two"), undefined, "failed creates are not on Home");
    });

    test("activity: one merged timeline of builds, calls and grant changes, filterable", async () => {
      const all = (await api("/activity")).json;
      const kinds = new Set(all.items.map((i: any) => i.kind));
      assert.deepEqual([...kinds].sort(), ["authority", "build", "call", "grant", "lifecycle"]);
      const sorted = [...all.items].sort((a: any, b: any) => b.at.localeCompare(a.at));
      assert.deepEqual(all.items, sorted, "newest first");
      const grants = all.items.filter((i: any) => i.kind === "grant").map((i: any) => i.outcome);
      assert.ok(grants.includes("approve") && grants.includes("revoke"));
      const one = (await api("/activity?capability=running-log")).json.items;
      assert.ok(one.length && one.every((i: any) => i.capabilityId === "running-log"));
      const mine = (await api("/activity?agent=you")).json.items;
      assert.ok(mine.length && mine.every((i: any) => ["web", "user"].includes(i.actor)));
      const page = (await api("/activity?limit=2")).json;
      assert.equal(page.items.length, 2);
      const next = (await api(`/activity?limit=2&before=${encodeURIComponent(page.next)}`)).json;
      assert.ok(next.items.every((i: any) => i.at < page.next));
    });

    test("settings: read and write platform.json, validated; no discovery option", async () => {
      const s = (await api("/settings")).json;
      // toolDataLimitMB: appDataLimitMB's old name, answered beside it until 0.6.0 (#996).
      assert.deepEqual(Object.keys(s).sort(), ["appDataLimitMB", "buildPasses", "builder", "intake", "logRetentionDays", "maxBuildAttempts", "sandbox", "toolDataLimitMB", "usageAsked"]);
      assert.deepEqual(s.buildPasses, ["critique", "craft"]);
      assert.equal((await api("/settings", { method: "PUT", body: { buildPasses: ["polish"] } })).status, 400);
      assert.deepEqual((await api("/settings", { method: "PUT", body: { buildPasses: ["craft"] } })).json.buildPasses, ["craft"]);
      assert.deepEqual(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8")).buildPasses, ["craft"]);
      assert.equal(s.logRetentionDays, 14);
      assert.equal((await api("/settings", { method: "PUT", body: { logRetentionDays: -1 } })).status, 400);
      assert.equal((await api("/settings", { method: "PUT", body: { logRetentionDays: 0 } })).json.logRetentionDays, 0);
      await api("/settings", { method: "PUT", body: { logRetentionDays: 14 } });
      assert.deepEqual([s.appDataLimitMB, s.toolDataLimitMB], [100, 100]);
      assert.equal((await api("/settings", { method: "PUT", body: { appDataLimitMB: 0 } })).status, 400);
      assert.equal((await api("/settings", { method: "PUT", body: { appDataLimitsMB: { "Not an id": 5 } } })).status, 400);
      const limits = (await api("/settings", { method: "PUT", body: { appDataLimitMB: 250, appDataLimitsMB: { "running-log": 20 } } })).json;
      assert.deepEqual([limits.appDataLimitMB, limits.appDataLimitsMB, limits.toolDataLimitMB, limits.toolDataLimitsMB], [250, { "running-log": 20 }, 250, { "running-log": 20 }]);
      assert.deepEqual(((j) => [j.appDataLimitMB, j.toolDataLimitMB])(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8"))), [250, undefined], "kept under the new name only");
      // The old names until 0.6.0 (#996): a change under one is kept under the new name; both with different values are refused.
      const old = (await api("/settings", { method: "PUT", body: { toolDataLimitMB: 300, toolDataLimitsMB: { "running-log": 30 } } })).json;
      assert.deepEqual([old.appDataLimitMB, old.appDataLimitsMB], [300, { "running-log": 30 }]);
      // Both names, the same value: taken. Different values, even with one the setting as it is: refused, naming the one to send.
      assert.equal((await api("/settings", { method: "PUT", body: { appDataLimitMB: 320, toolDataLimitMB: 320 } })).json.appDataLimitMB, 320);
      for (const body of [{ appDataLimitMB: 320, toolDataLimitMB: 350 }, { appDataLimitMB: 500, toolDataLimitMB: 600 }]) {
        const both = await api("/settings", { method: "PUT", body });
        assert.equal(both.status, 400);
        assert.match(both.json.message, /^The change has both appDataLimitMB and toolDataLimitMB, its old name, with different values: send appDataLimitMB alone\.$/);
      }
      assert.equal((await api("/settings")).json.appDataLimitMB, 320, "nothing changed");
      // A platform.json written before 0.5.0 holds the old names: read as the new. One holding both (a hand edit) is read, never refused.
      const file = `${t.home.root}/platform.json`;
      const kept = readFileSync(file, "utf8");
      const { appDataLimitMB: _a, appDataLimitsMB: _b, ...rest } = JSON.parse(kept);
      writeFileSync(file, JSON.stringify({ ...rest, toolDataLimitMB: 120, toolDataLimitsMB: { "running-log": 12 } }));
      assert.deepEqual(((j) => [j.appDataLimitMB, j.appDataLimitsMB])((await api("/settings")).json), [120, { "running-log": 12 }]);
      writeFileSync(file, JSON.stringify({ ...rest, toolDataLimitMB: 120, appDataLimitMB: 130 }));
      assert.equal((await api("/settings")).json.appDataLimitMB, 120);
      writeFileSync(file, kept);
      await api("/settings", { method: "PUT", body: { appDataLimitMB: 100, appDataLimitsMB: {} } });
      assert.equal((await api("/settings", { method: "PUT", body: { maxBuildAttempts: 9 } })).status, 400);
      const next = (await api("/settings", { method: "PUT", body: { maxBuildAttempts: 2, discovery: "tools" } })).json;
      assert.equal(next.maxBuildAttempts, 2);
      assert.equal(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8")).discovery, undefined);
      // Settings › AI › Reading code: When I ask is kept, and Every time again.
      const reading = (codeReading: string) => api("/settings", { method: "PUT", body: { codeReading } });
      assert.equal((await reading("asked")).json.codeReading, "asked", "the reply carries it");
      assert.equal((await api("/settings")).json.codeReading, "asked", "and a later read has it");
      assert.equal(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8")).codeReading, "asked");
      assert.equal((await reading("sometimes")).status, 400, "only always or asked");
      assert.equal((await reading("always")).json.codeReading, "always");
      // Settings › About › Check for new versions: off is kept, and on again.
      assert.equal((await api("/settings", { method: "PUT", body: { releaseCheck: false } })).json.releaseCheck, false);
      assert.equal(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8")).releaseCheck, false);
      assert.equal((await api("/settings", { method: "PUT", body: { releaseCheck: 1 } })).status, 400, "only true or false");
      // How long an untouched Home keeps asking: no limit unless set; 10, 30 or 60 minutes, or 0 again.
      assert.equal((await api("/settings")).json.homeIdleMinutes, undefined);
      assert.equal((await api("/settings", { method: "PUT", body: { homeIdleMinutes: 30 } })).json.homeIdleMinutes, 30);
      assert.equal(JSON.parse(readFileSync(`${t.home.root}/platform.json`, "utf8")).homeIdleMinutes, 30);
      assert.equal((await api("/settings", { method: "PUT", body: { homeIdleMinutes: 5 } })).status, 400, "only the times Settings offers");
      assert.equal((await api("/settings", { method: "PUT", body: { homeIdleMinutes: 0 } })).json.homeIdleMinutes, 0);
      assert.equal((await api("/settings", { method: "PUT", body: { releaseCheck: true } })).json.releaseCheck, true);
    });

    test("connect an agent: registers the address, then the harness signs in (no token anywhere)", async () => {
      const list = (await api("/setup/agents")).json;
      assert.deepEqual(list, [
        { agentId: "fake-agent", label: "Fake Agent", found: true, connected: false },
        { agentId: "codex-desktop", label: "Codex Desktop", found: false, connected: false, via: "codex" },
        { agentId: "claude-desktop", label: "Claude Desktop", found: true, connected: false, cloud: true },
      ]);
      // Claude Desktop goes through the tunnel; Codex Desktop through the Codex CLI's settings.
      const desktop = await api("/setup/agents/claude-desktop", { method: "POST" });
      assert.equal(desktop.status, 400);
      assert.match(desktop.json.message, /through your tunnel/);
      assert.match((await api("/setup/agents/codex-desktop", { method: "POST" })).json.message, /uses the codex CLI's settings/);
      const r = await http("/api/setup/agents/fake-agent", { method: "POST", headers: { "x-hewn-ui": "1" } });
      assert.equal(r.status, 200);
      assert.match(r.body, /event: plan\ndata: \{"steps":\[\{"kind":"pointer","file":"~\/\.fake\/AGENTS\.md"\},\{"kind":"register"\},\{"kind":"login"\}\]\}/);
      assert.match(r.body, /event: login\ndata: \{"line":"opening http:\/\/127\.0\.0\.1:\d+\/mcp"\}/);
      assert.match(r.body, /event: done\ndata: \{"ok":true,"agentId":"fake-agent"\}/);
      assert.match(setupRan[0], /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      assert.ok(!/hewn_at_|Bearer/.test(r.body));
      assert.deepEqual((await api("/setup/agents")).json.map((x: any) => x.connected), [true, false, false]);
      assert.equal((await api("/setup/agents/nope", { method: "POST" })).status, 404);
    });

    test("status: version, data format, backups; first run only on an empty Hewn not yet finished", async () => {
      const st = (await api("/status")).json;
      assert.equal(st.firstRun, false, "capabilities exist");
      assert.equal(typeof st.version, "string");
      assert.equal(st.dataFormat, 1);
      assert.ok(Array.isArray((await api("/tools")).json));
      assert.equal((await api("/settings", { method: "PUT", body: { firstRunDone: true } })).json.firstRunDone, true);
    });

    test("schedules from the web: create, run now, pause, list", async () => {
      const made = await api("/schedules", { method: "POST", body: { capabilityId: "ui-counter", operation: "increment", cadence: "daily 07:00" } });
      assert.equal(made.status, 200, JSON.stringify(made.json));
      assert.equal(made.json.status, "active");
      assert.deepEqual((await api(`/schedules/${made.json.id}/run`, { method: "POST" })).json, { ok: true, outcome: "ok" });
      assert.equal((await api(`/schedules/${made.json.id}`, { method: "PUT", body: { status: "paused" } })).json.status, "paused");
      assert.ok((await api("/schedules")).json.some((x: any) => x.id === made.json.id && x.status === "paused"));
      assert.equal((await api("/schedules", { method: "POST", body: { capabilityId: "ui-counter", operation: "increment", cadence: "every second" } })).status, 400);
    });

    test("GET /api/schedules: an active schedule of a tool that waits for the owner's approval says so; a paused or proposed one doesn't, nor one of a ready tool (follow-up to #541)", async () => {
      await installFrom(platform, resolve(import.meta.dirname, "../seeds/aurora-watch"));
      assert.ok(platform.readiness("aurora-watch").pendingGrants.length, "just installed, its hosts wait for approval");
      const make = async (status?: string) => {
        const made = (await api("/schedules", { method: "POST", body: { capabilityId: "aurora-watch", operation: "fetch_tonight", cadence: "daily 18:00" } })).json;
        if (status) assert.equal((await api(`/schedules/${made.id}`, { method: "PUT", body: { status } })).json.status, status);
        return made.id as string;
      };
      const active = await make();
      const paused = await make("paused");
      const proposed = platform.proposeSchedule(platform.agentStore.authenticate(TOKENS.claude)!, { capabilityId: "aurora-watch", operation: "fetch_tonight", cadence: "daily 19:00" }).id;
      const ready = (await api("/schedules", { method: "POST", body: { capabilityId: "ui-counter", operation: "increment", cadence: "daily 07:00" } })).json.id;
      for (const path of ["/schedules", "/capabilities/aurora-watch/schedules"]) {
        const waits = new Map(((await api(path)).json as any[]).map((x) => [x.id, x.waitsForApproval]));
        assert.equal(waits.get(active), true, path);
        assert.equal(waits.get(paused), undefined, path);
        assert.equal(waits.get(proposed), undefined, path);
        if (path === "/schedules") assert.equal(waits.get(ready), undefined, path);
      }
      await api(`/schedules/${ready}`, { method: "DELETE" });
      // Gone for good: later tests count the tools and the deleted ones.
      platform.archive(USER, "aurora-watch");
      await platform.purge(USER, "aurora-watch", "aurora-watch");
    });

    test("authority changes show on Activity", async () => {
      platform.setSecret(USER, "secret-echo", "API_TOKEN", "x");
      const items = (await api("/activity?limit=300")).json.items;
      assert.ok(items.some((i: any) => i.kind === "authority" && i.outcome === "secret_set" && i.subject === "API_TOKEN" && i.capabilityId === "secret-echo"));
      assert.deepEqual((await api("/confirmations")).json, []);
      assert.equal((await api("/confirmations/nope", { method: "POST", body: { approve: true } })).status, 404);
    });

    test("a tool's agents: which can use it, each switched on the tool's page over its default", async () => {
      const narrow = platform.agentStore.approveDirect("Narrow", ["discover", "invoke"], ["running-log"]);
      const set = (agent: string, canUse: unknown) => api(`/capabilities/ui-counter/agents/${agent}`, { method: "PUT", body: { canUse } });
      const row = async (agent: string) => (await api("/capabilities/ui-counter/agents")).json.find((a: any) => a.id === agent);
      assert.deepEqual(await row("claude-code"), { id: "claude-code", name: "claude-code", canUse: true, default: "all" });
      assert.deepEqual(await row(narrow), { id: "narrow", name: "Narrow", canUse: false, default: "some" });
      assert.deepEqual((await set("claude-code", false)).json, { id: "claude-code", name: "claude-code", canUse: false, default: "all" });
      assert.equal((await set(narrow, true)).json.canUse, true);
      const agents = (await api("/agents")).json;
      assert.deepEqual(agents.find((a: any) => a.id === "claude-code").except, ["ui-counter"]);
      assert.deepEqual(agents.find((a: any) => a.id === narrow).capabilities, ["running-log", "ui-counter"]);
      assert.ok(!platform.list(platform.agentStore.get("claude-code")!).some((c) => c.id === "ui-counter"));
      const items = (await api("/activity?limit=300")).json.items;
      assert.ok(items.some((i: any) => i.kind === "authority" && i.outcome === "agent_tool" && i.subject === "claude-code" && i.capabilityId === "ui-counter" && i.detail === "off"));
      assert.equal((await set("claude-code", "no")).status, 400);
      assert.equal((await set("nobody", false)).status, 404);
      assert.equal((await api("/capabilities/nope/agents")).status, 404);
      // Switching back undoes either.
      await set("claude-code", true);
      await set(narrow, false);
      assert.deepEqual([(await row("claude-code")).canUse, (await row(narrow)).canUse], [true, false]);
      assert.deepEqual((await api("/agents")).json.find((a: any) => a.id === narrow).capabilities, ["running-log"]);
      platform.updateAgent(USER, narrow, "revoke");
    });

    test("another MCP client: just the address (it signs in with OAuth)", async () => {
      const m = (await api("/setup/manual")).json;
      assert.match(m.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      assert.equal(m.publicUrl, null);
      assert.equal(m.token, undefined);
      assert.match(m.pointer, /live in the `hewn` MCP server/);
    });

    test("delete has an undo: restore from the web, and a list of deleted capabilities", async () => {
      await api("/capabilities/ui-counter", { method: "DELETE", body: { confirm: "ui-counter" } });
      assert.deepEqual((await api("/capabilities?archived=1")).json.map((c: any) => c.id), ["ui-counter"]);
      assert.equal((await api("/capabilities/ui-counter/restore", { method: "POST" })).status, 200);
      assert.ok((await api("/capabilities")).json.some((c: any) => c.id === "ui-counter"));
      assert.deepEqual((await api("/capabilities?archived=1")).json, []);
      assert.equal((await api("/capabilities/ui-counter/restore", { method: "POST" })).status, 404, "not archived");
    });

    test("owner glyph and hue: stored as a clean 5×5 SVG, tinted by the tile", async () => {
      const rows = ["....#", "...##", "..###", ".####", "#####"];
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { glyph: rows, hue: 30 } })).status, 200);
      let rl = (await api("/capabilities")).json.find((c: any) => c.id === "running-log");
      assert.equal(rl.iconKind, "glyph");
      assert.equal(rl.hue, 30);
      const svg = (await http("/api/capabilities/running-log/icon")).body;
      assert.equal(svg.match(/<rect /g)!.length, 15);
      // ?default=1: the builder's glyph only (Use default's preview); this one has none.
      assert.equal((await http("/api/capabilities/running-log/icon?default=1")).status, 404);
      // An SVG is accepted too, but only its cells survive.
      const hostile = '<svg viewBox="0 0 5 5"><script>alert(1)</script><rect x="0" y="0" width="5" height="1" onload="x()"/></svg>';
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { glyph: hostile } })).status, 200);
      const clean = (await http("/api/capabilities/running-log/icon")).body;
      assert.ok(!/script|onload/.test(clean));
      assert.equal(clean.match(/<rect /g)!.length, 5);
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { glyph: ["#"] } })).status, 400);
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { hue: 400 } })).status, 400);
      // Saturation: 0 (black or white on grey) to 150; the cap keeps tiles from turning neon.
      assert.equal(rl.saturation, null, "the default");
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { saturation: 0 } })).status, 200);
      assert.equal((await api("/capabilities")).json.find((c: any) => c.id === "running-log").saturation, 0);
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { saturation: 151 } })).status, 400);
      assert.equal((await api("/capabilities/running-log/icon", { method: "PUT", body: { saturation: 12.5 } })).status, 400);
      await api("/capabilities/running-log/icon", { method: "DELETE" });
      rl = (await api("/capabilities")).json.find((c: any) => c.id === "running-log");
      assert.equal(rl.iconKind, null);
      assert.equal(rl.hue, null, "back to the manifest's (none)");
      assert.equal(rl.saturation, null);
    });

    test("cancel from the web", async () => {
      const r = await api("/builds/nope/cancel", { method: "POST" });
      assert.equal(r.status, 404);
    });

    test("cancel while the build's events stream is open: the stream has written done and ended before the cancel answers", async () => {
      const b = await api("/capabilities", { method: "POST", body: { name: "Until Cancelled", purpose: "p", requirements: "r" } });
      assert.equal(b.json.status, "building", JSON.stringify(b.json));
      let body = "";
      let ended = false;
      let started!: () => void;
      const streaming = new Promise<void>((r) => (started = r));
      const stream = new Promise<void>((res, rej) => {
        const r = request({ host: "127.0.0.1", port, path: `/api/builds/${b.json.buildId}/events`, headers: { host: `hewn.localhost:${port}`, cookie } }, (m) => {
          m.on("data", (d) => ((body += d), body.includes("Thinking") && started()));
          m.on("end", () => ((ended = true), res()));
        });
        r.on("error", rej);
        r.end();
      });
      await streaming;
      const c = await api(`/builds/${b.json.buildId}/cancel`, { method: "POST" });
      assert.equal(c.status, 200, JSON.stringify(c.json));
      assert.equal(c.json.status, "cancelled");
      // A client that closes its stream on this answer (the build page) writes nothing more to a closed stream.
      assert.ok(ended, "the stream ended before the cancel answered");
      assert.match(body, /event: done\ndata: \{.*"status":"cancelled"/s);
      await stream;
    });

    test("cancel of a build that takes seconds to stop: the cancel still answers after about 2 s, with its stream ended", async () => {
      const b = await api("/capabilities", { method: "POST", body: { name: "Slow To Stop", purpose: "p", requirements: "r" } });
      assert.equal(b.json.status, "building", JSON.stringify(b.json));
      let body = "";
      let ended = false;
      let started!: () => void;
      const streaming = new Promise<void>((r) => (started = r));
      const stream = new Promise<void>((res, rej) => {
        const r = request({ host: "127.0.0.1", port, path: `/api/builds/${b.json.buildId}/events`, headers: { host: `hewn.localhost:${port}`, cookie } }, (m) => {
          m.on("data", (d) => ((body += d), body.includes("Thinking") && started()));
          m.on("end", () => ((ended = true), res()));
        });
        r.on("error", rej);
        r.end();
      });
      await streaming;
      const t0 = Date.now();
      const c = await api(`/builds/${b.json.buildId}/cancel`, { method: "POST" });
      assert.equal(c.json.status, "cancelled");
      assert.ok(Date.now() - t0 >= 1900 && Date.now() - t0 < 3500, `${Date.now() - t0} ms`);
      assert.ok(ended, "the stream was ended before the cancel answered");
      await stream;
      await platform.settle(b.json.buildId).catch(() => {});
    });

    test("the builds list: newest first, with times; brief leaves the logs out", async () => {
      const full = (await api("/builds?n=200")).json;
      assert.ok(full.length > 1 && full.some((b: any) => b.log.length));
      assert.ok(full.every((b: any) => typeof b.createdAt === "string" && typeof b.updatedAt === "string"));
      assert.deepEqual(full.map((b: any) => b.createdAt), [...full.map((b: any) => b.createdAt)].sort().reverse());
      const brief = (await api("/builds?n=200&brief=1")).json;
      assert.deepEqual(brief.map((b: any) => b.buildId), full.map((b: any) => b.buildId));
      assert.ok(brief.every((b: any) => b.log.length === 0));
      assert.ok(brief.some((b: any) => b.failure?.title), "failed builds keep their reason");
    });

    test("Home order is the owner's: saved, then everything else oldest first", async () => {
      assert.equal((await api("/home/order", { method: "PUT", body: { ids: ["ui-counter", "nope"] } })).status, 200);
      const ids = (await api("/capabilities")).json.map((c: any) => c.id);
      assert.equal(ids[0], "ui-counter");
      const created = (id: string) => platform.registry.getCapability(id)!.createdAt;
      assert.deepEqual(ids.slice(1), [...ids.slice(1)].sort((a, b) => created(a).localeCompare(created(b))), "the rest by creation, so a new one lands last");
      assert.equal((await api("/home/order", { method: "PUT", body: { ids: "x" } })).status, 400);
    });

    test("Home widgets: gallery, layout, refresh; the renderer is a platform asset", async () => {
      await installFrom(platform, resolve(FIX, "widget-counter"));
      const home = (await api("/home")).json;
      // The gallery holds every installed tool's widgets: an earlier step installed Idea Tracker as my-ideas, with its own.
      assert.deepEqual(home.gallery.find((g: any) => g.capabilityId === "widget-counter")?.widgets.map((w: any) => w.name), ["count"]);
      const entries = [{ type: "widget", key: "w1", id: "widget-counter", widget: "count", size: "medium" }, { type: "icon", id: "ui-counter" }];
      const put = await api("/home/layout", { method: "PUT", body: { entries } });
      assert.equal(put.status, 200);
      assert.deepEqual(put.json.layout.map((e: any) => e.key ?? e.id), ["w1", "ui-counter"]);
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries: [{ ...entries[0], size: "large" }] } })).status, 400);
      // The A–Z order comes with Home and is saved with the layout (#270).
      assert.equal(home.sort, null);
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, sort: "az" } })).json.sort, "az");
      assert.equal((await api("/home")).json.sort, "az");
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, sort: "za" } })).status, 400);
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, sort: null } })).json.sort, null);
      // So does the spacing between tiles: between until the owner picks another.
      assert.equal(home.density, "between");
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, density: "spacious" } })).json.density, "spacious");
      assert.equal((await api("/home")).json.density, "spacious");
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, density: "tight" } })).status, 400);
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries, density: "between" } })).json.density, "between");
      const r = (await api("/home/widgets/w1/refresh", { method: "POST" })).json;
      assert.equal(r.view.template, "stat");
      assert.equal(r.error, null);
      assert.equal((await api("/home")).json.layout[0].view.template, "stat", "the cached view comes with the layout");
      assert.equal((await api("/home/widgets/nope/refresh", { method: "POST" })).status, 404);
      const js = await http("/_platform/widgets.js");
      assert.equal(js.status, 200);
      assert.match(js.body, /export function renderWidget/);
      assert.doesNotMatch(js.body, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/);
      await api("/home/layout", { method: "PUT", body: { entries: [] } });
    });

    test("Home's folders alone, for search: the folders as Home shows them, without the layout's widgets and views or the gallery", async () => {
      // widget-counter: installed by the widgets test above.
      assert.deepEqual((await api("/home/folders")).json, { folders: [], hidden: [] });
      const entries = [
        { type: "folder", key: "f1", name: "Counters", ids: ["ui-counter", "widget-counter"] },
        { type: "widget", key: "w1", id: "widget-counter", widget: "count", size: "medium" },
      ];
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries } })).status, 200);
      await api("/home/widgets/w1/refresh", { method: "POST" });
      const json = (await api("/home/folders")).json;
      const body = JSON.stringify(json);
      assert.deepEqual(json, { folders: [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter", "widget-counter"] }], hidden: [] });
      assert.deepEqual(json.folders, (await api("/home")).json.layout.filter((e: any) => e.type === "folder"), "the same folders Home has");
      assert.doesNotMatch(body, /"view"|"gallery"|"stat"/, "no widget's view, no gallery");
      await api("/home/layout", { method: "PUT", body: { entries: [] } });
    });

    test("Home's hidden tools come with the folders, by id, for search and a tool's menu away from Home", async () => {
      // widget-counter: installed by the widgets test above.
      const entries = [
        { type: "icon", id: "ui-counter", hidden: true },
        { type: "folder", key: "f1", name: "Counters", ids: ["widget-counter"] },
        { type: "widget", key: "w1", id: "widget-counter", widget: "count", size: "medium" },
      ];
      assert.equal((await api("/home/layout", { method: "PUT", body: { entries } })).status, 200);
      assert.deepEqual((await api("/home/folders")).json, { folders: [{ type: "folder", key: "f1", name: "Counters", ids: ["widget-counter"] }], hidden: ["ui-counter"] }, "nothing else: no widget's view, no gallery");
      // Show on Home, from a tool's menu: the one icon, by id.
      assert.equal((await api("/home/icons/ui-counter", { method: "PUT", body: { shown: true } })).status, 200);
      assert.deepEqual((await api("/home/folders")).json.hidden, []);
      assert.equal((await api("/home/icons/ui-counter", { method: "PUT", body: { shown: "no" } })).status, 400);
      assert.equal((await api("/home/icons/widget-counter", { method: "PUT", body: { shown: false } })).status, 400, "a tool in a folder stays");
      await api("/home/layout", { method: "PUT", body: { entries: [] } });
    });

    test("Connections: connections with health and users; config, approval and sign-in from the web", async () => {
      await installFrom(platform, resolve(FIX, "login-connection"));
      await installFrom(platform, resolve(FIX, "site-connection"));
      assert.equal((await api("/capabilities")).json.find((c: any) => c.id === "login-connection").kind, "connection", "Home can leave connections out");
      let accounts = (await api("/accounts")).json;
      assert.deepEqual(accounts.connections.map((c: any) => c.id).sort(), ["login-connection", "secret-echo", "site-connection"]);
      const login = accounts.connections.find((c: any) => c.id === "login-connection");
      assert.equal(login.health.status, "needs_setup");
      assert.equal(login.signIn.operation, "connect@1");
      assert.deepEqual(login.secrets, [{ name: "TOKENS", description: "Session tokens, stored by signing in", set: false, signIn: true }]);
      assert.equal(accounts.legacy, undefined, "no 0.1 list");

      assert.equal((await api("/capabilities/site-connection/config/SITE_URL", { method: "PUT", body: { value: "nope" } })).status, 400);
      assert.equal((await api("/capabilities/site-connection/config/SITE_URL", { method: "PUT", body: { value: "https://example.com" } })).status, 200);
      await api("/capabilities/login-connection/grants/approve", { method: "POST" });
      const signIn = await api("/capabilities/login-connection/connect", { method: "POST", body: { input: { email: "a@example.com", password: "hunter2" } } });
      assert.deepEqual(signIn.json, { status: "connected" });
      assert.equal((await api("/capabilities/login-connection/health")).json.status, "connected");
      accounts = (await api("/accounts")).json;
      assert.equal(accounts.connections.find((c: any) => c.id === "login-connection").health.status, "connected");
      assert.deepEqual(accounts.connections.find((c: any) => c.id === "site-connection").config[0].value, "https://example.com");
    });

    for (const [id, name, host, key] of [["github", "GitHub", "api.github.com", "GITHUB_TOKEN"], ["telegram", "Telegram", "api.telegram.org", "TELEGRAM_BOT_TOKEN"], ["todoist", "Todoist", "api.todoist.com", "TODOIST_TOKEN"], ["garmin", "Garmin", "personal.connectapi.garmin.com", "GARMIN_API_KEY"]]) {
      test(`Official Tools: the ${name} connection installs from + New under Connections and asks for its host and its key, nothing granted by the file`, async () => {
        // GitHub's sign-in for its optional posting secret goes to github.com too.
        const hosts = id === "github" ? [host, "github.com"] : [host];
        // ...and the install sheet lists that secret too, though nothing waits on it (optional, filled by signing in).
        const keys = id === "github" ? [key, "GITHUB_POST"] : [key];
        const card = (await api("/hub")).json.tools.find((t: any) => t.id === id);
        assert.deepEqual([card.official, card.needs.hosts, card.images], [true, hosts, []], "no screen: its card shows its icon");
        const preview = (await api(`/hub/${id}/stage`, { method: "POST" })).json;
        assert.deepEqual([preview.kind, preview.asks.hosts, preview.asks.secrets, preview.sample], ["connection", hosts, keys, null], "no sample data to offer");
        const done = await platform.settle((await api(`/bundles/${preview.token}/install`, { method: "POST", body: { name } })).json.buildId);
        assert.equal(done.status, "promoted", done.log.join("\n"));
        const connection = async () => (await api("/accounts")).json.connections.find((c: any) => c.id === id);
        assert.deepEqual((await connection()).health.detail, "waiting for your approval");
        assert.deepEqual((await connection()).status.pendingGrants.sort(), [...hosts.map((h) => `host:${h}`), `secret:${key}`].sort());
        await api(`/capabilities/${id}/grants/approve`, { method: "POST" });
        assert.deepEqual((await connection()).health.detail, `needs ${key}`, "approved: the key is still the owner's to paste");
        assert.equal((await connection()).secrets[0].set, false);
      });
    }

    test("Official Tools: the Notion connection installs from + New under Accounts and asks for its host and its key, nothing granted by the file", async () => {
      const card = (await api("/hub")).json.tools.find((t: any) => t.id === "notion");
      assert.deepEqual([card.official, card.needs.hosts, card.images], [true, ["api.notion.com"], []], "no screen: its card shows its icon");
      const preview = (await api("/hub/notion/stage", { method: "POST" })).json;
      assert.deepEqual([preview.kind, preview.asks.hosts, preview.asks.secrets, preview.sample], ["connection", ["api.notion.com"], ["NOTION_TOKEN"], null], "no sample data to offer");
      const done = await platform.settle((await api(`/bundles/${preview.token}/install`, { method: "POST", body: { name: "Notion" } })).json.buildId);
      assert.equal(done.status, "promoted", done.log.join("\n"));
      const notion = async () => (await api("/accounts")).json.connections.find((c: any) => c.id === "notion");
      assert.deepEqual((await notion()).health.detail, "waiting for your approval");
      assert.deepEqual((await notion()).status.pendingGrants.sort(), ["host:api.notion.com", "secret:NOTION_TOKEN"]);
      await api("/capabilities/notion/grants/approve", { method: "POST" });
      assert.deepEqual((await notion()).health.detail, "needs NOTION_TOKEN", "approved: the key is still the owner's to paste");
      assert.equal((await notion()).secrets[0].set, false);
    });

    test("Settings → Models: keys are write-only; one active provider; tiers and the cap round-trip", async () => {
      // No network here: the key can't be checked, so it's kept with that reason (only a refused key isn't).
      const set = await api("/models/keys/anthropic", { method: "PUT", body: { key: "sk-ant-web-test-1" } });
      assert.equal(set.status, 200);
      assert.equal(set.json.provider, "anthropic", "the first key makes its provider active");
      const m = (await api("/models")).json;
      const anthropic = m.providers.find((p: any) => p.id === "anthropic");
      assert.equal(anthropic.keySet, true);
      assert.match(anthropic.check.error, /can't reach model providers/);
      assert.ok(!JSON.stringify(m).includes("sk-ant-web-test-1"), "the key never comes back");
      const put = await api("/models", { method: "PUT", body: { tiers: { anthropic: { light: "claude-haiku-5-5" } }, monthlyCapUsd: 12 } });
      assert.equal(put.json.monthlyCapUsd, 12);
      assert.equal(put.json.providers.find((p: any) => p.id === "anthropic").tiers.light, "claude-haiku-5-5");
      assert.equal((await api("/models", { method: "PUT", body: { monthlyCapUsd: -3 } })).status, 400);
      assert.equal((await api("/models", { method: "PUT", body: { provider: "openai" } })).status, 400, "no OpenAI key");
      const removed = await api("/models/keys/anthropic", { method: "DELETE" });
      assert.equal(removed.json.provider, null, "removing the active key leaves no provider");
      assert.equal((await api("/models", { cookie: "" })).status, 401, "owner only");
    });

    test("one grant at a time from the web", async () => {
      const pending = async () => (await api("/capabilities/site-connection")).json.status.pendingGrants as string[];
      const [first, ...rest] = await pending();
      assert.ok(rest.length);
      assert.deepEqual((await api("/capabilities/site-connection/grants/approve", { method: "POST", body: { grant: first } })).json.approved, [first]);
      assert.deepEqual(await pending(), rest);
      assert.equal((await api("/capabilities/site-connection/grants/approve", { method: "POST", body: { grant: "host:elsewhere.example" } })).status, 400);
    });

    test("Deny from the web: the owner's no is kept, and the Inbox stops asking", async () => {
      await installFrom(platform, resolve(FIX, "run-feeder"));
      const asks = async () => (await api("/inbox")).json.needs.some((n: any) => n.kind === "grant" && n.capabilityId === "run-feeder");
      assert.ok(await asks());
      const { pendingGrants } = (await api("/capabilities/run-feeder")).json.status;
      for (const grant of pendingGrants) assert.deepEqual((await api("/capabilities/run-feeder/grants/decline", { method: "POST", body: { grant } })).json, { declined: true });
      const st = (await api("/capabilities/run-feeder")).json.status;
      assert.equal(st.ready, false);
      assert.deepEqual(st.declinedGrants, pendingGrants);
      assert.equal(await asks(), false);
      const home = (await api("/capabilities")).json.find((c: any) => c.id === "run-feeder");
      assert.equal(home.saidNo, true, "Home doesn't badge it");
      // Its widget says why from what holds it back, without the words for agents (#653).
      assert.equal(home.notReady.onlySaidNo, true);
      assert.equal(home.notReady.userAction, undefined);
      assert.equal((await api("/capabilities/run-feeder/grants/decline", { method: "POST", body: { grant: "host:elsewhere.example" } })).status, 400);
      assert.equal((await api("/capabilities/run-feeder/grants/decline", { method: "POST", body: { grant: pendingGrants[0] }, cookie: "" })).status, 401, "owner only");
    });

    test("a secret an app asks for is named as on the app page: the app secret, or one of two by its key in words, a label among them", async () => {
      for (const [id, name, two, label] of [["tally", "Tally", false, ""], ["tally-forms", "Tally Forms", true, ""], ["tally-post", "Tally Post", true, "Secret for posting"]] as const) {
        const dir = mkdtempSync(join(tmpdir(), `hewn-${id}-`));
        try {
          cpSync(resolve(FIX, "secret-echo"), dir, { recursive: true });
          editJson(join(dir, "capability.json"), (m) => {
            m.id = id;
            m.name = name;
            if (label) m.abi = "2.9";
            if (two) m.requires.secrets = [{ name: `${id.toUpperCase().replace("-", "_")}_WEBHOOK_TOKEN`, description: "Webhook", ...(label ? { label } : {}) }, ...m.requires.secrets];
          });
          if (two) editJson(join(dir, "tests", "cases.json"), (c) => c.forEach((x: any) => (x.secrets = { [`${id.toUpperCase().replace("-", "_")}_WEBHOOK_TOKEN`]: "w", ...x.secrets }, x.expect.secretNames && (x.expect.secretNames = "$any"))));
          await installFrom(platform, dir);
          const row = (await api("/inbox")).json.needs.find((n: any) => n.capabilityId === id);
          // A label (ABI 2.9) names nothing: two or more are each named by the key in words (the owner's ruling, 2026-12-26).
          assert.equal(row?.detail, label ? "Needs the Tally Post secret (Webhook token)" : two ? "Needs the Tally Forms secret (Webhook token)" : "Needs the Tally secret", JSON.stringify(row));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    });
    test("an app it needs, deleted: Home and the widget's preview name it, from Official Apps once removed for good (#653)", async () => {
      const seeds = resolve(import.meta.dirname, "../seeds");
      // Telegram may be installed already, by Official Tools' steps above: it's deleted here either way, and no later
      // test needs it.
      if (!(await api("/capabilities")).json.some((c: any) => c.id === "telegram")) await installFrom(platform, join(seeds, "telegram"));
      await installFrom(platform, join(seeds, "daily-brief"));
      try {
        platform.archive(USER, "telegram");
        const home = async () => (await api("/capabilities")).json.find((c: any) => c.id === "daily-brief").notReady;
        // Deleted: restored from Settings › Data, its data with it.
        assert.deepEqual((await home()).notInstalled, [{ id: "telegram", name: "Telegram", deleted: true, connection: true }]);
        // Settings › Data draws it as Home did (its glyph and colours), and the page that names it gets its icon.
        const gone = (await api("/capabilities?archived=1")).json.find((c: any) => c.id === "telegram");
        assert.equal(gone.iconKind, "glyph", JSON.stringify(gone));
        assert.equal(gone.hue, platform.hueOf("telegram"));
        assert.equal(gone.standsFor, undefined, "installed under its own id");
        assert.equal(gone.connection, true, "said to be a connection where it's named as deleted");
        const icon = await http("/api/capabilities/telegram/icon", { headers: { "x-hewn-ui": "1" } });
        assert.equal(icon.status, 200, icon.body);
        assert.equal(icon.headers["content-type"], "image/svg+xml");
        await platform.purge(USER, "telegram", "telegram");
        // Drawn as Official Apps draw it: its glyph in its colours, not a letter (#980).
        const card = (await api("/hub")).json.tools.find((c: any) => c.id === "telegram");
        assert.ok(card.icon.glyph?.length, JSON.stringify(card.icon));
        const official = [{ id: "telegram", name: "Telegram", official: true, icon: card.icon, connection: true }];
        assert.deepEqual((await home()).notInstalled, official, "named from Official Apps");
        assert.deepEqual((await api("/capabilities/daily-brief")).json.status.notInstalled, official);
        // The Inbox names it the same way, never by its id: its name in the words, and its name and icon to draw.
        const ask = (await api("/inbox")).json.needs.find((n: any) => n.capabilityId === "daily-brief");
        assert.equal(ask?.about?.capabilityId, "telegram", JSON.stringify(ask));
        assert.match(ask.detail, /\bTelegram\b/);
        assert.doesNotMatch(ask.detail, /\btelegram\b/);
        assert.deepEqual([ask.about.name, ask.about.icon, ask.about.connection], ["Telegram", card.icon, true]);
        // The widget's own run is told nothing of other apps: the preview says why as the owner sees it.
        const preview = await api("/home/preview", { method: "POST", body: { id: "daily-brief", widget: "brief", input: {} } });
        assert.equal(preview.status, 409, JSON.stringify(preview.json));
        assert.deepEqual(preview.json.details?.notInstalled, official, JSON.stringify(preview.json));
        assert.equal(preview.json.details?.userAction, undefined);
      } finally {
        // Gone again, so later tests' lists are as they were.
        platform.archive(USER, "daily-brief");
        await platform.purge(USER, "daily-brief", "daily-brief");
      }
    });

    test("an app it needs that isn't in Official Apps, removed for good: nowhere to install it from (#653)", async () => {
      // A copy of Running Log of the owner's own, and Run Feeder calling it.
      const root = mkdtempSync(join(tmpdir(), "hewn-web-own-dep-"));
      cpSync(resolve(import.meta.dirname, "../seeds/running-log"), join(root, "own-log"), { recursive: true });
      editJson(join(root, "own-log", "capability.json"), (m) => Object.assign(m, { id: "own-log", name: "Own Log" }));
      cpSync(resolve(FIX, "run-feeder"), join(root, "own-feeder"), { recursive: true });
      editJson(join(root, "own-feeder", "capability.json"), (m) => Object.assign(m, { id: "own-feeder", name: "Own Feeder", requires: { capabilities: [{ id: "own-log", operations: ["record_run@1", "list_runs@1"] }] } }));
      for (const f of ["src/index.ts", "tests/cases.json"]) writeFileSync(join(root, "own-feeder", f), readFileSync(join(root, "own-feeder", f), "utf8").replaceAll("running-log", "own-log"));
      try {
        await installFrom(platform, join(root, "own-log"));
        await installFrom(platform, join(root, "own-feeder"));
        platform.archive(USER, "own-log");
        await platform.purge(USER, "own-log", "own-log");
        const gone = [{ id: "own-log", name: null, official: false }];
        assert.deepEqual((await api("/capabilities")).json.find((c: any) => c.id === "own-feeder").notReady.notInstalled, gone);
        assert.deepEqual((await api("/capabilities/own-feeder")).json.status.notInstalled, gone);
      } finally {
        platform.archive(USER, "own-feeder");
        await platform.purge(USER, "own-feeder", "own-feeder");
        rmSync(root, { recursive: true, force: true });
      }
    });

    test("an optional tool (ABI 2.9): the Inbox headlines an ask it needs before one it only works with, and marks an optional one", async () => {
      // Names UI Counter first, optional; Running Log second, needed.
      const dir = mkdtempSync(join(tmpdir(), "hewn-optional-feeder-"));
      try {
        cpSync(resolve(FIX, "run-feeder"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => {
          m.id = "optional-feeder";
          m.name = "Optional Feeder";
          m.abi = "2.9";
          m.requires.capabilities.unshift({ id: "ui-counter", operations: ["get@1"], optional: true });
        });
        await installFrom(platform, dir);
        const row = async () => (await api("/inbox")).json.needs.find((n: any) => n.capabilityId === "optional-feeder" && n.kind === "grant");
        // Running Log's ask (a write; UI Counter's is a read), by whatever name an earlier test gave it.
        assert.match((await row()).detail, /^Wants to write to [^·]+$/);
        for (const grant of ["capability:running-log/record_run@1", "capability:running-log/list_runs@1"]) await api("/capabilities/optional-feeder/grants/approve", { method: "POST", body: { grant } });
        // Ready now: only the optional ask is left, and it says so wherever it's listed.
        assert.equal((await api("/capabilities/optional-feeder")).json.status.ready, true);
        assert.equal(platform.authorization("optional-feeder").items.find((i) => i.grant === "capability:ui-counter/get@1")?.optional, true);

        // The same operation also named without "optional": it's needed, so nothing calls it optional.
        editJson(join(dir, "capability.json"), (m) => {
          m.id = "both-ways";
          m.name = "Both Ways";
          m.requires.capabilities.push({ id: "ui-counter", operations: ["get@1"] });
        });
        await installFrom(platform, dir);
        assert.equal(platform.authorization("both-ways").items.find((i) => i.grant === "capability:ui-counter/get@1")?.optional, undefined);
        assert.doesNotMatch((await api("/inbox")).json.needs.find((n: any) => n.capabilityId === "both-ways" && n.kind === "grant").detail, /optional/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("an optional tool (ABI 2.9): an optional ask never takes the Inbox row from a model to set, or a setting", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-optional-model-"));
      try {
        cpSync(resolve(FIX, "ui-counter"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "maybe-model", name: "Maybe Model", abi: "2.9", requires: { model: { tier: "light" }, capabilities: [{ id: "running-log", operations: ["list_runs@1"], optional: true }] } }));
        await installFrom(platform, dir);
        const row = async (id: string) => (await api("/inbox")).json.needs.find((n: any) => n.capabilityId === id && n.kind !== "build");
        const st = platform.readiness("maybe-model");
        assert.ok(st.missingModel, "no model is set up on the test host");
        await api("/capabilities/maybe-model/grants/approve", { method: "POST", body: { grant: st.pendingGrants.find((g) => g.startsWith("model:")) } });
        // Left: the optional ask and a model to set up. The model's row, not the optional ask.
        assert.deepEqual(platform.readiness("maybe-model").pendingGrants, ["capability:running-log/list_runs@1"]);
        assert.deepEqual(await row("maybe-model").then((n) => [n.kind, n.detail]), ["model", "Needs a model"]);

        // Left: the optional ask and a setting. The setting, by name.
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "maybe-setting", name: "Maybe Setting", requires: { capabilities: m.requires.capabilities }, config: [{ name: "GREETING", description: "What it says first" }] }));
        await installFrom(platform, dir);
        assert.deepEqual(await row("maybe-setting").then((n) => [n.detail, n.action]), ["Set GREETING before it runs", "Set…"]);

        // The optional ask alone: it holds nothing back, and the row says it's optional.
        await api("/capabilities/maybe-setting/config/GREETING", { method: "PUT", body: { value: "Hi" } });
        assert.equal(platform.readiness("maybe-setting").ready, true);
        assert.match((await row("maybe-setting")).detail, /^Wants to read .+ \(optional\)$/);
        // It runs without it: told, not warned.
        assert.equal((await row("maybe-setting")).severity, "info");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a sign-in that ran out: its row says Expired and signs in again, not Open Connections", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-ran-out-"));
      try {
        cpSync(resolve(FIX, "login-connection"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "ran-out-login", name: "Ran Out Login" }));
        await installFrom(platform, dir);
        platform.approveGrants(USER, "ran-out-login");
        platform.setSecret(USER, "ran-out-login", "TOKENS", JSON.stringify({ user: "ada", expired: true }));
        await platform.connectionHealth(USER, "ran-out-login");
        const rows = (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "ran-out-login");
        assert.deepEqual(rows.map((n: any) => [n.kind, n.detail, n.severity, n.action]), [["connection", "Expired", "warn", "Sign in"]]);
      } finally {
        await api("/capabilities/ran-out-login", { method: "DELETE", body: { confirm: "ran-out-login" } });
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a connection set up whose health check fails: its row opens Connections at it, not its Grant sheet", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-unwell-"));
      try {
        cpSync(resolve(FIX, "secret-echo"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "unwell-link", name: "Unwell Link" }));
        const src = join(dir, "src", "index.ts");
        writeFileSync(src, readFileSync(src, "utf8").replace(`{ status: "connected" }`, `{ status: "broken", detail: "The service didn't answer (HTTP 504)." }`));
        const cases = join(dir, "tests", "cases.json");
        writeFileSync(cases, readFileSync(cases, "utf8").replace(`"status": "connected"`, `"status": "broken"`));
        await installFrom(platform, dir);
        await api("/capabilities/unwell-link/grants/approve", { method: "POST", body: { grant: "secret:API_TOKEN" } });
        assert.equal((await api("/capabilities/unwell-link/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } })).status, 200);
        assert.equal(platform.readiness("unwell-link").ready, true, "set up: nothing left to grant or give");
        const rows = (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "unwell-link");
        assert.deepEqual(rows.map((n: any) => [n.kind, n.detail, n.action, n.health]), [["connection", "The service didn't answer (HTTP 504).", "Open Connections", true]]);
        assert.equal(inboxLink(rows[0]), "/#/connections?c=unwell-link");
        assert.equal(rows[0].severity, "danger");
        // A secret the service turned down, saying nothing more: Refused, in red, as its page says it.
        writeFileSync(src, readFileSync(src, "utf8").replace(`{ status: "broken", detail: "The service didn't answer (HTTP 504)." }`, `{ status: "expired" }`));
        writeFileSync(cases, readFileSync(cases, "utf8").replace(`"status": "broken"`, `"status": "expired"`));
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "refused-link", name: "Refused Link" }));
        await installFrom(platform, dir);
        await api("/capabilities/refused-link/grants/approve", { method: "POST", body: { grant: "secret:API_TOKEN" } });
        await api("/capabilities/refused-link/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } });
        const refused = (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "refused-link");
        assert.deepEqual(refused.map((n: any) => [n.detail, n.severity, n.action]), [["Refused", "danger", "Open Connections"]]);
        // What the service said, when it said something: in red too.
        writeFileSync(src, readFileSync(src, "utf8").replace(`{ status: "expired" }`, `{ status: "expired", detail: "The service refused the secret." }`));
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "refused-said", name: "Refused Said" }));
        await installFrom(platform, dir);
        await api("/capabilities/refused-said/grants/approve", { method: "POST", body: { grant: "secret:API_TOKEN" } });
        await api("/capabilities/refused-said/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } });
        const said = (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "refused-said");
        assert.deepEqual(said.map((n: any) => [n.detail, n.severity]), [["The service refused the secret.", "danger"]]);
        // One that still needs its key: its row is a setup, as before (the Grant sheet).
        const { connection } = { connection: { kind: "connection", id: "x", capabilityId: "x", title: "X", detail: "Needs the X secret", severity: "warn", action: "Set up" } as const };
        assert.equal(inboxLink(connection), "/#/c/x");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("an optional tool (ABI 2.9): a connection still without its key gets its own row, not the optional ask's", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-optional-key-"));
      try {
        cpSync(resolve(FIX, "secret-echo"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "maybe-key", name: "Maybe Key", abi: "2.9", requires: { ...m.requires, capabilities: [{ id: "running-log", operations: ["list_runs@1"], optional: true }] } }));
        await installFrom(platform, dir);
        const rows = async () => (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "maybe-key");
        // Its key allowed, but not given yet: what's left is the key and the optional ask.
        await api("/capabilities/maybe-key/grants/approve", { method: "POST", body: { grant: "secret:API_TOKEN" } });
        const st = platform.readiness("maybe-key");
        assert.deepEqual([st.missingSecrets, st.pendingGrants], [["API_TOKEN"], ["capability:running-log/list_runs@1"]]);
        // The key it needs: one row, the connection's own, with nothing about the optional ask.
        assert.deepEqual((await rows()).map((n: any) => [n.kind, n.detail, n.action]), [["connection", "Needs the Maybe Key secret", "Set up"]]);
        // Its key given: only the optional ask is left, told and not warned.
        assert.equal((await api("/capabilities/maybe-key/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } })).status, 200);
        assert.deepEqual((await rows()).map((n: any) => [n.detail.endsWith(" (optional)"), n.severity]), [[true, "info"]]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("an optional tool (ABI 2.9): an optional ask left on a tool that doesn't run for another reason warns", async () => {
      const dir = mkdtempSync(join(tmpdir(), "hewn-optional-unready-"));
      try {
        // A connection that needs a model: its model row gives way to its set-up, so the optional ask takes the row.
        cpSync(resolve(FIX, "secret-echo"), dir, { recursive: true });
        editJson(join(dir, "capability.json"), (m) => Object.assign(m, { id: "maybe-unready", name: "Maybe Unready", abi: "2.9", requires: { ...m.requires, model: { tier: "light" }, capabilities: [{ id: "running-log", operations: ["list_runs@1"], optional: true }] } }));
        await installFrom(platform, dir);
        const rows = async () => (await api("/inbox")).json.needs.filter((n: any) => n.capabilityId === "maybe-unready");
        for (const grant of platform.readiness("maybe-unready").pendingGrants.filter((g) => !g.startsWith("capability:"))) await api("/capabilities/maybe-unready/grants/approve", { method: "POST", body: { grant } });
        assert.equal((await api("/capabilities/maybe-unready/secrets/API_TOKEN", { method: "PUT", body: { value: "s3cret" } })).status, 200);
        const st = platform.readiness("maybe-unready");
        assert.deepEqual([st.pendingGrants, !!st.missingModel, st.ready], [["capability:running-log/list_runs@1"], true, false]);
        // Left: the optional ask, on a tool that doesn't run without a model. Warned, not told.
        assert.deepEqual((await rows()).map((n: any) => [n.detail.endsWith(" (optional)"), n.severity]), [[true, "warn"]]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("the Inbox: what needs the owner in one list, what builds, and recent Activity on request", async () => {
      const r = (await api("/inbox")).json;
      assert.ok(Array.isArray(r.needs) && Array.isArray(r.building));
      assert.equal(r.recent, undefined, "recent only when asked for");
      for (const n of r.needs) {
        // What needs the owner is a warning or worse; only the notice after an upgrade and an optional ask just tell
        // (info). An optional ask warns only when its tool doesn't run for another reason (below).
        const tells = n.kind === "release" || / \(optional\)$/.test(n.detail);
        const may = n.kind === "release" ? ["info"] : tells ? ["info", "warn"] : ["warn", "danger"];
        assert.ok(may.includes(n.severity), JSON.stringify(n));
        assert.ok(n.title && n.detail && n.action && n.kind && n.id, JSON.stringify(n));
      }
      // Secret Echo is a connection waiting for its secret: one row, to set it up.
      assert.ok(r.needs.some((n: any) => n.capabilityId === "secret-echo" && n.kind === "connection"), JSON.stringify(r.needs));
      const withRecent = (await api("/inbox?recent=1")).json;
      assert.ok(Array.isArray(withRecent.recent) && withRecent.recent.length <= 6);
    });

    test("owner settings: time zone (validated, used for new schedules) and the jobs the owner chose", async () => {
      assert.equal((await api("/settings", { method: "PUT", body: { timeZone: "Mars/Olympus" } })).status, 400);
      assert.equal((await api("/settings", { method: "PUT", body: { jobsChosen: ["cook"] } })).status, 400);
      const s = (await api("/settings", { method: "PUT", body: { timeZone: "Asia/Tokyo", jobsChosen: ["builder"] } })).json;
      assert.equal(s.timeZone, "Asia/Tokyo");
      assert.deepEqual(s.jobsChosen, ["builder"]);
      const made = (await api("/schedules", { method: "POST", body: { capabilityId: "ui-counter", operation: "increment", cadence: "daily 07:00" } })).json;
      assert.equal(made.timezone, "Asia/Tokyo", "new schedules use the owner's time zone");
      await api(`/schedules/${made.id}`, { method: "DELETE" });
    });

    test("owner settings: the language dates are written in (Dates), a tag in its canonical form", async () => {
      assert.equal((await api("/settings", { method: "PUT", body: { locale: "sv_se" } })).status, 400);
      assert.equal((await api("/settings", { method: "PUT", body: { locale: "sv-SE" } })).json.locale, "sv-SE");
      assert.equal((await api("/settings")).json.locale, "sv-SE");
    });

    test("status says the ABI (and the newest release, null when unknown); backups say whether they share a disk", async () => {
      const st = (await api("/status")).json;
      assert.match(st.abi, /^\d+\.\d+$/);
      assert.ok(st.latest === undefined || st.latest === null || typeof st.latest === "string");
      const b = (await api("/backups")).json;
      assert.equal(b.sameDisk, true, "the default backup folder sits next to the data");
      assert.match((await api("/remote")).json.proxyTo, /^127\.0\.0\.1:\d+$/);
    });

    test("Home: a tool hidden from Home keeps its place; Activity filters by kind", async () => {
      const layout = (await api("/home/layout", { method: "PUT", body: { entries: [{ type: "icon", id: "running-log", hidden: true }, { type: "icon", id: "ui-counter" }] } })).json.layout;
      assert.deepEqual(layout.slice(0, 2), [{ type: "icon", id: "running-log", hidden: true }, { type: "icon", id: "ui-counter" }]);
      await api("/home/layout", { method: "PUT", body: { entries: [] } });
      const builds = (await api("/activity?kinds=build&limit=50")).json.items;
      assert.ok(builds.length > 0 && builds.every((i: any) => i.kind === "build"));
    });

    test("Install from a file: staged, installed; Activity says \"Installed from a file\" and Info where it came from", async () => {
      const files = { ...readTree(SEED), "sample/calls.json": Buffer.from(JSON.stringify([{ operation: "record_run", input: { distanceKm: 5, durationSeconds: 1500 } }])) };
      const zip = packBundle(files, { format: 1, hewn: "test", abi: "2.0", exportedAt: new Date().toISOString(), app: { id: "running-log", version: 4, hash: "d".repeat(64) } });
      const preview = (await api("/bundles", { method: "POST", body: { data: Buffer.from(zip).toString("base64") } })).json;
      assert.equal(preview.suggestedName, "Running Log", "Running Log is shown as Runs (renamed): its name is free");
      const started = (await api(`/bundles/${preview.token}/install`, { method: "POST", body: { name: "Shared Log", sample: true } })).json;
      assert.equal((await platform.settle(started.buildId)).status, "promoted");
      const row = (await api("/activity?kinds=build&limit=50")).json.items.find((i: any) => i.buildId === started.buildId);
      assert.equal(row.installed, "from a file");
      assert.equal((await api("/capabilities/shared-log")).json.origin, "from a file · Running Log v4");
      assert.equal((await api("/capabilities/running-log")).json.origin, null, "a tool made here came from nowhere else");
    });
  });
});
