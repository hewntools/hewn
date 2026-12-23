// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image carries no builder (docs/docker.md): the one the owner picks is downloaded from its publisher's
// npm package into the builders' volume (HEWN_BUILDER_HOME/cli, on the hewn user's PATH only), and kept current. One download at
// a time; an update never runs while a build or an intake does, and one that starts meanwhile waits for it. Outside
// the image nothing here runs.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { CliAgentName } from "./cli-agents.ts";

/** In Hewn's Docker image, which sets both. */
export const inImage = (env: NodeJS.ProcessEnv = process.env) => env.HEWN_CONTAINER === "docker" && !!env.HEWN_BUILDER_HOME;

/** Where downloaded builders go: npm's global layout (bin/, lib/node_modules/) in the builders' volume. */
export const fetchPrefix = (env: NodeJS.ProcessEnv = process.env) => join(env.HEWN_BUILDER_HOME!, "cli");

/**
 * Where a download or an update is made first, beside the prefix (the same volume): its package moves into the prefix
 * only once both steps worked, so one that fails halfway never leaves a builder without its program.
 */
export const stagePrefix = (prefix: string) => `${prefix}.next`;

/**
 * Each builder's package on npm, as its publisher ships it, and whether its own install script runs: Claude Code's and
 * OpenCode's fetch their binary for this machine there. Only that package's script, never a dependency's.
 */
export const PACKAGES: Record<CliAgentName, { pkg: string; scripts: boolean; bin: string; label: string }> = {
  claude: { pkg: "@anthropic-ai/claude-code", scripts: true, bin: "claude", label: "Claude Code" },
  codex: { pkg: "@openai/codex", scripts: false, bin: "codex", label: "Codex" },
  opencode: { pkg: "opencode-ai", scripts: true, bin: "opencode", label: "OpenCode" },
};

/**
 * The builders' bin folder, first on Hewn's PATH, holds the three builders' commands and nothing else: npm links no
 * name of a package's (`--bin-links=false`), so none can stand in for one Hewn runs by name (bwrap, npm, node). Each
 * downloaded builder's own command is linked here to the file its package names, inside its package; anything else
 * found here is removed.
 */
