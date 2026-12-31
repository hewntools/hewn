// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { PlatformError } from "@hewntools/core/errors.ts";
import { HOME_IDLE_MINUTES, type HomeIdleMinutes, type JobModel, modelPrefProblems, ownerPrefProblems, RUNS_ON, type RunsOn, settingsProblems, TOOL_DATA_LIMIT_MB } from "@hewntools/host-workerd/surface/host.ts";
import { defaultPasses, type Pass, passesIn } from "@hewntools/core/passes.ts";
import { KEPT, newSettingNames, OLD_SETTING_NAMES } from "@hewntools/host-workerd/surface/old-names.ts";
import type { Home } from "./home.ts";
import { SYSTEM_FOLDERS } from "./builders/sandbox.ts";

/** User-owned platform settings. Agents have no API to change them. */
export interface PlatformConfig {
  /** Who builds candidates: Claude Code, Codex or OpenCode on this machine, or "remote" (the host's, HEWN_BUILD_URL). */
  builder: string;
  maxBuildAttempts: number;
  /** Confine capability code (Seatbelt + egress proxy). Turn off only to debug. */
  sandbox: boolean;
  /** Turns rough intent from non-agent clients (the web) into structured create/modify requests. */
  intake: string;
  /** Where nightly backups go. Unset: backups/ next to the platform home (data/). */
  backupDir?: string;
  /** The owner finished (or skipped) the web client's first run. */
  firstRunDone?: boolean;
  /** Days to keep capability call logs; 0 = forever. */
  logRetentionDays: number;
  /**
   * An IPv4 address of this machine where the public listener also answers, for a reverse proxy
   * on another machine (`hewn url --listen`). Unset: loopback only. Read when Hewn starts.
   */
  publicListen?: string;
  /** The owner's time zone (IANA), the default for new schedules. Unset: the machine's. */
  timeZone?: string;
  /** The owner's language (BCP 47), for dates in what tools write (ctx.locale). Unset: the machine's. */
  locale?: string;
  /** Hewn's jobs the owner has picked an agent for ("builder", "intake"). */
  jobsChosen?: string[];
  /** Model and effort per job, remembered per agent (see Settings in surface/host.ts). */
  jobModels?: { builder?: Record<string, JobModel>; intake?: Record<string, JobModel> };
  /** Model names agents may ask builds to use, per builder agent. */
  agentModels?: Record<string, string[]>;
  /** The passes a new tool's build runs once its candidate validates ("critique", "craft"); [] for none. */
  buildPasses: Pass[];
  /** How big each app's data may grow, in MB (see Settings in surface/host.ts). `toolDataLimitMB` before 0.5.0. */
  appDataLimitMB: number;
  /** One app's own limit instead, in MB, by app id. `toolDataLimitsMB` before 0.5.0. */
  appDataLimitsMB?: Record<string, number>;
  /** Which login a build on this machine starts Claude Code with (see Settings in surface/host.ts). Unset: "sign-in". */
  claudeRunsOn?: RunsOn;
  /** When Hewn reads a tool's code before it waits for the owner: every time (the default) or only when the owner asks. */
  codeReading?: "always" | "asked";
  /** The choice a new agent's approval sheet starts from, once a style in Get started set it (see Settings in surface/host.ts). Unset: the sheet doesn't ask. */
  agentApprovalMode?: "wait" | "live";
  /** Whether Hewn checks for a newer release (see Settings in surface/host.ts). Unset: on. */
  releaseCheck?: boolean;
  /** Whether Hewn sends its usage counts once a day (see Settings in surface/host.ts). Unset: not answered, nothing is sent. */
  usageCounts?: boolean;
  /** How long an open Home nobody touches keeps asking for changes, in minutes (see Settings in surface/host.ts). Unset: no limit. */
  homeIdleMinutes?: HomeIdleMinutes;
  /** How long a builder on this machine may go with no activity (no output, no file change) before Hewn stops it and resumes it, in minutes. Unset: 15. Read for each build; platform.json only. */
  builderIdleMinutes?: number;
  /** When the owner accepted Anthropic's Commercial Terms for Claude Code on this Hewn (YYYY-MM-DD), asked once by `hewn builder sign-in claude`. */
  claudeTermsAccepted?: string;
}

