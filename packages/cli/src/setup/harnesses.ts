// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { OLD_SKILL_NAMES, SKILL_NAME } from "@hewntools/core/skill.ts";
import type { HarnessStatus } from "@hewntools/host-workerd/surface/host.ts";
import { readSkill } from "../app-dir.ts";
import { MARKDOWN, removeBlock, SHELL, writeBlock } from "./blocks.ts";
import { CLI_AGENTS } from "../builders/cli-agents.ts";
import { opencodeConfigDir, opencodeUserDirs } from "../builders/opencode-dirs.ts";

export { AGENT_POINTER } from "@hewntools/host-workerd/pointer.ts";
import { AGENT_POINTER } from "@hewntools/host-workerd/pointer.ts";

export interface SetupContext {
  url: string;
  home: string;
  /** Add the instruction-file pointer even where it is optional. */
  pointer: boolean;
}

export interface Step {
  describe: string;
  /** What the step does, for the web client to word plainly. */
  kind: "register" | "pointer" | "skill" | "cleanup";
  /** File the step writes, if any. */
  file?: string;
  run: () => void;
}

/**
 * One agent harness: how to detect it and how to connect it to Hewn. Connecting registers Hewn's
 * address (no token: the harness signs in with OAuth, and the owner approves it in Hewn).
 */
export interface Harness {
  /** The agent name the approval card suggests for it. */
  agentId: string;
  label: string;
  /** Whether the harness needs the instruction-file pointer to find Hewn at all. */
  pointerRequired: boolean;
  /** Where it loads the Skill from (`skillDir`). */
  skills: SkillsAt;
  pointerNote: string;
  detect(): boolean;
  /** Whether the harness has Hewn registered (reads its own config; never runs it). */
  registered(userHome: string): boolean;
  /** The address Hewn is registered at, when the harness's config says (to tell which Hewn it is). */
  registeredUrl?(userHome: string): string | undefined;
  steps(ctx: SetupContext): Step[];
  /** The harness's own OAuth sign-in to Hewn (opens the browser at Hewn's approval page). */
  login(url: string): string[];
  /** What to do when the sign-in failed, given its output. */
  loginFix(output: string): string;
}

/** Run a command under a pseudo-terminal (Claude Code's login refuses to run without one). */
export const withPty = (argv: string[]): string[] =>
  process.platform === "darwin" ? ["script", "-q", "/dev/null", ...argv] : ["script", "-qfec", argv.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" "), "/dev/null"];

export type Exec = (command: string, args: string[], opts?: { allowFail?: boolean; cwd?: string }) => void;

