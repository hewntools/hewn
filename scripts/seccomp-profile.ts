// SPDX-License-Identifier: AGPL-3.0-or-later
// Makes docker/seccomp.json, the seccomp profile Hewn's compose file names: Docker's own default profile (moby/profiles,
// seccomp/default.json) with what Hewn's sandbox (bubblewrap) needs added, and nothing else changed. Run at each
// release (docs/internal/releasing.md), on the newest default:
//   node scripts/seccomp-profile.ts [<moby/profiles commit or tag>]   (default: main)
// It writes docker/seccomp.json and prints the commit it was made from. With --check, it makes the profile again from
// the commit docker/seccomp.json names and writes nothing: it fails when the file differs from what it makes.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

interface Rule {
  names: string[];
  action: string;
  args?: { index: number; value: number; op: string }[];
  comment?: string;
  includes?: { caps?: string[]; arches?: string[] };
  excludes?: { caps?: string[]; arches?: string[] };
  errnoRet?: number;
}
interface Profile {
  comment?: string[];
  defaultAction: string;
  syscalls: Rule[];
  [k: string]: unknown;
}

/** The system calls bubblewrap makes its namespaces and mounts with, which Docker's default allows only with CAP_SYS_ADMIN. */
export const SANDBOX_CALLS = ["clone", "unshare", "mount", "umount2", "pivot_root", "setns"];

/**
 * Docker's default profile, made Hewn's: its `clone` rules that refuse new namespaces to a container without
 * CAP_SYS_ADMIN go (one per argument order), and one rule allows the sandbox's calls. clone3 keeps Docker's answer
 * (ENOSYS: callers, bubblewrap and Chromium among them, fall back to clone). `from`: the commit it was made from.
 */
export function hewnProfile(base: Profile, from: string): Profile {
  const namespaceClone = (r: Rule) => r.names.length === 1 && r.names[0] === "clone" && r.action === "SCMP_ACT_ALLOW" && !!r.args?.length && !!r.excludes?.caps?.includes("CAP_SYS_ADMIN");
  const dropped = base.syscalls.filter(namespaceClone);
  if (dropped.length !== 2) throw new Error(`expected Docker's two clone rules that keep namespaces to CAP_SYS_ADMIN, found ${dropped.length}: read the new default before changing this`);
  const { comment: _ignored, ...rest } = base;
  return {
    comment: [
      "SPDX-License-Identifier: Apache-2.0",
      `Derived from Docker's default seccomp profile, seccomp/default.json of the Moby project's profiles (github.com/moby/profiles) at ${from}, licensed under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).`,
      "Changed by Hewn (scripts/seccomp-profile.ts): the two clone rules that keep new namespaces to CAP_SYS_ADMIN are removed, and the last rule allows clone, unshare, mount, umount2, pivot_root and setns, which Hewn's sandbox (bubblewrap) needs in this container. Nothing else differs.",
    ],
    ...rest,
    syscalls: [...base.syscalls.filter((r) => !namespaceClone(r)), { names: SANDBOX_CALLS, action: "SCMP_ACT_ALLOW", comment: "Hewn's sandbox (bubblewrap): its namespaces and mounts, without CAP_SYS_ADMIN" }],
  };
}

/** The moby/profiles commit a profile of Hewn's names in its comment as the one it was made from. */
export function madeFrom(profile: Profile): string {
  const sha = profile.comment?.map((line) => /\(github\.com\/moby\/profiles\) at ([0-9a-f]{40}),/.exec(line)?.[1]).find(Boolean);
  if (!sha) throw new Error("the profile's comment names no moby/profiles commit");
  return sha;
}

/** The profile as the script writes it. */
export const profileText = (profile: Profile) => `${JSON.stringify(profile, null, "\t")}\n`;

if (import.meta.main) {
  const out = join(resolve(import.meta.dirname, ".."), "docker", "seccomp.json");
  const check = process.argv[2] === "--check";
  const ref = check ? madeFrom(JSON.parse(readFileSync(out, "utf8"))) : (process.argv[2] ?? "main");
  const api = (path: string) => fetch(`https://api.github.com/repos/moby/profiles/${path}`, { headers: { accept: "application/vnd.github+json" } }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${path}: HTTP ${r.status}`))));
  const sha = ((await api(`commits/${encodeURIComponent(ref)}`)) as { sha: string }).sha;
  const res = await fetch(`https://raw.githubusercontent.com/moby/profiles/${sha}/seccomp/default.json`);
  if (!res.ok) throw new Error(`seccomp/default.json at ${sha}: HTTP ${res.status}`);
  const made = profileText(hewnProfile((await res.json()) as Profile, sha));
  if (check) {
    if (made !== readFileSync(out, "utf8")) {
      console.error(`docker/seccomp.json isn't what moby/profiles ${sha}'s default makes: run node scripts/seccomp-profile.ts ${sha} and read git diff docker/seccomp.json`);
      process.exit(1);
    }
    console.log(`docker/seccomp.json is what moby/profiles ${sha}'s default makes`);
  } else {
    writeFileSync(out, made);
    console.log(`docker/seccomp.json from moby/profiles ${sha}`);
  }
}
