// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Registry } from "@hewntools/core/registry.ts";
import { nodeSql } from "@hewntools/test-host/sql.ts";

test("a home from before a column was added gets it, and keeps its rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-registry-"));
  try {
    const sql = nodeSql(join(dir, "hewn.db"));
    // The capabilities table as 0.4.7 left it: no saturation.
    sql.exec(`CREATE TABLE capabilities (id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL, active_version INTEGER, created_by TEXT NOT NULL, created_at TEXT NOT NULL, display_name TEXT, icon_type TEXT, archived_at TEXT, hue TEXT, home_order TEXT, ui_key TEXT)`);
    sql.prepare("INSERT INTO capabilities (id, name, purpose, created_by, created_at, hue) VALUES ('ghost', 'Ghost', 'p', 'user', '2026-10-24', '0')").run();
    const registry = new Registry(sql);
    assert.equal(registry.getCapability("ghost")!.saturation, null);
    registry.setOwnerPrefs("ghost", { saturation: 0 });
    assert.equal(registry.getCapability("ghost")!.saturation, 0);
    assert.equal(registry.getCapability("ghost")!.hue, 0);
    new Registry(sql); // opening it again changes nothing
    assert.equal(registry.getCapability("ghost")!.saturation, 0);
    sql.close?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a version is read from the database once, shared, and forgotten with its tool", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-registry-"));
  try {
    const sql = nodeSql(join(dir, "hewn.db"));
    const registry = new Registry(sql);
    const add = (name: string) => {
      registry.insertCapability({ id: "log", name, purpose: "p", createdBy: "user" });
      registry.insertVersion({ capabilityId: "log", version: 1, manifest: { id: "log", name, purpose: "p", operations: [] } as any, contentHash: name, buildId: "b" });
    };
    add("Log");
    const v = registry.getVersion("log", 1)!;
    assert.equal(registry.getVersion("log", 1), v, "the same object, not decoded again");
    // A new tool under a purged id starts again at version 1: its own, not the old one's.
    registry.purgeCapability("log");
    assert.equal(registry.getVersion("log", 1), undefined);
    add("Log again");
    assert.equal(registry.getVersion("log", 1)!.manifest.name, "Log again");
    sql.close?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a version stored before the owner's OK was kept, with an operation that acts in the owner's name, gets it only when it's an install or an update, approved on review or not (#845, #936)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-registry-"));
  try {
    const sql = nodeSql(join(dir, "hewn.db"));
    const before = new Registry(sql);
    before.insertCapability({ id: "post", name: "Post", purpose: "p", createdBy: "user" });
    const op = (name: string, extra: object = {}) => ({ name, version: 1, description: "d", inputSchema: { type: "object" }, outputSchema: { type: "object" }, sideEffect: "write", ...extra });
    // The owner's install from a file with a hitl operation (no agent's code); the owner's change on it with none; an
    // agent's with one, approved on review; the owner's with an old operation deprecated for a hitl one; the owner's with none, on a
    // version without the OK (keeps that); an update from Official Apps with a hitl operation (no agent's code); the
    // owner's quick change on it (not all new: the rule for a hitl operation holds).
    const hub = { source: { from: "hub", id: "post", version: 3 } };
    const made = [
      ["hitl", "bundle", [op("post", { hitl: true })], {}],
      ["plain", "test", [op("get")], {}],
      ["approved", "test", [op("post", { hitl: true })], {}],
      ["deprecated", "test", [op("post", { version: 1, deprecated: { replacement: "post@2" } }), { ...op("post", { hitl: true }), version: 2 }], {}],
      ["after", "test", [op("get")], {}],
      ["official", "bundle", [op("post", { hitl: true })], hub],
      ["official-quick", "bundle", [op("post", { hitl: true })], { ...hub, manifestOnly: true }],
    ] as const;
    made.forEach(([id, builder, operations, request], i) => {
      before.insertBuild({ id, capabilityId: "post", kind: "modify", request, requestedBy: id === "approved" ? "claude-code" : "web", baseVersion: i ? i : null, builder });
      before.insertVersion({ capabilityId: "post", version: i + 1, manifest: { id: "post", name: "Post", purpose: "p", operations } as any, contentHash: id, buildId: id, ownerOk: true });
    });
    before.addAuthorityEvent({ actor: "web", action: "build_approved", subject: "claude-code", capabilityId: "post", detail: "approved" });
    sql.exec("ALTER TABLE capability_versions DROP COLUMN owner_ok");
    const after = new Registry(sql);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((v) => after.getVersion("post", v)!.ownerOk), [true, true, false, false, false, true, false]);
    sql.close?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the installs an earlier backfill left without the owner's OK get it, once, whatever ran before (#936)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-registry-"));
  try {
    const sql = nodeSql(join(dir, "hewn.db"));
    const before = new Registry(sql);
    before.insertCapability({ id: "post", name: "Post", purpose: "p", createdBy: "user" });
    const ops = [{ name: "post", version: 1, description: "d", inputSchema: { type: "object" }, outputSchema: { type: "object" }, sideEffect: "write", hitl: true }];
    const hub = { source: { from: "hub", id: "post", version: 3 } };
    // As an earlier backfill left them, all without the OK: an install from Official Apps; the owner's install from a
    // file; an agent's change; the owner's quick change on an install (not all new); an agent's install from a file.
    const made = [
      ["official", "bundle", hub, "web"],
      ["file", "bundle", {}, "web"],
      ["agent", "submitted", {}, "claude-code"],
      ["quick", "bundle", { ...hub, manifestOnly: true }, "web"],
      ["agent-file", "bundle", {}, "claude-code"],
    ] as const;
    made.forEach(([id, builder, request, by], i) => {
      before.insertBuild({ id, capabilityId: "post", kind: "modify", request, requestedBy: by, baseVersion: i ? i : null, builder });
      before.insertVersion({ capabilityId: "post", version: i + 1, manifest: { id: "post", name: "Post", purpose: "p", operations: ops } as any, contentHash: id, buildId: id, ownerOk: false });
    });
    // A Hewn from before this step.
    sql.exec("DELETE FROM platform_kv WHERE key = 'owner-ok:installs'");
    const oks = (r: Registry) => [1, 2, 3, 4, 5].map((v) => r.getVersion("post", v)!.ownerOk);
    assert.deepEqual(oks(new Registry(sql)), [true, true, false, false, false]);
    // Once: opened again, nothing is given again (the OK taken off here stays off).
    sql.exec("UPDATE capability_versions SET owner_ok = 0 WHERE version = 2");
    assert.deepEqual(oks(new Registry(sql)), [true, false, false, false, false]);
    sql.close?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("versions stored before the owner's OK was kept get it once, from what the store kept (#869)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hewn-registry-"));
  try {
    const sql = nodeSql(join(dir, "hewn.db"));
    const before = new Registry(sql);
    before.insertCapability({ id: "log", name: "Log", purpose: "p", createdBy: "user" });
    // The owner's; an agent's; an agent's the owner approved; the owner's Retry of an agent's (that agent's); the
    // owner's quick change on it (keeps its code, so its fact); the owner's change on that (keeps it too: the owner's
    // ruling, 2026-12-28); an update from Official Apps (all new code); the owner's change on that.
    const made = [
      ["owner", "web", {}, null, "test"],
      ["agent", "claude-code", {}, 1, "test"],
      ["approved", "claude-code", {}, 2, "test"],
      ["retried", "web", { retryOf: "agent" }, 3, "test"],
      ["quick", "web", { manifestOnly: true }, 4, "test"],
      ["own-change", "web", {}, 5, "test"],
      ["update", "web", {}, 6, "bundle"],
      ["own-after", "web", {}, 7, "test"],
    ] as const;
    made.forEach(([id, by, request, base, builder], i) => {
      before.insertBuild({ id, capabilityId: "log", kind: "modify", request, requestedBy: by, baseVersion: base, builder });
      before.insertVersion({ capabilityId: "log", version: i + 1, manifest: { id: "log", name: "Log", purpose: "p", operations: [] } as any, contentHash: id, buildId: id, ownerOk: true });
    });
    before.addAuthorityEvent({ actor: "web", action: "build_approved", subject: "claude-code", capabilityId: "log", detail: "approved" });
    // As a Hewn from before it left the table.
    sql.exec("ALTER TABLE capability_versions DROP COLUMN owner_ok");
    const after = new Registry(sql);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((v) => after.getVersion("log", v)!.ownerOk), [true, false, true, false, false, false, true, true]);
    sql.close?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
