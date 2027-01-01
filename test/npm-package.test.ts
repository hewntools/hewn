// SPDX-License-Identifier: AGPL-3.0-or-later
// The npm packages as built for publishing (scripts/build-npm.ts): what's in them, and that they run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, describe, test } from "node:test";
import { appVersion, newestInLine, newestNewerLine, publishedTags, upgradeNpm } from "@hewntools/cli/upgrade.ts";
import { DOC_PAGES } from "@hewntools/core/docs.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "build", "npm", "cli");
const SPEC = join(ROOT, "build", "npm", "spec");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)).map((x) => `${f}/${x}`) : [f]));
const packed = (dir: string): string[] => JSON.parse(spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd: dir, encoding: "utf8" }).stdout)[0].files.map((f: { path: string }) => f.path);

describe("the npm packages", () => {
  before(() => {
    const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "scripts", "build-npm.ts")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  });

  test("@hewntools/cli ships the bundle, the prebuilt host, the web client, the UI kit, the docs pages, the Official tools and the licences; nothing else", () => {
    const pkg = JSON.parse(readFileSync(join(CLI, "package.json"), "utf8"));
    assert.equal(pkg.name, "@hewntools/cli");
    assert.equal(pkg.version, JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
    // The official MCP Registry checks that the published package names the server.json's server.
    assert.equal(pkg.mcpName, JSON.parse(readFileSync(join(ROOT, "server.json"), "utf8")).name);
    assert.deepEqual(pkg.bin, { hewn: "dist/cli.js" });
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["esbuild", "workerd"]);
    assert.match(pkg.dependencies.workerd, /^\d+\.\d+\.\d+$/, "workerd exactly: the size limit needs what that version offers");
    assert.equal(pkg.private, undefined);
    assert.ok(pkg.description && pkg.keywords?.includes("mcp"), "npm shows a description and keywords");
    const list = packed(CLI);
    for (const f of list) assert.match(f, /^(dist\/(cli\.js|host\/(worker\.js|tools-worker\.js|capability-runtime\.js|capability-guard\.js|builder-brief\.md)|web\/.+|platform-ui\/.+|seeds\/.+|skills\/([\w-]+\/SKILL\.md|LICENSE)|docs\/(spec\/)?([\w-]+\.md|LICENSE))|README\.md|LICENSE|LICENSING\.md|CHANGELOG\.md|package\.json)$/, f);
    for (const f of ["dist/cli.js", "dist/host/worker.js", "dist/host/tools-worker.js", "dist/host/capability-guard.js", "dist/web/index.html", "dist/platform-ui/session.js", "dist/platform-ui/LICENSE", "dist/docs/spec/LICENSE", "dist/seeds/shelf.json", "dist/seeds/habits/app.json", "dist/seeds/LICENSE", "dist/skills/build-a-hewn-app/SKILL.md", "LICENSE"]) assert.ok(list.includes(f), f);
    for (const f of files(join(ROOT, "packages", "host-workerd", "web"))) assert.ok(list.includes(`dist/web/${f}`), `the web client's ${f}`);
    // Every tool on the shelf with its listing (Official Tools leave out one without, silently).
    for (const id of JSON.parse(readFileSync(join(ROOT, "seeds", "shelf.json"), "utf8")).tools) assert.ok(list.includes(`dist/seeds/${id}/.hub/listing.json`), `${id}'s listing`);
    // The docs hewn_docs and the intake read, where assetDirs() looks for them: docs/x.md in dist/docs/, spec/x.md in dist/docs/spec/.
    for (const page of DOC_PAGES) {
      const f = `dist/docs/${page.replace(/^docs\//, "")}`;
      assert.ok(list.includes(f), f);
      assert.equal(readFileSync(join(CLI, f), "utf8"), readFileSync(join(ROOT, page), "utf8"), f);
    }
  });

  test("the README on npm links each docs page to the docs site, and the rest of the repo to GitHub", () => {
    const readme = readFileSync(join(CLI, "README.md"), "utf8");
    const links = [...readme.matchAll(/\]\(([^)\s]+)\)|\b(?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1] ?? m[2]);
    const source = readFileSync(join(ROOT, "README.md"), "utf8");
    const pages = [...source.matchAll(/\]\((docs\/[\w-]+\.md(?:#[^)\s]*)?)\)/g)].map((m) => m[1]);
    assert.ok(pages.length > 0, "the README links docs pages");
    for (const p of pages) {
      const [, name, hash = ""] = /^docs\/([\w-]+)\.md(#.*)?$/.exec(p)!;
      assert.ok(links.includes(`https://docs.hewn.tools/${name === "README" ? "" : `${name}/`}${hash}`), `${p} goes to the docs site`);
    }
    assert.deepEqual(links.filter((l) => /github\.com\/hewntools\/hewn\/blob\/main\/docs\/[\w-]+\.md/.test(l)), [], "no docs page on GitHub");
    assert.ok(links.includes("https://github.com/hewntools/hewn/blob/main/LICENSING.md"), "a file that isn't a docs page stays on GitHub");
    assert.ok(links.some((l) => l.startsWith("https://raw.githubusercontent.com/hewntools/hewn/main/docs/images/")), "pictures come from the repo");
  });

  test("no paths from the machine it was built on", () => {
    for (const dir of [join(CLI, "dist"), join(SPEC, "dist")]) {
      for (const f of files(dir)) {
        const text = readFileSync(join(dir, f), "utf8");
        for (const bad of [homedir(), ROOT, "/Users/"]) {
          const at = text.indexOf(bad);
          assert.equal(at, -1, `${f}: …${text.slice(Math.max(0, at - 40), at + 60)}…`);
        }
      }
    }
  });

  test("the bundle runs as plain JavaScript and knows it's the npm package", () => {
    const r = spawnSync(process.execPath, [join(CLI, "dist", "cli.js"), "version"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), JSON.parse(readFileSync(join(CLI, "package.json"), "utf8")).version);
    assert.match(readFileSync(join(CLI, "dist", "cli.js"), "utf8").split("\n")[0], /^#!\/usr\/bin\/env -S node /);
  });

  test("@hewntools/spec ships JavaScript and declarations that import each other as .js", async () => {
    const pkg = JSON.parse(readFileSync(join(SPEC, "package.json"), "utf8"));
    assert.ok(pkg.description && pkg.keywords?.includes("mcp"), "npm shows a description and keywords");
    const list = packed(SPEC);
    assert.ok(list.includes("dist/manifest.js") && list.includes("dist/manifest.d.ts") && list.includes("schemas/capability.schema.json"));
    for (const f of list.filter((f) => f.startsWith("dist/"))) assert.doesNotMatch(readFileSync(join(SPEC, f), "utf8"), /from\s+["']\.\.?\/[^"']+\.ts["']/, f);
    const abi = await import(join(SPEC, "dist", "abi.js"));
    assert.ok(Object.keys(abi).length > 0);
  });
});

describe("the one-line install (hewn.tools/install.sh)", () => {
  test("installs the package with npm and says what's next; falls back to ~/.local when npm's folder isn't writable", () => {
    const tmp = mkdtempSync(join(tmpdir(), "hewn-webinst-"));
    try {
      const tgz = join(tmp, JSON.parse(spawnSync("npm", ["pack", "--json", "--pack-destination", tmp], { cwd: CLI, encoding: "utf8" }).stdout)[0].filename);
      const locked = join(tmp, "locked");
      mkdirSync(join(locked, "lib", "node_modules"), { recursive: true });
      chmodSync(join(locked, "lib", "node_modules"), 0o555);
      const home = join(tmp, "home");
      mkdirSync(home);
      const script = readFileSync(join(ROOT, "scripts", "web-install.sh"), "utf8");
      // As `curl … | sh`: the script on stdin. npm's global folder: a read-only one.
      const r = spawnSync("sh", [], { input: script, encoding: "utf8", env: { ...process.env, HOME: home, npm_config_prefix: locked, npm_config_offline: "false", HEWN_PACKAGE: tgz } });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout, /needs sudo; installing into .*\/home\/\.local instead/);
      assert.match(r.stdout, /✔ Hewn \d+\.\d+\.\d+/);
      // Not a terminal (a script): nothing is asked, and the setup's commands are printed.
      assert.match(r.stdout, /hewn service install/);
      assert.match(r.stdout, /hewn setup  /);
      assert.doesNotMatch(r.stdout, /\[Y\/n\]/);
      // A done install ends with one line on the hosted version, with its own link tag.
      assert.match(r.stdout, /https:\/\/hewn\.tools\/\?source=installer-done#cloud\n$/);
      assert.ok(existsSync(join(home, ".local", "bin", "hewn")));
      chmodSync(join(locked, "lib", "node_modules"), 0o755);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("a failed check says why, then points to the hosted version with the installer's own link tag", () => {
    const tmp = mkdtempSync(join(tmpdir(), "hewn-webinst-old-"));
    try {
      // A Node.js too old for Hewn: a stand-in `node` that answers 20.
      writeFileSync(join(tmp, "node"), `#!/bin/sh\ncase "$1" in -p) echo 20 ;; *) echo v20.0.0 ;; esac\n`);
      chmodSync(join(tmp, "node"), 0o755);
      const script = readFileSync(join(ROOT, "scripts", "web-install.sh"), "utf8");
      const r = spawnSync("sh", [], { input: script, encoding: "utf8", env: { ...process.env, HOME: tmp, PATH: `${tmp}:/usr/bin:/bin` } });
      assert.equal(r.status, 1, r.stderr + r.stdout);
      assert.match(r.stderr, /✖ Hewn needs Node\.js 24 or newer \(this is v20\.0\.0\)/);
      assert.match(r.stderr, /https:\/\/hewn\.tools\/\?source=installer#cloud/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("upgrading the npm package", () => {
  test("the newest published version in this 0.x line; stable before pre-releases", () => {
    const tags = publishedTags(() => JSON.stringify(["0.3.2", "0.4.0-rc.1", "0.4.0", "0.4.1", "0.5.0"]));
    assert.deepEqual(tags.slice(0, 2), ["v0.5.0", "v0.4.1"]);
    assert.equal(newestInLine("0.4.0", tags), "v0.4.1");
    assert.equal(newestInLine("0.3.2", tags), "v0.3.2", "a move to 0.4 is deliberate (--to)");
    assert.equal(newestNewerLine("0.3.2", tags), "v0.5.0", "and named");
    assert.equal(newestInLine("0.4.1", publishedTags(() => JSON.stringify(["0.4.1", "0.4.2-rc.1", "0.0.0-stage"]))), "v0.4.1", "a staged candidate isn't offered");
    assert.deepEqual(publishedTags(() => JSON.stringify("0.4.0")), ["v0.4.0"], "one version: npm answers a string");
  });

  test("a plain upgrade on the newest of its line with a newer line out: nothing is installed, the newer line is named", () => {
    const v = appVersion();
    const [maj, min] = v.split(".").map(Number);
    const r = upgradeNpm({ tags: () => [`v${maj}.${min + 1}.0`, `v${maj}.${min + 1}.0-rc.1`, `v${v}`] });
    assert.deepEqual(r, { from: v, to: v, changed: false, newerLine: `v${maj}.${min + 1}.0` });
    assert.equal(upgradeNpm({ tags: () => [`v${maj}.${min + 1}.0-rc.1`, `v${v}`] }).newerLine, undefined, "a candidate of the newer line isn't named");
  });
});
