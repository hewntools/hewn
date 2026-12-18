// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, constants, copyFileSync, createWriteStream, existsSync, type FSWatcher, lstatSync, mkdirSync, opendirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { createInterface } from "node:readline";
import { homedir, platform } from "node:os";
import { scratchDir } from "../scratch.ts";
import { dirname, join } from "node:path";
import { EFFORT } from "@hewntools/core/build-models.ts";
import { isArtefact } from "@hewntools/core/files.ts";
import { claudeActivity, codexActivity, opencodeActivity, USED_TOOL } from "./activity.ts";
import { MODEL_REJECTED, modelRejectReason, noteModelFailure, noteModelRan } from "./models.ts";
import { OPENCODE_NO_UPDATE, opencodeUserDirs } from "./opencode-dirs.ts";
import { readInside, realFolders, removeInside, writeNew } from "../inside.ts";
import { type BuilderSandboxOptions, builderSandboxAvailable, builderTools, realFolder, runEgress, spawnRun, stopRun, wrapBuilder } from "./sandbox.ts";
import { CHECK_CLIENT_TIMEOUT_MS, CHECK_SERVER_NAME, type CheckServer, openCheck } from "./check.ts";
import { startGate, toolsRefused } from "./tool-gate.ts";
import type { BuildJob, CapabilityBuilder } from "./types.ts";
import { claudeAuthRefused, claudeCaches, claudeCachesIn, type ClaudeRun, claudeRunIn, claudeSessionsDir, claudeSignInHome } from "./sign-in.ts";

export { claudeCaches };

export function builderPrompt(job: BuildJob): string {
  const lines = [
    `You are a builder for Hewn, a personal capability platform. Build ${job.buildId} (${job.kind} of capability '${job.capabilityId}').`,
    `Your current directory is the build workspace. Read BUILDER.md, the request, then BRIEF.md, all of it (in parts, if your reader cuts it short), before you write anything: it is the implementation contract, how to build for Hewn. Implement the request in place.`,
    `Only change files inside this directory. Do not try to start, call or promote anything on the platform. When the candidate is complete, stop. The platform validates it automatically.`,
  ];
  // Read the context that determines identity first; retries and passes keep the candidate's icon.
  if (job.kind === "create" && job.attempt === 1 && !job.retryOf && !job.pass && !job.carriesOn) lines.push(`After reading BUILDER.md, BRIEF.md, and any OWNERS_WORDS.md and OTHER_TOOLS.md, write ui/icon.svg and set "hue" in capability.json as your first implementation changes (see "Icon" in BRIEF.md): the owner's Home shows the icon while you build.`);
  // A pass on a candidate already built (a fresh session: it couldn't resume the one that built it).
  if (job.pass) lines.push(`\nThe candidate in this workspace is built and passed validation: don't start over. Read BUILDER.md for the request and BRIEF.md for the contract, then do this ${job.pass.name} pass on it:\n\n${job.pass.request}`);
  // A retry carrying on from a failed build: its work is here (BUILDER.md says why it failed, if asked to fix that).
  if (job.carriesOn === "held" && job.attempt === 1) lines.push(`\nThis build carries on from work that waits for the owner's review: the workspace holds it, its icon and hue too. Look at what's there before you write anything, make the change BUILDER.md asks for to it, and keep the rest.`);
  else if (job.carriesOn && job.attempt === 1) lines.push(`\nThis build carries on from an earlier build of the same request that ${job.carriesOn === "stopped" ? "the owner stopped before it finished" : "didn't finish"}: the workspace holds its work. Look at what's there before you write anything, and carry on from it rather than starting over.`);
  if (job.feedback) {
    lines.push(`\nAttempt ${job.attempt}. The previous candidate FAILED platform validation:\n\n${job.feedback}\n\nFix the candidate.`);
  }
  // Stopped for no activity with no session to resume: its work is in the workspace.
  if (job.resumedAfterIdle) lines.push(`\nHewn stopped an earlier run of this attempt after ${minutesText(job.idleMs ?? BUILDER_IDLE_MS)} with no activity. The workspace holds what it did: carry on from there rather than starting over.`);
  // Stopped on its sign-in with no session to resume: likewise.
  if (job.resumedAfterSignIn) lines.push(`\nAn earlier run of this attempt stopped when its sign-in did. The workspace holds what it did: carry on from there rather than starting over.`);
  return lines.join("\n");
}

/** For a resumed session that may not have read the brief: read it now. */
const BRIEF_IF_NOT_READ = "If you haven't read all of BRIEF.md, read it before you change anything.";

/**
 * A later attempt in the resumed session: the builder has read the brief and written the candidate;
 * only the failure is new. Or a pass on the candidate that validated: what the pass asks.
 */
export function resumePrompt(job: BuildJob): string {
  // Stopped for no activity within this attempt: carry on, whatever it had been asked.
  if (job.resumedAfterIdle) return `Hewn stopped your previous run after ${minutesText(job.idleMs ?? BUILDER_IDLE_MS)} with no activity, before it finished. Carry on in place: the workspace is as you left it, with the request in BUILDER.md and the contract in BRIEF.md. ${BRIEF_IF_NOT_READ} Only change files inside this directory. When it's complete, stop.`;
  // Its sign-in stopped working mid-run (renewed meanwhile): carry on, whatever it had been asked.
  if (job.resumedAfterSignIn) return `Your previous run stopped when its sign-in did, before it finished; it works again now. Carry on where you were: the workspace is as you left it, with the request in BUILDER.md and the contract in BRIEF.md. ${BRIEF_IF_NOT_READ} Only change files inside this directory. When it's complete, stop.`;
  if (job.pass && !job.feedback) return `${job.pass.request}\n\n${BRIEF_IF_NOT_READ} Only change files inside this directory. When it's complete, stop.`;
  // The previous run stopped (crashed, timed out) before the platform could validate anything.
  if (!job.feedback) return `Attempt ${job.attempt}. Your previous run stopped before it finished. Carry on in place: the workspace is as you left it, with the request in BUILDER.md and the contract in BRIEF.md. ${BRIEF_IF_NOT_READ} Only change files inside this directory. When it's complete, stop.`;
  return `Attempt ${job.attempt}. The platform validated your candidate and it FAILED:\n\n${job.feedback ?? ""}\n\nFix the candidate in place: the workspace is as you left it, with the request in BUILDER.md and the contract in BRIEF.md. ${BRIEF_IF_NOT_READ} Only change files inside this directory. When it's complete, stop.`;
}

/**
 * The sessions of builds this process ran, per builder: a later attempt resumes the first one's
 * (brief read, candidate written) with the failure, instead of starting over. In memory only: after
 * a restart the next attempt starts fresh.
 */
const sessions = { claude: new Map<string, string>(), codex: new Map<string, string>(), opencode: new Map<string, string>() };
export const noteSession = (builder: keyof typeof sessions, buildId: string, id: string) => void sessions[builder].set(buildId, id);
/** The session a later attempt can resume, when this process ran an earlier one. */
export const sessionOf = (builder: keyof typeof sessions, job: Pick<BuildJob, "buildId" | "attempt">): string | undefined => (job.attempt > 1 ? sessions[builder].get(job.buildId) : undefined);
export const forgetSession = (buildId: string) => Object.values(sessions).forEach((m) => m.delete(buildId));

type Formatter = (event: any, cwd: string) => string | null;

const stamp = () => new Date().toTimeString().slice(0, 8);

/**
 * Run a headless coding-agent CLI in the workspace. Its JSON event stream is formatted into
 * readable activity lines in job.logPath; raw events are kept in <logPath without .log>.jsonl.
 */
