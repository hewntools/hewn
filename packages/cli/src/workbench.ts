// SPDX-License-Identifier: AGPL-3.0-or-later
// The Workbench port on the local machine: workspaces are directories, builders are local CLIs
// (optionally OS-sandboxed), bundles are built with esbuild. Used by the Node host and by the
// supervisor on behalf of the workerd host.
import { spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { scratchDir } from "./scratch.ts";
import { carriedOnAppNames, MANIFEST_FILE, manifestPath, OLD_MANIFEST_FILE } from "@hewntools/core/manifest-names.ts";
import { basename, dirname, join, relative, sep } from "node:path";
import { build as esbuild, type Plugin } from "esbuild";
import type { CapabilityBuilder } from "./builders/types.ts";
import { CLI_AGENTS } from "./builders/cli-agents.ts";
import { forgetSession } from "./builders/cli.ts";
import { removeOldClaudeHomes } from "./builders/sign-in.ts";
import { CHECK_DIR, writeInside } from "./builders/check.ts";
import { builderTools, realFolder, spawnRun, stopRun, wrapBuilder } from "./builders/sandbox.ts";
import { INSIDE_MAX_BYTES, readInside } from "./inside.ts";
import { dependencyProblems } from "@hewntools/core/bundle.ts";
import { ARTEFACTS, isArtefact } from "@hewntools/core/files.ts";
import type { Advisory, Audit, BuildJob, Files, VisualCheckArgs, VisualCheckResult, Workbench } from "@hewntools/core/ports.ts";
import type { VisualCheck } from "./visual.ts";

export interface LocalWorkbenchOptions {
  /** Where workspaces (<root>/<buildId>/) and transcripts (<root>/<buildId>.log) live. */
  root: string;
  /** Named builders ("claude", "codex", or test builders). "copy:<dir>" is always available. */
  builders: Record<string, CapabilityBuilder> | (() => Record<string, CapabilityBuilder>);
  /** Confine builders (Seatbelt / bubblewrap): this is the platform home they may not read. Unset = unconfined. */
  confineTo?: () => string | undefined;
  visualCheck?: VisualCheck;
  /** How long a builder may go with no activity before it's stopped and resumed (ms), read for each build. Unset, or undefined: the builder's default. */
  builderIdleMs?: () => number | undefined;
  /** How long a carry-over waits for a stopped build's builder to exit (ms; default STOP_WAIT_MS). */
  stopWaitMs?: number;
}

/** How long a retry carrying on from a stopped build waits for that build's builder to exit. */
export const STOP_WAIT_MS = 10_000;

/** Files of a directory as a map, artefacts (node_modules …) excluded; `skip`: paths (files or folders) not to read either. */
export function readTree(dir: string, skip: (rel: string) => boolean = () => false): Files {
  realFolder(dir);
  const out: Files = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(dir, p);
      if (isArtefact(rel) || skip(rel)) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[rel] = new Uint8Array(readFileSync(p));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

export function writeTree(dir: string, files: Files) {
  for (const [p, b] of Object.entries(files)) {
    const target = join(dir, p);
    if (!target.startsWith(dir + "/")) throw new Error(`bad path ${p}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, b);
  }
}

/** Not copied for a check: its own scratch folder and the screenshots it wrote (neither is part of a version). */
const notChecked = (rel: string) => [CHECK_DIR, "screenshots"].some((d) => rel === d || rel.startsWith(`${d}/`));

/** The biggest single file a workspace copy takes (a bigger one is left out: no version holds one). */
const COPY_FILE_MAX_BYTES = 16 << 20;

/**
 * Run inside the builder's sandbox: the workspace's files as JSON on stdout (base64), with no links,
 * no artefacts and nothing `notChecked`. Reading with the builder's own eyes, a link swapped in
 * mid-copy reaches only what the builder could read itself.
 */
const COPIER = `const fs = require("node:fs"), path = require("node:path");
const [root, artefacts, skipped] = process.argv.slice(1).map((a, i) => (i ? new Set(JSON.parse(a)) : a));
const out = {};
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    const rel = path.relative(root, p);
    if (artefacts.has(e.name) || skipped.has(rel.split(path.sep)[0])) continue;
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) try {
      // Never waiting on what took the file's place (a pipe), nor following a link: a regular file only.
      const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
      try { const st = fs.fstatSync(fd); if (st.isFile() && st.size <= ${COPY_FILE_MAX_BYTES}) out[rel] = fs.readFileSync(fd).toString("base64"); } finally { fs.closeSync(fd); }
    } catch {}
  }
};
walk(root);
process.stdout.write(JSON.stringify(out));`;

/** How long copying a workspace through the builder's sandbox may take, and the most its output may be (base64). */
const COPY_TIMEOUT_MS = 120_000;
const COPY_MAX_BYTES = INSIDE_MAX_BYTES;

/** A confined builder's workspace, read through its sandbox (COPIER). */
function readConfined(workspace: string, platformRoot: string): Promise<Files> {
  const { command, args } = wrapBuilder(process.execPath, ["-e", COPIER, workspace, JSON.stringify([...ARTEFACTS]), JSON.stringify([CHECK_DIR, "screenshots"])], { workspace, platformRoot, ownState: [], denyKeychain: true, ...builderTools(undefined) });
  return new Promise((resolve, reject) => {
    const child = spawnRun(command, args, { cwd: workspace, stdio: ["ignore", "pipe", "pipe"] });
    // A copy that never ends (something in the workspace holding it up) is given up on.
    const timer = setTimeout(() => stopRun(child, "SIGKILL"), COPY_TIMEOUT_MS);
    child.once("exit", () => clearTimeout(timer));
    const out: Buffer[] = [];
    let err = "";
    let size = 0;
    child.stdout!.on("data", (d: Buffer) => {
      // A workspace too big to copy (64 MB) is given up on: no version is that big.
      if ((size += d.length) > COPY_MAX_BYTES) return stopRun(child, "SIGKILL");
      out.push(d);
    });
    child.stderr!.on("data", (d) => (err = (err + d).slice(-2000)));
    child.on("error", reject);
    // Its output read whole first ('close', after the streams end), then parsed.
    child.on("close", (code) => {
      if (size > COPY_MAX_BYTES) return reject(new Error("couldn't copy the workspace to check it: too big"));
      if (code !== 0) return reject(new Error(`couldn't copy the workspace to check it${err.trim() ? `: ${err.trim().split("\n").at(-1)}` : ""}`));
      try {
        const files: Files = {};
        for (const [p, b] of Object.entries(JSON.parse(Buffer.concat(out).toString("utf8")) as Record<string, string>)) if (typeof b === "string") files[p] = new Uint8Array(Buffer.from(b, "base64"));
        resolve(files);
      } catch (e) {
        reject(e as Error);
      }
    });
  });
}

