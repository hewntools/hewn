// SPDX-License-Identifier: AGPL-3.0-or-later
// The manifest's names before ABI 2.9 (Hewn 0.5.0), and the one place they are read: the file capability.json (now
// app.json), `requires.capabilities` (now `requires.apps`), the kind "capability" (now "app", the default) and the grant
// "capability:<id>/<op>" an owner gives (now "app:…"). Hewn reads both names through 0.5.x and refuses a folder or a
// manifest that has both. A manifest is brought to one shape where it enters (normaliseManifest), a stored one where its
// row is read; a version's row is stored as the app's files have it. Hewn moves an app to the new names by using it
// (toAppNames): a change, a client's pack, a share.
//
// REMOVED IN 0.6.0 (ABI 3.0): this file goes, `manifestPath` becomes "app.json or nothing", `normaliseManifest` goes with
// its callers' calls (0.6.0's upgrade step moves stored manifests and grants to the new names), and so do these, each
// marked "REMOVED IN 0.6.0" or calling something here:
// - core manifest.ts: the both-fields check in validateManifest; the "kind" ABI row's exemption for "app"; requiredApps
//   in the ABI rows and in stampSource
// - core bundle.ts: unpackBundle's both-files check; bundleFormatOf (format 2 always, then)
// - core platform.ts activeManifest, platform/discovery.ts get, platform/trying.ts manifest: withOldNames
// - core platform/grants.ts (approve, decline, revoke) and platform/builds.ts approveNow: grantAsKept; grants.ts
//   optionalGrants and wantedGrants: requiredApps
// - core platform/validation.ts: the old-names note (OLD_NAMES_STEP, its part in a check's text), "(or capability.json,
//   its name before 0.5.0)" when there's no manifest, and the row stored as written (insertVersion)
// - core platform/builds.ts: glyphOf's OLD_MANIFEST_FILE fallback, "(or capability.json …)" in manifestIn; toAppNames in
//   manifestOnlyModify, filesOnlyModify, openWorkspace and packFiles; MANIFEST_NOTE in BUILDER.md
// - core platform/submissions.ts: "(or capability.json …)" in newToolId; platform/sharing.ts: toAppNames in shareFiles
// - core failure.ts: the both-files title and requires.capabilities in a failure's words
// - core widgets.ts: the default kind under its three names in widgetsBuildProblems
// - core files.ts: OTHER_TOOLS.md in WORKSPACE_ONLY; core code.ts: namedAsFiles
// - cli workbench.ts: "(or capability.json …)" in the copy builder, toAppNames in carryOver; cli cli.ts: the old-names line on install and the
//   manifest's name in the archived-id message; cli intake.ts: requires.capabilities in a shared file's reading and the
//   manifest's name in the code reading's prompt
// - host-workerd surface/ui.ts: capabilityId beside appId in a page's api/invoke
import { MANIFEST_FILE, OLD_MANIFEST_FILE } from "@hewntools/spec/manifest.ts";
import type { AppManifest } from "@hewntools/spec/manifest.ts";
import { PlatformError } from "./errors.ts";

export { MANIFEST_FILE, OLD_MANIFEST_FILE };

/** The manifest's file names, the one to write first. */
export const MANIFEST_FILES = [MANIFEST_FILE, OLD_MANIFEST_FILE] as const;

/** Why a folder or a file with both manifest files is refused (the words after its own name: "<the folder> has both…"). */
export const BOTH_FILES = `has both ${MANIFEST_FILE} and ${OLD_MANIFEST_FILE}, two manifests: keep ${MANIFEST_FILE} (${OLD_MANIFEST_FILE} is its name before Hewn 0.5.0) and delete ${OLD_MANIFEST_FILE}`;
/** Why a manifest with both fields is refused. */
export const BOTH_FIELDS = `requires has both "apps" and "capabilities": keep "apps" ("capabilities" is its name before Hewn 0.5.0) and move what "capabilities" lists into it`;

/**
 * Which file holds the manifest, given what's there: app.json, or capability.json (its name before ABI 2.9). Undefined
 * when neither is; a PlatformError (invalid_request) when both are, saying "<what> has both…".
 */
export function manifestPath(has: ((path: string) => boolean) | Record<string, unknown>, what = "The app"): string | undefined {
  const there = typeof has === "function" ? has : (p: string) => Object.hasOwn(has, p) && has[p] !== undefined;
  if (there(MANIFEST_FILE) && there(OLD_MANIFEST_FILE)) throw new PlatformError("invalid_request", `${what} ${BOTH_FILES}.`);
  return MANIFEST_FILES.find(there);
}

/** Whether a path is a manifest under either name. */
export const isManifestPath = (path: string) => (MANIFEST_FILES as readonly string[]).includes(path);