interface Confine {
  ownState: string[];
  denyKeychain: boolean;
  /** Ports on this machine the builder may reach (a local model server's). */
  allowLoopback?: number[];
  /** Folders it shares with your own copy of the builder (`BuilderSandboxOptions.shared`). */
  shared?: string[];
  /** What it may start and read besides the system's (`BuilderSandboxOptions.tools`, `installs`). */
  tools?: string[];
  installs?: string[];
  /** The only tools the CLI may say it has at its start (Claude Code's `init` event): any other stops the run there. */
  startTools?: string[];
  /** Claude Code's home on this Hewn and the Keychain for its login (`BuilderSandboxOptions`). */
  claudeHome?: BuilderSandboxOptions["claudeHome"];
  claudeKeychain?: string;
  /** When the copy of your sign-in the run got runs out (ms): a run failing on its sign-in after that says so. */
  signInUntil?: number;
  /** Whether your sign-in has been renewed since the run got its copy (that copy then stops working). */
  signInRenewed?: () => boolean;
}

/**
 * What a builder's environment keeps: the basics, its own model and login settings (the providers'
 * API keys OpenCode reads from the environment among them), proxies and CAs. Not the rest of yours
 * (tokens), and not OpenCode's own config variables: the run gets its own.
 */
const BUILDER_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|TZ|TMPDIR|LC_\w+|(ANTHROPIC|CLAUDE|OPENAI|CODEX)_\w+|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$/;
/** The other providers' keys OpenCode reads from the environment: its run only, no other builder's. */
export const OPENCODE_PROVIDER_ENV = /^((OPENROUTER|GEMINI|GOOGLE_GENERATIVE_AI|XAI|GROQ|MISTRAL|DEEPSEEK|OPENCODE)_API_KEY|OLLAMA_HOST)$/;
/** Git in any builder run reads none of this machine's or your own git config and attributes. */
const GIT_GUARD = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1" };
export const builderEnv = (env: NodeJS.ProcessEnv = process.env, also?: RegExp): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => BUILDER_ENV.test(k) || (also?.test(k) ?? false))), ...GIT_GUARD });
/** Where Claude Code's and OpenCode's runs find a git repository: nowhere (they need none, and have no shell to want one). */
export const NO_GIT_DIR = "/nonexistent/hewn-no-git";

/** A run's own temp folder, in its own state (made, and left to go with that state). */
export const runTemp = (own: string) => {
  const t = join(own, "tmp");
  mkdirSync(t, { recursive: true, mode: 0o700 });
  return t;
};
/** A run's temp folder for every way a CLI asks (Claude Code's own variable: else /tmp, which a run can't write). */
export const runTempEnv = (own: string) => {
  const t = runTemp(own);
  return { TMPDIR: t, CLAUDE_CODE_TMPDIR: t };
};

/** How long a builder may go with no activity (no output, no file change in its workspace) before it's stopped, unless platform.json says otherwise. */
export const BUILDER_IDLE_MS = 15 * 60_000;

/** "15 minutes", "1 minute". */
const minutesText = (ms: number) => {
  const n = Math.max(1, Math.round(ms / 60_000));
  return `${n} minute${n === 1 ? "" : "s"}`;
};

/**
 * Whether a file in the workspace was written at or after `since`: the idle stop's last look, for writes a watch hasn't
 * told of yet (macOS's FSEvents delivers late under load, and elsewhere a folder made after the run started isn't
 * watched). A bounded walk (4 folders down, 5,000 entries, read one at a time) past dot folders, links and what a build
 * never keeps; dot files count, as the watch's do. A time ahead of now (a file copied from a clock that runs fast) isn't
 * a write: it would put the stop off until then. On a file system that keeps times to the second, a write in the same
 * second as `since`, after it, can get a time before it and be missed: the run is resumed, as for any idle stop.
 */
export function writtenSince(workspace: string, since: number): boolean {
  const now = Date.now();
  let seen = 0;
  const walk = (dir: string, depth: number): boolean => {
    // Not a link (swapped in since it was listed). One swapped in between this look and the open below is followed:
    // the gap left, for one folder, and all it can tell is whether the stop is put off.
    if (dir && lstatSync(join(workspace, dir)).isSymbolicLink()) return false;
    const d = opendirSync(join(workspace, dir));
    try {
      for (let e = d.readSync(); e; e = d.readSync()) {
        if (++seen > 5000) return false;
        const rel = join(dir, e.name);
        if (isArtefact(rel)) continue;
        try {
          if (e.isDirectory() ? !e.name.startsWith(".") && depth < 4 && walk(rel, depth + 1) : e.isFile() && within(lstatSync(join(workspace, rel)).mtimeMs, since, now)) return true;
        } catch {
          // Gone meanwhile: nothing written there to tell.
        }
      }
      return false;
    } finally {
      d.closeSync();
    }
  };
  try {
    return walk("", 0);
  } catch {
    return false;
  }
}
const within = (t: number, since: number, now: number) => t >= since && t <= now;

/**
 * Watch a workspace for files written, calling `changed` with a path inside it. macOS watches the whole tree
 * cheaply; elsewhere a recursive watch walks the tree (a node_modules too) and holds a watch per file, so only
 * the workspace's own folders are watched, as they are when the run starts. No watching at all: output alone counts.
 */
function watchWorkspace(workspace: string, changed: (file: string | null) => void): FSWatcher[] {
  const out: FSWatcher[] = [];
  const add = (dir: string, recursive: boolean) => {
    try {
      const w = watch(join(workspace, dir), { recursive }, (_event, file) => changed(file ? join(dir, file) : null));
      w.on("error", () => w.close());
      out.push(w);
    } catch {
      // Not watchable: its output still counts.
    }
  };
  if (platform() === "darwin") add("", true);
  else {
    const walk = (dir: string, depth: number) => {
      add(dir, false);
      if (depth >= 3 || out.length >= 200) return;
      for (const e of readdirSync(join(workspace, dir), { withFileTypes: true })) {
        const rel = join(dir, e.name);
        if (e.isDirectory() && !e.name.startsWith(".") && !isArtefact(rel)) walk(rel, depth + 1);
      }
    };
    try {
      walk("", 0);
    } catch {
      // A folder gone meanwhile: what's watched so far will do.
    }
  }
  return out;
}

/**
 * Run the CLI until it ends. It is stopped only after the job's `idleMs` with no activity: nothing on its output and no
 * file changed in the workspace (a hung run: a prompt it can't answer, a dead network call). That rejects with
 * `idle`, and `active` says whether the run did anything at all before it went quiet.
 */