/** A builder that copies a directory into the workspace (`hewn install <dir>`). */
export const copyBuilder = (from: string): CapabilityBuilder => ({
  name: `copy:${from}`,
  build: async (job) => {
    // app.json, or capability.json (its name before 0.5.0); both is refused, saying so.
    // REMOVED IN 0.6.0: "(or capability.json …)" in the message (manifest-names.ts); the check stays.
    if (!manifestPath((p) => existsSync(join(from, p)), from)) throw Object.assign(new Error(`${from} has no ${MANIFEST_FILE} (or ${OLD_MANIFEST_FILE}, its name before 0.5.0)`), { unavailable: true });
    // Keep BUILDER.md and BRIEF.md; replace everything else with the source.
    for (const e of readdirSync(job.workspace)) if (e !== "BUILDER.md" && e !== "BRIEF.md") rmSync(join(job.workspace, e), { recursive: true, force: true });
    cpSync(from, job.workspace, { recursive: true, filter: (src) => !isArtefact(relative(from, src)) });
  },
});

/** What npm reads from a project before it installs: its settings (only the root's `.npmrc`), package.json and lockfiles. */
const NPM_READS = [".npmrc", "package.json", "package-lock.json", "npm-shrinkwrap.json"];

/**
 * npm runs on the machine itself, not in the builder's sandbox: it doesn't start unless every
 * dependency comes from the npm registry and the tool carries no npm settings (an `.npmrc` could
 * name the `git` npm runs). Validation refuses these first, with the reason; this is the last line.
 *
 * That check reads only the tool's own package.json and lockfile, so npm itself is held to the
 * registry too: a tarball URL (a lockfile's, or a dependency's own dependency) goes to the
 * registry whatever host it names (`--replace-registry-host=always`), git never runs
 * (`--git=false`: a dependency's own `git+ssh:` dependency would be cloned with the owner's keys,
 * into the folder the bundle reads), and a package npm took from this machine's disk fails the install.
 */
