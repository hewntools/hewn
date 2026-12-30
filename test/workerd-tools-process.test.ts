// SPDX-License-Identifier: AGPL-3.0-or-later
// The platform and the tools run in separate workerd processes: what each holds, the channel between
// them (its tokens, code by hash), and a tool that won't stop when its call's deadline comes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, type FSWatcher, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir, platform as osPlatform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { config as platformConfig, sandboxed, toolsConfig, toolsSandbox } from "@hewntools/cli/supervisor/index.ts";
import { workerdBinary } from "@hewntools/cli/app-dir.ts";
import { secretsFolder, secretsFolderName } from "@hewntools/cli/secrets-dir.ts";
import { restoreBackup } from "@hewntools/cli/backup.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { STORAGE_KEYS } from "@hewntools/cli/supervisor/format.ts";
import { toolsChannel, type ToolsSocket, ToolsUnreachable } from "@hewntools/host-workerd/tools-channel.ts";
import { doingOf, stallRoles } from "@hewntools/host-workerd/stall-blame.ts";
import { CALL_DEADLINE_MS } from "@hewntools/core/platform.ts";
import { FIXTURES } from "./helpers.ts";
import { signedIn, startTestHost, type TestHost } from "./workerd-helpers.ts";

const channel = { tools: "unix:/h/workerd/run/tools.sock", calls: "unix:/h/workerd/run/calls.sock" };