export const DEFAULT_CONFIG: PlatformConfig = { builder: "claude", maxBuildAttempts: 3, sandbox: true, intake: "claude", logRetentionDays: 14, buildPasses: defaultPasses(), appDataLimitMB: TOOL_DATA_LIMIT_MB };

/** The defaults here: a host that runs the builder and intake (HEWN_BUILD_URL) makes them the default. */
const defaults = (): PlatformConfig => ({ ...DEFAULT_CONFIG, ...(process.env.HEWN_BUILD_URL ? { builder: "remote", intake: "remote" } : {}) });

const KEYS = ["builder", "maxBuildAttempts", "sandbox", "intake", "backupDir", "pastBackupDirs", "firstRunDone", "logRetentionDays", "publicListen", "timeZone", "locale", "jobsChosen", "jobModels", "agentModels", "buildPasses", "appDataLimitMB", "appDataLimitsMB", "builderIdleMinutes", "claudeTermsAccepted", "claudeRunsOn", "codeReading", "agentApprovalMode", "releaseCheck", "usageCounts", "homeIdleMinutes"] as const;

const path = (home: Home) => join(home.root, "platform.json");

/**
 * What platform.json holds. Up to 0.4.2 every write (and setup) stored the defaults too; with
 * HEWN_BUILD_URL set, a builder or intake the owner didn't choose (jobsChosen) is one of those.
 */
function stored(home: Home): Partial<Record<(typeof KEYS)[number], unknown>> {
  const p = path(home);
  const raw: Record<string, unknown> = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
  // REMOVED IN 0.6.0: OLD_SETTING_NAMES and newSettingNames in the line below, which stays, reading KEYS alone.
  // A setting kept under its old name before 0.5.0 is read under its new one (old-names.ts), and under both names never
  // refused: every reader of this file would stop (Hewn's start, backups). A running Hewn takes the data limits from its
  // own settings, not from this file.
  const out = newSettingNames(Object.fromEntries([...KEYS, ...OLD_SETTING_NAMES].filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])), KEPT) as Partial<Record<(typeof KEYS)[number], unknown>>;
  const chosen = Array.isArray(raw.jobsChosen) ? raw.jobsChosen : [];
  // Hosted (HEWN_HOSTED): the host builds, whatever was chosen before.
  if (process.env.HEWN_BUILD_URL) for (const k of ["builder", "intake"] as const) if (out[k] !== "remote" && (!chosen.includes(k) || process.env.HEWN_HOSTED === "1")) delete out[k];
  return out;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * Where the public listener answers, from `HEWN_PUBLIC_LISTEN` in `hewn serve`'s environment (Hewn's Docker image sets
 * 0.0.0.0): over `hewn url --listen`'s setting while set. Not an IPv4 address: Hewn doesn't start. A loopback address
 * is where the listener always answers, so it counts as unset, as `writeConfig` drops it.
 */
export function publicListenFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.HEWN_PUBLIC_LISTEN;
  if (!v) return undefined;
  if (!IPV4.test(v)) throw new Error(`HEWN_PUBLIC_LISTEN must be an IPv4 address of this machine (e.g. 192.168.1.50), or 0.0.0.0 for every interface, not ${v}`);
  return v.startsWith("127.") ? undefined : v;
}

/** Whether `dir` is /, `homeRoot` (Hewn's home, or another folder) or a folder holding it (links followed where they're there). */
function holdsHome(dir: string, homeRoot: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  const d = real(dir);
  const h = real(homeRoot);
  return d === "/" || h === d || h.startsWith(`${d}/`);
}