export function linkBuilders(prefix: string): void {
  const bin = join(prefix, "bin");
  mkdirSync(bin, { recursive: true });
  const want = new Map<string, string>();
  for (const { pkg, bin: name } of Object.values(PACKAGES)) {
    const dir = join(prefix, "lib", "node_modules", pkg);
    try {
      const b = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).bin;
      const rel = typeof b === "string" ? b : b?.[name];
      const target = typeof rel === "string" ? resolve(dir, rel) : undefined;
      if (target?.startsWith(dir + sep) && lstatSync(target).isFile()) want.set(name, target);
    } catch {
      // Not downloaded (or not whole): no command for it.
    }
  }
  for (const e of readdirSync(bin)) if (!want.has(e) || !lstatSync(join(bin, e)).isSymbolicLink() || resolve(bin, readlinkSync(join(bin, e))) !== want.get(e)) rmSync(join(bin, e), { recursive: true, force: true });
  for (const [name, target] of want) {
    chmodSync(target, 0o755);
    try {
      symlinkSync(relative(bin, target), join(bin, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/**
 * The commands that sign a downloaded builder in, run on the machine that runs Docker (the web shows them to copy). By
 * its full path: the builders' folder is on the hewn user's PATH only (docker/hewn), never on root's, and `exec -u`
 * doesn't go through docker/hewn.
 */
export const DOCKER_SIGN_IN: Record<CliAgentName, string> = {
  claude: "docker compose exec hewn hewn builder sign-in claude",
  // Codex's browser sign-in answers on a port inside the container, which the browser can't reach: its device code can.
  codex: "docker compose exec -u hewn hewn /hewn/builders/cli/bin/codex login --device-auth",
  opencode: "docker compose exec -u hewn hewn /hewn/builders/cli/bin/opencode auth login",
};

export type FetchState = { state: "fetching" } | { state: "failed"; why: string } | { state: "done"; version: string };

export interface RunResult {
  code: number | null;
  out: string;
  timedOut?: boolean;
}

export const FETCH_TIMEOUT_MS = 15 * 60_000;

/** How a step runs in a sandbox instead: the command and its arguments, given the step's npm arguments and its folder. */
export type Jail = (npmArgs: string[], dir: string) => { cmd: string; args: string[]; env: NodeJS.ProcessEnv } | undefined;

/** What of the container's environment npm in the sandbox still gets: the registry and a proxy, if set. */
const NPM_ENV = /^(npm_config_registry|NPM_CONFIG_REGISTRY|https?_proxy|HTTPS?_PROXY|no_proxy|NO_PROXY)$/;

/**
 * The publisher's own install script (`rebuild`, Claude Code's and OpenCode's) in bubblewrap: it downloads the binary
 * for this machine, so it has the network, and it writes only its own package's folder (and its npm folder's cache).
 * It sees the system's folders and the downloaded builders read-only, and nothing of Hewn's: not the secrets key
 * (/run/hewn), the home, the backups or the hewn user's home with the builders' sign-ins. Its environment is npm's alone.
 * The download itself (`install --ignore-scripts`) runs no code of the package's, so it stays outside.
 */
export function rebuildJail(builders: string, bwrap = "bwrap"): Jail {
  return (npmArgs, dir) => {
    if (npmArgs[0] !== "rebuild") return undefined;
    const pkg = npmArgs.find((a) => a.startsWith("--allow-scripts="))?.slice("--allow-scripts=".length);
    if (!pkg) throw new Error("a rebuild names the one package whose script runs");
    // The prefix it runs in: the builders' own, or the one a download is made in first (stagePrefix).
    const prefix = npmArgs[npmArgs.indexOf("--prefix") + 1];
    if (prefix !== builders && prefix !== stagePrefix(builders)) throw new Error(`a rebuild runs in the builders' prefix, not ${prefix}`);
    for (const d of ["home", "tmp"]) mkdirSync(join(dir, d), { recursive: true });
    // The root's own links (bin -> usr/bin on Debian) as links, its other folders read-only.
    const root = ["bin", "lib", "lib32", "lib64", "libx32", "sbin"].flatMap((d) => {
      try {
        const st = lstatSync(`/${d}`);
        return st.isSymbolicLink() ? ["--symlink", readlinkSync(`/${d}`), `/${d}`] : st.isDirectory() ? ["--ro-bind", `/${d}`, `/${d}`] : [];
      } catch {
        return [];
      }
    });
    const own = join(prefix, "lib", "node_modules", pkg);
    const env: NodeJS.ProcessEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: join(dir, "home"), TMPDIR: join(dir, "tmp"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" };
    for (const [k, v] of Object.entries(process.env)) if (NPM_ENV.test(k) && v !== undefined) env[k] = v;
    // prettier-ignore
    const args = [
      "--die-with-parent", "--new-session", "--unshare-all", "--share-net",
      "--ro-bind", "/usr", "/usr", ...root, "--ro-bind", "/etc", "/etc", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--ro-bind", prefix, prefix, "--bind", own, own, "--bind", dir, dir, "--chdir", "/",
      "--", "npm", ...npmArgs,
    ];
    return { cmd: bwrap, args, env };
  };
}

/**
 * npm, as the builders' downloads run it: each step in turn, until one fails. npm reads no settings file of the volume's
 * (its user's ~/.npmrc, the prefix's etc/npmrc: empty ones of its own instead) and keeps a cache of its own, removed
 * after. The container's environment (npm_config_registry) still applies. A `jail` runs a step in a sandbox.
 */
export function npmRun(steps: string[][], o: { timeoutMs?: number; jail?: Jail; signal?: AbortSignal } = {}): Promise<RunResult> {
  const timeoutMs = o.timeoutMs ?? FETCH_TIMEOUT_MS;
  const dir = mkdtempSync(join(tmpdir(), "hewn-npm-"));
  const own = ["--userconfig", join(dir, "user-npmrc"), "--globalconfig", join(dir, "global-npmrc"), "--cache", join(dir, "cache")];
  writeFileSync(join(dir, "user-npmrc"), "");
  writeFileSync(join(dir, "global-npmrc"), "");
  const deadline = Date.now() + timeoutMs;
  const one = (args: string[], out: string): Promise<RunResult> =>
    new Promise((resolve) => {
      const jailed = o.jail?.([...args, ...own], dir);
      const child = jailed
        ? spawn(jailed.cmd, jailed.args, { stdio: ["ignore", "pipe", "pipe"], env: jailed.env, signal: o.signal })
        : // In the image, npm from the system's folders only, never the builders' (linkBuilders).
          spawn("npm", [...args, ...own], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...(inImage() ? { PATH: "/usr/local/bin:/usr/bin:/bin" } : {}), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" }, signal: o.signal });
      const keep = (d: Buffer) => {
        out = (out + d.toString()).slice(-8000);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      let timedOut = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          child.kill("SIGTERM");
        },
        Math.max(0, deadline - Date.now()),
      );
      let settled = false;
      const done = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, out, ...(timedOut ? { timedOut } : {}) });
      };
      child.on("error", (e) => {
        out += `\n${e.message}`;
        done(null);
      });
      child.on("close", done);
    });
  return (async () => {
    let r: RunResult = { code: 0, out: "" };
    try {
      for (const args of steps) {
        r = await one(args, r.out);
        if (r.code !== 0) break;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return r;
  })();
}

/**
 * The steps that download (or update) a builder into `prefix`: the package and what it needs, with no install script
 * run (npm 11 runs a dependency's even outside --allow-scripts, with a warning); then, for Claude Code and OpenCode,
 * that one package's own (it fetches the binary for this machine), and no other's, with no links made again (the
 * install made them): in the image it runs in a sandbox that may write only that package's folder (rebuildJail).
 */
export function installSteps(name: CliAgentName, prefix: string): string[][] {
  const { pkg, scripts } = PACKAGES[name];
  return [["install", "--global", "--prefix", prefix, "--ignore-scripts", "--bin-links=false", `${pkg}@latest`], ...(scripts ? [["rebuild", "--global", "--prefix", prefix, "--bin-links=false", `--allow-scripts=${pkg}`, pkg]] : [])];
}

/** The npm registry downloads come from: npm's default, or the one set for the container (npm_config_registry). */
const registryHost = (env: NodeJS.ProcessEnv = process.env) => {
  try {
    return new URL(env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY ?? "https://registry.npmjs.org/").host;
  } catch {
    return "registry.npmjs.org";
  }
};

/** Why a download failed, in npm's own words where it gave them, short. */
export function failedWhy(r: RunResult, env: NodeJS.ProcessEnv = process.env): string {
  if (r.timedOut) return `it took longer than ${FETCH_TIMEOUT_MS / 60_000} minutes`;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|network/i.test(r.out)) return `the npm registry (${registryHost(env)}) can't be reached from this container: check its network`;
  if (/ENOSPC/.test(r.out)) return "the builders' volume is full";
  const lines = r.out
    .split("\n")
    .map((l) => l.replace(/^npm (ERR!|error)\s*/, "").trim())
    .filter((l) => l && !/^(A complete log|Log files|\d{4}-\d\d-\d\dT)/.test(l));
  const last = lines.slice(-2).join(" ");
  return (last || `npm stopped (exit ${r.code ?? "killed"})`).slice(0, 300);
}

/** The version a download left, from its package.json; undefined when it isn't there. */
export function installedVersion(prefix: string, name: CliAgentName): string | undefined {
  try {
    const v = JSON.parse(readFileSync(join(prefix, "lib", "node_modules", PACKAGES[name].pkg, "package.json"), "utf8")).version;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

export interface BuilderFetcher {
  /** The last download's state for a builder, or undefined when none ran since Hewn started. */
  status(name: CliAgentName): FetchState | undefined;
  /** Download it (again): one at a time, after any running. Resolves with the outcome. */
  fetch(name: CliAgentName): Promise<FetchState>;
  /** Update every builder downloaded before, when nothing runs (`busy`): what changed goes to the log. False when it waited for a build: try again soon. */
  update(busy: () => boolean): Promise<boolean>;
  /** Resolves once no download or update runs (of `name`'s, when named): a build or an intake waits for its builder's. */
  settled(name?: CliAgentName): Promise<void>;
  /** A download or an update runs or waits to (of `name`'s, when named): a build or an intake that starts now says it waits. */
  busy(name?: CliAgentName): boolean;
  /** Hewn stops: npm, if it runs, is stopped too. */
  stop(): void;
}

export function builderFetcher(o: {
  prefix: string;
  log: (line: string) => void;
  run?: (steps: string[][], signal: AbortSignal) => Promise<RunResult>;
  /** For tests: the rename that moves a package in (a failed one puts the one before back). */
  rename?: (from: string, to: string) => void;
}): BuilderFetcher {
  const stopped = new AbortController();
  // A volume from before (or one something wrote to): its bin folder back to the builders' commands alone.
  try {
    linkBuilders(o.prefix);
  } catch (e) {
    o.log(`builder: linking the builders' commands failed: ${(e as Error).message}`);
  }
  const run = o.run ?? ((steps, signal) => npmRun(steps, { signal }));
  const states = new Map<CliAgentName, FetchState>();
  let chain: Promise<unknown> = Promise.resolve();
  /**
   * What makes a builder busy: its download, from when it's asked for (before that it isn't there to run), and any
   * install of it, a download or an update, while it runs. An update queued while a first download waited reinstalls
   * that builder too, so it's counted then, not by what was installed when the update was queued.
   */
  const asked = new Map<CliAgentName, Promise<unknown>>();
  const installing = new Map<CliAgentName, Promise<unknown>>();
  const queue = <T>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job, job);
    chain = next.catch(() => {});
    return next;
  };
  const busyWith = (name: CliAgentName) => asked.has(name) || installing.has(name);
  const stage = stagePrefix(o.prefix);
  /** The package made in the stage, moved into the prefix in place of the one there (the same volume: renames). */
  const place = (name: CliAgentName) => {
    const rel = join("lib", "node_modules", PACKAGES[name].pkg);
    const to = join(o.prefix, rel);
    const old = `${to}.old`;
    mkdirSync(dirname(to), { recursive: true });
    rmSync(old, { recursive: true, force: true });
    const had = existsSync(to);
    const rename = o.rename ?? renameSync;
    if (had) rename(to, old);
    try {
      rename(join(stage, rel), to);
    } catch (e) {
      // The one there before goes back: a move that fails leaves the builder as it was.
      if (had) rename(old, to);
      throw e;
    }
    rmSync(old, { recursive: true, force: true });
  };
  const install = (name: CliAgentName, why: "fetch" | "update"): Promise<FetchState> => {
    const p = installOne(name, why).finally(() => installing.delete(name));
    installing.set(name, p);
    return p;
  };
  const installOne = async (name: CliAgentName, why: "fetch" | "update"): Promise<FetchState> => {
    const before = installedVersion(o.prefix, name);
    if (why === "fetch") states.set(name, { state: "fetching" });
    // Made in the stage, and moved in only once every step worked: the one there before stays until then.
    rmSync(stage, { recursive: true, force: true });
    // npm that can't even start (no room for its folder in /tmp) is a failed download too, never an unhandled error.
    let r = await run(installSteps(name, stage), stopped.signal).catch((e): RunResult => ({ code: null, out: (e as Error).message }));
    if (r.code === 0 && installedVersion(stage, name)) {
      try {
        place(name);
      } catch (e) {
        r = { code: null, out: (e as Error).message };
      }
    } else if (r.code === 0) r = { code: r.code, out: `${r.out}\nnpm installed no ${PACKAGES[name].pkg}` };
    rmSync(stage, { recursive: true, force: true });
    try {
      linkBuilders(o.prefix);
    } catch (e) {
      o.log(`builder: linking the builders' commands failed: ${(e as Error).message}`);
    }
    const version = installedVersion(o.prefix, name);
    if (r.code === 0 && version) {
      if (why === "fetch") o.log(`builder: downloaded ${PACKAGES[name].pkg} ${version}`);
      else if (version !== before) o.log(`builder: updated ${PACKAGES[name].pkg} from ${before} to ${version}`);
      const s: FetchState = { state: "done", version };
      states.set(name, s);
      return s;
    }
    const s: FetchState = { state: "failed", why: failedWhy(r) };
    o.log(`builder: ${why === "fetch" ? "downloading" : "updating"} ${PACKAGES[name].pkg} failed: ${s.why}`);
    // An update that fails leaves the one installed before in place, untouched: still usable, so not shown as failed.
    if (why === "fetch" || !before) states.set(name, s);
    return s;
  };
  return {
    status: (name) => states.get(name),
    fetch: (name) => {
      if (states.get(name)?.state !== "fetching") states.set(name, { state: "fetching" });
      const p = queue(() => install(name, "fetch"));
      const mine = p.catch(() => {});
      asked.set(name, mine);
      void mine.then(() => asked.get(name) === mine && asked.delete(name));
      return p;
    },
    update: (busy) =>
      queue(async () => {
        for (const name of Object.keys(PACKAGES) as CliAgentName[]) {
          if (!installedVersion(o.prefix, name)) continue;
          if (busy()) {
            o.log("builder: updates wait, a build or an intake runs");
            return false;
          }
          await install(name, "update");
        }
        return true;
      }),
    settled: async (name) => {
      if (!name) return void (await chain);
      // A download asked for again, or an update that reaches it after its download: wait for each in turn.
      while (busyWith(name)) await Promise.all([asked.get(name), installing.get(name)]).catch(() => {});
    },
    busy: (name) => (name ? busyWith(name) : asked.size > 0 || installing.size > 0),
    stop: () => stopped.abort(),
  };
}

/**
 * Builds and intakes, around the fetcher: each is counted while it runs (an update waits for none to run), and one whose
 * builder (`name`) is downloading or updating waits for it first, and says so (`onWait`). Another builder's download
 * doesn't hold it up.
 */
export function builderGate(fetcher?: Pick<BuilderFetcher, "busy" | "settled">) {
  let runs = 0;
  return {
    /** A build or an intake runs, or waits to. */
    running: () => runs > 0,
    async run<T>(name: string, body: () => Promise<T>, onWait?: (line: string) => void): Promise<T> {
      // Counted while it waits too, so an update queued behind a running download doesn't start under it.
      runs++;
      try {
        // Only Hewn's own three (not a name like "constructor", which `in` would find on any object).
        if (fetcher && Object.hasOwn(PACKAGES, name) && fetcher.busy(name as CliAgentName)) {
          onWait?.(`Waiting for ${PACKAGES[name as CliAgentName].label} to finish downloading or updating`);
          await fetcher.settled(name as CliAgentName);
        }
        return await body();
      } finally {
        runs--;
      }
    },
  };
}