export const realExec: Exec = (command, args, opts = {}) => {
  const r = spawnSync(command, args, { encoding: "utf8", ...(opts.cwd ? { cwd: opts.cwd } : {}) });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} … failed: ${(r.stderr || r.stdout || r.error?.message || "").trim()}`);
  }
};

const onPath = (bin: string) => spawnSync("which", [bin], { encoding: "utf8" }).status === 0;

function shellProfile(home: string): string {
  const shell = basename(process.env.SHELL ?? "zsh");
  return join(home, shell === "bash" ? ".bashrc" : shell === "fish" ? ".config/fish/config.fish" : ".zshrc");
}

export function harnesses(exec: Exec = realExec): Harness[] {
  return [
    {
      agentId: CLI_AGENTS.claude.harnessId,
      label: CLI_AGENTS.claude.label,
      pointerRequired: false,
      pointerNote: "optional: Claude Code shows MCP server instructions, which already describe Hewn",
      skills: "claude",
      detect: () => onPath(CLI_AGENTS.claude.bin),
      registered: (home) => {
        try {
          return !!JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers?.hewn;
        } catch {
          return false;
        }
      },
      registeredUrl: (home) => {
        try {
          const url = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers?.hewn?.url;
          return typeof url === "string" ? url : undefined;
        } catch {
          return undefined;
        }
      },
      login: () => withPty(["claude", "mcp", "login", "hewn"]),
      // `claude mcp login` is recent; older versions sign in from inside a session.
      loginFix: (output) =>
        /unknown command|unknown option|did you mean/i.test(output)
          ? "This Claude Code is too old to sign in from the command line. Update it (claude update), then connect again. Or sign in from Claude Code itself: run /mcp, pick hewn, then Authenticate, and approve it in Hewn."
          : "Run claude mcp login hewn in a terminal to see why. Or sign in from Claude Code itself: /mcp, pick hewn, then Authenticate.",
      steps(ctx) {
        const steps: Step[] = [
          {
            describe: `claude mcp add --scope user --transport http hewn ${ctx.url}  (replaces any existing 'hewn')`,
            kind: "register",
            run: () => {
              exec("claude", ["mcp", "remove", "--scope", "user", "hewn"], { allowFail: true });
              exec("claude", ["mcp", "add", "--scope", "user", "--transport", "http", "hewn", ctx.url]);
            },
          },
        ];
        if (ctx.pointer) {
          const file = join(ctx.home, ".claude", "CLAUDE.md");
          steps.push({ describe: `add Hewn pointer block to ${file}`, kind: "pointer", file, run: () => writeBlock(file, AGENT_POINTER, MARKDOWN) });
        }
        return [...steps, ...skillSteps(ctx.home, "claude")];
      },
    },
    {
      agentId: CLI_AGENTS.codex.harnessId,
      label: CLI_AGENTS.codex.label,
      pointerRequired: true,
      pointerNote: "required: Codex defers MCP tools and ignores server instructions",
      skills: "agents",
      detect: () => onPath(CLI_AGENTS.codex.bin),
      registered: (home) => {
        const config = join(home, ".codex", "config.toml");
        return existsSync(config) && /^\[mcp_servers\.hewn\]/m.test(readFileSync(config, "utf8"));
      },
      registeredUrl: (home) => {
        const config = join(home, ".codex", "config.toml");
        if (!existsSync(config)) return undefined;
        const section = /^\[mcp_servers\.hewn\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(readFileSync(config, "utf8"))?.[1] ?? "";
        return /^\s*url\s*=\s*"([^"]+)"/m.exec(section)?.[1];
      },
      // `codex mcp add` signs in by itself when the server speaks OAuth: adding is the login.
      login: (url) => ["codex", "mcp", "add", "hewn", "--url", url],
      loginFix: (output) =>
        /unknown|unrecognized|unexpected argument/i.test(output)
          ? "This Codex is too old to sign in to MCP servers. Update it (npm install -g @openai/codex), then connect again."
          : `Run codex mcp login hewn in a terminal to see why, and approve it in Hewn.`,
      steps(ctx) {
        const profile = shellProfile(ctx.home);
        const agentsMd = join(ctx.home, ".codex", "AGENTS.md");
        const steps: Step[] = [];
        // Before OAuth, setup exported a static token from the shell profile.
        if (existsSync(profile) && /HEWN_CODEX_TOKEN/.test(readFileSync(profile, "utf8"))) {
          steps.push({ describe: `remove the old HEWN_CODEX_TOKEN block from ${profile}`, kind: "cleanup", file: profile, run: () => void removeBlock(profile, SHELL) });
        }
        steps.push(
          {
            describe: `codex mcp remove hewn  (the sign-in adds it again: codex mcp add hewn --url ${ctx.url})`,
            kind: "register",
            run: () => {
              exec("codex", ["mcp", "remove", "hewn"], { allowFail: true });
            },
          },
          { describe: `add Hewn pointer block to ${agentsMd}`, kind: "pointer", file: agentsMd, run: () => writeBlock(agentsMd, AGENT_POINTER, MARKDOWN) },
          ...skillSteps(ctx.home, "agents"),
        );
        return steps;
      },
    },
    {
      agentId: CLI_AGENTS.opencode.harnessId,
      label: CLI_AGENTS.opencode.label,
      pointerRequired: true,
      pointerNote: "required: OpenCode reads its global AGENTS.md, not MCP server instructions",
      skills: "agents",
      detect: () => onPath(CLI_AGENTS.opencode.bin),
      registered: (home) => !!opencodeMcpUrl(home),
      registeredUrl: (home) => opencodeMcpUrl(home),
      // `opencode mcp auth` runs the server's OAuth sign-in (it opens the browser at Hewn's approval page).
      login: () => ["opencode", "mcp", "auth", "hewn"],
      loginFix: (output) =>
        /unknown (command|argument)|unrecognized|not found: hewn/i.test(output)
          ? "This OpenCode is too old to sign in to MCP servers. Update it (opencode upgrade), then connect again."
          : "Run opencode mcp auth hewn in a terminal to see why, and approve it in Hewn.",
      steps(ctx) {
        const dir = opencodeConfigDir(ctx.home);
        const agentsMd = join(dir, "AGENTS.md");
        return [
          {
            // Run in its global config directory: older OpenCode writes there whatever the directory, newer ones write to the directory's config.
            describe: `opencode mcp add hewn --url ${ctx.url}  (in ${dir}; replaces any existing 'hewn')`,
            kind: "register",
            run: () => {
              mkdirSync(dir, { recursive: true });
              exec("opencode", ["mcp", "add", "hewn", "--url", ctx.url], { cwd: dir });
            },
          },
          { describe: `add Hewn pointer block to ${agentsMd}`, kind: "pointer", file: agentsMd, run: () => writeBlock(agentsMd, AGENT_POINTER, MARKDOWN) },
          ...skillSteps(ctx.home, "agents"),
        ];
      },
    },
  ];
}

/**
 * Where an agent loads the Skill from in your home: Claude Code from its own skills folder, Codex and
 * OpenCode from `~/.agents/skills` (OpenCode reads Claude Code's too). Hewn only ever touches its own
 * Skill's folder there.
 */
export type SkillsAt = "claude" | "agents";
export const skillDir = (home: string, at: SkillsAt, name = SKILL_NAME) => join(home, at === "claude" ? ".claude" : ".agents", "skills", name);
/** Both of Hewn's Skill folders in `home` (uninstall removes what's there). */
export const skillDirs = (home: string) => [skillDir(home, "claude"), skillDir(home, "agents")];

/**
 * The Skill's folders under an earlier name (build-a-hewn-tool) in `home` that Hewn wrote: nothing in them but
 * a SKILL.md whose name is that one. Setup and the upgrade remove them, so no agent ends up with two; a folder
 * with anything else in it isn't Hewn's alone, and stays.
 */
export function oldSkillDirs(home: string, at?: SkillsAt): string[] {
  const ats: SkillsAt[] = at ? [at] : ["claude", "agents"];
  return ats.flatMap((a) => OLD_SKILL_NAMES.map((name) => skillDir(home, a, name))).filter((dir) => {
    const file = join(dir, "SKILL.md");
    if (!existsSync(file)) return false;
    const name = /^---\nname: (\S+)\n/.exec(readFileSync(file, "utf8"))?.[1];
    return OLD_SKILL_NAMES.includes(name ?? "") && readdirSync(dir).every((f) => f === "SKILL.md");
  });
}

/** The Skill into an agent's skills folder, replacing what was there (none when this Hewn ships none); the old-named one goes. */
function skillSteps(home: string, at: SkillsAt): Step[] {
  const text = readSkill();
  if (!text) return [];
  const dir = skillDir(home, at);
  const file = join(dir, "SKILL.md");
  // One step: the Skill written, then its old-named folder for this agent removed, if Hewn wrote one.
  const run = () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, text);
    for (const old of oldSkillDirs(home, at)) rmSync(old, { recursive: true, force: true });
  };
  return [{ describe: `write the Skill ${SKILL_NAME} to ${file}`, kind: "skill", file, run }];
}

/**
 * On upgrade: the Skill as this Hewn now ships it, for every agent set up with Hewn (`list`, those
 * Hewn is registered with), and wherever setup put it before. The folders it went to.
 */
export function refreshSkill(home: string, list: Harness[], text: string | undefined = readSkill()): string[] {
  if (!text) return [];
  const olds = (["claude", "agents"] as SkillsAt[]).map((at) => ({ at, dirs: oldSkillDirs(home, at) }));
  const dirs = new Set([
    ...list.filter((h) => h.registered(home)).map((h) => skillDir(home, h.skills)),
    ...skillDirs(home).filter((d) => existsSync(join(d, "SKILL.md"))),
    // Where setup put it under its old name, it goes under its new one.
    ...olds.filter((o) => o.dirs.length).map((o) => skillDir(home, o.at)),
  ]);
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), text);
  }
  for (const old of olds.flatMap((o) => o.dirs)) rmSync(old, { recursive: true, force: true });
  return [...dirs];
}

/**
 * On upgrade: the pointer block, as this Hewn now writes it, where setup put one (Claude Code's CLAUDE.md, Codex's
 * and OpenCode's AGENTS.md), so it never names a Skill that's gone. Only the block changes. The files it changed.
 */
export function refreshPointers(home: string): string[] {
  const files = [join(home, ".claude", "CLAUDE.md"), join(home, ".codex", "AGENTS.md"), join(opencodeConfigDir(home), "AGENTS.md")];
  const changed: string[] = [];
  for (const f of files) {
    const before = existsSync(f) ? readFileSync(f, "utf8") : "";
    if (!before.includes(MARKDOWN.begin)) continue;
    writeBlock(f, AGENT_POINTER, MARKDOWN);
    if (readFileSync(f, "utf8") !== before) changed.push(f);
  }
  return changed;
}

/**
 * Whether this `hewn serve` is the owner's own Hewn, whose agents' files (the Skill, the pointer blocks in the user's
 * home) it may bring up to date as it starts: the one the installed service runs, or, with no service installed, one
 * on the default home (`hewn serve` in the foreground). Never a hosted Hewn (it has no agents of its own), a copy
 * (a restore drill: HEWN_SCHEDULES, HEWN_NETWORK) or a Hewn on another home beside it (a test's, HEWN_HOME).
 */
export function agentFilesAreOurs(o: { homeRoot: string; env: NodeJS.ProcessEnv; hosted: boolean; copy: boolean; serviceHomeRoot?: string }): boolean {
  if (o.hosted || o.copy) return false;
  if (o.serviceHomeRoot !== undefined) return o.serviceHomeRoot === o.homeRoot;
  return !o.env.HEWN_HOME;
}

/**
 * Once per version, as Hewn starts: the Skill and the pointer blocks as this version writes them (refreshSkill,
 * refreshPointers). An upgrade runs its own refresh from the process that was running before it, the old code, which
 * knows the Skill only by its old name and path; this runs from the new code, on every way a Hewn gets new code (hewn
 * upgrade, npm, a hosted Hewn's own update). `marker` (in Hewn's home) holds the version it last ran for.
 */
export function refreshAgentFilesOnce(home: string, list: Harness[], marker: string, version: string, text: string | undefined = readSkill()): { skill: string[]; pointers: string[] } | null {
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === version) return null;
  const done = { skill: refreshSkill(home, list, text), pointers: refreshPointers(home) };
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, `${version}\n`);
  return done;
}

/** OpenCode's global config directory: `$XDG_CONFIG_HOME/opencode` for your own home, else `<home>/.config/opencode`. */
export { opencodeConfigDir };

/** JSON with comments and trailing commas (OpenCode's `opencode.jsonc`), read leniently. */
export function parseJsonc(text: string): unknown {
  const stripped = text
    .replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m, str) => str ?? "")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(stripped);
}

/** The address Hewn is registered at in OpenCode's global config (`mcp.hewn`, or `mcp.servers.hewn` in newer versions). */
export function opencodeMcpUrl(home: string): string | undefined {
  const dir = opencodeConfigDir(home);
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    try {
      const cfg = parseJsonc(readFileSync(file, "utf8")) as { mcp?: { hewn?: { url?: unknown }; servers?: { hewn?: { url?: unknown } } } };
      const url = cfg?.mcp?.hewn?.url ?? cfg?.mcp?.servers?.hewn?.url;
      if (typeof url === "string") return url;
    } catch {
      // not readable as JSON: not registered as far as Hewn can tell
    }
  }
  return undefined;
}

/**
 * Where Hewn's entry sits in OpenCode's global config, and whether Hewn may edit that file: plain
 * JSON, yes; a `.jsonc` with comments or trailing commas is the owner's to edit (rewriting it would
 * lose them).
 */
export function opencodeHewnEntry(home: string): { file: string; editable: boolean } | undefined {
  const dir = opencodeConfigDir(home);
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    let cfg: { mcp?: { hewn?: unknown; servers?: { hewn?: unknown } } } | undefined;
    try {
      cfg = parseJsonc(text) as typeof cfg;
    } catch {
      continue;
    }
    if (!cfg?.mcp?.hewn && !cfg?.mcp?.servers?.hewn) continue;
    let editable = true;
    try {
      JSON.parse(text);
    } catch {
      editable = false;
    }
    return { file, editable };
  }
  return undefined;
}

/**
 * Take Hewn out of OpenCode's global config (`mcp.hewn`, or `mcp.servers.hewn`) and its sign-in to
 * Hewn out of OpenCode's MCP logins (`mcp-auth.json`): OpenCode has no `mcp remove`. Plain JSON
 * only (see `opencodeHewnEntry`); the login file is OpenCode's own JSON.
 */
export function opencodeForget(home: string, file: string, env: NodeJS.ProcessEnv = process.env): void {
  const cfg = JSON.parse(readFileSync(file, "utf8")) as { mcp?: { hewn?: unknown; servers?: { hewn?: unknown } } };
  if (cfg.mcp) {
    delete cfg.mcp.hewn;
    if (cfg.mcp.servers) delete cfg.mcp.servers.hewn;
  }
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  const logins = join(opencodeUserDirs(home, env).data, "mcp-auth.json");
  if (!existsSync(logins)) return;
  try {
    const auth = JSON.parse(readFileSync(logins, "utf8")) as Record<string, unknown>;
    if (!("hewn" in auth)) return;
    delete auth.hewn;
    writeFileSync(logins, JSON.stringify(auth, null, 2) + "\n");
  } catch {
    // not a file Hewn understands: left as it is
  }
}

export const defaultHome = () => homedir();

/** A macOS app in /Applications or ~/Applications. */
export const appInstalled = (name: string, userHome = homedir()) => process.platform === "darwin" && [join("/Applications", `${name}.app`), join(userHome, "Applications", `${name}.app`)].some((p) => existsSync(p));

/**
 * Desktop apps Hewn can tell the owner about. Neither is a harness of its own:
 * - Codex Desktop reads the same ~/.codex/config.toml and sign-in as the Codex CLI, so connecting
 *   Codex (the CLI's `codex mcp add`) connects both.
 * - Claude Desktop's custom connectors are reached from Anthropic's cloud (a localhost URL can't
 *   work) and are shared with claude.ai, so it connects through the tunnel, like claude.ai.
 */
export const DESKTOP_APPS: { agentId: string; label: string; app: string; via?: string; cloud?: true }[] = [
  { agentId: "codex-desktop", label: "Codex Desktop", app: "Codex", via: "codex" },
  { agentId: "claude-desktop", label: "Claude Desktop", app: "Claude", cloud: true },
];

/** What the Agents page lists: each harness (found, registered), then the desktop apps. */
export function harnessStatuses(list: Harness[], userHome: string, installed: (app: string) => boolean = (a) => appInstalled(a, userHome)): HarnessStatus[] {
  const rows: HarnessStatus[] = list.map((h) => ({ agentId: h.agentId, label: h.label, found: h.detect(), connected: h.registered(userHome) }));
  for (const d of DESKTOP_APPS) {
    const via = d.via ? rows.find((r) => r.agentId === d.via) : undefined;
    rows.push({ agentId: d.agentId, label: d.label, found: installed(d.app), connected: via?.connected ?? false, ...(d.via ? { via: d.via } : {}), ...(d.cloud ? { cloud: true } : {}) });
  }
  return rows;
}