/** Re-read on every call so edits apply without restarting Hewn. */
export function readConfig(home: Home): PlatformConfig {
  // Unknown keys (e.g. the retired "discovery") are ignored.
  const { builder, maxBuildAttempts, sandbox, intake, backupDir, firstRunDone, logRetentionDays, publicListen, timeZone, locale, jobsChosen, jobModels, agentModels, buildPasses, appDataLimitMB, appDataLimitsMB, builderIdleMinutes, claudeTermsAccepted, claudeRunsOn, codeReading, agentApprovalMode, releaseCheck, usageCounts, homeIdleMinutes } = { ...defaults(), ...stored(home) } as Record<string, any>;
  return {
    builder,
    maxBuildAttempts,
    sandbox,
    intake,
    logRetentionDays,
    buildPasses: Array.isArray(buildPasses) ? passesIn(buildPasses) : defaultPasses(),
    appDataLimitMB,
    ...(appDataLimitsMB !== undefined ? { appDataLimitsMB } : {}),
    ...((RUNS_ON as readonly unknown[]).includes(claudeRunsOn) ? { claudeRunsOn } : {}),
    ...(codeReading === "always" || codeReading === "asked" ? { codeReading } : {}),
    ...(agentApprovalMode === "wait" || agentApprovalMode === "live" ? { agentApprovalMode } : {}),
    ...(typeof releaseCheck === "boolean" ? { releaseCheck } : {}),
    ...(typeof usageCounts === "boolean" ? { usageCounts } : {}),
    ...((HOME_IDLE_MINUTES as readonly unknown[]).includes(homeIdleMinutes) ? { homeIdleMinutes } : {}),
    // A whole number of minutes, at least 1; anything else: the default.
    ...(Number.isInteger(builderIdleMinutes) && builderIdleMinutes >= 1 ? { builderIdleMinutes } : {}),
    ...(typeof claudeTermsAccepted === "string" && /^\d{4}-\d{2}-\d{2}$/.test(claudeTermsAccepted) ? { claudeTermsAccepted } : {}),
    ...(typeof backupDir === "string" && backupDir ? { backupDir } : {}),
    ...(firstRunDone === true ? { firstRunDone } : {}),
    ...(typeof publicListen === "string" && IPV4.test(publicListen) ? { publicListen } : {}),
    ...(typeof timeZone === "string" && timeZone && !ownerPrefProblems({ timeZone }).length ? { timeZone } : {}),
    ...(typeof locale === "string" && locale && !ownerPrefProblems({ locale }).length ? { locale } : {}),
    ...(Array.isArray(jobsChosen) && !ownerPrefProblems({ jobsChosen }).length ? { jobsChosen } : {}),
    ...(jobModels !== undefined && !modelPrefProblems({ jobModels }).length ? { jobModels } : {}),
    ...(agentModels !== undefined && !modelPrefProblems({ agentModels }).length ? { agentModels } : {}),
  };
}

/**
 * Validate a partial change and persist it (owner only: the web Settings page and the CLI). Only
 * the changed keys are stored: settings left alone keep following their defaults.
 */
export function writeConfig(home: Home, change: Partial<Omit<PlatformConfig, "backupDir" | "publicListen">> & { backupDir?: string | null; publicListen?: string | null }): PlatformConfig {
  const { backupDir, publicListen, ...given } = change;
  // A setting's old name works as its new one (old-names.ts). REMOVED IN 0.6.0: newSettingNames; the line stays as `const rest = given`.
  const rest = newSettingNames(given, "The change") as typeof given;
  const next: PlatformConfig = { ...readConfig(home), ...rest };
  const bad: string[] = [];
  const raw: string[] = [];
  if (publicListen !== undefined) {
    if (!publicListen) delete next.publicListen;
    else if (typeof publicListen !== "string" || !IPV4.test(publicListen)) bad.push("publicListen must be an IPv4 address of this machine (e.g. 192.168.1.50), or 0.0.0.0 for every interface");
    else if (publicListen.startsWith("127.")) delete next.publicListen;
    else next.publicListen = publicListen;
  }
  // backupDir: "" or null goes back to the default; otherwise an absolute folder we can write to, not / or one holding the
  // home. The folder it leaves is remembered (`pastBackupDirs`): its backups stay closed to builds.
  const before = next.backupDir;
  if (backupDir !== undefined) {
    if (!backupDir) delete next.backupDir;
    else if (typeof backupDir !== "string" || !isAbsolute(backupDir)) bad.push("The backup folder must be an absolute path, such as /Volumes/Backup/hewn or ~/Dropbox/hewn-backups.");
    else if (holdsHome(backupDir, home.root)) bad.push("The backup folder can't be / or a folder that holds the Hewn home.");
    else if (SYSTEM_FOLDERS.some((f) => holdsHome(backupDir, f))) bad.push("The backup folder can't be a system or tool folder (such as /usr/local or /opt/homebrew), or one that holds one.");
    else {
      try {
        mkdirSync(backupDir, { recursive: true });
        const probe = join(backupDir, ".hewn-write-test");
        writeFileSync(probe, "");
        rmSync(probe);
        next.backupDir = backupDir;
      } catch (e) {
        bad.push(unwritable(backupDir, e as NodeJS.ErrnoException));
        raw.push((e as Error).message);
      }
    }
  }
  bad.push(...settingsProblems(next as unknown as Record<string, unknown>, { remote: !!process.env.HEWN_BUILD_URL, changed: Object.keys(rest) }));
  // Node's own error stays out of the words and goes along for the log (`details.raw`).
  if (bad.length) throw new PlatformError("invalid_request", bad.join("; "), raw.length ? { raw: raw.join("; ") } : undefined);
  const out: Record<string, unknown> = stored(home);
  for (const k of [...Object.keys(rest), ...(backupDir !== undefined ? ["backupDir"] : []), ...(publicListen !== undefined ? ["publicListen"] : [])] as (keyof PlatformConfig)[]) {
    if (next[k] === undefined) delete out[k];
    else out[k] = next[k];
  }
  // Those gone since are left out: no backup is there to close.
  if (before && before !== next.backupDir) out.pastBackupDirs = [...new Set([...(Array.isArray(out.pastBackupDirs) ? out.pastBackupDirs : []), before])].filter((d) => typeof d === "string" && existsSync(d));
  // Written whole or not at all: a write cut short (a full disk, a crash) leaves the last config, not half of one.
  const file = path(home);
  // A temp name of this process's own: a terminal and Hewn saving at the same moment each rename their own file.
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, file);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  return next;
}