function npmInstall(cwd: string): Promise<string[]> {
  const problems = npmProblems(cwd);
  if (problems.length) return Promise.reject(new Error(`npm won't run for this app: ${problems.join("; ")}`));
  return new Promise((resolve, reject) => {
    const out: string[] = [];
    const child = spawn("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--git=false", "--replace-registry-host=always"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => out.push(String(d)));
    child.stderr.on("data", (d) => out.push(String(d)));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(`npm install failed: ${out.join("").slice(-800)}`));
      const local = fromDisk(cwd);
      if (!local.length) return resolve(["dependencies installed (npm)"]);
      rmSync(join(cwd, "node_modules"), { recursive: true, force: true });
      reject(new Error(`npm took ${local.join(", ")} from this machine's disk; the dependencies of an app (and theirs) come from the npm registry only`));
    });
  });
}

/** How long npm's advisory lookup may take before the advisories count as not checked. */
export const AUDIT_MS = 30_000;
const SEVERITIES: Advisory["severity"][] = ["info", "low", "moderate", "high", "critical"];

/** Why npm mustn't run in a folder: what it reads there breaks the rules (dependencyProblems). */
function npmProblems(cwd: string): string[] {
  const files: Files = {};
  for (const p of NPM_READS) if (existsSync(join(cwd, p))) files[p] = new Uint8Array(readFileSync(join(cwd, p)));
  return dependencyProblems(files);
}

/**
 * npm's advisories on what a tool's dependencies installed (not its devDependencies: they aren't bundled), as
 * `npm audit` reads them from the registry: whoever installed them (npm here, or the builder in its sandbox), npm's
 * own record of node_modules (`node_modules/.package-lock.json`), else the tool's lockfile. npm runs in a folder of
 * its own holding only package.json and that lockfile, with no npm settings at all (none of the tool's, none of the
 * owner's: no ~/.npmrc, no npm_config_* but the registry and cache), so nothing a tool writes, even after the checks,
 * can point it anywhere or have it send a token; it runs nothing of the packages'. Bounded at `ms`.
 */
export async function npmAudit(cwd: string, ms = AUDIT_MS): Promise<Audit> {
  const lock = [join(cwd, "node_modules", ".package-lock.json"), join(cwd, "npm-shrinkwrap.json"), join(cwd, "package-lock.json")].find(existsSync);
  if (!lock) return { unchecked: "there's no lockfile to check them by" };
  const dir = mkdtempSync(join(scratchDir(), "hewn-audit-"));
  try {
    const pkg = readFileSync(join(cwd, "package.json"));
    if (dependencyProblems({ "package.json": new Uint8Array(pkg) }).length) return { unchecked: "npm won't run for this app" };
    writeFileSync(join(dir, "package.json"), pkg);
    writeFileSync(join(dir, "package-lock.json"), readFileSync(lock));
    writeFileSync(join(dir, "user.npmrc"), "");
    writeFileSync(join(dir, "global.npmrc"), "");
    return await runAudit(dir, ms);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The environment npm audits in: the owner's, without npm's own settings but where the registry is and the cache. */
const auditEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_/i.test(k) || /^npm_config_(registry|cache)$/i.test(k)));

