// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readInside } from "@hewntools/cli/inside.ts";

test("a builder's file is read only when it's a regular file with no link on the way: never a link, a pipe, a file elsewhere", () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-inside-"));
  try {
    const ui = join(root, "ui");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(join(ui, "img"), { recursive: true });
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "yours.txt"), "YOURS");
    writeFileSync(join(ui, "index.html"), "<p>hi</p>");
    writeFileSync(join(ui, "img", "a.svg"), "<svg/>");
    assert.equal(readInside(ui, "index.html")?.toString(), "<p>hi</p>");
    assert.equal(readInside(ui, "img/a.svg")?.toString(), "<svg/>");
    symlinkSync(join(elsewhere, "yours.txt"), join(ui, "k.txt"));
    symlinkSync(elsewhere, join(ui, "dir"));
    assert.equal(readInside(ui, "k.txt"), undefined, "a link to a file");
    assert.equal(readInside(ui, "dir/yours.txt"), undefined, "a link on the way");
    assert.equal(readInside(ui, "../elsewhere/yours.txt"), undefined);
    assert.equal(readInside(join(root, "uilink"), "index.html"), undefined, "a folder that isn't there");
    symlinkSync(elsewhere, join(root, "uilink"));
    assert.equal(readInside(join(root, "uilink"), "yours.txt"), undefined, "the folder itself a link");
    execFileSync("mkfifo", [join(ui, "pipe")]);
    assert.equal(readInside(ui, "pipe"), undefined, "a pipe: not read, and nothing waits on it");
    writeFileSync(join(ui, "big.bin"), Buffer.alloc(2048));
    assert.equal(readInside(ui, "big.bin", 1024), undefined, "over the size");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a name that can't be a file's is nothing, never a throw: a NUL in it, a part longer than a name may be", () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-inside-"));
  try {
    mkdirSync(join(root, "img"));
    writeFileSync(join(root, "img", "a.txt"), "a");
    assert.equal(readInside(root, "img/a.txt")?.toString(), "a");
    for (const rel of ["a\0/b", "a\0", "img/a\0.txt", `${"x".repeat(300)}/b`, "x".repeat(300), `img/${"x".repeat(300)}`, `${"x/".repeat(3000)}b`]) assert.equal(readInside(root, rel), undefined, JSON.stringify(rel.slice(0, 12)));
    // And a root that can't be one.
    assert.equal(readInside(`${root}\0`, "img/a.txt"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the workbench reads a build's file only when it is a regular file in its workspace: a pipe doesn't block it, a link isn't followed", async () => {
  const { localWorkbench } = await import("@hewntools/cli/workbench.ts");
  const root = mkdtempSync(join(tmpdir(), "hewn-wb-file-"));
  try {
    const wb = localWorkbench({ root: join(root, "builds"), builders: {} });
    await wb.open("b-1", { "ui/icon.svg": new TextEncoder().encode("<svg/>") });
    const ws = join(root, "builds", "b-1");
    writeFileSync(join(root, "yours.txt"), "YOURS");
    symlinkSync(join(root, "yours.txt"), join(ws, "link.txt"));
    execFileSync("mkfifo", [join(ws, "ui", "pipe.svg")]);
    assert.equal(new TextDecoder().decode(await wb.file("b-1", "ui/icon.svg")), "<svg/>");
    assert.equal(await wb.file("b-1", "link.txt"), undefined);
    assert.equal(await wb.file("b-1", "ui/pipe.svg"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("on macOS the open itself refuses a link anywhere on the path (a folder swapped after Hewn's checks)", { skip: process.platform !== "darwin" && "O_NOFOLLOW_ANY is macOS's" }, async () => {
  const { noLinkOpen } = await import("@hewntools/cli/inside.ts");
  const { closeSync, constants, realpathSync } = await import("node:fs");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hewn-nofollow-")));
  try {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "f"), "x");
    symlinkSync(join(root, "real"), join(root, "swapped"));
    closeSync(noLinkOpen(join(root, "real", "f"), constants.O_RDONLY));
    assert.throws(() => noLinkOpen(join(root, "swapped", "f"), constants.O_RDONLY), { code: "ELOOP" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("copying a workspace through the builder's sandbox doesn't wait on a pipe in it, and leaves it out", { skip: process.platform !== "darwin" && "Seatbelt here" }, async () => {
  const { localWorkbench } = await import("@hewntools/cli/workbench.ts");
  const root = mkdtempSync(join(tmpdir(), "hewn-wb-copy-"));
  try {
    const wb = localWorkbench({ root: join(root, "builds"), builders: {}, confineTo: () => root });
    await wb.open("b-1", { "capability.json": new TextEncoder().encode("{}") });
    execFileSync("mkfifo", [join(root, "builds", "b-1", "pipe.txt")]);
    const started = Date.now();
    await wb.snapshot("b-1", "b-1-copy");
    assert.ok(Date.now() - started < 30_000);
    const copied = await wb.read("b-1-copy");
    assert.deepEqual(Object.keys(copied).sort(), ["capability.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("what an unfinished run left (a talk's home and workspace, validation's copy) goes when the workbench starts; builds stay", async () => {
  const { localWorkbench } = await import("@hewntools/cli/workbench.ts");
  const home = mkdtempSync(join(tmpdir(), "hewn-wb-left-"));
  try {
    for (const d of ["builds/b-1", "builds/b-1-validate", "builds/b-2-check", "intake-runs/ws-x", "builder-home/intake-codex-y/.codex", "builder-home/codex/b-1"]) mkdirSync(join(home, d), { recursive: true });
    localWorkbench({ root: join(home, "builds"), builders: {} });
    assert.deepEqual(readdirSync(join(home, "builds")), ["b-1"]);
    assert.deepEqual(readdirSync(join(home, "builder-home")), ["codex"]);
    assert.ok(!existsSync(join(home, "intake-runs")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a builder gets your OpenCode sign-ins' access tokens only: never a refresh token, but Copilot's GitHub token (it needs it) and your keys as they are", async () => {
  const { opencodeRunLogins, opencodeRunUntil } = await import("@hewntools/cli/builders/cli.ts");
  const now = 1_000_000_000_000;
  const hour = now + 3600_000;
  const yours = {
    openai: { type: "oauth", access: "a1", refresh: "r1", expires: hour, accountId: "acct" },
    anthropic: { type: "oauth", access: "a2", refresh: "r2", expires: now + 60_000 },
    "github-copilot": { type: "oauth", access: "c1", refresh: "gh-token", expires: 0 },
    "github-copilot-enterprise": { type: "oauth", access: "c2", refresh: "gh-token-2", expires: 0, enterpriseUrl: "ghe.example" },
    groq: { type: "api", key: "sk-groq" },
  };
  const logins = (using?: string) => JSON.parse(opencodeRunLogins(Buffer.from(JSON.stringify(yours)), using, now));
  // A sign-in running out within 20 minutes isn't given; the one a build's model needs stops it, saying so.
  assert.deepEqual(logins("openai/gpt-5"), { openai: { type: "oauth", access: "a1", expires: hour, accountId: "acct" }, "github-copilot": yours["github-copilot"], "github-copilot-enterprise": yours["github-copilot-enterprise"], groq: yours.groq });
  assert.throws(() => logins("anthropic/claude-sonnet"), /OpenCode's anthropic sign-in runs out within 20 minutes: use OpenCode yourself once to renew it/);
  // OpenCode's own choice of model: Hewn can't tell which it needs, so all are given, and the first to run out is known.
  assert.equal(logins().anthropic.access, "a2");
  assert.equal(logins().anthropic.refresh, undefined);
  // The first to run out of those it might be on: not one run out already, or within 20 minutes of the start.
  assert.equal(opencodeRunUntil(opencodeRunLogins(Buffer.from(JSON.stringify(yours)), undefined, now), undefined, now), hour);
  const stale = { ...yours, google: { type: "oauth", access: "g", refresh: "r", expires: now - 86_400_000 } };
  assert.equal(opencodeRunUntil(opencodeRunLogins(Buffer.from(JSON.stringify(stale)), undefined, now), undefined, now), hour);
  assert.equal(opencodeRunUntil(opencodeRunLogins(Buffer.from(JSON.stringify(yours)), "openai/gpt-5", now), "openai/gpt-5"), hour);
});

test("Hewn writes and removes in a builder's home through no link on the way", async () => {
  // The runs' temp folder: a throwaway one, so "your" files here aren't in it (on a real Mac they never are).
  const realTmp = tmpdir();
  const savedTmp = process.env.TMPDIR;
  process.env.TMPDIR = mkdtempSync(join(tmpdir(), "runs-tmp-"));
  const { writeNew, removeInside } = await import("@hewntools/cli/inside.ts");
  const { lstatSync, readFileSync, realpathSync } = await import("node:fs");
  const root = realpathSync(mkdtempSync(join(realTmp, "hewn-inside-home-")));
  try {
    const home = join(root, "home");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(join(home, "data", "opencode"), { recursive: true });
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "auth.json"), "YOURS");
    writeNew(join(home, "data", "opencode", "auth.json"), "copy", 0o600, home);
    assert.equal(readFileSync(join(home, "data", "opencode", "auth.json"), "utf8"), "copy");
    // A run swaps a folder on the way for a link: Hewn neither writes nor removes through it.
    rmSync(join(home, "data"), { recursive: true });
    symlinkSync(root, join(home, "data"));
    mkdirSync(join(root, "opencode"), { recursive: true });
    symlinkSync(join(elsewhere, "auth.json"), join(root, "opencode", "auth.json"));
    assert.throws(() => writeNew(join(home, "data", "opencode", "auth.json"), "x", 0o600, home));
    removeInside(home, join(home, "data", "opencode", "auth.json"));
    assert.equal(readFileSync(join(elsewhere, "auth.json"), "utf8"), "YOURS");
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the proxy's secret from a file: refused when empty or others can read it", async () => {
  const { proxySecretFile } = await import("@hewntools/cli/supervisor/index.ts");
  const { chmodSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "hewn-proxy-secret-"));
  try {
    const f = join(dir, "secret");
    writeFileSync(f, "  s3cret\n", { mode: 0o600 });
    assert.equal(proxySecretFile(f), "s3cret");
    writeFileSync(f, " \n");
    assert.throws(() => proxySecretFile(f), /is empty/);
    writeFileSync(f, "s3cret");
    chmodSync(f, 0o644);
    assert.throws(() => proxySecretFile(f), /can be read by other users/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a workspace copy leaves out a file too big for any version, and gives up past its size", { skip: process.platform !== "darwin" && "Seatbelt here" }, async () => {
  const { localWorkbench } = await import("@hewntools/cli/workbench.ts");
  const root = mkdtempSync(join(tmpdir(), "hewn-wb-cap-"));
  try {
    const wb = localWorkbench({ root: join(root, "builds"), builders: {}, confineTo: () => root });
    await wb.open("b-1", { "capability.json": new TextEncoder().encode("{}") });
    writeFileSync(join(root, "builds", "b-1", "big.bin"), Buffer.alloc((16 << 20) + 1));
    await wb.snapshot("b-1", "b-1-copy");
    assert.deepEqual(Object.keys(await wb.read("b-1-copy")).sort(), ["capability.json"]);
    for (let i = 0; i < 6; i++) writeFileSync(join(root, "builds", "b-1", `part${i}.bin`), Buffer.alloc(15 << 20));
    await assert.rejects(wb.snapshot("b-1", "b-1-copy2"), /too big/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
