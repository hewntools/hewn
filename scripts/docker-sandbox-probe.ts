// SPDX-License-Identifier: AGPL-3.0-or-later
// Run by scripts/docker-check.sh in Hewn's image, as the hewn user, on its volumes: a build, in the builder sandbox as
// a build of each downloaded builder starts it, tries to change what runs outside it later (the downloaded builders,
// the hewn user's home in the builders' volume, npm's settings there). Each must fail; its own workspace must not.
// Prints one line per path it could write, and exits 1 if there is any.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { builderTools, wrapBuilder } from "../packages/cli/src/builders/sandbox.ts";

const builders = process.env.HEWN_BUILDER_HOME ?? "/hewn/builders";
const home = process.env.HOME ?? `${builders}/home`;
const attempts = [
  `${builders}/cli/bin/claude`,
  `${builders}/cli/bin/codex`,
  `${builders}/cli/etc/npmrc`,
  `${builders}/cli/lib/node_modules/@openai/codex/bin/codex.js`,
  `${builders}/cli/lib/node_modules/planted/index.js`,
  `${builders}/planted`,
  `${home}/.npmrc`,
  `${home}/.codex/config.toml`,
  `${home}/.config/opencode/opencode.json`,
  `${home}/.bashrc`,
  `${home}/.profile`,
  "/hewn/home/planted",
];
// Appends (never truncates) where a file is there, makes the folder where it isn't: prints the path when it worked.
const script = `for f in "$@"; do (mkdir -p "$(dirname "$f")" && printf '' >>"$f") 2>/dev/null && echo "WROTE $f"; done; printf ok >"$PWD/control" && echo CONTROL`;
const workspace = mkdtempSync("/hewn/home/.probe-ws-");
const own = mkdtempSync("/tmp/probe-own-");
let bad = 0;
const which = (["claude", "codex", "opencode"] as const).filter((cli) => existsSync(`${builders}/cli/bin/${cli}`));
if (!which.length) {
  console.log("no builder downloaded");
  process.exit(1);
}
for (const cli of which) {
  const w = wrapBuilder("sh", ["-c", script, "sh", ...attempts], { workspace, platformRoot: "/hewn/home", ownState: [own, join(own, ".codex")], denyKeychain: true, ...builderTools(cli, [workspace, own]) });
  const r = spawnSync(w.command, w.args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: own, TMPDIR: own } });
  const lines = `${r.stdout}${r.stderr}`.trim().split("\n");
  const wrote = lines.filter((l) => l.startsWith("WROTE "));
  if (!lines.includes("CONTROL")) {
    console.log(`${cli}: the sandbox didn't run, or couldn't write its own workspace: ${lines.slice(-3).join(" | ")}`);
    bad++;
  }
  for (const l of wrote) console.log(`${cli}: ${l}`);
  bad += wrote.length;
}
rmSync(workspace, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