/** `npm audit` in `dir`, its own process group, stopped (and its children) when it runs past `ms`. */
function runAudit(dir: string, ms: number): Promise<Audit> {
  return new Promise((resolve) => {
    const out: string[] = [];
    const child = spawn("npm", ["audit", "--json", "--omit=dev", "--loglevel=error", `--userconfig=${join(dir, "user.npmrc")}`, `--globalconfig=${join(dir, "global.npmrc")}`], { cwd: dir, env: auditEnv(), detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const group = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // gone already
      }
    };
    let done = false;
    const end = (a: Audit) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(a);
    };
    const timer = setTimeout(() => {
      group("SIGTERM");
      setTimeout(() => group("SIGKILL"), 2000).unref();
      end({ unchecked: "npm's registry didn't answer in time" });
    }, ms);
    child.stdout.on("data", (d) => out.push(String(d)));
    child.once("error", () => end({ unchecked: "npm didn't run" }));
    // It exits 1 when it found something: the report says what.
    child.once("close", () => end(auditOf(out.join(""))));
  });
}

/** One advisory npm reported, as it says it. */
type Via = { source?: unknown; name?: unknown; title?: unknown; url?: unknown; severity?: unknown; range?: unknown };

/**
 * `npm audit --json`'s report as advisories, each once (a package listed only for depending on another names that
 * one's), each naming the direct dependency that pulls it in when it isn't one itself. No report: why, from npm's
 * error (the registry out of reach or answering an error, no lockfile), else that npm couldn't check them.
 */
export function auditOf(json: string): Audit {
  let report: { vulnerabilities?: Record<string, { name?: string; via?: unknown[]; effects?: unknown[]; isDirect?: boolean }>; error?: { code?: unknown }; statusCode?: unknown; message?: unknown };
  try {
    report = JSON.parse(json);
  } catch {
    return { unchecked: "npm's answer couldn't be read" };
  }
  if (!report?.vulnerabilities || typeof report.vulnerabilities !== "object") {
    const code = String(report?.error?.code ?? "");
    const said = `${code} ${String(report?.message ?? "")}`;
    if (typeof report?.statusCode === "number") return { unchecked: `npm's registry answered ${report.statusCode}` };
    if (/ENOLOCK/.test(said)) return { unchecked: "there's no lockfile to check them by" };
    if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|request to .* failed/i.test(said)) return { unchecked: "npm's registry couldn't be reached" };
    return { unchecked: "npm couldn't check them" };
  }
  const vulns = report.vulnerabilities;
  /** The direct dependencies that pull `name` in (it's one itself: none). */
  const pulledBy = (name: string): string[] => {
    const out = new Set<string>();
    const seen = new Set<string>([name]);
    for (let next = [name]; next.length; ) {
      const now = next;
      next = [];
      for (const n of now)
        for (const e of vulns[n]?.effects ?? []) {
          if (typeof e !== "string" || seen.has(e)) continue;
          seen.add(e);
          if (vulns[e]?.isDirect) out.add(e);
          else next.push(e);
        }
    }
    return [...out];
  };
  const seen = new Set<unknown>();
  const found: Advisory[] = [];
  for (const [name, v] of Object.entries(vulns)) {
    for (const via of v?.via ?? []) {
      if (!via || typeof via !== "object") continue;
      const a = via as Via;
      const key = a.source ?? a.url ?? `${String(a.name)}:${String(a.title)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pkg = typeof a.name === "string" ? a.name : name;
      const through = vulns[pkg]?.isDirect === false ? pulledBy(pkg) : [];
      found.push({
        name: pkg,
        // A severity npm didn't name is taken at its worst.
        severity: SEVERITIES.includes(a.severity as Advisory["severity"]) ? (a.severity as Advisory["severity"]) : "high",
        title: typeof a.title === "string" && a.title ? a.title.slice(0, 160) : "a known vulnerability",
        ...(typeof a.url === "string" ? { url: a.url.slice(0, 300) } : {}),
        ...(typeof a.range === "string" && a.range ? { range: a.range.slice(0, 100) } : {}),
        ...(through.length ? { through } : {}),
      });
    }
  }
  return { found };
}

/**
 * What npm just installed from this machine's disk rather than fetched: a dependency's own
 * `file:` dependency (a tarball unpacked into node_modules, where the bundle reads) or a link.
 * Read from the lockfile npm keeps in node_modules; one that doesn't read counts as all of it. An
 * entry without `resolved` was fetched (npm can be set to leave registry URLs out).
 */
function fromDisk(cwd: string): string[] {
  let lock: { packages?: Record<string, { resolved?: string; link?: boolean; inBundle?: boolean }> };
  try {
    lock = JSON.parse(readFileSync(join(cwd, "node_modules", ".package-lock.json"), "utf8"));
  } catch {
    return ["its dependencies (npm's own lockfile didn't read)"];
  }
  const out: string[] = [];
  for (const [path, e] of Object.entries(lock.packages ?? {})) {
    // Bundled inside a fetched package's tarball, it came with that package.
    if (!path || e.inBundle) continue;
    if (e.link || (e.resolved !== undefined && !/^https?:\/\//.test(e.resolved))) out.push(`${path.replace(/^.*node_modules\//, "")}${e.resolved ? ` (${e.resolved})` : ""}`);
  }
  return out;
}

/** Marks the resolve call `insideWorkspace` makes itself, so it doesn't check its own lookup. */
const CHECKING = Symbol("inside-workspace");

/**
 * Keeps a bundle to the workspace's own files: an import that resolves (links followed) outside it
 * is refused, and so is an import attribute other than `type: "json"` (`with { type: "text" }`
 * would inline any file as a string). Without it, a tool's code (a builder's, or a shared file's)
 * could pull the machine's files into its bundle: Hewn's own settings, a key, `~/.ssh`. Its
 * `node_modules` is inside it, so npm dependencies bundle as before.
 */
function insideWorkspace(ws: string): Plugin {
  const root = realpathSync(ws);
  return {
    name: "inside-workspace",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === CHECKING) return undefined;
        const attrs = Object.entries(args.with ?? {});
        if (attrs.some(([k, v]) => k !== "type" || v !== "json")) return { errors: [{ text: `import "${args.path}" with { ${attrs.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")} }: an app may import JSON with { type: "json" }, nothing else` }] };
        const r = await build.resolve(args.path, { kind: args.kind, importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, with: args.with, pluginData: CHECKING });
        if (r.errors.length) return { errors: r.errors };
        if (!r.external && r.namespace === "file") {
          let real = "";
          try {
            real = realpathSync(r.path);
          } catch {
            // Not there: refused below, as outside.
          }
          if (real !== root && !real.startsWith(root + sep)) return { errors: [{ text: `"${args.path}" is outside the files of the app: the code of an app may only import its own files and its npm dependencies` }] };
        }
        return { path: r.path, external: r.external, namespace: r.namespace, sideEffects: r.sideEffects, suffix: r.suffix, pluginData: r.pluginData };
      });
    },
  };
}