describe("what each process holds", () => {
  const platform = platformConfig({ dir: "/h/workerd", keys: STORAGE_KEYS, port: 7000, publicPort: 7001, supervisorPort: 1, data: "/h/workerd", assets: { web: "/w", ui: "/u", docs: "/d", spec: "/s" }, channel });
  const tools = toolsConfig({ keys: STORAGE_KEYS, data: "/h/workerd", channel });

  test("the tools' process has the tools' storage, the loader and the network; nothing of the owner's", () => {
    for (const held of ['className = "CapabilityHost"', "workerLoader", '(name = "internet"', `address = "${channel.tools}"`]) assert.ok(tools.includes(held), held);
    for (const owners of ["SECRETS_KEY", "ADMIN_TOKEN", "SUPERVISOR_TOKEN", "HewnDO", "blobs", "assets", "supervisor", 'embed "worker.js"', "builder-brief"]) assert.ok(!tools.includes(owners), owners);
  });

  test("the platform's process has the owner's DO and calls the tools over their socket; it runs no tool code", () => {
    for (const held of ['className = "HewnDO"', "SECRETS_KEY", `address = "${channel.tools}"`, `address = "${channel.calls}", http = (), service = (name = "main", entrypoint = "ToolCalls")`]) assert.ok(platform.includes(held), held);
    for (const tools of ["CapabilityHost", "workerLoader", "capability-runtime", "capability-guard"]) assert.ok(!platform.includes(tools), tools);
  });

  test("both keep their data in the same do/ directory, each in its own namespace: a home carries over as it is", () => {
    for (const c of [platform, tools]) assert.match(c, /\(name = "do-storage", disk = \(path = "\/h\/workerd\/do", writable = true\)\)/);
    assert.match(platform, new RegExp(`uniqueKey = "${STORAGE_KEYS.owner}"`));
    assert.match(tools, new RegExp(`uniqueKey = "${STORAGE_KEYS.capability}"`));
  });

  test("the tools' sandbox hides the data dir but for their storage and the sockets", () => {
    const cmd = sandboxed(["workerd"], { readable: ["/bin/wd", "/h/workerd/tools.capnp"], listable: ["/h/workerd/do"], writable: ["/h/workerd/do/hewn-capability", "/h/workerd/run"], hidden: ["/h/workerd"] });
    if (osPlatform() === "darwin") {
      assert.equal(cmd[1], "-p");
      const profile = cmd[2];
      assert.match(profile, /\(deny file-read\* \(subpath "[^"]+"\) \(subpath "\/h\/workerd"\)\)/);
      assert.match(profile, /\(allow file-write\* \(subpath "\/h\/workerd\/do\/hewn-capability"\) \(subpath "\/h\/workerd\/run"\)/);
      // do/ itself, to open it; not what's in it (the owner's DO).
      assert.match(profile, /\(literal "\/h\/workerd\/do"\)/);
      assert.ok(!profile.includes('(subpath "/h/workerd/do")'));
    } else {
      const binds = cmd.flatMap((a, i) => (a === "--bind" ? [cmd[i + 1]] : []));
      assert.deepEqual(binds, ["/h/workerd/do/hewn-capability", "/h/workerd/run"]);
    }
  });

  test("macOS: a sandbox's rules are in its command, so what runs inside can't change them for the next start", { skip: osPlatform() !== "darwin" && "macOS's sandbox profile" }, () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "hewn-sb-")));
    const outside = mkdtempSync(join(homedir(), ".hewn-sb-test-"));
    try {
      // Inside, it writes the most open profile into its folder (where one was kept), then tries a file outside it.
      const cmd = sandboxed(["/bin/sh", "-c", `printf '(version 1)(allow default)' > ${dir}/workerd.sb; : > ${outside}/out`], { readable: [], writable: [dir] });
      assert.deepEqual(cmd.slice(0, 2), ["/usr/bin/sandbox-exec", "-p"]);
      // The same command again, as workerd's restarts reuse it.
      for (let start = 0; start < 2; start++) spawnSync(cmd[0], cmd.slice(1));
      assert.ok(existsSync(join(dir, "workerd.sb")), "it may write in its folder");
      assert.ok(!existsSync(join(outside, "out")), "and nowhere else, at the next start either");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("the channel's code by hash", () => {
  const recorder = (answer: (body: any, n: number) => Response) => {
    const bodies: any[] = [];
    const fetcher = { fetch: async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), answer(bodies.at(-1), bodies.length)) } as unknown as ToolsSocket;
    return { bodies, fetcher };
  };
  const code = { hash: "h1", js: "export const operations = {};" };

  test("a bundle's text goes once; after that its hash, and the text again when the tools process asks", async () => {
    let forgot = false;
    const { bodies, fetcher } = recorder((b) => (forgot && !b.code.js ? Response.json({ missing: b.code.hash }, { status: 409 }) : Response.json({ result: ["x@1"] })));
    const host = toolsChannel(fetcher, "t")("cap");
    assert.deepEqual(await host.describe({ code }), ["x@1"]);
    await host.describe({ code });
    forgot = true;
    await host.describe({ code });
    assert.deepEqual(bodies.map((b) => !!b.code.js), [true, false, false, true]);
    assert.ok(bodies.every((b) => b.capabilityId === "cap"));
  });

  test("the tools process gone, or not answering in time, is told apart from a tool's error", async () => {
    const gone = toolsChannel({ fetch: async () => Promise.reject(new TypeError("Network connection lost.")) } as unknown as ToolsSocket, "t")("cap");
    const e = await gone.hasState({ scratch: null }).catch((x) => x);
    assert.ok(e instanceof ToolsUnreachable && !e.timeout);
    const stuck = toolsChannel({ fetch: async () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })) } as unknown as ToolsSocket, "t")("cap");
    const t = await stuck.stop({ scratch: null, reason: "r" }, { timeoutMs: 1000 }).catch((x) => x);
    assert.ok(t instanceof ToolsUnreachable && t.timeout);
    const failing = toolsChannel({ fetch: async () => Response.json({ error: "no such table: runs" }, { status: 500 }) } as unknown as ToolsSocket, "t")("cap");
    const f = await failing.hasState({ scratch: null }).catch((x) => x);
    assert.ok(!(f instanceof ToolsUnreachable) && /no such table/.test(f.message));
  });

  test("a connection dropped before any answer (a kept-alive socket closed as the call went out): the safe calls are sent once more, the rest fail", async () => {
    /** Drops the first `drops` connections, then answers; counts the attempts. */
    const flaky = (drops: number, retry?: () => boolean) => {
      let n = 0;
      const socket = { fetch: async () => (++n <= drops ? Promise.reject(new TypeError("Network connection lost.")) : Response.json({ result: true })) } as unknown as ToolsSocket;
      return { host: toolsChannel(socket, "t", { retry })("cap"), tries: () => n };
    };
    const code = { hash: "h", js: "export const operations = {};" };
    for (const [method, call] of [
      ["hasState", (h: ReturnType<typeof flaky>["host"]) => h.hasState({ scratch: null })],
      ["listStates", (h: ReturnType<typeof flaky>["host"]) => h.listStates({ prefix: "b" })],
      ["copyState", (h: ReturnType<typeof flaky>["host"]) => h.copyState({ from: null, to: "s" })],
      ["dropState", (h: ReturnType<typeof flaky>["host"]) => h.dropState({ scratch: "s" })],
      ["stop", (h: ReturnType<typeof flaky>["host"]) => h.stop({ scratch: null, reason: "r" })],
      ["describe", (h: ReturnType<typeof flaky>["host"]) => h.describe({ code })],
      ["dump", (h: ReturnType<typeof flaky>["host"]) => h.dump({ scratch: null, code, limit: 1, hosts: [], named: true })],
      ["count", (h: ReturnType<typeof flaky>["host"]) => h.count({ scratch: null, code, limit: 1, hosts: [], named: true })],
    ] as const) {
      const once = flaky(1);
      assert.equal(await call(once.host), true, method);
      assert.equal(once.tries(), 2, method);
      // Dropped twice: the tools process really is gone.
      const twice = flaky(2);
      const e = await call(twice.host).catch((x) => x);
      assert.ok(e instanceof ToolsUnreachable && !e.timeout && /Network connection lost/.test(e.message), method);
      assert.equal(twice.tries(), 2, method);
    }
    // While the tools are away (a stall's restart cut the connection): not sent again, even a read.
    const away = flaky(1, () => false);
    assert.ok((await away.host.hasState({ scratch: null }).catch((x) => x)) instanceof ToolsUnreachable);
    assert.equal(away.tries(), 1);
    // Dropped, then the tools process asks for the bundle's text (409): the text goes on the next send.
    const bodies: any[] = [];
    let k = 0;
    const resend = toolsChannel({ fetch: async (_u: string, init: RequestInit) => {
      k++;
      if (k === 1) return Promise.reject(new TypeError("Network connection lost."));
      bodies.push(JSON.parse(String(init.body)));
      return k === 2 ? Response.json({ missing: "h2" }, { status: 409 }) : Response.json({ result: ["x@1"] });
    } } as unknown as ToolsSocket, "t")("cap");
    assert.deepEqual(await resend.describe({ code: { hash: "h2", js: "js" } }), ["x@1"]);
    assert.equal(k, 3);
    assert.deepEqual(bodies.map((b) => b.code.js ?? null), ["js", "js"]);
    // A call that runs a tool's operation may have run: not sent again.
    const invoke = flaky(1);
    const e = await invoke.host.invoke({ code: { hash: "h", js: "" }, scratch: null, key: "k", input: {}, secrets: {}, hosts: [], caller: undefined, config: {}, readOnly: false, limit: 1, named: true, call: "c", model: false } as never).catch((x) => x);
    assert.ok(e instanceof ToolsUnreachable);
    assert.equal(invoke.tries(), 1);
    // A timeout isn't a dropped connection: not sent again either.
    let n = 0;
    const slow = toolsChannel({ fetch: async () => (n++, Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))) } as unknown as ToolsSocket, "t")("cap");
    const t = await slow.hasState({ scratch: null }, { timeoutMs: 1000 }).catch((x) => x);
    assert.ok(t instanceof ToolsUnreachable && t.timeout);
    assert.equal(n, 1);
  });
});

