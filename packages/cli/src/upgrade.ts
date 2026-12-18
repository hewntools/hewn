// SPDX-License-Identifier: AGPL-3.0-or-later
// Upgrading Hewn. The npm package: `hewn upgrade` installs the newest published version in its
// 0.x line with npm (or says the command, when the global folder needs sudo). A git checkout
// (install.sh, for contributors): it moves the checkout to the newest release tag, installs exactly
// the locked dependencies (npm ci), and checks the install builds.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export { APP_DIR } from "./app-dir.ts";
import { APP_DIR, NPM_PREFIX } from "./app-dir.ts";

const git = (...args: string[]) => spawnSync("git", ["-C", APP_DIR, ...args], { encoding: "utf8" });
const ok = (r: ReturnType<typeof git>, what: string) => {
  if (r.status !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout || r.error?.message || "").trim()}`);
  return r.stdout.trim();
};

export const appVersion = (): string => JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")).version;
export const isCheckout = () => existsSync(join(APP_DIR, ".git"));

/** Release tags (v0.1.0, v0.1.1-rc.1 …), newest first. */
export function releaseTags(): string[] {
  return git("tag", "-l", "v*", "--sort=-v:refname").stdout.split("\n").filter((t) => /^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(t));
}

/** "0.4.16" → [0, 4, 16, 1]; a pre-release ("0.4.16-rc.1") ranks before its release: [0, 4, 16, 0]. */
const rank = (v: string) => {
  const [core, pre] = v.replace(/^v/, "").split("-");
  return [...core.split(".").map(Number), pre ? 0 : 1];
};
/** >0 when `a` is newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
const mainline = (t: string) => !t.includes("-");
const lineOf = (v: string) => v.replace(/^v/, "").split(".").slice(0, 2).join(".");

/**
 * The newest mainline release in the same 0.x line as `version`, when it isn't older than `version`
 * (a move to 0.2 is deliberate: `--to`). Pre-releases are never offered: only `--to` installs one,
 * and a Hewn on a pre-release is offered the release after it.
 */
export function newestInLine(version: string, tags: string[] = releaseTags()): string | undefined {
  const newest = tags.filter((t) => mainline(t) && lineOf(t) === lineOf(version)).sort((a, b) => compareVersions(b, a))[0];
  return newest && compareVersions(newest, version) >= 0 ? newest : undefined;
}

/** The newest mainline release of a newer 0.x line than `version`'s (v0.5.0 for a Hewn on 0.4.x), if one is out. */
export function newestNewerLine(version: string, tags: string[] = releaseTags()): string | undefined {
  const newest = tags.filter(mainline).sort((a, b) => compareVersions(b, a))[0];
  return newest && compareVersions(`${lineOf(newest)}.0`, `${lineOf(version)}.0`) > 0 ? newest : undefined;
}

/**
 * What an upgrade moves to, from the releases there are (`tags`, newest first: a checkout's tags or npm's versions):
 * `--to`'s release, with or without its "v" (a pre-release too, on purpose), or else the newest release in this
 * version's line, none when there's nothing newer. `newerLine`: a newer line's newest release, named only without `--to`.
 */
export function upgradeTarget(from: string, tags: string[], to?: string): { tag?: string; newerLine?: string } {
  if (to) {
    const tag = `v${to.replace(/^v/, "")}`;
    if (!tags.includes(tag)) throw new Error(`no release ${tag} (known: ${tags.slice(0, 5).join(", ")})`);
    return { tag };
  }
  return { tag: newestInLine(from, tags), newerLine: newestNewerLine(from, tags) };
}

/** What a plain `hewn upgrade` says when a newer line is out (a bigger update): it doesn't install it by itself. */
export function newerLineNote(newer: string, version: string): string {
  const v = newer.replace(/^v/, "");
  return [
    `Hewn ${v} is out. It's a bigger update, so a plain \`hewn upgrade\` doesn't install it.`,
    "",
    "When you're ready:",
    `  1. See what changes: https://hewn.tools/changelog#v${v.split("-")[0].replaceAll(".", "-")}`,
    `  2. Run: hewn upgrade --to ${v}`,
    "     It backs up your data first. Your tools and data stay.",
    "",
    `Not now? Nothing changes. \`hewn upgrade\` keeps installing ${lineOf(version)} updates.`,
  ].join("\n");
}

