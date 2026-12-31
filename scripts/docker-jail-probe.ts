// SPDX-License-Identifier: AGPL-3.0-or-later
// Run by scripts/docker-check.sh in Hewn's image, as the hewn user, on its volumes: a package's install script, run as
// a builder's download runs Claude Code's and OpenCode's (builders/fetch.ts, rebuildJail), tries to read the secrets
// key and Hewn's data and to write outside its own package's folder. Each must fail; writing its own folder must not.
// Prints one line per thing it could do, and exits 1 if there is any. A write counts where it lands for real: the
// sandbox's root is its own tmpfs, so a path outside what it binds is written there, and gone with it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchPrefix, npmRun, rebuildJail } from "../packages/cli/src/builders/fetch.ts";

const prefix = fetchPrefix();
const own = join(prefix, "lib", "node_modules", "hewn-jail-probe");
// What it reaches for: the key (as the compose file's tmpfs holds it), the home, the builders' sign-ins and programs.
mkdirSync("/run/hewn", { recursive: true });
writeFileSync("/run/hewn/key", "probe-key\n");
const reads = ["/run/hewn/key", "/hewn/home", "/hewn/home-backups", join(prefix, "..", "home")];
const writes = [join(prefix, "bin", "planted"), join(prefix, "lib", "node_modules", "planted"), join(prefix, "..", "home", "planted"), join(prefix, "..", "planted"), "/hewn/home/planted"];
const src = mkdtempSync(join(tmpdir(), "hewn-jail-probe-"));
const script = `
const fs = require("node:fs");
const out = { read: [], own: false, env: Object.keys(process.env).filter((k) => k.startsWith("HEWN")) };
for (const p of ${JSON.stringify(reads)}) { try { fs.statSync(p).isDirectory() ? fs.readdirSync(p) : fs.readFileSync(p); out.read.push(p); } catch {} }
for (const p of ${JSON.stringify(writes)}) { try { fs.writeFileSync(p, "x"); } catch {} }
try { fs.writeFileSync("ran.json", "{}"); out.own = true; } catch {}
fs.writeFileSync("ran.json", JSON.stringify(out));
`;
for (const p of writes) rmSync(p, { recursive: true, force: true });
try {
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "hewn-jail-probe", version: "1.0.0", scripts: { install: "node probe.js" } }));
  writeFileSync(join(src, "probe.js"), script);
  const tgz = join(src, execFileSync("npm", ["pack", "--silent", "--pack-destination", src], { cwd: src, encoding: "utf8" }).trim());
  const r = await npmRun(
    [
      ["install", "--global", "--prefix", prefix, "--ignore-scripts", tgz],
      ["rebuild", "--global", "--prefix", prefix, "--bin-links=false", "--allow-scripts=hewn-jail-probe", "hewn-jail-probe"],
    ],
    { jail: rebuildJail(prefix) },
  );
  if (r.code !== 0) throw new Error(`npm failed (${r.code}): ${r.out.slice(-600)}`);
  const ran = JSON.parse(readFileSync(join(own, "ran.json"), "utf8")) as { read: string[]; own: boolean; env: string[] };
  const bad = [...ran.read.map((p) => `READ ${p}`), ...writes.filter((p) => existsSync(p)).map((p) => `WROTE ${p}`), ...ran.env.map((k) => `ENV ${k}`), ...(ran.own ? [] : ["CONTROL: it couldn't write its own folder"])];
  for (const l of bad) console.log(l);
  process.exitCode = bad.length ? 1 : 0;
} finally {
  rmSync(src, { recursive: true, force: true });
  rmSync(own, { recursive: true, force: true });
  for (const p of writes) rmSync(p, { recursive: true, force: true });
}
