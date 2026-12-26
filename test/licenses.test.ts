// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

// LICENSING.md: Apache-2.0 for spec/, packages/ui, seeds/, skills/, plugins/ and docker/seccomp.json; AGPL-3.0-or-later for the rest.
const ROOT = join(import.meta.dirname, "..");
const APACHE = ["spec/", "packages/ui/", "seeds/", "skills/", "plugins/", "docker/seccomp.json"];
const expected = (path: string) => (APACHE.some((p) => path.startsWith(p)) ? "Apache-2.0" : "AGPL-3.0-or-later");
// An Official App's migrations shipped before the header was asked for: a shipped migration can't change
// (migrations are append-only: an edited one would stop the update of every install), so these go without. A new one has it.
const SHIPPED_MIGRATIONS = new Set(
  ("aurora-watch/001_init daily-brief/001_init garmin-trend/001_init garmin-trend/002_saved_and_zone get-started/001_init " +
    "get-started/002_left_out gift-ideas/001_init gift-ideas/002_reminders_notes habits/001_init hewn-feedback/001_init " +
    "idea-tracker/001_init idea-tracker/002_shipped_and_url idea-tracker/003_active_status idea-tracker/004_stage_before " +
    "issue-tracker/001_init issue-tracker/002_needs_you kid-quotes/001_init plant-log/002_photos reading-list/002_covers " +
    "notion-backlog/001_init notion-backlog/002_zone plant-log/001_init reading-list/001_init running-log/001_init telegram/001_init " +
    "todoist-today/001_init todoist-today/002_saved_and_zone")
    .split(" ")
    .map((m) => `seeds/${m.replace("/", "/migrations/")}.sql`),
);

test("every source file names its licence in an SPDX header, matching its folder", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "packages", "spec", "seeds", "test", "scripts", "install.sh", "docker", ".dockerignore"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    // docker/: every file (its Dockerfile, compose file and the image's hewn script have no source extension).
    // seeds/ (the Official Apps): their pages and migrations too.
    .filter((f) => (/\.(ts|js|mjs|css|sh)$/.test(f) || (f.startsWith("seeds/") && /\.(html|sql)$/.test(f)) || f.startsWith("docker/") || f === ".dockerignore") && existsSync(join(ROOT, f)))
    .filter((f) => !SHIPPED_MIGRATIONS.has(f));
  assert.ok(files.length > 100);
  const wrong = files.flatMap((f) => {
    // A JSON file can't have a comment line: its "comment" key, first, holds the header (docker/seccomp.json).
    const head = readFileSync(join(ROOT, f), "utf8").split("\n").slice(0, f.endsWith(".json") ? 3 : 2).join("\n");
    const found = /SPDX-License-Identifier: ([\w.-]+)/.exec(head)?.[1];
    return found === expected(f) ? [] : [`${f}: ${found ?? "no header"} (expected ${expected(f)})`];
  });
  assert.deepEqual(wrong, []);
  // The list above names only migrations that exist: one renamed or removed leaves no hole for a new file.
  for (const m of SHIPPED_MIGRATIONS) assert.ok(existsSync(join(ROOT, m)), `${m} is listed as shipped but isn't there`);
});

test("every package carries its licence text and declares it", () => {
  const AGPL = readFileSync(join(ROOT, "LICENSE"), "utf8");
  const apache = readFileSync(join(ROOT, "spec", "LICENSE"), "utf8");
  assert.match(AGPL, /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/);
  assert.match(apache, /Apache License\s+Version 2\.0/);
  // skills/ has no package.json: its LICENSE, and SKILL.md's frontmatter (test/skill.test.ts). The plugin: its LICENSE and plugin.json (test/listings.test.ts).
  for (const dir of ["spec", "packages/core", "packages/host-workerd", "packages/ui", "packages/cli", "packages/test-host", "seeds", "skills", "plugins/hewn"]) {
    const want = expected(dir + "/");
    assert.equal(readFileSync(join(ROOT, dir, "LICENSE"), "utf8"), want === "Apache-2.0" ? apache : AGPL, `${dir}/LICENSE`);
    if (existsSync(join(ROOT, dir, "package.json"))) assert.equal(JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")).license, want, `${dir}/package.json`);
  }
  assert.equal(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).license, "AGPL-3.0-or-later");
});