export async function runCli(command: string, args: string[], job: BuildJob, format: Formatter, confine: Confine, env: NodeJS.ProcessEnv = builderEnv(), onEvent?: (event: any) => unknown, quietStartMs?: number): Promise<void> {
  const idleMs = job.idleMs ?? BUILDER_IDLE_MS;
  const write = (line: string) => appendFileSync(job.logPath, `${stamp()} ${line}\n`);
  write(`===== attempt ${job.attempt}${job.pass ? `, the ${job.pass.name} pass` : ""}: ${command}${job.platformRoot ? " (sandboxed)" : ""} =====`);
  let net: { egress?: string; done: () => void; why?: string } = { done: () => {} };
  if (job.platformRoot) {
    // Its way to the internet (Hewn's proxy), closed when the run ends.
    net = await runEgress(confine);
    if (!net.egress && net.why) write(`[platform] ${net.why[0].toUpperCase()}${net.why.slice(1)}.`);
    try {
      ({ command, args } = wrapBuilder(command, args, { workspace: job.workspace, platformRoot: job.platformRoot, ...confine, egress: net.egress }));
    } catch (e) {
      net.done();
      throw e;
    }
    // A temp folder of its own, in its own state: what it makes there (a socket included) stays its own.
    if (confine.ownState[0]) env = { ...env, ...runTempEnv(confine.ownState[0]) };
  }
  let unavailable: string | undefined;
  // Its sign-in stopped working (a line saying so).
  let signInFailed = false;
  // Errors only (stderr, error and failed-result events), never the builder's own words about models.
  let modelRejected: string | undefined;
  // Whether the builder got as far as using its tools. A model that won't run fails at once (before);
  // a resume that fails before has nothing to lose by starting over, after it the workspace may be half-changed.
  let usedTools = false;
  const checkModel = (text: string) => job.model && !usedTools && !modelRejected && MODEL_REJECTED.test(text) && (modelRejected = text.trim().slice(0, 300));
  return new Promise((resolve, reject) => {
    // Stopped before this run started (between an idle stop and its resume): don't start it.
    if (job.signal?.aborted) return (net.done(), reject(Object.assign(new Error("cancelled"), { cancelled: true })));
    const raw = createWriteStream(job.logPath.replace(/\.log$/, ".jsonl"), { flags: "a" });
    const child = spawnRun(command, args, { cwd: job.workspace, env, stdio: ["ignore", "pipe", "pipe"] });
    // The tools it says it has at its start, checked (`startTools`): one beyond them, or nothing said first, stops it there.
    const gate = confine.startTools ? startGate(confine.startTools, (refused) => (refused && write(`! ${toolsRefused(job.builderName ?? command, gate!.verdict()).message}`), stopRun(child))) : undefined;
    // A CLI that never says anything (OpenCode has been seen stuck before its first event): stop it early, with a reason.
    let stalled = false;
    let quiet = quietStartMs ? setTimeout(() => ((stalled = true), stopRun(child)), quietStartMs) : undefined;
    const spoke = () => (clearTimeout(quiet), (quiet = undefined));
    let idle = false;
    // Whether it did any work: a line of activity (its words, a tool) or a file written; not its start-up events.
    let active = false;
    // A file it writes counts as activity too (a long edit, a write that prints nothing). Only one written
    // since the run started: macOS replays the last moments' events (the workspace being written) to a new watch.
    const started = Date.now();
    let lastSign = started;
    // The same moment on the monotonic clock the timers run on: how long it's been quiet, whatever the wall clock does.
    let lastSignAt = performance.now();
    // The run is over: a stop deferred to the next turn does nothing then.
    let ended = false;
    // On a loaded machine the timer can fire late, before the output already waiting is read (timers run before I/O):
    // it gives that output a turn first, and a sign of life read then has put it off. A file written since the last
    // sign, that its watch hasn't told of yet, puts it off too (hewn #329).
    // Not quiet that long after all (a sign of life read meanwhile, or a timer a moment early by the wall clock):
    // it waits out the rest.
    const stopIdle = () =>
      setImmediate(() => {
        if (ended) return;
        const quietFor = performance.now() - lastSignAt;
        if (quietFor < idleMs) return void (clearTimeout(idleTimer), (idleTimer = setTimeout(stopIdle, idleMs - quietFor)));
        if (writtenSince(job.workspace, lastSign)) busy(true);
        else ((idle = true), stopRun(child));
      });
    // Never before the quiet start's own stop, which says better what happened.
    let idleTimer = setTimeout(stopIdle, Math.max(idleMs, quietStartMs ?? 0));
    /** Any sign of life puts the idle stop off; `work` also counts as having done something. */
    function busy(work = false) {
      if (work) active = true;
      lastSign = Date.now();
      lastSignAt = performance.now();
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopIdle, idleMs);
    }
    const changed = (file: string | null) => {
      try {
        if (file && statSync(join(job.workspace, file)).mtimeMs >= started) busy(true);
      } catch {
        // Gone, or not a path in the workspace: nothing to tell.
      }
    };
    const watchers = watchWorkspace(job.workspace, changed);
    createInterface({ input: child.stdout! }).on("line", (line) => {
      spoke();
      busy();
      raw.write(line + "\n");
      let activity: string | null;
      try {
        const event = JSON.parse(line);
        // Claude Code names the model it runs on first (a family resolves to a full name).
        if (event?.type === "system" && event.subtype === "init" && typeof event.model === "string") job.onModel?.(event.model);
        // Refused: nothing it does after counts, or reaches you.
        if (gate && !gate.event(event)) return;
        if (event?.type === "error" || event?.type === "turn.failed" || (event?.type === "result" && event.is_error)) {
          checkModel(JSON.stringify(event));
          // Its own error, not the model's words: the last one says whether it stopped on its sign-in.
          signInFailed = SIGN_IN_FAILED.test(JSON.stringify(event));
        }
        // Its runner's say: "stop" ends it (its sign-in or key refused: retrying for minutes won't help).
        if (onEvent?.(event) === "stop") stopRun(child);
        activity = format(event, job.workspace);
      } catch {
        // A line that isn't an event, before it has said its tools: as much a start Hewn can't check.
        if (gate && !gate.event({ type: "unparsed" })) return;
        activity = line.trim() || null;
      }
      if (!activity) return;
      busy(true);
      if (USED_TOOL.test(activity)) usedTools = true;
      if (!unavailable && UNAVAILABLE.test(activity)) unavailable = activity.replace(/^\S+\s/, "");
      for (const l of activity.split("\n")) write(l);
      job.onActivity?.(activity.split("\n").at(-1)!);
    });
    createInterface({ input: child.stderr! }).on("line", (line) => {
      if (!line.trim()) return;
      spoke();
      busy();
      if (!unavailable && UNAVAILABLE.test(line)) unavailable = line.trim();
      // The CLI's own words.
      if (SIGN_IN_FAILED.test(line)) signInFailed = true;
      checkModel(line);
      write(`! ${line}`);
    });
    const cancel = () => stopRun(child);
    const done = () => ((ended = true), clearTimeout(idleTimer), watchers.forEach((w) => w.close()), spoke());
    job.signal?.addEventListener("abort", cancel, { once: true });
    child.once("error", (e) => (done(), net.done(), reject(e)));
    child.once("close", (code, signal) => {
      done();
      net.done();
      // Its temp folder emptied (its processes are gone by now: spawnRun), never following a link.
      if (job.platformRoot && confine.ownState[0]) removeInside(confine.ownState[0], join(confine.ownState[0], "tmp"));
      job.signal?.removeEventListener("abort", cancel);
      if (job.signal?.aborted) return reject(Object.assign(new Error("cancelled"), { cancelled: true }));
      raw.end();
      // Stopped by the check, or ended well without saying its tools: refused. One that failed first failed for its own reason.
      if (gate && (gate.stopped() || (code === 0 && gate.verdict().length))) reject(toolsRefused(job.builderName ?? command, gate.verdict()));
      // Its own error first, then stopped there (or ending well after it): its failure, in its words.
      else if (gate?.failed() !== undefined && !unavailable) reject(Object.assign(new Error(`${command} couldn't start: ${gate.failed()!.slice(0, 300)}`), { usedTools }));
      else if (code === 0 && gate?.failed() === undefined) resolve();
      else if (idle && !stalled) reject(Object.assign(new Error(`no activity for ${minutesText(idleMs)}`), { idle: true, active, usedTools }));
      else if (stalled) reject(Object.assign(new Error(`${command} said nothing for ${minutesText(quietStartMs!)}, so Hewn stopped it (it never started); try again`), { usedTools }));
      else if (modelRejected) reject(Object.assign(new Error(modelRejected), { modelRejected: true }));
      else if (unavailable && (signInFailed || (confine.signInUntil !== undefined && Date.now() >= confine.signInUntil))) reject(signInStopped(job.builderName ?? "the builder CLI", confine));
      else if (unavailable) reject(Object.assign(new Error(`${unavailable} (log in to ${job.builderName ?? "the builder CLI"}, or choose another builder in Settings › AI)`), { unavailable: true }));
      else reject(Object.assign(new Error(`${command} exited with ${signal ?? code} (see ${job.logPath})`), { usedTools }));
    });
  });
}

