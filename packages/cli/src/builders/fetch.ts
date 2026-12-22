// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's Docker image carries no builder (docs/docker.md): the one the owner picks is downloaded from its publisher's
// npm package into the builders' volume (HEWN_BUILDER_HOME/cli, on the image's PATH), and kept current. One download at
// a time; an update never runs while a build or an intake does, and one that starts meanwhile waits for it. Outside
// the image nothing here runs.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliAgentName } from "./cli-agents.ts";

/** In Hewn's Docker image, which sets both. */
export const inImage = (env: NodeJS.ProcessEnv = process.env) => env.HEWN_CONTAINER === "docker" && !!env.HEWN_BUILDER_HOME;

/** Where downloaded builders go: npm's global layout (bin/, lib/node_modules/) in the builders' volume. */
export const fetchPrefix = (env: NodeJS.ProcessEnv = process.env) => join(env.HEWN_BUILDER_HOME!, "cli");

/**
 * Each builder's package on npm, as its publisher ships it, and whether its own install script runs: Claude Code's and
 * OpenCode's fetch their binary for this machine there. Only that package's script, never a dependency's.
 */
export const PACKAGES: Record<CliAgentName, { pkg: string; scripts: boolean }> = {
  claude: { pkg: "@anthropic-ai/claude-code", scripts: true },
  codex: { pkg: "@openai/codex", scripts: false },
  opencode: { pkg: "opencode-ai", scripts: true },
};

/** The commands that sign a downloaded builder in, run on the machine that runs Docker (the web shows them to copy). */
export const DOCKER_SIGN_IN: Record<CliAgentName, string> = {
  claude: "docker compose exec hewn hewn builder sign-in claude",
  // Codex's browser sign-in answers on a port inside the container, which the browser can't reach: its device code can.
  codex: "docker compose exec -u hewn hewn codex login --device-auth",
  opencode: "docker compose exec -u hewn hewn opencode auth login",
};

export type FetchState = { state: "fetching" } | { state: "failed"; why: string } | { state: "done"; version: string };

export interface RunResult {
  code: number | null;
  out: string;
  timedOut?: boolean;
}

export const FETCH_TIMEOUT_MS = 15 * 60_000;

/**
 * npm, as the builders' downloads run it: each step in turn, until one fails. npm reads no settings file of the volume's
 * (its user's ~/.npmrc, the prefix's etc/npmrc: empty ones of its own instead) and keeps a cache of its own, removed
 * after. The container's environment (npm_config_registry) still applies.
 */
export function npmRun(steps: string[][], timeoutMs = FETCH_TIMEOUT_MS): Promise<RunResult> {
  const dir = mkdtempSync(join(tmpdir(), "hewn-npm-"));
  const own = ["--userconfig", join(dir, "user-npmrc"), "--globalconfig", join(dir, "global-npmrc"), "--cache", join(dir, "cache")];
  writeFileSync(join(dir, "user-npmrc"), "");
  writeFileSync(join(dir, "global-npmrc"), "");
  const deadline = Date.now() + timeoutMs;
  const one = (args: string[], out: string): Promise<RunResult> =>
    new Promise((resolve) => {
      const child = spawn("npm", [...args, ...own], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" } });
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
 * that one package's own (it fetches the binary for this machine), and no other's.
 */
export function installSteps(name: CliAgentName, prefix: string): string[][] {
  const { pkg, scripts } = PACKAGES[name];
  return [["install", "--global", "--prefix", prefix, "--ignore-scripts", `${pkg}@latest`], ...(scripts ? [["rebuild", "--global", "--prefix", prefix, `--allow-scripts=${pkg}`, pkg]] : [])];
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
  /** Update every builder downloaded before, when nothing runs (`busy`): what changed goes to the log. */
  update(busy: () => boolean): Promise<void>;
  /** Resolves once no download or update runs: a build or an intake waits for it before it starts. */
  settled(): Promise<void>;
}

export function builderFetcher(o: { prefix: string; log: (line: string) => void; run?: (steps: string[][]) => Promise<RunResult> }): BuilderFetcher {
  const run = o.run ?? ((steps) => npmRun(steps));
  const states = new Map<CliAgentName, FetchState>();
  let chain: Promise<unknown> = Promise.resolve();
  const queue = <T>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job, job);
    chain = next.catch(() => {});
    return next;
  };
  const install = async (name: CliAgentName, why: "fetch" | "update"): Promise<FetchState> => {
    const before = installedVersion(o.prefix, name);
    if (why === "fetch") states.set(name, { state: "fetching" });
    const r = await run(installSteps(name, o.prefix));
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
    // An update that fails leaves the one installed in place: still usable, so not shown as failed.
    if (why === "fetch" || !before) states.set(name, s);
    return s;
  };
  return {
    status: (name) => states.get(name),
    fetch: (name) => {
      if (states.get(name)?.state !== "fetching") states.set(name, { state: "fetching" });
      return queue(() => install(name, "fetch"));
    },
    update: (busy) =>
      queue(async () => {
        for (const name of Object.keys(PACKAGES) as CliAgentName[]) {
          if (!installedVersion(o.prefix, name)) continue;
          if (busy()) return o.log("builder: updates wait, a build or an intake runs");
          await install(name, "update");
        }
      }),
    settled: () => chain.then(() => {}),
  };
}