/**
 * Why a backup folder can't be written to, in whole sentences: the common causes by name, anything else as it came.
 * On a Mac, a disk that isn't connected leaves its /Volumes path to root (EACCES), and a folder its privacy settings
 * keep (iCloud Drive, Documents, Desktop) answers EPERM.
 */
export function unwritable(dir: string, e: NodeJS.ErrnoException, os: NodeJS.Platform = process.platform): string {
  if (e.code === "EPERM" && os === "darwin") return `The backup folder ${dir} can't be written to: macOS keeps that folder private. Allow it in System Settings › Privacy & Security, under Files and Folders or Full Disk Access, for the app Hewn runs in, such as your terminal.`;
  if (e.code === "EACCES" || e.code === "EPERM") return `The backup folder ${dir} can't be written to: the account Hewn runs as isn't allowed to write there.${dir.startsWith("/Volumes/") ? " If it's on another disk, check that the disk is connected." : ""}`;
  if (e.code === "EROFS") return `The backup folder ${dir} can't be written to: it's on a disk that can only be read.`;
  if (e.code === "EEXIST") return `The backup folder ${dir} can't be made: there's a file at that path, not a folder. Pick another folder, or move the file.`;
  if (e.code === "ENOENT" || e.code === "ENOTDIR") return `The backup folder ${dir} can't be made: part of the path isn't there, or isn't a folder. If it's on another disk, check that the disk is connected.`;
  return `The backup folder ${dir} can't be written to (${e.code ?? "unknown error"}).`;
}

/**
 * What hewn serve says at start when platform.json names a builder or intake: it keeps those in its own
 * settings (Settings › AI), so the file's are never read (homes up to 0.4.2 stored them, and a hand edit
 * would look like it worked). Undefined when there's neither, or when hosted (the host builds; the owner
 * has no terminal to see it).
 */
export function unreadJobsLine(home: Home, opts: { hosted?: boolean } = {}): string | undefined {
  if (opts.hosted) return undefined;
  const p = path(home);
  const raw: Record<string, unknown> = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
  const keys = (["builder", "intake"] as const).filter((k) => raw[k] !== undefined);
  if (!keys.length) return undefined;
  return `platform.json has ${keys.map((k) => `"${k}"`).join(" and ")}, which hewn serve doesn't read: who builds apps is chosen in Settings › AI (hewn open). Remove ${keys.length > 1 ? "them" : "it"} from ${p} to stop this line.`;
}

/** An empty platform.json: every setting starts at its default. */
export function initConfig(home: Home) {
  if (!existsSync(path(home))) writeFileSync(path(home), "{}\n");
}