/**
 * A run's copy of your sign-in stopped working mid-run. When yours has been renewed since (your own Claude Code renews
 * it, which ends the copy) `signInRenewed`: the build carries on with a fresh copy (`withResume`). Otherwise it ends,
 * saying what happened and what to do (`signIn`: the build's end says it in these words).
 */
export function signInStopped(cli: string, confine: Pick<Confine, "signInRenewed">, o = { what: "this build ran", again: "retry the build" }): Error {
  let renewed = false;
  try {
    renewed = confine.signInRenewed?.() ?? false;
  } catch {
    // Can't tell: not renewed.
  }
  if (renewed) return Object.assign(new Error(`${cli}'s sign-in was renewed while ${o.what}, so the copy it had stopped working; carrying on with the current one`), { unavailable: true, signIn: true, signInRenewed: true, cli });
  return Object.assign(new Error(`${cli}'s sign-in was renewed or ended while ${o.what}, and Hewn couldn't get a fresh copy: use ${cli} once to sign in, then ${o.again}`), { unavailable: true, signIn: true, cli });
}

/** How long OpenCode gets to say its first word (its model list, then a step): a run stuck before that is stopped. */
export const OPENCODE_QUIET_START_MS = 3 * 60_000;

/**
 * Run with the asked-for model. If the CLI won't run it (retired, misspelled, not on this account),
 * the build stops at once and says so: the owner picks another; nothing is built on a model they
 * didn't choose.
 */
export async function withModelCheck(agent: string, job: BuildJob, run: (job: BuildJob) => Promise<void>): Promise<void> {
  try {
    await run(job);
    if (job.model) noteModelRan(agent, job.model);
  } catch (e) {
    if (!(e as { modelRejected?: boolean }).modelRejected || !job.model) throw e;
    const reason = modelRejectReason((e as Error).message);
    noteModelFailure(agent, job.model, reason);
    throw Object.assign(new Error(modelUnavailableText(job.model, reason)), { modelUnavailable: true });
  }
}

/**
 * What the owner reads when a model can't run: the CLI's reason, and for OpenCode's free tier
 * (`opencode/…`) why the list offered it anyway.
 */
export const modelUnavailableText = (model: string, reason?: string) =>
  `${model} isn't available${reason ? ` (${reason})` : ""}. Pick another model (in the chat box or Settings › AI).${model.startsWith("opencode/") && !/doesn't list/.test(reason ?? "") ? " OpenCode's free tier changes which models it serves, and its list can lag behind; Hewn's lists mark the ones that failed lately." : ""}`;

/** `--model` / `--effort` for Claude Code. */
export const claudeModelArgs = (m: { model?: string; effort?: string }) => [...(m.model ? ["--model", m.model] : []), ...(m.effort ? ["--effort", m.effort] : [])];
/** `-m` / reasoning effort for Codex. */
export const codexModelArgs = (m: { model?: string; effort?: string }) => [...(m.model ? ["-m", m.model] : []), ...(m.effort && EFFORT.test(m.effort) ? ["-c", `model_reasoning_effort="${m.effort}"`] : [])];
/** `-m provider/model` / `--variant` (the model's named reasoning levels) for OpenCode. */
export const opencodeModelArgs = (m: { model?: string; effort?: string }) => [...(m.model ? ["-m", m.model] : []), ...(m.effort && EFFORT.test(m.effort) ? ["--variant", m.effort] : [])];

/**
 * Builder output meaning its sign-in stopped working: revoked (your own Claude Code or Codex renewed it meanwhile, which
 * ends the copy a run has), expired or refused. Not a key's or a quota's.
 */
export const SIGN_IN_FAILED = /failed to authenticate|oauth token|token (has )?(been )?(revoked|expired)|token_(revoked|expired)|invalid_grant|authentication_error|unauthorized|\b401\b|ProviderAuthError|not authenticated|couldn't verify your sign-in/i;

/** Builder output meaning "retrying won't help": not logged in, revoked token, no quota, no key for the provider. */
export const UNAVAILABLE = /failed to authenticate|not logged in|please (run \/login|log in)|oauth token|invalid api key|unauthorized|401|usage limit|quota exceeded|ProviderAuthError|no (api key|credentials?) (found|configured|set)|not authenticated/i;

/**
 * What an OpenCode run may do, in `OPENCODE_CONFIG_CONTENT`, which OpenCode merges last (a project config isn't read at
 * all: `OPENCODE_DISABLE_PROJECT_CONFIG`). An allow-list: every tool is refused, then the ones a run gets are named, so
 * a tool a later OpenCode adds, or a plugin's or an MCP server's, stays refused until Hewn names it. `*` comes first:
 * OpenCode goes by the last rule that matches, and an allow before it would be undone. After the allows, the tools
 * a run must never get are refused by name too: a value merged last replaces one a config file loaded earlier set, though
 * the file's key keeps its place (`opencodeHome` also removes such files before each run). The builder: read, edit and
 * write (both `edit`; so is `apply_patch`, which GPT models get instead), glob, grep, and `check` (`opencodeCheck`). The
 * intake: read, glob, grep, and fetch web pages to check what the owner mentions. The intake reading a tool someone
 * shared: nothing at all (its code is in the prompt, and nothing in that code may send it to the web). Questions are
 * refused (the run can't answer them), and so is a path outside the workspace (`external_directory`), but for the
 * folder of OpenCode's own long tool output, which OpenCode allows after every rule. `doom_loop` isn't a tool: the
 * same call repeated goes on rather than waiting for an answer.
 */
export interface OpencodeRules {
  permission: Record<string, string>;
}
/** Never a run's, whatever else changes: refused by name after the allows. */
const NEVER = ["bash", "shell", "task", "skill", "question", "lsp", "websearch", "todowrite", "list", "patch", "external_directory"];
const only = (allowed: string[], refused: string[]): Record<string, string> => ({
  "*": "deny",
  ...Object.fromEntries(allowed.map((n) => [n, "allow"])),
  ...Object.fromEntries([...NEVER, ...refused].map((n) => [n, "deny"])),
});
export const OPENCODE_BUILDER_RULES: OpencodeRules = { permission: only(["read", "edit", "glob", "grep", "doom_loop"], ["webfetch"]) };
export const OPENCODE_INTAKE_RULES: OpencodeRules = { permission: only(["read", "glob", "grep", "webfetch", "doom_loop"], ["edit"]) };
export const OPENCODE_READER_RULES: OpencodeRules = { permission: only([], ["read", "glob", "grep", "webfetch", "edit"]) };

/** What stays in a run's OpenCode config folder between runs: Hewn's own files. */
const OPENCODE_CONFIG_KEPT = new Set(["opencode.json", "package.json", "package-lock.json", "node_modules"]);

/** Your own OpenCode directories (XDG, honoured for your own home only), where its logins, config and caches live. */
export { opencodeUserDirs };