/** Install exactly what the lockfile says (a plain `npm install` over an old tree can leave it broken). */
export function npmCi(log: (line: string) => void = () => {}): void {
  log("installing dependencies (npm ci)…");
  const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: APP_DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`npm ci failed:\n${(r.stderr || r.stdout).trim().split("\n").slice(-8).join("\n")}`);
}

/** Can this install build the workerd host? Returns the first error line, or undefined when it's fine. */
export async function bundleProblem(): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), "hewn-bundle-"));
  try {
    const { buildHost } = await import("./supervisor/bundle.ts");
    await buildHost(dir);
    return undefined;
  } catch (e) {
    const m = (e as Error).message;
    return (/ERROR: .*/.exec(m)?.[0] ?? m.split("\n")[0]).slice(0, 200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Move the checkout to `to` (default: the newest release in this version's line), install, and
 * check it builds. On failure, goes back to where it was. Returns the old and new refs, and without
 * `to` the newest release of a newer line, which it doesn't move to.
 */
export async function upgradeCheckout(o: { to?: string; log?: (line: string) => void } = {}): Promise<{ from: string; to: string; changed: boolean; newerLine?: string }> {
  const log = o.log ?? (() => {});
  if (!isCheckout()) throw new Error(`${APP_DIR} isn't a git checkout: reinstall Hewn from the README`);
  if (git("status", "--porcelain", "--untracked-files=no").stdout.trim()) throw new Error(`${APP_DIR} has local changes; commit or discard them first`);
  const from = ok(git("describe", "--tags", "--always"), "git describe");
  log("fetching releases…");
  ok(git("fetch", "--tags", "--force", "--quiet", "origin"), "git fetch");
  const tags = releaseTags();
  if (!tags.length) throw new Error("no release tags found");
  const { tag: to, newerLine } = upgradeTarget(appVersion(), tags, o.to);
  if (!to) return { from, to: from, changed: false, newerLine };
  const head = ok(git("rev-parse", "HEAD"), "git rev-parse");
  if (ok(git("rev-parse", `${to}^{commit}`), "git rev-parse") === head) return { from, to, changed: false, newerLine };
  log(`switching ${from} → ${to}…`);
  ok(git("-c", "advice.detachedHead=false", "checkout", "--quiet", to), "git checkout");
  try {
    npmCi(log);
    const problem = await bundleProblem();
    if (problem) throw new Error(`the new version doesn't build here: ${problem}`);
  } catch (e) {
    log(`going back to ${from}…`);
    git("-c", "advice.detachedHead=false", "checkout", "--quiet", head);
    try {
      npmCi();
    } catch {
      // reported below
    }
    throw e;
  }
  return { from, to, changed: true, newerLine };
}

export const PACKAGE = "@hewntools/cli";
const npm = (...args: string[]) => spawnSync("npm", args, { encoding: "utf8" });

/** `npm view <package> versions`, or a plain reason when npm can't say (offline, not published). */
function viewVersions(): string {
  const r = npm("view", PACKAGE, "versions", "--json");
  if (r.status === 0) return r.stdout;
  if (/E404|404 Not Found/.test(r.stdout + r.stderr)) throw new Error(`${PACKAGE} isn't on npm (yet): nothing to upgrade to`);
  throw new Error(`couldn't ask npm for the newest Hewn (offline?): ${(r.stderr || r.stdout).trim().split("\n").find((l) => /npm error/.test(l))?.replace(/^npm error\s*/, "") ?? "npm view failed"}`);
}

/** Published versions of the CLI, as tags (v0.4.0 …), newest first (as releaseTags). */
export function publishedTags(view: () => string = viewVersions): string[] {
  const v = JSON.parse(view() || "[]") as string | string[];
  return (Array.isArray(v) ? v : [v]).map((x) => `v${x}`).reverse();
}

/** Whether npm can install into `prefix` without sudo. */
function writable(prefix: string): boolean {
  const dir = join(prefix, "lib", "node_modules");
  return spawnSync("test", ["-w", existsSync(dir) ? dir : prefix]).status === 0;
}

/**
 * The npm package: install the newest published release in this version's line (or `to`), then
 * check the new one starts. On failure, goes back to the old version. When the global folder needs
 * sudo, nothing runs: `command` is what to run instead. Without `to`, `newerLine` is the newest
 * release of a newer line, which it doesn't move to.
 */
export function upgradeNpm(o: { to?: string; log?: (line: string) => void; tags?: () => string[] } = {}): { from: string; to: string; changed: boolean; command?: string; newerLine?: string } {
  const log = o.log ?? (() => {});
  const from = appVersion();
  log("looking for releases…");
  const tags = (o.tags ?? publishedTags)();
  const { tag, newerLine } = upgradeTarget(from, tags, o.to);
  if (!tag) return { from, to: from, changed: false, newerLine };
  const to = tag.slice(1);
  if (to === from) return { from, to, changed: false, newerLine };
  // Into the prefix it came from (the global one, or ~/.local when that needed sudo).
  const prefix = NPM_PREFIX ?? npm("prefix", "-g").stdout.trim();
  const command = `npm install -g --prefix ${prefix} ${PACKAGE}@${to}`;
  if (!writable(prefix)) return { from, to, changed: false, command: `sudo ${command}`, newerLine };
  const install = (v: string) => ok(npm("install", "-g", "--prefix", prefix, "--no-audit", "--no-fund", `${PACKAGE}@${v}`), `npm install ${PACKAGE}@${v}`);
  log(`installing ${PACKAGE}@${to}…`);
  install(to);
  const check = spawnSync(process.execPath, [join(APP_DIR, "dist", "cli.js"), "version"], { encoding: "utf8" });
  if (check.status !== 0 || check.stdout.trim() !== to) {
    log(`the new version doesn't start here; going back to ${from}…`);
    install(from);
    throw new Error(`${PACKAGE}@${to} didn't start: ${(check.stderr || check.stdout).trim().split("\n").slice(-3).join(" ")}`);
  }
  return { from, to, changed: true, newerLine };
}

/**
 * The newest release in this version's line ("0.3.4"), from the same feed `hewn upgrade` uses (npm,
 * or the checkout's release tags), checked in the background at most twice a day. null until known
 * or while offline. A pre-release is never one (newestInLine).
 */
let latestCache: { at: number; value: string | null; newer: string | null; running: boolean } = { at: 0, value: null, newer: null, running: false };
const run = (cmd: string, args: string[], cwd?: string) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { cwd, timeout: 15_000, encoding: "utf8" }, (e, out) => (e ? reject(e) : resolve(out))));
export function latestRelease(now = Date.now()): string | null {
  if (!latestCache.running && now - latestCache.at > 12 * 3600_000) {
    latestCache.running = true;
    const version = appVersion();
    const tags = isCheckout()
      ? run("git", ["ls-remote", "--tags", "--refs", "origin", "v*"], APP_DIR).then((out) => out.split("\n").map((l) => l.split("refs/tags/")[1]).filter((t): t is string => !!t && /^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(t)))
      : run("npm", ["view", PACKAGE, "versions", "--json"]).then((out) => publishedTags(() => out));
    tags
      .then((t) => (latestCache = { at: Date.now(), value: newestInLine(version, t)?.slice(1) ?? version, newer: newestNewerLine(version, t)?.slice(1) ?? null, running: false }))
      .catch(() => (latestCache = { at: Date.now() - 11 * 3600_000, value: null, newer: null, running: false }));
  }
  return latestCache.value;
}

/** The newest release of a newer line ("0.5.0" for a Hewn on 0.4.x), from the same check as latestRelease. null when none is out, or until known. */
export function newerLineRelease(now = Date.now()): string | null {
  latestRelease(now);
  return latestCache.newer;
}

/** One bullet of a release's notes, as written. One with a list under it carries that list's bullets too. */
export type ReleaseNote = string | { text: string; sub: string[] };

/** One release's notes, from CHANGELOG.md: its version, date, and its bullets as written. */
export interface ReleaseNotes {
  version: string;
  date?: string;
  items: ReleaseNote[];
}

/** Where the notes are read: the changelog on the hewn repo's main branch. */
export const CHANGELOG_RAW = "https://raw.githubusercontent.com/hewntools/hewn/main/CHANGELOG.md";

/**
 * The notes of releases newer than `version` in its 0.x line (newest first, at most `max`), from a
 * CHANGELOG.md in this repo's format: "## 0.4.2 (2026-10-21)" headings, "- " bullets (continuation
 * lines indented). An indented "- " is a sub-bullet of the bullet above it, at any depth, and a
 * continuation line joins the bullet or sub-bullet it follows. After a blank line it joins, as in
 * Markdown, the one whose text it is indented as far as: the last sub-bullet, else the sub-bullet
 * that one is under, and so on up to the bullet itself; a list it has left stays left for the
 * lines after it. Two things the notes don't keep, so the
 * CHANGELOG doesn't write them: a list under a sub-bullet is read as more sub-bullets of the same
 * bullet, and a paragraph after a list joins the text before that list, so it reads ahead of it.
 * Unreleased headings are skipped.
 */
export function notesSince(changelog: string, version: string, max = 3): ReleaseNotes[] {
  const line = version.split(".").slice(0, 2).join(".");
  const newer = (v: string) => {
    const [a, b] = [v, version].map((x) => x.split("-")[0].split(".").map(Number));
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };
  const out: ReleaseNotes[] = [];
  let cur: ReleaseNotes | undefined;
  // For the bullet being read: the column each of its sub-bullets' text starts at, which of them the last line of text
  // went to (-1: the bullet itself), and whether a blank line has come since that line.
  let cols: number[] = [];
  let to = -1;
  let gap = false;
  for (const raw of changelog.split("\n")) {
    const head = /^## (\d+\.\d+\.\d+)(?:\s+\(([^)]*)\))?\s*$/.exec(raw);
    if (head) {
      cur = /^\d{4}-\d\d-\d\d$/.test(head[2] ?? "") && head[1].startsWith(`${line}.`) && newer(head[1]) ? { version: head[1], date: head[2], items: [] } : undefined;
      if (cur) out.push(cur);
      continue;
    }
    if (/^## /.test(raw)) cur = undefined;
    if (!cur) continue;
    if (!raw.trim()) {
      gap = true;
      continue;
    }
    if (raw.startsWith("- ")) {
      cur.items.push(raw.slice(2).trim());
      cols = [];
      to = -1;
    } else if (/^\s+\S/.test(raw) && cur.items.length) {
      const at = cur.items.length - 1;
      const item = cur.items[at];
      const text = raw.trim();
      const indent = raw.length - raw.trimStart().length;
      if (text.startsWith("- ")) {
        cur.items[at] = typeof item === "string" ? { text: item, sub: [text.slice(2).trim()] } : { text: item.text, sub: [...item.sub, text.slice(2).trim()] };
        to = cols.push(indent + 2) - 1;
      } else if (typeof item === "string") cur.items[at] = `${item} ${text}`;
      else {
        // Without a blank line it joins what the last line of text went to. After one, it leaves each sub-bullet whose
        // text starts further right than it does, for the one that sub-bullet is under (the nearest before it that
        // starts further left), up to the bullet itself.
        while (gap && to >= 0 && cols[to] > indent) {
          const col = cols[to--];
          while (to >= 0 && cols[to] >= col) to--;
        }
        if (to < 0) item.text += ` ${text}`;
        else item.sub[to] += ` ${text}`;
      }
    }
    gap = false;
  }
  return out.slice(0, max);
}

let notesCache: { at: number; text: string | null; running: boolean } = { at: 0, text: null, running: false };
/**
 * The notes of the newer releases, for About's upgrade card: fetched in the background with the
 * release check (at most twice a day). Empty until known, offline, or when up to date.
 */
export function latestNotes(now = Date.now(), fetchImpl: typeof fetch = fetch): ReleaseNotes[] {
  if (!notesCache.running && now - notesCache.at > 12 * 3600_000) {
    notesCache.running = true;
    fetchImpl(CHANGELOG_RAW, { signal: AbortSignal.timeout(15_000) })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((text) => (notesCache = { at: Date.now(), text, running: false }))
      .catch(() => (notesCache = { at: Date.now() - 11 * 3600_000, text: notesCache.text, running: false }));
  }
  return notesCache.text ? notesSince(notesCache.text, appVersion()) : [];
}
