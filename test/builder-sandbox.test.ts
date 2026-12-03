// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type BuilderSandboxOptions, wrapBuilder } from "@hewntools/cli/builders/sandbox.ts";

import { builderSandboxAvailable } from "@hewntools/cli/builders/sandbox.ts";
import { builderEnv } from "@hewntools/cli/builders/cli.ts";

const sb = builderSandboxAvailable();
const mac = process.platform === "darwin";

describe(`builder sandbox (${sb.how})`, { skip: !sb.ok && `${sb.how} isn't installed` }, () => {
  let root: string;
  let opts: BuilderSandboxOptions;
  const run = (cmd: string, args: string[], o = opts) => {
    const w = wrapBuilder(cmd, args, o);
    return spawnSync(w.command, w.args, { encoding: "utf8" });
  };

  before(() => {
    root = mkdtempSync(join(tmpdir(), "builder-sb-"));
    const workspace = join(root, "builds", "b-1");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "BUILDER.md"), "brief");
    writeFileSync(join(root, "agents.json"), "{\"secret\":1}");
    opts = { workspace, platformRoot: root, ownState: [], denyKeychain: true };
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test("reads and writes its workspace", () => {
    assert.equal(run("/bin/cat", [join(opts.workspace, "BUILDER.md")]).stdout, "brief");
    assert.equal(run("/usr/bin/touch", [join(opts.workspace, "src.ts")]).status, 0);
  });

  test("cannot read the rest of the platform home", () => {
    const r = run("/bin/cat", [join(root, "agents.json")]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, mac ? /Operation not permitted/ : /No such file or directory/);
  });

  test("cannot write outside the workspace", () => {
    const r = run("/usr/bin/touch", [join(root, "pwned")]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(join(root, "pwned")));
    const inHome = join(homedir(), "hewn-builder-escape-test");
    assert.notEqual(run("/usr/bin/touch", [inHome]).status, 0);
    assert.ok(!existsSync(inHome));
  });

  test("a folder closed inside its own state opens only its own entry (other builds' sessions stay closed)", () => {
    const own = join(root, "builder-home", "opencode");
    for (const b of ["b-1", "b-2"]) {
      mkdirSync(join(own, "builds", b), { recursive: true });
      writeFileSync(join(own, "builds", b, "opencode.db"), b);
    }
    const o = { ...opts, ownState: [own], closedInside: [{ dir: join(own, "builds"), open: join(own, "builds", "b-1") }] };
    assert.equal(run("/bin/cat", [join(own, "builds", "b-1", "opencode.db")], o).stdout, "b-1");
    assert.equal(run("/usr/bin/touch", [join(own, "builds", "b-1", "opencode.db-wal")], o).status, 0);
    assert.notEqual(run("/bin/cat", [join(own, "builds", "b-2", "opencode.db")], o).status, 0, "another build's sessions");
    assert.notEqual(run("/usr/bin/touch", [join(own, "builds", "b-2", "x")], o).status, 0);
    assert.ok(!existsSync(join(own, "builds", "b-2", "x")));
  });

  test("with the builders' homes outside the platform home (the bench), another vendor's home stays closed", () => {
    const homes = mkdtempSync(join(tmpdir(), "builder-homes-"));
    const saved = process.env.HEWN_BUILDER_HOME;
    process.env.HEWN_BUILDER_HOME = homes;
    try {
      for (const v of ["claude", "codex"]) {
        mkdirSync(join(homes, v));
        writeFileSync(join(homes, v, "login"), v);
      }
      const o = { ...opts, ownState: [join(homes, "codex")] };
      assert.equal(run("/bin/cat", [join(homes, "codex", "login")], o).stdout, "codex");
      assert.notEqual(run("/bin/cat", [join(homes, "claude", "login")], o).status, 0);
      assert.notEqual(run("/usr/bin/touch", [join(homes, "claude", "x")], o).status, 0);
    } finally {
      if (saved === undefined) delete process.env.HEWN_BUILDER_HOME;
      else process.env.HEWN_BUILDER_HOME = saved;
      rmSync(homes, { recursive: true, force: true });
    }
  });

  test("cannot write outside the home either (a program on PATH would run unsandboxed)", { skip: !mac && "bubblewrap mounts / read-only" }, () => {
    // Places a user can usually write outside $HOME on macOS.
    for (const dir of ["/Users/Shared", "/opt/homebrew/bin", "/Applications"].filter(existsSync)) {
      const f = join(dir, `hewn-sandbox-probe-${process.pid}`);
      assert.notEqual(run("/usr/bin/touch", [f]).status, 0, dir);
      assert.ok(!existsSync(f), dir);
    }
    assert.equal(run("/usr/bin/touch", [join(tmpdir(), `hewn-sandbox-tmp-${process.pid}`)]).status, 0, "temp stays writable");
    rmSync(join(tmpdir(), `hewn-sandbox-tmp-${process.pid}`), { force: true });
  });

  test("its own state may live inside the platform home (an isolated builder home) and stays usable", () => {
    const own = join(root, "builder-home", "codex");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "auth.json"), "token");
    const o = { ...opts, ownState: [own] };
    assert.equal(run("/bin/cat", [join(own, "auth.json")], o).stdout, "token");
    assert.equal(run("/usr/bin/touch", [join(own, "refreshed")], o).status, 0);
    assert.notEqual(run("/bin/cat", [join(root, "agents.json")], o).status, 0, "the rest of the home stays closed");
  });

  test("hides the user's private dirs (repositories, keys)", () => {
    const fake = mkdtempSync(join(tmpdir(), "builder-home-"));
    mkdirSync(join(fake, ".ssh"));
    writeFileSync(join(fake, ".ssh", "id_ed25519"), "PRIVATE KEY");
    const r = run("/bin/cat", [join(fake, ".ssh", "id_ed25519")], { ...opts, home: fake });
    assert.notEqual(r.stdout, "PRIVATE KEY");
    rmSync(fake, { recursive: true, force: true });
  });

  test("hides credential files and other builders' logins; a builder's own login stays readable", () => {
    const fake = mkdtempSync(join(tmpdir(), "builder-home-"));
    for (const f of [".npmrc", ".claude.json", ".zsh_history"]) writeFileSync(join(fake, f), "SECRET");
    mkdirSync(join(fake, ".docker"));
    writeFileSync(join(fake, ".docker", "config.json"), "SECRET");
    for (const f of [".npmrc", ".claude.json", ".zsh_history", ".docker/config.json"]) {
      assert.notEqual(run("/bin/cat", [join(fake, f)], { ...opts, home: fake }).stdout, "SECRET", f);
    }
    assert.equal(run("/bin/cat", [join(fake, ".claude.json")], { ...opts, home: fake, ownState: [join(fake, ".claude.json")] }).stdout, "SECRET");
    rmSync(fake, { recursive: true, force: true });
  });

  test("cannot reach this machine over the network (Hewn's ports)", { skip: !mac && "bubblewrap shares loopback (a known gap on Linux)" }, async () => {
    const server = createServer((_req, res) => res.end("hewn")).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const r = await new Promise<number | null>((resolve) => {
      const w = wrapBuilder("/usr/bin/curl", ["-s", "--max-time", "3", url], opts);
      spawn(w.command, w.args).once("close", resolve);
    });
    server.close();
    assert.notEqual(r, 0);
  });

  test("the builder's environment keeps its model settings and proxies, never a login, nor the rest", () => {
    const env = builderEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "a", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_CUSTOM_HEADERS: "Authorization: x", ANTHROPIC_BASE_URL: "u", ANTHROPIC_MODEL: "m", CLAUDE_CODE_OAUTH_TOKEN: "c", OPENAI_API_KEY: "o", CODEX_API_KEY: "k", HTTPS_PROXY: "p", GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "s", HEWN_HOME: "x" });
    assert.deepEqual(Object.keys(env).sort(), ["ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL", "HOME", "HTTPS_PROXY", "PATH"]);
  });

  test("cannot read the user's repositories", { skip: !existsSync(join(homedir(), "github")) && "no ~/github" }, () => {
    const repoFile = resolve(import.meta.dirname, "..", "package.json");
    const r = run("/bin/cat", [repoFile]);
    if (repoFile.startsWith(join(homedir(), "github"))) assert.notEqual(r.status, 0, "repo under ~/github must be unreadable");
  });

  test("Keychain is denied when the builder has a shell", { skip: !mac && "macOS Keychain" }, () => {
    assert.notEqual(run("/usr/bin/security", ["list-keychains"]).status, 0);
    assert.equal(run("/usr/bin/security", ["list-keychains"], { ...opts, denyKeychain: false }).status, 0);
  });
});