/** Ports on this machine among a provider config's base URLs: a local model server (Ollama, LM Studio) the run must reach. */
export function loopbackPorts(providers: Record<string, unknown> | undefined): number[] {
  const ports = new Set<number>();
  for (const p of Object.values(providers ?? {})) {
    const url = (p as { options?: { baseURL?: unknown } })?.options?.baseURL;
    if (typeof url !== "string") continue;
    try {
      const u = new URL(url);
      if (["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(u.hostname)) ports.add(Number(u.port) || (u.protocol === "https:" ? 443 : 80));
    } catch {
      // not a URL: nothing to allow
    }
  }
  return [...ports].sort((a, b) => a - b);
}

/** `opencode <args>`, its stdout: asked without a synchronous wait (Hewn's own process keeps serving meanwhile). */
const opencodeSays = (argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }, confine?: BuilderSandboxOptions) => {
  // Asked to run confined, it never runs without its sandbox.
  if (confine && !builderSandboxAvailable().ok) return Promise.reject(new Error("the builders' sandbox isn't available here"));
  const go = (net: { egress?: string; done: () => void }) =>
    new Promise<string>((resolve, reject) => {
      const { command, args } = confine ? wrapBuilder("opencode", argv, { ...confine, egress: net.egress }) : { command: "opencode", args: argv };
      execFile(command, args, { ...o, encoding: "utf8", maxBuffer: 16 << 20 }, (e, out) => (e ? reject(e) : resolve(out)));
    }).finally(net.done);
  return confine ? runEgress(confine).then(go) : go({ done: () => {} });
};
/** OpenCode's model list in a run's home, asked inside the run's sandbox (`opencodeHasModel`'s `list`). */
export const opencodeModelsIn = (env: NodeJS.ProcessEnv, cwd: string, confine: BuilderSandboxOptions) => () => opencodeSays(["models", "--pure"], { cwd, env, timeout: 30_000 }, confine);

/**
 * Your OpenCode's resolved config (`opencode debug config`), read with plugins off and nothing
 * written: its `provider` section is what a run needs to see your custom providers (a local model
 * server, a provider with options). Kept for 10 minutes. Nothing when OpenCode can't say.
 */
let providerCache: { at: number; providers?: Record<string, unknown> } | undefined;
export async function opencodeProviders(read: () => Promise<string> | string = () => opencodeSays(["debug", "config", "--pure"], { cwd: scratchDir(), env: { ...process.env, ...OPENCODE_NO_UPDATE, OPENCODE_DISABLE_PROJECT_CONFIG: "1" }, timeout: 20_000 })): Promise<Record<string, unknown> | undefined> {
  if (providerCache && Date.now() - providerCache.at < 10 * 60_000) return providerCache.providers;
  let providers: Record<string, unknown> | undefined;
  try {
    const cfg = JSON.parse(await read());
    if (cfg && typeof cfg.provider === "object" && cfg.provider && Object.keys(cfg.provider).length) providers = cfg.provider;
  } catch {
    // no OpenCode, or no config: the run sees the providers it's logged in to, and the free ones
  }
  providerCache = { at: Date.now(), providers };
  return providers;
}

/**
 * Whether OpenCode, in the run's own home, lists the model (`opencode models`: its logins, its
 * providers, the free tier). Asked before a run with a chosen model: a model it can't resolve (a
 * misspelling, a provider it isn't signed in to) doesn't fail an `opencode run`, it hangs it (seen
 * on 1.18.18), and the build would wait its whole timeout to say nothing. Can't tell (the command
 * fails): run anyway.
 */
export async function opencodeHasModel(model: string, env: NodeJS.ProcessEnv, cwd: string, list: () => Promise<string> | string = () => opencodeSays(["models", "--pure"], { cwd, env, timeout: 30_000 })): Promise<boolean> {
  try {
    return (await list()).split("\n").map((l) => l.trim()).includes(model);
  } catch {
    return true;
  }
}

/** The error a run with a model OpenCode doesn't list stops with (`withModelCheck` words it for the owner). */
export const opencodeModelRejected = (model: string) => Object.assign(new Error(`model not found: ${model} (not in opencode models)`), { modelRejected: true });

export interface OpencodeHomeOptions {
  /** What the run may do (OPENCODE_BUILDER_RULES or OPENCODE_INTAKE_RULES). */
  rules: OpencodeRules;
  /** Your OpenCode directories (defaults: XDG under your home). */
  yours?: { config: string; data: string; cache: string };
  /** Your custom providers (`provider` in your config), carried over. Default: read from OpenCode. */
  providers?: () => Record<string, unknown> | undefined;
  /** MCP servers the run gets (a build's `check`), with the rules (above a project config). */
  mcp?: Record<string, unknown>;
  /** The model the run uses ("provider/model"): its provider's sign-in must not run out too soon. */
  model?: string;
}

/**
 * OpenCode runs with a HOME of its own (`dir`, one per build or for the intake) and its config, data,
 * cache and state directories under it: none of your config, plugins, skills (~/.agents/skills,
 * ~/.claude/skills), sessions or MCP logins reach it, and nothing it writes reaches yours. It gets
 * your provider logins (auth.json) for the run without their refresh tokens (`opencodeRunLogins`), removed after;
 * your custom providers (a local model server among them) are written into its config, with updates
 * and session sharing off, and the permissions on top as `OPENCODE_CONFIG_CONTENT` (above a project
 * config the builder could write). Its plugin SDK install is copied from yours when it's there (else
 * OpenCode installs it from npm, once per home), with your model list cache. The run can't read
 * ~/.claude's instructions or a project config (`OPENCODE_DISABLE_*`). What else it writes (a
 * build's session, for a later attempt to resume) stays until the dir goes.
 */
export async function opencodeHome(dir: string, o: OpencodeHomeOptions): Promise<{ env: NodeJS.ProcessEnv; dir: string; loopback: number[]; until?: number; renewed: () => boolean; done: () => void }> {
  const yours = o.yours ?? opencodeUserDirs();
  realFolder(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Each a real folder: a link a run left in one's place is removed, never followed.
  const [config, data, cache] = realFolders(dir, "config/opencode", "data/opencode", "cache/opencode", "state");
  // Where OpenCode looks for config, what a run may have left (a build's home is kept between attempts): gone, all but
  // Hewn's own files. A rules file there loads before Hewn's rules, and a permission they don't name would win.
  for (const f of readdirSync(config)) if (!OPENCODE_CONFIG_KEPT.has(f)) removeInside(dir, join(config, f));
  removeInside(dir, join(dir, ".opencode"));
  // Copies that may be big (the SDK is 60 MB in thousands of files): cloned where the file system can (APFS), and never a
  // synchronous wait, which once froze Hewn long enough for its watchdog to restart workerd under a running build.
  const clone = (from: string, to: string) => cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
  // The plugin SDK OpenCode installs into its config dir on every start when missing (from npm, minutes on a slow registry): yours instead.
  if (!existsSync(join(config, "node_modules")) && existsSync(join(yours.config, "node_modules", "@opencode-ai", "plugin"))) {
    for (const f of ["package.json", "package-lock.json", "node_modules"]) if (existsSync(join(yours.config, f))) await clone(join(yours.config, f), join(config, f));
  }
  for (const f of ["models.json", "bin"]) if (!existsSync(join(cache, f)) && existsSync(join(yours.cache, f))) await clone(join(yours.cache, f), join(cache, f));
  const providers = await (o.providers ?? opencodeProviders)();
  writeNew(join(config, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", autoupdate: false, share: "disabled", ...(providers ? { provider: providers } : {}), ...o.rules }, null, 2), 0o644, dir);
  // Your provider logins for the run: copied in, nothing back, gone after (as is the run's copy of your provider config,
  // which may carry keys too; the next attempt writes both again). The run's side never followed: whatever is there is
  // replaced.
  const yourAuth = join(yours.data, "auth.json");
  const runAuth = join(data, "auth.json");
  removeInside(dir, runAuth);
  const givenAuth = existsSync(yourAuth) ? opencodeRunLogins(readFileSync(yourAuth), o.model) : undefined;
  if (givenAuth) writeNew(runAuth, givenAuth, 0o600, dir);
  const until = givenAuth ? opencodeRunUntil(givenAuth, o.model) : undefined;
  // OAuth sign-ins' access tokens, by provider: the run's model's, or (OpenCode's own choice) any but Copilot's (its
  // token turns over as you use OpenCode, and the run keeps the GitHub token that gets a new one).
  const accessOf = (logins: string | undefined): Map<string, string> => {
    try {
      const all = JSON.parse(logins ?? "{}") as Record<string, { type?: string; access?: unknown }>;
      return new Map(Object.entries(all).filter(([p, v]) => v?.type === "oauth" && typeof v.access === "string" && !p.startsWith("github-copilot") && (!o.model || o.model.split("/")[0] === p)).map(([p, v]) => [p, v.access as string]));
    } catch {
      return new Map();
    }
  };
  const gave = accessOf(givenAuth);
  return {
    dir,
    ...(until !== undefined ? { until } : {}),
    loopback: loopbackPorts(providers),
    // Renewed: one it got is there now with another token (signed out isn't renewed). Never throws: it's asked as the run ends.
    renewed: () => {
      try {
        const now = accessOf(readFileSync(yourAuth, "utf8"));
        return [...gave].some(([p, token]) => now.has(p) && now.get(p) !== token);
      } catch {
        return false;
      }
    },
    env: {
      ...builderEnv(process.env, OPENCODE_PROVIDER_ENV),
      GIT_DIR: NO_GIT_DIR,
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
      XDG_CACHE_HOME: join(dir, "cache"),
      XDG_STATE_HOME: join(dir, "state"),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false, share: "disabled", ...o.rules, ...(o.mcp ? { mcp: o.mcp } : {}) }),
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    },
    done: () => {
      removeInside(dir, runAuth);
      if (providers) writeNew(join(config, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", autoupdate: false, share: "disabled", ...o.rules }, null, 2), 0o644, dir);
    },
  };
}

/** An OpenCode run's own folders: its home and the config and data folders in it (none moved or replaced by the run). */
export const opencodeState = (dir: string) => [dir, join(dir, "config", "opencode"), join(dir, "data", "opencode")];

/**
 * Codex runs with its own HOME and CODEX_HOME (`dir`, one per build or per intake) holding your
 * auth.json for the run: none of your skills (~/.agents/skills), global AGENTS.md or config reach
 * it. auth.json (your access token only, `codexRunLogin`) is written before each run and removed when done, nothing
 * copied back; what else Codex wrote there (a build's thread, for a later attempt to resume) stays until the dir goes.
 * `until`: when that access token runs out.
 */
export function codexHome(dir: string): { env: NodeJS.ProcessEnv; dir: string; until?: number; renewed: () => boolean; done: () => void } {
  realFolder(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A run may have left a link or a file in the folder's place: gone, never followed.
  const [codexDir] = realFolders(dir, ".codex");
  const yours = join(homedir(), ".codex", "auth.json");
  const theirs = join(codexDir, "auth.json");
  // The run's side never followed: whatever is there is replaced. It gets your access token only, and nothing comes back.
  removeInside(dir, theirs);
  const given = existsSync(yours) ? codexRunLogin(readFileSync(yours)) : undefined;
  if (given) writeNew(theirs, given, 0o600, dir);
  const exp = given ? jwtClaims(JSON.parse(given).tokens?.access_token)?.exp : undefined;
  const access = (login: string | undefined) => (login ? JSON.parse(login).tokens?.access_token : undefined);
  const gave = access(given);
  return {
    dir,
    ...(typeof exp === "number" ? { until: exp * 1000 } : {}),
    // Yours since renewed: its access token isn't the one the run got.
    renewed: () => {
      try {
        const now = access(readFileSync(yours, "utf8"));
        return typeof gave === "string" && typeof now === "string" && now !== gave;
      } catch {
        return false;
      }
    },
    env: { ...builderEnv(), HOME: dir, CODEX_HOME: codexDir },
    done: () => removeInside(dir, theirs),
  };
}

/** A JWT's claims (unverified: only what the token says). */
const jwtClaims = (token: unknown): Record<string, any> | undefined => {
  if (typeof token !== "string") return undefined;
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
};

/**
 * Below this much time left, a build doesn't start on a copy of your sign-in: it could run out mid-build, and a run
 * can't renew it. Codex's lasts days; Claude Code's hours, renewed only once it has run out, so its margin is shorter.
 */
export const SIGN_IN_LEFT_MS = { codex: 60 * 60_000, opencode: 20 * 60_000 };
/** A build stopped because the sign-in it would get runs out too soon: renewed by using the CLI yourself. */
export const signInRunsOut = (cli: string, ms: number, which = `${cli}'s sign-in`) => Object.assign(new Error(`${which} runs out within ${ms >= 60 * 60_000 ? "the hour" : `${Math.round(ms / 60_000)} minutes`}: use ${cli} yourself once to renew it, then try again.`), { unavailable: true, signIn: true });

/**
 * Your Codex login as a run gets it: its access token (and the id token and account it goes with), never its refresh
 * token, so nothing a run does can renew it or hand back another; marked just refreshed, so Codex doesn't try to. An
 * API-key login gets its key, as before. Throws `signInRunsOut` when the access token has under an hour left.
 */
export function codexRunLogin(mine: Uint8Array, now = Date.now()): string | undefined {
  const login = JSON.parse(Buffer.from(mine).toString("utf8"));
  if (!login?.tokens) return typeof login?.OPENAI_API_KEY === "string" ? JSON.stringify({ OPENAI_API_KEY: login.OPENAI_API_KEY }) : undefined;
  const exp = jwtClaims(login.tokens.access_token)?.exp;
  if (typeof exp !== "number" || exp * 1000 - now < SIGN_IN_LEFT_MS.codex) throw signInRunsOut("Codex", SIGN_IN_LEFT_MS.codex);
  const { id_token, access_token, account_id } = login.tokens;
  // Codex wants the field there; empty, it has nothing to renew with.
  return JSON.stringify({ auth_mode: login.auth_mode, OPENAI_API_KEY: null, tokens: { id_token, access_token, refresh_token: "", account_id }, last_refresh: new Date(now).toISOString() });
}

/**
 * Your OpenCode logins as a run gets them: a provider signed in by OAuth keeps everything but its refresh token (its
 * access token, expiry, account); GitHub Copilot (and Copilot Enterprise) keeps its GitHub token, which it needs to work
 * at all (OpenCode has no shell and no web in a build); a key stays a key. For a run on a named model (`using`,
 * "provider/model"), an OAuth sign-in with under 20 minutes left: its provider's throws `signInRunsOut`, another's isn't
 * given. With OpenCode's own choice of model Hewn can't tell which it needs: all are given (`opencodeRunUntil` says when
 * the first runs out).
 */
export function opencodeRunLogins(mine: Uint8Array, using?: string, now = Date.now()): string {
  const all = JSON.parse(Buffer.from(mine).toString("utf8")) as Record<string, any>;
  const out: Record<string, unknown> = {};
  for (const [provider, v] of Object.entries(all)) {
    if (v?.type !== "oauth" || provider.startsWith("github-copilot")) {
      out[provider] = v;
      continue;
    }
    if (using && typeof v.expires === "number" && v.expires - now < SIGN_IN_LEFT_MS.opencode) {
      if (using.split("/")[0] === provider) throw signInRunsOut("OpenCode", SIGN_IN_LEFT_MS.opencode, `OpenCode's ${provider} sign-in`);
      continue;
    }
    const { refresh: _refresh, ...rest } = v;
    out[provider] = rest;
  }
  return JSON.stringify(out);
}

/**
 * When the OAuth sign-in a run on `using` needs runs out (ms); without a model, the first of them to that had at least
 * `SIGN_IN_LEFT_MS.opencode` left when it started (one run out already, or nearly, isn't what the run is on).
 */
export function opencodeRunUntil(given: string, using?: string, now = Date.now()): number | undefined {
  const all = JSON.parse(given) as Record<string, any>;
  const times = Object.entries(all)
    .filter(([provider, v]) => v?.type === "oauth" && !provider.startsWith("github-copilot") && typeof v.expires === "number" && (using ? using.split("/")[0] === provider : v.expires - now >= SIGN_IN_LEFT_MS.opencode))
    .map(([, v]) => v.expires as number);
  return times.length ? Math.min(...times) : undefined;
}

/**
 * Where a build's builder home lives: Codex's and OpenCode's HOME. One per build, so a build's session (kept there
 * between attempts) is its own: no other build's sandbox can read or edit it. The workbench removes it with the
 * workspace. Claude Code has one home on this Hewn, its sign-in's (`claudeSignInHome`), and a build's sessions there are
 * its own (`claudeSessionsDir`).
 */
export const codexBuildHome = (platformHome: string, buildId: string) => join(platformHome, "builder-home", "codex", buildId);
export const opencodeBuildHome = (platformHome: string, buildId: string) => join(platformHome, "builder-home", "opencode", buildId);

/** Codex, headless. Its own HOME (no user skills, instructions or config); OS sandbox limits writes to the workspace. */
export const codexBuilder: CapabilityBuilder = {
  name: "codex",
  build: (job) => withModelCheck("codex", job, codexRun),
};

/**
 * Codex's arguments for an attempt: fresh, or resuming the build's earlier thread with the failure.
 * Sessions stay on disk in its own home (no --ephemeral), so a thread can be resumed. `exec`'s own
 * options (the sandbox, the project root, the directory) go before `resume`, the shared ones after.
 */
export function codexArgs(job: BuildJob, resume?: string, check?: CheckServer): string[] {
  const shared = ["--ignore-user-config", "--skip-git-repo-check", "--json", ...codexModelArgs(job)];
  const where = [
    // Codex's own sandbox cannot nest inside ours. When the platform confines the
    // builder, ours is the boundary and Codex's commands inherit it.
    "--sandbox", job.platformRoot ? "danger-full-access" : "workspace-write",
    // The workspace is the project root: never walk up looking for other AGENTS.md files.
    "-c", 'project_root_markers=["BUILDER.md"]',
    // Commands without a terminal: the sandbox opens no pseudo-terminal (it couldn't tell a run's own from your others).
    "-c", "features.unified_exec_tty=false",
    // Its `check` tool (no other MCP server: --ignore-user-config), waited on as long as a check takes.
    ...(check
      ? ["-c", `mcp_servers.${CHECK_SERVER_NAME}.command=${JSON.stringify(check.command)}`, "-c", `mcp_servers.${CHECK_SERVER_NAME}.args=${JSON.stringify(check.args)}`, "-c", `mcp_servers.${CHECK_SERVER_NAME}.tool_timeout_sec=${CHECK_CLIENT_TIMEOUT_MS / 1000}`]
      : []),
    "-C", job.workspace,
  ];
  return resume ? ["exec", ...where, "resume", ...shared, resume, resumePrompt(job)] : ["exec", ...shared, ...where, builderPrompt(job)];
}

/**
 * Run an attempt: resuming the earlier session when there is one, else fresh. A resume that fails
 * before the builder used any tool (the session gone, the CLI changed) starts over in the same
 * attempt; one that fails after is a failed attempt like any other (the workspace may be half-changed).
 * A run stopped for no activity resumes its session in the same attempt: that isn't a failure, unless it
 * did nothing at all before it went quiet (then it's hung, and resuming would hang again).
 */
export async function withResume(builder: keyof typeof sessions, job: BuildJob, run: (resume: string | undefined, current: BuildJob) => Promise<void>) {
  const note = (line: string) => (appendFileSync(job.logPath, `${stamp()} ${line}\n`), job.onActivity?.(line));
  const once = async (resume: string | undefined, current: BuildJob) => {
    if (!resume) return run(undefined, current);
    try {
      await run(resume, current);
    } catch (e) {
      const err = e as { usedTools?: boolean; cancelled?: boolean; unavailable?: boolean; modelRejected?: boolean; idle?: boolean };
      if (err.usedTools !== false || err.cancelled || err.unavailable || err.modelRejected || err.idle) throw e;
      forgetSession(job.buildId);
      note("couldn't resume the earlier session; starting over");
      await run(undefined, current);
    }
  };
  let resume = sessionOf(builder, job);
  let current = job;
  // Fresh copies of your sign-in given to this run after it was renewed meanwhile (at most 2: not an attempt).
  let renewed = 0;
  for (;;) {
    try {
      return await once(resume, current);
    } catch (e) {
      const err = e as { idle?: boolean; active?: boolean; signInRenewed?: boolean; message: string };
      if (err.signInRenewed && renewed < 2 && !job.signal?.aborted) {
        renewed++;
        // Its own session, where it stopped, with the copy the next run makes of your current sign-in; told so.
        resume = sessions[builder].get(job.buildId);
        note(`${err.message}${resume ? "" : " (starting again in place)"}`);
        current = { ...job, resumedAfterSignIn: true };
        continue;
      }
      if (err.signInRenewed) throw Object.assign(new Error(`${job.builderName ?? builder}'s sign-in kept being renewed while this build ran: retry the build`), { unavailable: true, signIn: true });
      if (!err.idle || !err.active) throw e;
      if (job.signal?.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
      // Its own session, where it stopped: the prompt says so, not the failure it had already been given.
      resume = sessions[builder].get(job.buildId);
      note(`${err.message}; ${resume ? "resuming" : "starting again in place"}`);
      current = { ...job, resumedAfterIdle: true };
    }
  }
}

async function codexRun(job: BuildJob) {
  // Its own home per build (builds run side by side), kept between attempts for the thread; the login only for a run.
  const home = codexBuildHome(dirname(dirname(job.logPath)), job.buildId);
  await withResume("codex", job, async (resume, current) => {
    const isolated = codexHome(home);
    const check = job.check ? openCheck(job.workspace, job.check) : undefined;
    try {
      await runCli(
        "codex",
        codexArgs(current, resume, check?.server),
        current,
        codexActivity,
        // Codex has a shell: no Keychain. Its auth lives in its own home.
        // Its .codex too: the folder rules keep it from being moved or replaced.
        { ownState: [isolated.dir, join(isolated.dir, ".codex")], denyKeychain: true, signInUntil: isolated.until, signInRenewed: isolated.renewed, ...builderTools("codex", [current.workspace, isolated.dir]) },
        isolated.env,
        // Its thread, for the next attempt to resume.
        (e) => e?.type === "thread.started" && typeof e.thread_id === "string" && noteSession("codex", job.buildId, e.thread_id),
      );
    } finally {
      check?.close();
      isolated.done();
    }
  });
}

/** OpenCode, headless, in a home of its own. File tools only (no shell, no web, no subagents); OS sandbox limits writes to the workspace. */
export const opencodeBuilder: CapabilityBuilder = {
  name: "opencode",
  build: (job) => withModelCheck("opencode", job, opencodeRun),
};

/**
 * OpenCode's arguments for an attempt: fresh, or resuming the build's earlier session (`-s`, kept in
 * its own home's database) with the failure. `--pure`: none of its plugins. `--auto`: approve what the
 * rules don't deny (the run can't ask); the rules are in the environment (see `opencodeHome`).
 */
export function opencodeArgs(job: BuildJob, resume?: string): string[] {
  return ["run", "--format", "json", "--pure", "--auto", ...opencodeModelArgs(job), ...(resume ? ["-s", resume, resumePrompt(job)] : [builderPrompt(job)])];
}

async function opencodeRun(job: BuildJob) {
  // Its own home per build (builds run side by side), kept between attempts for the session; the login only for a run.
  const home = opencodeBuildHome(dirname(dirname(job.logPath)), job.buildId);
  await withResume("opencode", job, async (resume, current) => {
    const check = job.check ? openCheck(job.workspace, job.check) : undefined;
    const isolated = await opencodeHome(home, { ...(check ? opencodeCheck(check.server) : { rules: OPENCODE_BUILDER_RULES }), model: job.model });
    try {
      // Asked from the run's own home, not the workspace (builder-written from the second attempt on).
      if (job.model && !(await opencodeHasModel(job.model, isolated.env, isolated.dir, job.platformRoot ? opencodeModelsIn(isolated.env, isolated.dir, { workspace: isolated.dir, platformRoot: job.platformRoot, ownState: opencodeState(isolated.dir), denyKeychain: true, allowLoopback: isolated.loopback, ...builderTools("opencode") }) : undefined))) throw opencodeModelRejected(job.model);
      await runCli(
        "opencode",
        opencodeArgs(current, resume),
        current,
        opencodeActivity,
        // Its logins come as a file in its own home: no Keychain, none of your ~/.config/opencode. A local model server's port stays open.
        { ownState: opencodeState(isolated.dir), denyKeychain: true, allowLoopback: isolated.loopback, signInUntil: isolated.until, signInRenewed: isolated.renewed, ...builderTools("opencode") },
        isolated.env,
        // Its session (every event names it), for the next attempt to resume.
        (e) => typeof e?.sessionID === "string" && e.sessionID && noteSession("opencode", job.buildId, e.sessionID),
        OPENCODE_QUIET_START_MS,
      );
    } finally {
      check?.close();
      isolated.done();
    }
  });
}

/** OpenCode's rules and MCP servers with `check` offered: its one tool allowed, waited on as long as a check takes. */
export function opencodeCheck(check: CheckServer): { rules: OpencodeRules; mcp: Record<string, unknown> } {
  return {
    rules: { ...OPENCODE_BUILDER_RULES, permission: { ...OPENCODE_BUILDER_RULES.permission, [`${CHECK_SERVER_NAME}_check`]: "allow" } },
    mcp: { [CHECK_SERVER_NAME]: { type: "local", command: [check.command, ...check.args], enabled: true, timeout: CHECK_CLIENT_TIMEOUT_MS } },
  };
}

/** Claude Code, headless, in its own config dir. File tools only, no shell; no MCP server but Hewn's `check`. */
export const claudeBuilder: CapabilityBuilder = {
  name: "claude",
  build: (job) => withModelCheck("claude", job, claudeRun),
};

/** Claude Code's arguments for an attempt: fresh with a session id of its own, or resuming the build's earlier session with the failure. */
/** A Claude Code build's built-in tools: the file tools, no shell. */
export const CLAUDE_BUILD_TOOLS = ["Read", "Edit", "Write", "Glob", "Grep"];
/** Every tool a Claude Code build has: its file tools, and the check's when it has one. */
export const claudeBuildTools = (check?: CheckServer) => [...CLAUDE_BUILD_TOOLS, ...(check ? [`mcp__${CHECK_SERVER_NAME}__check`] : [])];

export function claudeArgs(job: BuildJob, session: { id: string; resume: boolean }, check?: CheckServer, settings = '{"disableAllHooks":true}'): string[] {
  return [
    "-p", session.resume ? resumePrompt(job) : builderPrompt(job),
    ...(session.resume ? ["--resume", session.id] : ["--session-id", session.id]),
    "--output-format", "stream-json", "--verbose",
    ...claudeModelArgs(job),
    "--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: check ? { [CHECK_SERVER_NAME]: { command: check.command, args: check.args } } : {} }),
    // No settings files: none of yours, nor the workspace's (the builder's to write; hooks or an apiKeyHelper there
    // would run commands), nor its home's. Hooks are off whatever loads; on your key, Hewn's apiKeyHelper (`claudeRunIn`).
    "--setting-sources", "", "--settings", settings, "--disable-slash-commands",
    "--permission-mode", "acceptEdits",
    // File tools only, no shell: --tools names every built-in tool it has, so nothing else is there, also tools Claude
    // Code adds later; --allowedTools lets those run without asking. --restricted stays for the rest it does (settings
    // files ignored). Its start says which tools it has, and the run stops if that's anything else (`startTools`).
    "--restricted",
    "--tools", CLAUDE_BUILD_TOOLS.join(","),
    "--allowedTools", ...claudeBuildTools(check),
    "--disallowedTools", "Bash",
  ];
}

/**
 * Where a Claude Code run may go: its workspace, its own folder, and of its home on this Hewn (the sign-in) only what a
 * run must write there, its own sessions included and no other run's (`claudeHome`); its caches under its HOME on this
 * Hewn (read; written on Linux only, as Hewn's home is closed to writes on macOS) and, on macOS on the sign-in, its own
 * keychain there. Your Keychains stay closed.
 */
export const claudeConfine = (run: Pick<ClaudeRun, "home" | "userHome" | "own" | "sessions" | "onKey">) => ({
  ownState: [run.own, run.sessions],
  shared: claudeCachesIn(run.userHome),
  claudeHome: { dir: run.home, sessions: run.sessions, renews: !run.onKey },
  denyKeychain: true,
  ...(run.onKey || platform() !== "darwin" ? {} : { claudeKeychain: join(run.userHome, "Library", "Keychains") }),
  ...builderTools("claude"),
});

/** A build's sessions in Claude Code's home, removed with its workspace (`CliAgent.forget`). */
export function forgetClaudeBuild(platformHome: string, _buildId: string, workspace: string) {
  rmSync(claudeSessionsDir(claudeSignInHome(platformHome), workspace), { recursive: true, force: true });
}

async function claudeRun(job: BuildJob) {
  const platformHome = dirname(dirname(job.logPath));
  await withResume("claude", job, async (resume, current) => {
    const session = { id: resume ?? randomUUID(), resume: !!resume };
    // Known before it starts: a run stopped for no activity resumes it even if it never said so.
    noteSession("claude", job.buildId, session.id);
    // In its home on this Hewn, on its sign-in or your key; builds run side by side, each with its own sessions there.
    const run = await claudeRunIn(platformHome, job.workspace, job.buildId, { ...builderEnv(), GIT_DIR: NO_GIT_DIR }, job.apiKey, { keepSessions: true });
    let check: ReturnType<typeof openCheck> | undefined;
    // Its own error (a failed result): whether it was about the sign-in or the key.
    let said: string | undefined;
    try {
      check = job.check ? openCheck(job.workspace, job.check) : undefined;
      await runCli(
        "claude",
        claudeArgs(current, session, check?.server, run.settings),
        current,
        claudeActivity,
        { ...claudeConfine(run), startTools: claudeBuildTools(check?.server) },
        // A check takes longer than an MCP call usually does.
        check ? { ...run.env, MCP_TOOL_TIMEOUT: String(CHECK_CLIENT_TIMEOUT_MS) } : run.env,
        (e) => {
          // The session it ran as (the one asked for), for the next attempt to resume.
          if (e?.type === "system" && e.subtype === "init" && typeof e.session_id === "string") noteSession("claude", job.buildId, e.session_id);
          // Its result, or its own errors when it couldn't start (no result then).
          if (e?.type === "result" && e.is_error) said = String(e.result ?? (Array.isArray(e.errors) ? e.errors.join(" ") : ""));
          // Refused by Anthropic (401): Claude Code would retry for minutes; stopped at once, and said why.
          if (claudeAuthRefused(e)) return (said = "authentication_failed (401)"), "stop";
        },
      );
    } catch (e) {
      throw await run.failed(e, said);
    } finally {
      check?.close();
      run.done();
    }
  });
}