/** Bundle a workspace's src/index.ts (+ npm dependencies) into one ESM module for the isolate runtime. */
export async function bundleWorkspace(ws: string): Promise<{ js: string; log: string[]; audit?: Audit }> {
  const log: string[] = [];
  const entry = ["src/index.ts", "src/index.js"].map((p) => join(ws, p)).find(existsSync);
  if (!entry) throw new Error("src/index.ts is missing");
  const pkgPath = join(ws, "package.json");
  let audit: Audit | undefined;
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (Object.keys(pkg.dependencies ?? {}).length) {
      if (!existsSync(join(ws, "node_modules"))) log.push(...(await npmInstall(ws)));
      // Whoever installed them (npm here, or the builder in its sandbox), what's bundled is what's audited.
      audit = await npmAudit(ws);
    }
  }
  const result = await esbuild({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    conditions: ["workerd", "worker", "browser", "import", "default"],
    mainFields: ["module", "main"],
    external: ["node:*", "cloudflare:*"],
    logLevel: "silent",
    absWorkingDir: ws,
    plugins: [insideWorkspace(ws)],
  }).catch((e: { errors?: { text: string; location?: { file: string; line: number } }[] }) => {
    throw new Error((e.errors ?? []).map((x) => `${x.location ? `${x.location.file}:${x.location.line}: ` : ""}${x.text}`).join("; ") || String(e));
  });
  const js = result.outputFiles[0].text;
  log.push(`bundled src/index.ts (${Math.round(js.length / 1024)} KB)`);
  return { js, log, ...(audit ? { audit } : {}) };
}

