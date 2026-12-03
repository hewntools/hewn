// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

let root: string | undefined;

/**
 * Where Hewn's own temp work goes (the npm audit's folder, the browser's profile, OpenCode asked about your config):
 * a folder in Hewn's home, out of the builders' reach (their sandbox closes the home), never the system's temp folder,
 * which other programs (and, before 0.4.13, builds) can read. Emptied when Hewn starts; the system's temp folder only
 * until then (a CLI command).
 */
export const scratchDir = () => root ?? tmpdir();

/** Hewn's home is known (`hewn serve`): its scratch folder, emptied of what a run before left. */
export function setScratch(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  root = dir;
}
