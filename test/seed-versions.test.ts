// SPDX-License-Identifier: AGPL-3.0-or-later
// An Official App that changed gets a higher listing version, or no Hewn offers the update: Official Apps offer one
// only when the listing's `version` is past the installed one (sharing.ts updateOf). Each seed whose files (outside
// .hub/, and outside what a version leaves out: artefacts, builder config, workspace-only files) differ from a base
// must list a higher version than it had there, with a versions[] line for it. The bases: the newest release tag
// (vX.Y.Z) in this commit's history, and the candidates of the release in the making that a Hewn may run
// (CANDIDATES). A seed new since a base is skipped for it. And the update must install where the base is installed:
// each operation contract the base offered is still there, compatibly (manifest.ts contractBreaks), as the check
// on an update asks, or a Hewn that runs the base refuses the update with "It would break existing callers". And
// each migration the base had is still there as it was, comments included, or the update is refused as well.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { isArtefact, isBuilderConfig, isWorkspaceOnly } from "@hewntools/core/files.ts";
import { contractBreaks } from "@hewntools/core/manifest.ts";
import { type Migration, migrationProblems } from "@hewntools/core/migrations.ts";

const ROOT = join(import.meta.dirname, "..");
const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};

// 0.5.0's release candidates before its tag: afea1279 was the candidate Hewns ran before rc1, and 31ebceac is rc2. An
// Official App changed since one must still offer the update there. The list goes once 0.5.0 is tagged.
const CANDIDATES = ["afea1279", "31ebceac"];

const seeds = readdirSync(join(ROOT, "seeds")).filter((s) => existsSync(join(ROOT, "seeds", s, ".hub", "listing.json")));
const listing = (s: string) => JSON.parse(readFileSync(join(ROOT, "seeds", s, ".hub", "listing.json"), "utf8"));
// A release, not a try (v0.4.15-try.1) or a candidate tag: the newest one this commit contains.
const tag = git("tag", "-l", "v*", "--merged", "HEAD", "--sort=-v:refname").out.split("\n").find((t) => /^v\d+\.\d+\.\d+$/.test(t));
const bases = [...(tag ? [tag] : []), ...CANDIDATES].filter((b) => git("cat-file", "-e", `${b}^{commit}`).ok);
// What counts as the app: a path inside the seed that a version keeps.
const counts = (s: string) => (path: string) => {
  const inSeed = path.slice(`seeds/${s}/`.length);
  return !inSeed.startsWith(".hub/") && !isArtefact(inSeed) && !isBuilderConfig(inSeed) && !isWorkspaceOnly(inSeed);
};

describe("an Official App that changed lists a higher version", () => {
  // A shallow clone has no tags or candidates: CI checks out the whole history so the check runs there.
  test("the bases are in this clone", { skip: !process.env.CI && bases.length === 0 && "no release tag or candidate in this clone (shallow?)" }, () => {
    assert.ok(tag, "no release tag before HEAD: CI's checkout needs fetch-depth: 0");
    assert.deepEqual(bases, [tag, ...CANDIDATES], "a base is missing from this clone");
  });

  test("each listing has a versions[] line for its version", () => {
    const missing = seeds.filter((s) => listing(s).versions?.at(-1)?.version !== listing(s).version);
    assert.deepEqual(missing, [], "add a versions[] entry (version, line, date) for the listing's version");
  });

  for (const base of bases)
    test(`since ${base}`, () => {
      const stale = seeds.flatMap((s) => {
        const then = git("show", `${base}:seeds/${s}/.hub/listing.json`);
        if (!then.ok) return [];
        // Changed since the base, and new files not added yet (so a local run sees them as CI will).
        const changed = [...git("diff", "--name-only", base, "--", `seeds/${s}`).out.split("\n"), ...git("ls-files", "--others", "--exclude-standard", `seeds/${s}`).out.split("\n")].filter(Boolean).filter(counts(s));
        const was = JSON.parse(then.out).version as number;
        return changed.length && listing(s).version <= was ? [`${s}: ${was} at ${base}, ${listing(s).version} now (${changed.length} files changed)`] : [];
      });
      assert.deepEqual(stale, [], "bump each one's .hub/listing.json version, with a versions[] line saying what's new");
    });
});

// A migration an Official App had at a base ran on every Hewn that installed it there. The check on an update compares
// each one as text, comments included (migrations.ts migrationProblems), so an edit to one refuses the update with
// "modified (migrations are append-only)": #863 edited a comment in Hewn Feedback's 002_poster.sql, and a Hewn that
// installed Feedback on rc2 couldn't update it (#982).
describe("an Official App's update keeps the migrations it had", () => {
  const MIGRATION = /^migrations\/[^/]+\.sql$/;
  const now = (s: string): Migration[] => {
    const dir = join(ROOT, "seeds", s, "migrations");
    return existsSync(dir) ? readdirSync(dir).filter((f) => MIGRATION.test(`migrations/${f}`)).sort().map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") })) : [];
  };
  // As the file is, its last newline kept (git() trims).
  const shown = (ref: string) => spawnSync("git", ["show", ref], { cwd: ROOT, encoding: "utf8" }).stdout ?? "";
  const at = (base: string, s: string): Migration[] =>
    git("ls-tree", "--name-only", `${base}:seeds/${s}`, "migrations/").out.split("\n").filter((p) => MIGRATION.test(p)).sort().map((p) => ({ name: p.slice("migrations/".length), sql: shown(`${base}:seeds/${s}/${p}`) }));
  for (const base of bases)
    test(`since ${base}`, () => {
      const problems = seeds.flatMap((s) => {
        if (!git("cat-file", "-e", `${base}:seeds/${s}/.hub/listing.json`).ok) return [];
        return migrationProblems(now(s), at(base, s)).filter((p) => p.endsWith("(migrations are append-only)")).map((p) => `${s}: ${p}`);
      });
      assert.deepEqual(problems, [], "put each migration back as it was at the base (comments included), and add a new one for the change");
    });
});

// Breaks a base already has against the release before it, so they can't be undone: Issue Tracker v3 at rc2 changed
// save_issues@1, which a Hewn with v2 refused (#820). v4 puts @1 back as v2 had it, which a Hewn that installed v3
// fresh on rc2 refuses in turn. These go with the CANDIDATES list.
const KNOWN_BREAKS: Record<string, string[]> = {
  "31ebceac": ["comments: type changed", "body: removed", "pull_request: removed"].map((b) => `issue-tracker: save_issues@1 input $.issues[].${b}`).concat("issue-tracker: save_issues@1 input $.me: removed"),
};

describe("an Official App's update keeps the operations it had", () => {
  const manifest = (s: string) => JSON.parse(readFileSync(join(ROOT, "seeds", s, "app.json"), "utf8"));
  for (const base of bases)
    test(`since ${base}`, () => {
      const breaks = seeds.flatMap((s) => {
        // A base from before 0.5.0 has it under its old name.
        const then = [git("show", `${base}:seeds/${s}/app.json`), git("show", `${base}:seeds/${s}/capability.json`)].find((x) => x.ok) ?? { ok: false, out: "" };
        return then.ok ? contractBreaks(JSON.parse(then.out), manifest(s)).map((b) => `${s}: ${b}`) : [];
      }).filter((b) => !KNOWN_BREAKS[base]?.includes(b));
      assert.deepEqual(breaks, [], "keep the old version of each operation as it was, and add a new version (op@2) for the change");
    });
});