/**
 * What a run that never finished (Hewn stopped or crashed) left: the talks' homes (a copy of a login among them) and
 * workspaces, and validation's and checks' copies of a build. Removed when the workbench starts: nothing runs then.
 */
function removeLeftovers(buildsRoot: string) {
  // Hewn's own layout only (<home>/builds): never what sits beside a workbench put anywhere else.
  if (basename(buildsRoot) !== "builds") return;
  const home = dirname(buildsRoot);
  rmSync(join(home, "intake-runs"), { recursive: true, force: true });
  const homes = join(home, "builder-home");
  if (existsSync(homes)) for (const e of readdirSync(homes)) if (e.startsWith("intake-")) rmSync(join(homes, e), { recursive: true, force: true });
  for (const e of readdirSync(buildsRoot, { withFileTypes: true })) if (e.isDirectory() && /-(validate|check)$/.test(e.name)) rmSync(join(buildsRoot, e.name), { recursive: true, force: true });
}

export function localWorkbench(opts: LocalWorkbenchOptions): Workbench {
  const ws = (buildId: string) => join(opts.root, buildId);
  const transcript = (buildId: string) => join(opts.root, `${buildId}.log`);
  const builders = () => (typeof opts.builders === "function" ? opts.builders() : opts.builders);
  mkdirSync(opts.root, { recursive: true });
  removeOldClaudeHomes(dirname(opts.root));
  removeLeftovers(opts.root);
  /** Build → its builder's run here, settled once the builder has exited (a Stop doesn't wait for that). */
  const runs = new Map<string, Promise<void>>();
  /**
   * A stopped build is marked cancelled at once and its builder told to stop, but the builder exits in its own time: a
   * retry carrying on from it waits for that (up to `stopWaitMs`), so the workspace isn't copied while the builder still
   * writes to it. After that it carries on from the workspace as it is.
   */
  const waitForExit = async (buildId: string) => {
    const run = runs.get(buildId);
    if (!run) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run, new Promise<void>((r) => (timer = setTimeout(r, opts.stopWaitMs ?? STOP_WAIT_MS)))]);
    clearTimeout(timer);
  };
  /**
   * Copy a build's workspace into a new one (`to`), with `overlay` written over it: read with the builder's own
   * eyes when it's confined (a link it left can't reach out), into a fresh folder only Hewn writes (writeTree keeps
   * every path inside it).
   */
  const copyWorkspace = async (from: string, to: string, overlay: Files = {}, move?: (files: Files) => Files) => {
    const root = opts.confineTo?.();
    const read = root ? await readConfined(ws(from), root) : readTree(ws(from), notChecked);
    const files = move ? move(read) : read;
    rmSync(ws(to), { recursive: true, force: true });
    mkdirSync(ws(to), { recursive: true });
    writeTree(ws(to), { ...files, ...overlay });
  };

  return {
    async open(buildId, files) {
      rmSync(ws(buildId), { recursive: true, force: true });
      mkdirSync(ws(buildId), { recursive: true });
      writeTree(ws(buildId), files);
    },
    async read(buildId) {
      return readTree(ws(buildId));
    },
    snapshot: (buildId, to) => copyWorkspace(buildId, to),
    async carryOver(from, to, overlay) {
      await waitForExit(from);
      if (!existsSync(ws(from))) return false;
      // On the app names, as a change's new workspace opens (toAppNames): a workspace kept from before 0.5.0 holds
      // capability.json, and BUILDER.md now says app.json. REMOVED IN 0.6.0 (manifest-names.ts): carriedOnAppNames; the line stays without it.
      await copyWorkspace(from, to, overlay, carriedOnAppNames);
      return true;
    },
    async writeFolder(buildId, folder, files) {
      // One folder at the workspace's top, by its plain name: nothing else is ever removed.
      if (!/^[A-Za-z0-9_-]+$/.test(folder)) throw new Error(`bad folder ${JSON.stringify(folder)}`);
      // The builder may have made the folder (or put a link there): gone first, then written only inside the workspace.
      realFolder(ws(buildId));
      rmSync(join(ws(buildId), folder), { recursive: true, force: true });
      for (const [p, b] of Object.entries(files)) {
        if (!p.startsWith(`${folder}/`)) throw new Error(`${p} isn't in ${folder}/`);
        writeInside(ws(buildId), p, b);
      }
    },
    async file(buildId, path) {
      // A regular file inside the workspace only: never a link, a pipe (which would block) or one too big.
      const b = readInside(ws(buildId), path);
      return b && new Uint8Array(b);
    },
    async remove(buildId) {
      // What its builder kept between attempts (the session: in Claude Code's home on this Hewn, Codex's and OpenCode's HOME per build), then the workspace.
      for (const a of Object.values(CLI_AGENTS)) a.forget(dirname(opts.root), buildId, ws(buildId));
      forgetSession(buildId);
      rmSync(ws(buildId), { recursive: true, force: true });
    },
    async build(job: BuildJob, hooks) {
      // "keep": the workspace is already the candidate (an install from given files, an owner's edit); "bundle": a tool installed from a file; "submitted": files a client handed over.
      if (job.builder === "keep" || job.builder === "bundle" || job.builder === "submitted") return;
      const builder = job.builder.startsWith("copy:") ? copyBuilder(job.builder.slice("copy:".length)) : builders()[job.builder];
      if (!builder) throw Object.assign(new Error(`unknown builder '${job.builder}'`), { unavailable: true });
      const run = builder.build({
        buildId: job.buildId,
        capabilityId: job.capabilityId,
        kind: job.kind,
        workspace: ws(job.buildId),
        attempt: job.attempt,
        ...(job.retryOf ? { retryOf: job.retryOf } : {}),
        feedback: job.feedback,
        logPath: transcript(job.buildId),
        builderName: job.builder,
        platformRoot: opts.confineTo?.(),
        signal: hooks.signal,
        onActivity: hooks.onActivity,
        ...(job.model ? { model: job.model } : {}),
        ...(job.effort ? { effort: job.effort } : {}),
        ...(job.apiKey ? { apiKey: job.apiKey } : {}),
        onModel: hooks.onModel,
        onCharge: hooks.onCharge,
        ...(hooks.onCheck ? { check: hooks.onCheck } : {}),
        ...(job.pass ? { pass: job.pass } : {}),
        ...(opts.builderIdleMs?.() ? { idleMs: opts.builderIdleMs()! } : {}),
        ...(job.carriesOn ? { carriesOn: job.carriesOn } : {}),
      });
      const ended = run.then(
        () => {},
        () => {},
      );
      runs.set(job.buildId, ended);
      try {
        await run;
      } finally {
        if (runs.get(job.buildId) === ended) runs.delete(job.buildId);
      }
    },
    async bundle(buildId) {
      return bundleWorkspace(ws(buildId));
    },
    async note(buildId, line) {
      appendFileSync(transcript(buildId), line + "\n");
    },
    async transcript(buildId) {
      return existsSync(transcript(buildId)) ? readFileSync(transcript(buildId), "utf8") : undefined;
    },
    async removeTranscript(buildId) {
      for (const f of [transcript(buildId), transcript(buildId).replace(/\.log$/, ".jsonl")]) rmSync(f, { force: true });
    },
    ...(opts.visualCheck
      ? {
          async visualCheck(buildId: string, args: VisualCheckArgs): Promise<VisualCheckResult> {
            const r = await opts.visualCheck!({ uiDir: join(ws(buildId), "ui"), manifest: args.manifest, invoke: args.invoke, ...(args.widgets ? { widgets: args.widgets } : {}), ...(args.measure ? { measure: true } : {}) });
            return {
              skipped: r.skipped,
              errors: r.errors,
              screenshot: r.screenshot ? new Uint8Array(r.screenshot) : undefined,
              screenshotDark: r.screenshotDark ? new Uint8Array(r.screenshotDark) : undefined,
              ...(r.shots ? { shots: r.shots.map((s) => ({ name: s.name, png: new Uint8Array(s.png) })) } : {}),
              ...(r.defects ? { defects: r.defects } : {}),
              ...(r.notes ? { notes: r.notes } : {}),
            };
          },
        }
      : {}),
  };
}