/**
 * The manifest as the rest of Hewn reads it: what `requires.capabilities` lists is in `requires.apps`. A copy when it
 * moves anything; the same object otherwise. `kind` stays as written, so what's handed out has it as the app has it
 * (the default kind under its names is one kind where it's compared: widgetsBuildProblems). A manifest with both fields
 * keeps them: validation refuses it (BOTH_FIELDS), and nothing past validation has one.
 */
export function normaliseManifest<T extends AppManifest | undefined | null>(m: T): T {
  if (!m || typeof m !== "object") return m;
  const req = m.requires;
  if (!req || typeof req !== "object" || !("capabilities" in req) || "apps" in req) return m;
  const { capabilities, ...rest } = req;
  return { ...m, requires: { ...rest, apps: capabilities } } as T;
}

/** The apps a manifest calls, under either name: for a manifest as written (validation, stamping), before it's normalised. */
export const requiredApps = (m: AppManifest) => m.requires?.apps ?? m.requires?.capabilities ?? [];

const decoder = new TextDecoder();
/**
 * The manifest in an app's files (a version's, a workspace's, a shared file's), as the rest of Hewn reads it. A
 * PlatformError (invalid_request) when neither file is there or both are; a SyntaxError when it isn't JSON.
 */
export function manifestOf(files: Record<string, Uint8Array | undefined>, what = "The app"): AppManifest {
  const path = manifestPath(files, what);
  if (!path) throw new PlatformError("invalid_request", `${what} has no ${MANIFEST_FILE} (or ${OLD_MANIFEST_FILE}, its name before 0.5.0).`);
  return normaliseManifest(JSON.parse(decoder.decode(files[path])));
}

/**
 * A manifest Hewn hands out (an agent's apps_get or capabilities_get, an app page's hewn.manifest(), the web client) with
 * the old name beside the new: `requires.capabilities` beside `requires.apps`, the same list, for code written before
 * 0.5.0. Through 0.5.x only.
 */
export function withOldNames<T extends AppManifest>(m: T): T {
  if (!m.requires?.apps) return m;
  return { ...m, requires: { ...m.requires, capabilities: m.requires.apps } };
}

/**
 * The manifest in an app's files as written, and its file's name: for a change Hewn makes and writes back (a stamp, a
 * new hue, a license), so the file keeps its name and its fields keep theirs. Throws as `manifestOf` does.
 */
export function writtenManifest(files: Record<string, Uint8Array | undefined>, what = "The app"): { path: string; manifest: AppManifest } {
  const path = manifestPath(files, what);
  if (!path) throw new PlatformError("invalid_request", `${what} has no ${MANIFEST_FILE} (or ${OLD_MANIFEST_FILE}, its name before 0.5.0).`);
  return { path, manifest: JSON.parse(decoder.decode(files[path])) };
}

/**
 * A grant as the owner gives it (`hewn grants approve`, Allow, Deny, Revoke): another app's operation is "app:<id>/<op>"
 * from 0.5.0 or "capability:<id>/<op>" before, and Hewn keeps it as "capability:…" through 0.5.x (0.6.0's upgrade
 * step moves the stored grants).
 */
export const grantAsKept = (grant: string) => (grant.startsWith("app:") ? `capability:${grant.slice(4)}` : grant);

/**
 * Switching over: what a manifest as written still calls by its name from before 0.5.0, as one sentence for the result
 * of a check, a submit or an install from a folder (a source a person wrote), or null when it uses none.
 */
export function oldNamesNote(m: AppManifest, file: string): string | null {
  if (!m || typeof m !== "object") return null;
  const old = [
    ...(file === OLD_MANIFEST_FILE ? [`${OLD_MANIFEST_FILE} is now ${MANIFEST_FILE}`] : []),
    ...(m.requires && "capabilities" in m.requires ? ["requires.capabilities is now requires.apps"] : []),
    ...(m.kind === "capability" ? ['the kind "capability" is now "app"'] : []),
  ];
  if (!old.length) return null;
  const listed = old.length === 1 ? old[0] : `${old.slice(0, -1).join(", ")} and ${old.at(-1)}`;
  return `it uses names from before Hewn 0.5.0, which are removed in 0.6.0: ${listed}`;
}

/**
 * Where each key of a JSON text stands, by its path ("requires.capabilities") to the [start, end) of the key's string,
 * and each string value's, by the path of its key: just enough of a reader to rename a key or a value where it stands.
 */
