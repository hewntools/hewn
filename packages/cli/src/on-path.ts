// SPDX-License-Identifier: AGPL-3.0-or-later
// Where a program is on PATH, as `command -v` finds it, read from the folders themselves.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/** A shell's PATH when none is set. */
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Where the program named `bin` is on PATH (the first file there it may run, as a full path), or undefined; a bare name only. */
export function whereOnPath(bin: string, path = process.env.PATH ?? DEFAULT_PATH): string | undefined {
  if (!bin || bin.includes("/")) return undefined;
  for (const dir of path.split(delimiter)) {
    // An empty entry is the current folder, as for a shell.
    const at = resolve(dir || ".", bin);
    try {
      if (!statSync(at).isFile()) continue;
      accessSync(at, constants.X_OK);
      return at;
    } catch {
      // Not here, or not one it may run.
    }
  }
  return undefined;
}

/** Whether `bin` is on PATH (whereOnPath). */
export const onPath = (bin: string) => whereOnPath(bin) !== undefined;