/** A request on a Unix socket. */
const onSocket = (socketPath: string, path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  new Promise<{ status: number; body: string }>((done, fail) => {
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    const r = request({ socketPath, path, method: o.method ?? "GET", headers: { host: "x", ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}), ...o.headers } }, (m) => {
      let b = "";
      m.on("data", (d) => (b += d));
      m.on("end", () => done({ status: m.statusCode!, body: b }));
    });
    r.on("error", fail);
    if (body) r.write(body);
    r.end();
  });

// On a machine that makes no Unix sockets (HEWN_CHANNEL=ports), the host runs on ports and these have nothing to look at.
describe("two processes on the real host", { skip: process.env.HEWN_CHANNEL === "ports" && "HEWN_CHANNEL=ports: no sockets here" }, () => {
  let h: TestHost;
  let run: string;
  before(async () => {
    h = await startTestHost();
    run = join(h.root, "workerd", "run");
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(() => h?.stop());

  test("the sockets are in a directory only this user can enter, and the data dir holds the same two namespaces as before", async () => {
    assert.equal(statSync(run).mode & 0o777, 0o700);
    assert.equal(h.sv.channel, "sockets");
    assert.deepEqual(readdirSync(run).sort(), ["calls.sock", "tools.sock"]);
    await h.invoke("runaway", "tick", { tag: "here" });
    assert.deepEqual(readdirSync(join(h.root, "workerd", "do")).sort(), [STORAGE_KEYS.capability, STORAGE_KEYS.owner].sort());
  });

  test("the tools' socket takes the platform's calls only with the tools' token", async () => {
    assert.equal((await onSocket(join(run, "tools.sock"), "/health")).status, 200);
    const r = await onSocket(join(run, "tools.sock"), "/hasState", { method: "POST", headers: { "x-hewn-tools": "x".repeat(48) }, body: { capabilityId: "runaway", scratch: null } });
    assert.equal(r.status, 401);
  });

  test("a callback for a call that isn't running is refused", async () => {
    const r = await onSocket(join(run, "calls.sock"), "/call", { method: "POST", headers: { "x-hewn-call": "y".repeat(48) }, body: { capabilityId: "runaway", operation: "count", input: {} } });
    assert.equal(r.status, 403);
    assert.match(r.body, /isn't running/);
    // Nor is the platform's own API on that socket.
    assert.equal((await onSocket(join(run, "calls.sock"), "/api/capabilities")).status, 404);
  });

  test("neither workerd process has a secret in its environment (another program can read a process's environment)", async (t) => {
    const status = await (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token } })).json();
    assert.ok(status.appsPid && status.appsPid !== status.workerdPid);
    // Their old names too until 0.6.0 (#996).
    assert.deepEqual([status.toolsPid, status.toolsRestarts], [status.appsPid, status.appsRestarts]);
    for (const pid of [status.workerdPid, status.appsPid]) {
      let env: string;
      try {
        env = osPlatform() === "linux" ? readFileSync(`/proc/${pid}/environ`, "utf8").replaceAll("\0", " ") : execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
      } catch {
        return t.skip("can't read the process's environment here");
      }
      assert.match(env, /PATH=/, "the environment is readable here");
      for (const secret of ["HEWN_SECRETS_KEY", "HEWN_ADMIN_TOKEN", "HEWN_SUPERVISOR_TOKEN", "HEWN_PROXY_SECRET", "HEWN_TOOLS_TOKEN"]) assert.ok(!env.includes(`${secret}=`), `${secret} in ${pid}'s environment`);
    }
    // The files they read them from went once each answered.
    for (const d of ["secrets", "tools-secrets"]) assert.ok(!existsSync(join(h.root, "workerd", d)), d);
  });

  test("the platform going takes the tools with it: what ran there went with the platform that called it", async () => {
    const status = async () => (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token } })).json();
    const before = { platform: h.sv.restarts(), tools: h.sv.toolsRestarts() };
    process.kill((await status()).workerdPid, "SIGKILL");
    for (const end = Date.now() + 10_000; (h.sv.restarts() === before.platform || h.sv.toolsRestarts() === before.tools) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual({ platform: h.sv.restarts(), tools: h.sv.toolsRestarts() }, { platform: before.platform + 1, tools: before.tools + 1 });
    for (const end = Date.now() + 10_000; !(await fetch(`${h.sv.url}/health`).then((r) => r.ok, () => false)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    await h.invoke("runaway", "tick", { tag: "after-platform" });
    assert.equal((await h.invoke("runaway", "count")).result.rows["after-platform"], 1);
  });
});