function jsonTokens(src: string): { keys: Map<string, [number, number]>; values: Map<string, [number, number]> } {
  const keys = new Map<string, [number, number]>();
  const values = new Map<string, [number, number]>();
  // One frame per object or array open: its path, and for an object the key just read and whether a key comes next.
  const stack: { path: string; object: boolean; key?: string; expectKey: boolean }[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      const end = j + 1;
      const top = stack.at(-1);
      const raw = JSON.parse(src.slice(i, end)) as string;
      if (top?.object && top.expectKey) {
        top.key = raw;
        top.expectKey = false;
        keys.set(top.path ? `${top.path}.${raw}` : raw, [i, end]);
      } else if (top?.object && top.key !== undefined) {
        values.set(top.path ? `${top.path}.${top.key}` : top.key, [i, end]);
      }
      i = end;
      continue;
    }
    if (c === "{" || c === "[") {
      const top = stack.at(-1);
      const path = top ? (top.object ? (top.path ? `${top.path}.${top.key}` : top.key!) : `${top.path}[]`) : "";
      stack.push({ path, object: c === "{", expectKey: c === "{" });
    } else if (c === "}" || c === "]") stack.pop();
    else if (c === ",") {
      const top = stack.at(-1);
      if (top?.object) top.expectKey = true;
    }
    i++;
  }
  return { keys, values };
}

/**
 * An app's files moved to the names of 0.5.0: capability.json renamed to app.json, and in the manifest (under either
 * name) `requires.capabilities` renamed to `requires.apps` and the kind "capability" to "app", each where it stands, so
 * the file's other text, its key order and its lines don't change. Null when there's nothing to move (on the new names
 * already, or no manifest); a PlatformError when both files are there (manifestPath). Hewn moves an app over by using
 * it: when a change's workspace opens, and when it packs or shares an app. The Official Apps were moved by it too.
 * REMOVED IN 0.6.0, when 0.6.0's upgrade step moves what is left.
 */
export function toAppNames(files: Record<string, Uint8Array>): Record<string, Uint8Array> | null {
  return renamed(files, "app");
}

/**
 * The inverse of toAppNames, for showing only: files on the app names as a manifest under the names from before 0.5.0
 * would have them, so a change handed over on the old names is compared with a base on the new in one shape
 * (namedAsFiles). Null when there's nothing to rename. REMOVED IN 0.6.0.
 */
export function toOldNames(files: Record<string, Uint8Array>): Record<string, Uint8Array> | null {
  return renamed(files, "old");
}

function renamed(files: Record<string, Uint8Array>, to: "app" | "old"): Record<string, Uint8Array> | null {
  const path = manifestPath(files);
  if (!path) return null;
  const [file, fromKey, toKey, fromKind, toKind] = to === "app" ? [MANIFEST_FILE, "capabilities", "apps", "capability", "app"] : [OLD_MANIFEST_FILE, "apps", "capabilities", "app", "capability"];
  let src = decoder.decode(files[path]);
  let m: AppManifest | undefined;
  try {
    m = JSON.parse(src);
  } catch {
    m = undefined; // Not JSON: renamed as it is, and validation says what's wrong with it.
  }
  let changed = false;
  if (m && typeof m === "object") {
    const { keys, values } = jsonTokens(src);
    // From the end, so a replacement doesn't move the others.
    const edits: [number, number, string][] = [];
    const req = m.requires as Record<string, unknown> | undefined;
    if (req && typeof req === "object" && fromKey in req && !(toKey in req) && keys.has(`requires.${fromKey}`)) edits.push([...keys.get(`requires.${fromKey}`)!, `"${toKey}"`]);
    if (m.kind === fromKind && values.has("kind")) edits.push([...values.get("kind")!, `"${toKind}"`]);
    for (const [from, end, by] of edits.sort((a, b) => b[0] - a[0])) src = src.slice(0, from) + by + src.slice(end);
    changed = edits.length > 0;
  }
  if (path === file && !changed) return null;
  const { [path]: _, ...rest } = files;
  return { ...rest, [file]: changed ? new TextEncoder().encode(src) : files[path] };
}

/**
 * A retry's workspace, carried on from the failed build's (Workbench.carryOver), on the app names: toAppNames, and
 * without the files Hewn writes for builders that the retry writes afresh, so no rule the owner since changed, and no
 * file under its name before 0.5.0 (OTHER_TOOLS.md, owner-instructions/every-tool.md), is left beside the new ones. A
 * workspace with both manifests is carried as it is, the rest of its work kept: its builder is told to keep one
 * (BOTH_FILES). REMOVED IN 0.6.0 for the names; the rule files stay dropped.
 */
export function carriedOnAppNames(files: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const kept = Object.fromEntries(Object.entries(files).filter(([path]) => path !== "OTHER_TOOLS.md" && !path.startsWith("owner-instructions/")));
  try {
    return toAppNames(kept) ?? kept;
  } catch {
    return kept;
  }
}
