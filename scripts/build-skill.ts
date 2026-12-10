// SPDX-License-Identifier: AGPL-3.0-or-later
// Writes skills/build-a-hewn-tool/SKILL.md from spec/builder-brief.md, and the same file into the Claude Code
// plugin (plugins/hewn/, which carries its own copy: a plugin gets only its own folder). Run: npm run skill (a test checks both are current).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_PATH, skillText } from "@hewntools/core/skill.ts";

const root = join(import.meta.dirname, "..");
const text = skillText(readFileSync(join(root, "spec", "builder-brief.md"), "utf8"));
for (const path of [SKILL_PATH, join("plugins", "hewn", SKILL_PATH)]) writeFileSync(join(root, path), text);