describe("a tool that won't stop when its call's deadline comes", () => {
  let h: TestHost;
  before(async () => {
    // The watchdog looks away (its stall is longer than the deadline): only the deadline's stop is left.
    h = await startTestHost({ watchdog: { intervalMs: 200, stallMs: CALL_DEADLINE_MS * 3 } });
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(() => h?.stop());

  test("the stop goes unanswered, so the tools are restarted: the call times out, the tool is told, the platform runs on", { timeout: CALL_DEADLINE_MS + 30_000 }, async () => {
    const before = { platform: h.sv.restarts(), tools: h.sv.toolsRestarts() };
    const e = await h.invoke("runaway", "spin").then(() => assert.fail("spin returned"), (x: Error) => x);
    assert.match(e.message, /spin@1 timed out/);
    for (const end = Date.now() + 5000; h.sv.toolsRestarts() === before.tools && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.sv.toolsRestarts(), before.tools + 1, "the tools were restarted once");
    assert.equal(h.sv.restarts(), before.platform, "the platform wasn't");
    const log: string[] = (await h.sv.admin("logs", { capabilityId: "runaway", n: 20 })).lines;
    assert.equal(log.filter((l) => / spin@1 ERROR stalled: Hewn's apps stopped responding while this ran/.test(l)).length, 1, log.join("\n"));
    assert.equal(log.filter((l) => / spin@1 ERROR operation_failed/.test(l)).length, 0, "told once, as a stall");
    await h.invoke("runaway", "tick", { tag: "after" });
    assert.equal((await h.invoke("runaway", "count")).result.rows.after, 1, "the tool runs again");
  });
});

const canSandbox = osPlatform() === "darwin" ? existsSync("/usr/bin/sandbox-exec") : spawnSync("bwrap", ["--version"]).status === 0;

describe("both processes in their sandboxes", { skip: !canSandbox && "no OS sandbox here (sandbox-exec, bwrap)" }, () => {
  let h: TestHost;
  let data: string;
  before(async () => {
    h = await startTestHost({ sandbox: true });
    data = realpathSync(join(h.root, "workerd"));
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(() => h?.stop());

  test("a tool is built, checked and called with both sandboxed", async () => {
    await h.invoke("runaway", "tick", { tag: "boxed" });
    assert.equal((await h.invoke("runaway", "count")).result.rows.boxed, 1);
  });

  test("the tools' process comes back in its sandbox after it goes: its secrets are written again before each start", async () => {
    const status = async () => (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token } })).json();
    const before = h.sv.toolsRestarts();
    process.kill((await status()).appsPid, "SIGKILL");
    for (const end = Date.now() + 15_000; h.sv.toolsRestarts() === before && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.sv.toolsRestarts(), before + 1);
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
      try {
        await h.invoke("runaway", "tick", { tag: "again" });
        break;
      } catch {
        // Still starting.
      }
    }
    assert.equal((await h.invoke("runaway", "count")).result.rows.again, 1);
    assert.ok(!existsSync(join(data, "tools-secrets")), "gone again once it answered");
  });

  test("in the tools' sandbox the secrets key, the owner's data, the blobs and the platform's files can't be read; the tools' own can", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const rules = toolsSandbox(h.root, data, realpathSync(join(workerdBinary(), "..", "..")));
    const readable = (file: string) => spawnSync(sandboxed(["/bin/cat", file], rules)[0], sandboxed(["/bin/cat", file], rules).slice(1)).status === 0;
    const own = files(join(data, "do", STORAGE_KEYS.capability)).find((f) => f.endsWith(".sqlite"))!;
    assert.ok(readable(own), own);
    // The secrets key (a file in the home here, keySource "file"), the owner's DO, the blobs, the platform's own files.
    for (const theirs of [join(h.root, "master.key"), files(join(data, "do", STORAGE_KEYS.owner)).find((f) => f.endsWith(".sqlite"))!, files(join(data, "blobs"))[0], join(data, "config.capnp"), join(data, "worker.js")]) {
      assert.ok(theirs && existsSync(theirs), theirs);
      assert.ok(!readable(theirs), theirs);
    }
  });
});

describe(`workerd's secret files in a folder of their own (HEWN_SECRETS_DIR)${canSandbox ? ", both processes sandboxed" : ""}`, () => {
  let h: TestHost | undefined;
  let chosen: string;
  let folder: string;
  let data: string;
  /** A folder an earlier run used and left its files in (killed, then the folder changed): noted in the home. */
  let stale: string;
  const lines: string[] = [];
  let watcher: FSWatcher | undefined;
  /** Every name that appeared in the data dir, from before the first start. */
  const seen = new Set<string>();
  const was = process.env.HEWN_SECRETS_DIR;
  const status = async () => (await fetch(`${h!.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h!.sv.control.token } })).json();
  const callable = async (tag: string) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
      try {
        await h!.invoke("runaway", "tick", { tag });
        break;
      } catch {
        // Still starting.
      }
    }
    assert.equal((await h!.invoke("runaway", "count")).result.rows[tag], 1);
  };
  const nothingInData = async () => {
    for (const d of ["secrets", "tools-secrets"]) assert.ok(!seen.has(d), `${d} was written in the data dir`);
    // Gone once each has answered Hewn's own health check (a moment after it answers the test's).
    for (const end = Date.now() + 5000; readdirSync(folder).length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(readdirSync(folder), [], "gone once each answered");
  };
  before(async () => {
    chosen = mkdtempSync(join(tmpdir(), "hewn-secrets-"));
    const oldParent = realpathSync(mkdtempSync(join(tmpdir(), "hewn-secrets-old-")));
    process.env.HEWN_SECRETS_DIR = chosen;
    h = await startTestHost({
      sandbox: canSandbox,
      log: (l) => lines.push(l),
      prepare: (root) => {
        mkdirSync(join(root, "workerd"));
        // This home's own folder, somewhere it was before.
        stale = join(oldParent, secretsFolderName(root));
        mkdirSync(join(stale, "secrets"), { recursive: true, mode: 0o700 });
        writeFileSync(join(stale, "secrets", "secrets-key"), "OLD");
        writeFileSync(join(root, "workerd", "secrets-folder"), stale);
        watcher = watch(join(root, "workerd"), (_e, f) => f && seen.add(String(f)));
      },
    });
    folder = secretsFolder(h.root)!;
    data = realpathSync(join(h.root, "workerd"));
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(async () => {
    watcher?.close();
    await h?.stop();
    if (was === undefined) delete process.env.HEWN_SECRETS_DIR;
    else process.env.HEWN_SECRETS_DIR = was;
    rmSync(chosen, { recursive: true, force: true });
    rmSync(dirname(stale), { recursive: true, force: true });
  });

  test("workerd reads them from Hewn's folder there (only yours), they're gone once it answers, and none is ever in the data dir", async () => {
    assert.equal(folder.startsWith(join(realpathSync(chosen), "hewn-")), true, folder);
    assert.equal(statSync(folder).mode & 0o777, 0o700);
    await callable("chosen");
    await nothingInData();
  });

  test("what a killed run left in the folder it used before is cleared at start, wherever that was", () => {
    assert.ok(!existsSync(stale), stale);
    assert.equal(readFileSync(join(data, "secrets-folder"), "utf8"), folder, "this run's folder, noted for the next");
  });

  test("in the tools' sandbox the platform's secret files there can't be read; the tools' own can", { skip: !canSandbox && "no OS sandbox here (sandbox-exec, bwrap)" }, () => {
    // Files of their own (Hewn removes its real ones once each process answers).
    const rules = toolsSandbox(h!.root, data, realpathSync(join(workerdBinary(), "..", "..")), join(folder, "tools-probe"));
    const readable = (file: string) => spawnSync(sandboxed(["/bin/cat", file], rules)[0], sandboxed(["/bin/cat", file], rules).slice(1)).status === 0;
    for (const d of ["tools-probe", "platform-probe"]) (mkdirSync(join(folder, d), { mode: 0o700 }), writeFileSync(join(folder, d, "key"), d));
    try {
      assert.ok(readable(join(folder, "tools-probe", "key")), "the tools' own");
      assert.ok(!readable(join(folder, "platform-probe", "key")), "the platform's");
    } finally {
      for (const d of ["tools-probe", "platform-probe"]) rmSync(join(folder, d), { recursive: true, force: true });
    }
  });

  test("each restart writes them there again: the tools alone, then the platform (which takes the tools with it)", async () => {
    const before = { platform: h!.sv.restarts(), tools: h!.sv.toolsRestarts() };
    process.kill((await status()).appsPid, "SIGKILL");
    for (const end = Date.now() + 15_000; h!.sv.toolsRestarts() === before.tools && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h!.sv.toolsRestarts(), before.tools + 1);
    await callable("tools-again");
    process.kill((await status()).workerdPid, "SIGKILL");
    for (const end = Date.now() + 15_000; h!.sv.restarts() === before.platform && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h!.sv.restarts(), before.platform + 1);
    for (const end = Date.now() + 15_000; !(await fetch(`${h!.sv.url}/health`).then((r) => r.ok, () => false)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    await callable("both-again");
    await nothingInData();
  });

  test("a start that's refused (its folder opened to others meanwhile) is logged and tried again, never thrown; the tools come back once it's fixed", async () => {
    chmodSync(chosen, 0o777);
    try {
      const before = h!.sv.toolsRestarts();
      process.kill((await status()).appsPid, "SIGKILL");
      for (const end = Date.now() + 15_000; !lines.some((l) => /^tools: workerd couldn't start \(.*can be written by others.*\); trying again in \d+s$/.test(l)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
      assert.ok(lines.some((l) => /^tools: workerd couldn.t start \(.*can be written by others/.test(l)), lines.slice(-5).join("\n"));
      assert.equal(h!.sv.toolsRestarts(), before + 1);
      // hewn status (and doctor) say why.
      assert.match((await status()).secrets.startError?.message ?? "", /can be written by others/);
    } finally {
      chmodSync(chosen, 0o700);
    }
    await callable("after-refusal");
    await nothingInData();
    assert.equal((await status()).secrets.startError, null, "gone once a start goes through");
  });

  test("Hewn's folder goes when Hewn stops", async () => {
    assert.ok(existsSync(folder), "there while Hewn runs");
    await h!.stop();
    h = undefined;
    assert.ok(!existsSync(folder), folder);
    assert.ok(existsSync(chosen), "the folder you chose stays");
  });
});

describe("the runtime folder gone between two starts (logged out without lingering)", { skip: osPlatform() !== "linux" && "the runtime folder is Linux's" }, () => {
  let h: TestHost | undefined;
  let runtime: string;
  let data: string;
  const lines: string[] = [];
  const was = { runtime: process.env.XDG_RUNTIME_DIR, chosen: process.env.HEWN_SECRETS_DIR };
  const status = async () => (await fetch(`${h!.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h!.sv.control.token } })).json();
  const callable = async (tag: string) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
      try {
        await h!.invoke("runaway", "tick", { tag });
        break;
      } catch {
        // Still starting.
      }
    }
    assert.equal((await h!.invoke("runaway", "count")).result.rows[tag], 1);
  };
  const restartTools = async () => {
    const before = h!.sv.toolsRestarts();
    process.kill((await status()).appsPid, "SIGKILL");
    for (const end = Date.now() + 15_000; h!.sv.toolsRestarts() === before && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h!.sv.toolsRestarts(), before + 1);
  };
  const gone = async (dir: string) => {
    for (const end = Date.now() + 5000; existsSync(dir) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.ok(!existsSync(dir), `${dir} once it answered`);
  };
  const fellBack = () => lines.filter((l) => /secret files are in the data folder this time: .* is gone \(log out without lingering\?\); set HEWN_SECRETS_DIR/.test(l)).length;
  before(async () => {
    runtime = realpathSync(mkdtempSync(join(tmpdir(), "hewn-runtime-")));
    chmodSync(runtime, 0o700);
    process.env.XDG_RUNTIME_DIR = runtime;
    delete process.env.HEWN_SECRETS_DIR;
    h = await startTestHost({ sandbox: canSandbox, log: (l) => lines.push(l) });
    data = realpathSync(join(h.root, "workerd"));
    const r = await h.sv.admin("install", { name: "Runaway", purpose: "runs on", dir: join(FIXTURES, "runaway"), wait: true });
    assert.equal(r.status, "promoted", r.log.join("\n"));
  });
  after(async () => {
    await h?.stop();
    for (const [k, v] of [["XDG_RUNTIME_DIR", was.runtime], ["HEWN_SECRETS_DIR", was.chosen]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    rmSync(runtime, { recursive: true, force: true });
  });

  test("a start then uses the data dir, saying so once; its config embeds them there; back in the runtime folder once it's there again", async () => {
    const folder = secretsFolder(h!.root)!;
    assert.equal(dirname(folder), runtime, "the runtime folder, while it's there");
    assert.match(readFileSync(join(data, "tools.capnp"), "utf8"), /embed "\.\.\/.*hewn-[0-9a-f]{12}\/tools-secrets\/tools-token"/);
    await callable("runtime");
    rmSync(runtime, { recursive: true, force: true });
    // The tools alone, then the platform (which takes the tools with it): both start from the data dir.
    await restartTools();
    await callable("tools-fell-back");
    assert.match(readFileSync(join(data, "tools.capnp"), "utf8"), /embed "tools-secrets\/tools-token"/);
    await gone(join(data, "tools-secrets"));
    const platformBefore = h!.sv.restarts();
    process.kill((await status()).workerdPid, "SIGKILL");
    for (const end = Date.now() + 15_000; h!.sv.restarts() === platformBefore && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    for (const end = Date.now() + 15_000; !(await fetch(`${h!.sv.url}/health`).then((r) => r.ok, () => false)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    await callable("both-fell-back");
    assert.match(readFileSync(join(data, "config.capnp"), "utf8"), /embed "secrets\/secrets-key"/);
    await gone(join(data, "secrets"));
    assert.equal(fellBack(), 1, lines.join("\n"));
    // Logged in again: the next start is back in the runtime folder.
    mkdirSync(runtime, { mode: 0o700 });
    await restartTools();
    await callable("back");
    assert.match(readFileSync(join(data, "tools.capnp"), "utf8"), /embed "\.\.\/.*hewn-[0-9a-f]{12}\/tools-secrets\/tools-token"/);
    assert.ok(!existsSync(join(data, "tools-secrets")));
  });

  test("a runtime folder that fails the checks (in a folder others can write in) is passed over for the data dir, saying so", async () => {
    const open = realpathSync(mkdtempSync(join(tmpdir(), "hewn-open-")));
    chmodSync(open, 0o777);
    const odd = join(open, "runtime");
    mkdirSync(odd, { mode: 0o700 });
    process.env.XDG_RUNTIME_DIR = odd;
    const own: string[] = [];
    let other: TestHost | undefined;
    try {
      other = await startTestHost({ log: (l) => own.push(l) });
      assert.ok(own.some((l) => l.includes(`workerd's secret files are in the data folder this time: ${odd} can't hold them (`) && l.includes("can be written by others")), own.join("\n"));
      assert.match(readFileSync(join(other.root, "workerd", "tools.capnp"), "utf8"), /embed "tools-secrets\/tools-token"/);
      assert.deepEqual(readdirSync(odd), [], "nothing made there");
    } finally {
      await other?.stop();
      process.env.XDG_RUNTIME_DIR = runtime;
      chmodSync(open, 0o700);
      rmSync(open, { recursive: true, force: true });
    }
  });
});

describe("a start refused for its secret files' folder", () => {
  test("HEWN_SECRETS_DIR never falls back, and leaves nothing open: hewn serve's process ends by itself", () => {
    const parent = mkdtempSync(join(tmpdir(), "hewn-chosen-"));
    const file = join(parent, "a-file");
    writeFileSync(file, "");
    try {
      // Its own process: one left holding a server or a timer wouldn't end (killed at the timeout instead).
      const script = `import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { openHome } from "@hewntools/cli/home.ts"; import { startSupervisor } from "@hewntools/cli/supervisor/index.ts";
try { await startSupervisor({ home: openHome(mkdtempSync(join(tmpdir(), "hewn-refused-"))), port: 1, builders: {}, keySource: "file", log: () => {} }); console.log("started"); }
catch (e) { console.log("refused: " + e.message); }`;
      const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script], { cwd: join(import.meta.dirname, ".."), env: { ...process.env, HEWN_SECRETS_DIR: file }, encoding: "utf8", timeout: 60_000 });
      assert.equal(r.signal, null, `it didn't end by itself: ${r.stdout}${r.stderr}`);
      assert.equal(r.stdout.trim(), `refused: HEWN_SECRETS_DIR (${file}) isn't a folder`, r.stderr);
      assert.equal(r.status, 0);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("a home written by Hewn 0.4.11, when the platform and the tools ran in one process", () => {
  // fixtures/home-0.4.11.zip: a backup Hewn 0.4.11 made of a home with Runaway installed, three ticks and a setting.
  let h: TestHost;
  before(async () => {
    h = await startTestHost({ prepare: (root) => void restoreBackup(openHome(root), join(FIXTURES, "home-0.4.11.zip")) });
  });
  after(() => h?.stop());

  test("starts with every tool's data and the owner's as they were, and runs on", async () => {
    assert.deepEqual((await h.invoke("runaway", "count")).result.rows, { a: 1, b: 2 });
    assert.equal((await h.sv.admin("settings")).logRetentionDays, 21);
    assert.equal((await h.sv.admin("readiness", { capabilityId: "runaway" })).ready, true);
    await h.invoke("runaway", "tick", { tag: "c" });
    assert.deepEqual((await h.invoke("runaway", "count")).result.rows, { a: 1, b: 2, c: 1 });
    assert.deepEqual(readdirSync(join(h.root, "workerd", "do")).sort(), [STORAGE_KEYS.capability, STORAGE_KEYS.owner].sort());
  });
});

describe("which code held up the tools", () => {
  const call = (o: Partial<{ started: boolean; waiting: number; isolate: string; capabilityId: string }> & { token: string }) => ({ token: o.token, capabilityId: o.capabilityId ?? o.token, state: "", started: o.started ?? true, waiting: o.waiting ?? 0, isolate: o.isolate ?? `iso-${o.capabilityId ?? o.token}` });

  test("a call that started and isn't waiting on Hewn or the network; not one queued behind it, or waiting", () => {
    const calls = [call({ token: "loops" }), call({ token: "queued", started: false }), call({ token: "on-a-callback", waiting: 1 }), call({ token: "on-a-fetch" })];
    const fetches = new Map([["iso-on-a-fetch", 1]]);
    assert.deepEqual([...doingOf(calls, fetches).values()], ["running", "queued", "waiting on Hewn", "waiting on a fetch"]);
    const { suspects, role } = stallRoles(calls, fetches, 0);
    assert.deepEqual([...suspects!], ["loops"]);
    assert.deepEqual(role({ capabilityId: "on-a-fetch", state: "" }), { caused: false, doing: "waiting on a fetch" });
    assert.deepEqual(role({ capabilityId: "loops", state: "" }), { caused: true, doing: "running" });
  });

  test("fetches are counted per isolate: more of a tool's calls than its fetches out means one of them is running", () => {
    const calls = [call({ token: "a", capabilityId: "tool" }), call({ token: "b", capabilityId: "tool" })];
    assert.deepEqual([...stallRoles(calls, new Map([["iso-tool", 1]]), 0).suspects!].sort(), ["a", "b"]);
    assert.equal(stallRoles(calls, new Map([["iso-tool", 2]]), 0).suspects, undefined, "as many fetches out as calls: all waiting");
  });

  test("can't be told: a tool's code loading or migrating meanwhile, or every call waiting; then every one may have", () => {
    const loops = [call({ token: "loops" })];
    const other = stallRoles(loops, new Map(), 1);
    assert.equal(other.suspects, undefined);
    assert.deepEqual(other.role({ capabilityId: "loading", state: "test:b-1" }), { caused: true, doing: "running" });
    assert.equal(stallRoles([call({ token: "w", waiting: 1 }), call({ token: "q", started: false })], new Map(), 0).suspects, undefined);
  });
});

describe("which code held up the tools, on the real host", () => {
  let h: TestHost;
  let fetchHangs = false;
  before(async () => {
    h = await startTestHost();
    for (const dir of [join(FIXTURES, "runaway"), join(FIXTURES, "running-log")]) {
      const r = await h.sv.admin("install", { name: dir.split("/").at(-1), purpose: "runs", dir, wait: true });
      assert.equal(r.status, "promoted", r.log.join("\n"));
    }
    // Waiter: calls Runaway's spin@1, and waits on it.
    const dir = mkdtempSync(join(tmpdir(), "hewn-waiter-"));
    for (const d of ["src", "tests"]) mkdirSync(join(dir, d));
    writeFileSync(join(dir, "capability.json"), JSON.stringify({ id: "waiter", name: "Waiter", purpose: "Waits on Runaway.", abi: "2.0", requires: { capabilities: [{ id: "runaway", operations: ["spin@1"] }] }, operations: [{ name: "wait", description: "wait", version: 1, sideEffect: "read", inputSchema: { type: "object" }, outputSchema: { type: "object" } }] }));
    writeFileSync(join(dir, "src", "index.ts"), `export const operations = { async "wait@1"(_: unknown, ctx: { call: (id: string, op: string, input?: unknown) => Promise<unknown> }) { await ctx.call("runaway", "spin@1", {}); return {}; } };\n`);
    writeFileSync(join(dir, "tests", "cases.json"), JSON.stringify([{ name: "waits", operation: "wait", input: {}, calls: { "runaway/spin@1": {} }, expect: {} }]));
    const w = await h.sv.admin("install", { name: "Waiter", purpose: "waits", dir, wait: true });
    assert.equal(w.status, "promoted", w.log.join("\n"));
    await h.sv.admin("approve", { capabilityId: "waiter" });
    // Fetcher: a fetch to TEST-NET-1 (192.0.2.1, an address for documentation, routed nowhere), which hangs until aborted.
    const fdir = mkdtempSync(join(tmpdir(), "hewn-fetcher-"));
    for (const d of ["src", "tests"]) mkdirSync(join(fdir, d));
    writeFileSync(join(fdir, "capability.json"), JSON.stringify({ id: "fetcher", name: "Fetcher", purpose: "Waits on the network.", abi: "2.0", requires: { hosts: ["192.0.2.1"] }, operations: [{ name: "get", description: "get", version: 1, sideEffect: "read", inputSchema: { type: "object" }, outputSchema: { type: "object" } }] }));
    writeFileSync(join(fdir, "src", "index.ts"), `export const operations = { async "get@1"(input: { ms?: number }) { const t = Date.now(); await fetch("http://192.0.2.1/", { signal: AbortSignal.timeout(input.ms ?? 20000) }).catch(() => {}); return { ms: Date.now() - t }; } };\n`);
    writeFileSync(join(fdir, "tests", "cases.json"), JSON.stringify([{ name: "gets", operation: "get", input: { ms: 10 }, expect: { ms: "$any" } }]));
    const f = await h.sv.admin("install", { name: "Fetcher", purpose: "fetches", dir: fdir, wait: true });
    assert.equal(f.status, "promoted", f.log.join("\n"));
    await h.sv.admin("approve", { capabilityId: "fetcher" });
    // Where an address routed nowhere is refused at once, there's no fetch to wait on.
    fetchHangs = (await h.invoke("fetcher", "get", { ms: 1500 })).result.ms >= 1000;
  });
  after(() => h?.stop());

  test("only the tool whose code never yields is told and struck; one waiting on the network, one waiting on it through a call, and one sent after, aren't", async (t) => {
    if (!fetchHangs) t.diagnostic("192.0.2.1 is refused at once here: no tool waits on a fetch in this run");
    const before = h.sv.toolsRestarts();
    const fetching = fetchHangs ? h.invoke("fetcher", "get").then(() => assert.fail("get returned"), (e: Error) => e) : undefined;
    await new Promise((r) => setTimeout(r, 300));
    const waiting = h.invoke("waiter", "wait").then(() => assert.fail("wait returned"), (e: Error) => e);
    await new Promise((r) => setTimeout(r, 300));
    const queued = h.invoke("running-log", "list_runs").then(() => assert.fail("list_runs returned"), (e: Error) => e);
    const [w, q, f] = await Promise.all([waiting, queued, fetching]);
    for (const end = Date.now() + 5000; h.sv.toolsRestarts() === before && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.sv.toolsRestarts(), before + 1);
    for (const e of [w, q, ...(f ? [f] : [])]) assert.match(e.message, /another app's code held up Hewn's apps while this ran, and they were restarted/);
    const lines = async (id: string) => (await h.sv.admin("logs", { capabilityId: id, n: 20 })).lines as string[];
    assert.equal((await lines("runaway")).filter((l) => / waiter spin@1 ERROR stalled: /.test(l) || / spin@1 ERROR stalled: /.test(l)).length, 1, (await lines("runaway")).join("\n"));
    for (const id of ["waiter", "running-log", "fetcher"]) assert.deepEqual((await lines(id)).filter((l) => / ERROR stalled: /.test(l)), [], id);
    // Activity names every tool that was there, and what it was doing.
    const web = await signedIn(h);
    const there = async (id: string) => (await web(`/api/activity?capability=${id}`)).items.filter((i: any) => i.kind === "lifecycle" && (i.outcome === "stalled" || i.outcome === "held-up")).map((i: any) => `${i.outcome} ${i.detail}`);
    assert.deepEqual(await there("runaway"), ["stalled spin@1"]);
    assert.deepEqual(await there("waiter"), ["held-up wait@1 — waiting on Hewn"]);
    assert.deepEqual(await there("running-log"), ["held-up list_runs@1 — queued"]);
    if (fetchHangs) assert.deepEqual(await there("fetcher"), ["held-up get@1 — waiting on a fetch"]);
    // A held-up call is the other tool's doing: not a failure of its own to fix.
    for (const id of ["waiter", "running-log"]) assert.deepEqual(await web(`/api/capabilities/${id}/failures`), [], id);
    assert.deepEqual((await h.invoke("running-log", "list_runs")).result, { runs: [] }, "and it runs again");
  });
});
