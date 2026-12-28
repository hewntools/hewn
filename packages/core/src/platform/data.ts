// SPDX-License-Identifier: AGPL-3.0-or-later
// A capability's lifecycle and data, owner only: delete (archive) and restore, roll back to an earlier
// version, purge for good, export and import its data, and its versions' code for the code browser
// (each file against the version it was built on; the diffing itself is in code.ts).
import { type Agent, requireOwner } from "../auth.ts";
import { type CodeFile, codeFiles, type CodeText, codeText } from "../code.ts";
import { PlatformError } from "../errors.ts";
import { sampleOrNull } from "../bundle.ts";
import { abiAtLeast, type CapabilityManifest, opKey } from "../manifest.ts";
import type { CodeRef, ExecutionTarget } from "../ports.ts";
import { deadlineOf } from "../deadline.ts";
import { localOf } from "../local.ts";
import { CALL_DEADLINE_MS } from "./invocation.ts";
import { migrationsOf, rollbackProblems, rollbackReasons } from "../migrations.ts";
import { Domain, type Domains } from "./context.ts";
import { freeName, nameTaken, slugify } from "./builds.ts";
import { REVIEW_SHOTS, reviewShotKey } from "./validation.ts";

/** How many of a capability's latest calls Info › Data looks through for its last write. */
const WRITE_LOOKBACK = 500;

/** Info › Data: rows per table, and the last write found in the call log. */
export interface DataSummary {
  tables: Record<string, number>;
  rows: number;
  lastWriteAt: string | null;
  /** How many calls were looked through: fewer than 500 is the whole log. */
  callsChecked: number;
  /** How many sample records the active version carries (null: none). */
  sample: number | null;
  /**
   * How many rows its sample data wrote are still there, as its `sampleData.count` says (ABI 2.9): Info shows Remove
   * sample data while it's above 0. Null for a tool without `sampleData`, or when the count couldn't be read (a tool
   * that isn't ready).
   */
  sampleRows: number | null;
}

export class Data extends Domain {
  /**
   * "Delete" archives: the capability disappears for the owner and every agent, its state and
   * versions are kept, and the id stays reserved. `hewn restore <id>` brings it back. Its share
   * links stop for good (a restore doesn't bring them back); its schedules pause until a restore.
   */
  archive(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    this.notPromoting(capabilityId);
    this.registry.setOwnerPrefs(capabilityId, { archivedAt: new Date().toISOString() });
    this.registry.revokeShareLinks(capabilityId);
    // Its schedules pause with it (and their notices go): a restore resumes them.
    this.d.schedules.pauseFor(capabilityId);
    // Its builds in flight stop: one that went on to wait for you, or fail, would do so out of sight.
    for (const id of this.registry.recentBuilds(500)) {
      const b = this.registry.getBuild(id);
      if (b?.capabilityId !== capabilityId || !["open", "waiting", "building"].includes(b.status)) continue;
      try {
        this.d.builds.cancelBuild(owner, id, "the app was deleted");
        this.logger(`${capabilityId}: build ${id} cancelled, the app was deleted`);
      } catch {
        // Ended meanwhile.
      }
    }
    // Its name as the owner knew it, kept with the line: Recent names a deleted app by it, not by its id (#822).
    const was = this.registry.getCapability(capabilityId);
    this.registry.addLifecycleEvent(capabilityId, "delete", "", owner.id, was ? { name: was.displayName ?? was.name } : undefined);
    this.logger(`${capabilityId} deleted (archived, data kept) by ${owner.id}`);
  }

  /**
   * OK this version (#869, the owner's ruling, 2026-12-28): the owner's OK for the live version of a tool, one that went
   * live without it (an agent's change in Auto Mode, or a change built on one). The page of that version then acts in
   * the owner's name: its hitl calls run at once. Owner only, the live version only, and it stays with that version.
   */
  okVersion(owner: Agent, capabilityId: string, version: number): void {
    requireOwner(owner);
    const cap = this.visibleActive(owner, capabilityId);
    if (cap.activeVersion !== version) throw new PlatformError("conflict", `v${version} of ${capabilityId} isn't the live version`);
    if (this.registry.getVersion(capabilityId, version)?.ownerOk) return;
    this.registry.setOwnerOk(capabilityId, version);
    // Named by the number the owner sees ("v4" of an installed app), as Info's confirm names it.
    const shown = this.platform.versionLabels(capabilityId)?.get(version)?.number ?? String(version);
    this.registry.addAuthorityEvent({ actor: owner.id, action: "version_ok", subject: `v${shown}`, capabilityId, detail: String(version) });
    this.logger(`${capabilityId} v${version} OKed by ${owner.id}`);
  }

  /**
   * Make an earlier version active again (default: the one before the active version). Refused if
   * the newer migrations aren't safe for older code, or if a capability that uses this one relies
   * on an operation the target version doesn't have. State is kept as is (migrations are additive).
   */
  async rollback(owner: Agent, capabilityId: string, version?: number): Promise<{ from: number; to: number; words: string }> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    // After a version going live now, never during it (its migrations, then its activation, are one step).
    return this.platform.promotionLock(capabilityId, () => this.rollbackNow(owner, capabilityId, version), `${capabilityId} is being rolled back`);
  }

  private async rollbackNow(owner: Agent, capabilityId: string, version?: number): Promise<{ from: number; to: number; words: string }> {
    const cap = this.visibleActive(owner, capabilityId);
    const from = cap.activeVersion!;
    const to = version ?? from - 1;
    if (!this.registry.getVersion(capabilityId, to)) throw new PlatformError("not_found", `${capabilityId} has no version ${to}`);
    if (to === from) throw new PlatformError("conflict", `v${to} is already active`);
    const target = await this.loadVersion(capabilityId, to);
    const current = await this.loadVersion(capabilityId, from);
    const applied = new Set(migrationsOf(target.files).map((m) => m.name));
    const later = migrationsOf(current.files).filter((m) => !applied.has(m.name));
    const migrations = rollbackProblems(later);
    const offered = new Set(target.row.manifest.operations.map((o) => opKey(o.name, o.version)));
    // The tools that use this one and the operations of it they call that the target lacks: in `details` apart, so the
    // web client can say it in words with the tool's glyph (#784).
    const missing = this.platform.usedBy(capabilityId).map((u) => ({ capabilityId: u.id, name: u.name, operations: u.operations.filter((op) => !offered.has(op)) })).filter((u) => u.operations.length);
    const problems = [...migrations, ...missing.flatMap((u) => u.operations.map((op) => `${u.name} calls ${op}, which v${to} doesn't have`))];
    if (problems.length) throw new PlatformError("conflict", `can't roll back to v${to}: ${problems.join("; ")}`, { problems, migrations, reasons: rollbackReasons(later), missing });
    this.registry.activate(capabilityId, to);
    // Its widgets draw with that version's code.
    this.platform.changes.data(capabilityId);
    // In words as the owner sees the versions (#791); Hewn's own from and to go with it, for what reads the record.
    const words = `${this.platform.shownWords(capabilityId, from)} → ${this.platform.shownWords(capabilityId, to)}`;
    this.registry.addLifecycleEvent(capabilityId, "rollback", words, owner.id, { from, to });
    this.logger(`${capabilityId} rolled back v${from} → v${to} by ${owner.id}`);
    return { from, to, words };
  }

  /**
   * Permanently delete an archived capability: code, versions, state, logs, grants, builds and
   * secrets. Owner only, with the id typed as confirmation. The id becomes free again.
   */
  async purge(owner: Agent, capabilityId: string, confirm: string) {
    requireOwner(owner);
    const cap = this.registry.getCapability(capabilityId);
    if (!cap?.archivedAt) throw new PlatformError("conflict", `${capabilityId} isn't deleted; delete it first (purge only removes deleted capabilities)`);
    if (confirm !== capabilityId) throw new PlatformError("invalid_request", `type the id '${capabilityId}' to confirm`);
    const secrets = new Set<string>();
    const hashes = new Set<string>();
    for (let v = 1; v <= this.registry.latestVersionNumber(capabilityId); v++) {
      const row = this.registry.getVersion(capabilityId, v);
      if (!row) continue;
      hashes.add(row.contentHash);
      for (const s of row.manifest.requires?.secrets ?? []) secrets.add(s.name);
    }
    for (const s of secrets) this.secrets.delete(capabilityId, s);
    const builds = this.registry.buildIdsFor(capabilityId);
    // Its attachments go, unless a sibling build from the same conversation (an ideas draft that became several tools) still shows them.
    for (const ref of this.registry.releaseAttachments(builds)) await this.blobs.delete(`attachments/${ref}`);
    for (const b of builds) {
      await this.workbench.remove(b).catch(() => {});
      await this.workbench.removeTranscript(b).catch(() => {});
      await this.blobs.delete(`transcripts/${b}.log`);
      await this.blobs.delete(`screenshots/${b}.png`);
      await this.blobs.delete(`screenshots/${b}-dark.png`);
      await this.blobs.delete(`screenshots/${b}-widgets.png`);
      await this.blobs.delete(`screenshots/${b}-widgets-dark.png`);
      for (const name of REVIEW_SHOTS) await this.blobs.delete(reviewShotKey(b, name));
    }
    for (const h of hashes) await this.blobs.delete(`versions/${h}.json`);
    await this.blobs.delete(`icons/${capabilityId}`);
    this.schedules.deleteFor(capabilityId);
    this.registry.dropWidgetCache(capabilityId);
    this.d.widgets.forget(capabilityId);
    this.d.widgets.dropFromHome(capabilityId);
    for (const name of await this.runtime.listStates(capabilityId, "")) await this.runtime.dropState({ capabilityId, scratch: name });
    await this.runtime.dropState({ capabilityId });
    // Others' grants to call it go too: a new capability under the same id starts with none.
    for (const [holder, grant] of this.registry.grantsTo(capabilityId)) {
      this.registry.revokeGrant(holder, "capability", grant.slice("capability:".length));
      this.registry.addGrantEvent(holder, "revoke", grant, owner.id);
    }
    this.registry.purgeCapability(capabilityId);
    // Gone for good from here on: the line keeps its name (#822).
    this.registry.addLifecycleEvent(capabilityId, "purge", "", owner.id, { name: cap.displayName ?? cap.name });
    this.logger(`${capabilityId} permanently deleted by ${owner.id}`);
  }

  /**
   * The owner's data, as JSON: the capability's own `export` operation (read) if it has one,
   * otherwise a platform dump of its state tables.
   */
  async exportData(owner: Agent, capabilityId: string): Promise<{ capability: string; version: number; exportedAt: string; source: "operation" | "state"; data: unknown }> {
    requireOwner(owner);
    const cap = this.visibleActive(owner, capabilityId);
    const op = latestOp(this.activeManifest(capabilityId), "export");
    const base = { capability: capabilityId, version: cap.activeVersion!, exportedAt: new Date().toISOString() };
    if (op && op.sideEffect === "read" && this.platform.readiness(capabilityId).ready) {
      const r = await this.platform.invoke(owner, { capabilityId, operation: "export", operationVersion: op.version, input: {} });
      return { ...base, source: "operation", data: r.result };
    }
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    return { ...base, source: "state", data: await this.runtime.dumpState({ capabilityId }, active.code) };
  }

  /**
   * Info › Data: rows per table (counted, not read) and when an operation last wrote, from the
   * call log's last `WRITE_LOOKBACK` calls (so null once the log has been pruned past it, or when
   * none of them wrote). `callsChecked`: how many calls that was, so "none" can say "in the last 500".
   */
  async dataSummary(owner: Agent, capabilityId: string): Promise<DataSummary> {
    requireOwner(owner);
    const cap = this.visibleActive(owner, capabilityId);
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    const tables = await this.runtime.countState({ capabilityId }, active.code);
    const writes = new Set(active.row.manifest.operations.filter((o) => o.sideEffect !== "read").flatMap((o) => [o.name, opKey(o.name, o.version)]));
    const headers = this.registry.capabilityLogHeaders(capabilityId, WRITE_LOOKBACK);
    let lastWriteAt: string | null = null;
    for (const header of headers) {
      // The caller may hold spaces ("agent:x → tool"), so read from the end: "… <op> ok <ms>ms".
      const m = /^(\S+) .* (\S+) ok \d+ms$/.exec(header);
      if (m && writes.has(m[2])) {
        lastWriteAt = m[1];
        break;
      }
    }
    const m = active.row.manifest;
    const sampleRows = m.sampleData && abiAtLeast(m, "2.9") && !this.platform.readiness(capabilityId).suspended ? await this.sampleOp(owner, active, m.sampleData.count, true).then((r) => (r as { rows?: unknown } | undefined)?.rows, () => null) : null;
    return {
      tables,
      rows: Object.values(tables).reduce((n, x) => n + x, 0),
      lastWriteAt,
      callsChecked: headers.length,
      sample: sampleOrNull(active.files)?.length ?? null,
      sampleRows: typeof sampleRows === "number" && Number.isInteger(sampleRows) && sampleRows >= 0 ? sampleRows : null,
    };
  }

  /**
   * Remove sample data (#667, ABI 2.9): the tool's own `sampleData.remove`, called for the owner, which deletes only the
   * rows its sample data wrote. The data is copied to a `backup:remove-sample-<time>` state first (the newest three are
   * kept, as Start over keeps its own), so a removal that took too much can be undone by hand. One entry in Activity
   * says how many went.
   */
  async removeSample(owner: Agent, capabilityId: string): Promise<{ removed: number; backup: string | null }> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    // Not while a version is backed up, migrated and made live: after it, on the version live then.
    return this.platform.promotionLock(capabilityId, () => this.removeSampleNow(owner, capabilityId), `sample data is being removed from ${capabilityId}`);
  }

  private async removeSampleNow(owner: Agent, capabilityId: string): Promise<{ removed: number; backup: string | null }> {
    const cap = this.visibleActive(owner, capabilityId);
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    const m = active.row.manifest;
    if (!m.sampleData || !abiAtLeast(m, "2.9")) throw new PlatformError("invalid_request", `${capabilityId} has no sample data to remove`);
    const suspended = this.platform.readiness(capabilityId).suspended;
    if (suspended) throw new PlatformError("not_ready", `${capabilityId} is suspended: ${suspended.reason}. It runs again once the owner resumes it`);
    // A call as any other, for the idle report: Hewn stays awake while it runs.
    const endCall = this.platform.activity.call();
    let backup: string | null;
    let r: { removed?: unknown } | undefined;
    try {
      backup = await this.keepSampleCopy(owner, active);
      r = (await this.sampleOp(owner, active, m.sampleData.remove)) as { removed?: unknown } | undefined;
    } finally {
      endCall();
    }
    const removed = typeof r?.removed === "number" ? r.removed : 0;
    this.registry.dropWidgetCache(capabilityId);
    this.d.widgets.forget(capabilityId);
    this.platform.changes.data(capabilityId);
    this.registry.addLifecycleEvent(capabilityId, "sample", `Sample data removed: ${removed === 1 ? "1 row" : `${removed} rows`}`, owner.id);
    this.logger(`${capabilityId}: sample data removed by ${owner.id} (${removed} rows, backup ${backup})`);
    return { removed, backup };
  }

  /**
   * The tool's data copied aside before its sample data is removed, by the owner on Info or by an agent's call of
   * `sampleData.remove` (invoke): `backup:remove-sample-<time>`, the newest three kept, as Start over keeps its own.
   * None when there is no data, or no sample data left to remove (its count is 0), so removals that take nothing
   * never push out a copy that holds some.
   */
  async keepSampleCopy(owner: Agent, active: { row: { manifest: CapabilityManifest }; code: CodeRef }): Promise<string | null> {
    const m = active.row.manifest;
    const capabilityId = m.id;
    if (!m.sampleData || !(await this.runtime.hasState({ capabilityId }))) return null;
    const rows = await this.sampleOp(owner, active, m.sampleData.count, true).then((r) => (r as { rows?: unknown } | undefined)?.rows, () => undefined);
    if (rows === 0) return null;
    const old = await this.runtime.listStates(capabilityId, "backup:remove-sample-");
    let at = Date.now();
    while (old.includes(`backup:remove-sample-${at}`)) at++;
    const backup = `backup:remove-sample-${at}`;
    await this.runtime.copyState({ capabilityId }, { capabilityId, scratch: backup });
    const kept = [...old, backup].sort((a, b) => Number(b.split("-").at(-1)) - Number(a.split("-").at(-1)));
    for (const name of kept.slice(3)) await this.runtime.dropState({ capabilityId, scratch: name });
    return backup;
  }

  /**
   * One of the tool's `sampleData` operations ("name@N") on its live data, for the owner: its result. Run as a sample
   * replay's calls are, with nothing granted (no secrets, network, other tools or model), and not through invoke, so a
   * tool that isn't ready yet (no model chosen, a host not allowed) still counts and removes its sample data (#776).
   * Info's count may only read.
   */
  private async sampleOp(owner: Agent, active: { row: { manifest: CapabilityManifest }; code: CodeRef }, key: string, readOnly = false): Promise<unknown> {
    const [operation, version] = key.split("@");
    const m = active.row.manifest;
    const config = this.registry.config(m.id);
    const target: ExecutionTarget = {
      capabilityId: m.id,
      code: active.code,
      state: { capabilityId: m.id },
      secrets: {},
      config: Object.fromEntries((m.config ?? []).filter((c) => config[c.name] !== undefined).map((c) => [c.name, config[c.name]])),
      caller: { kind: owner.kind, id: owner.id },
      deadline: deadlineOf(Date.now() + CALL_DEADLINE_MS, CALL_DEADLINE_MS),
      local: localOf({ timeZone: this.platform.timezone(), locale: this.platform.locale() }),
      ...(readOnly ? { readOnly: true } : {}),
    };
    return (await this.d.validation.replayCall(m, target, { operation, version: Number(version) }, readOnly ? "to count its sample data" : "to remove its sample data")).result;
  }

  /**
   * Load exported data into a capability's live state (owner only): the inverse of exportData's
   * state dump. Its tables must exist (migrations applied) and be empty.
   */
  async importData(owner: Agent, capabilityId: string, tables: Record<string, Record<string, unknown>[]>): Promise<{ rows: number }> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    // Not while a version is backed up, migrated and made live: after it, into the version live then.
    return this.platform.promotionLock(capabilityId, () => this.importNow(owner, capabilityId, tables), `data is being imported into ${capabilityId}`);
  }

  private async importNow(owner: Agent, capabilityId: string, tables: Record<string, Record<string, unknown>[]>): Promise<{ rows: number }> {
    const cap = this.visibleActive(owner, capabilityId);
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    try {
      const rows = await this.runtime.loadState({ capabilityId }, tables, active.code);
      this.platform.changes.data(capabilityId);
      this.logger(`${capabilityId}: imported ${rows} rows by ${owner.id}`);
      return { rows };
    } catch (e) {
      throw new PlatformError("conflict", `import into ${capabilityId} failed: ${(e as Error).message}`);
    }
  }

  /**
   * The code browser (U4): a version's files, each with what changed since its base (added,
   * changed, removed, and lines +n −n). Owner only.
   */
  async versionCode(owner: Agent, capabilityId: string, version: number): Promise<{ version: number; base: number | null; files: CodeFile[] }> {
    const { files, base, baseFiles } = await this.codeOf(owner, capabilityId, version);
    return { version, base, files: codeFiles(files, baseFiles) };
  }

  /** One file of a version: its text, and the hunks against its base (none for a first version). */
  async versionFile(owner: Agent, capabilityId: string, version: number, path: string): Promise<CodeText> {
    const { files, baseFiles } = await this.codeOf(owner, capabilityId, version);
    return codeText(path, files, baseFiles);
  }

  /**
   * A version's files and its base's: the version its build started from (after a Restore, the
   * restored one), else the one before. Read without keeping them decoded: only what runs stays
   * in memory, and the owner may look through every version a tool ever had.
   */
  private async codeOf(owner: Agent, capabilityId: string, version: number) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    const v = await this.loadVersion(capabilityId, version, { keep: false });
    const n = this.registry.getBuild(v.row.buildId)?.baseVersion ?? version - 1;
    const base = n >= 1 && n < version && this.registry.getVersion(capabilityId, n) ? n : null;
    return { files: v.files, base, baseFiles: base ? (await this.loadVersion(capabilityId, base, { keep: false })).files : null };
  }

  /**
   * Start over (U2): empty a tool's data and keep the tool. The live state is copied to a
   * `backup:start-over-<time>` state first (the newest three are kept, like the ones a promote
   * keeps), then dropped and migrated again from scratch. Owner only, confirmed with the id.
   * `sample`: replay its sample data after.
   */
  async startOver(owner: Agent, capabilityId: string, req: { confirm: string; sample?: boolean }): Promise<{ backup: string | null; sample: Awaited<ReturnType<Domains["sharing"]["replaySample"]>> | null }> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    if (req.confirm !== capabilityId) throw new PlatformError("invalid_request", `type the id '${capabilityId}' to confirm`);
    // Not while a version is backed up, migrated and made live: after it, on the version live then. Its sample data
    // replays under the lock too, so a version queued meanwhile can't migrate the data while it does.
    return this.platform.promotionLock(capabilityId, async () => {
      const backup = await this.emptyNow(owner, capabilityId, req.sample);
      const sample = req.sample ? await this.d.sharing.replaySample(capabilityId, owner.id) : null;
      // Sample data that stopped part way leaves no rows of it: emptied again, so it starts over without the sample data, as it says.
      if (sample?.failed) await this.emptyAgain(capabilityId, owner.id);
      return { backup, sample };
    }, `${capabilityId} is being started over`);
  }

  /**
   * Empty its data again after sample data stopped part way, under its promotion lock (no new copy: after Start over the
   * data from before is in the one just made, and a new install had none). `said`: its entry in Activity.
   */
  async emptyAgain(capabilityId: string, actor: string, said: [action: "start-over" | "sample", detail: string] = ["start-over", "data emptied again after the sample data stopped"]): Promise<void> {
    const cap = this.registry.getCapability(capabilityId)!;
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    const live = { capabilityId };
    await this.runtime.dropState(live);
    await this.runtime.migrate(live, migrationsOf(active.files), active.code);
    this.registry.dropWidgetCache(capabilityId);
    this.d.widgets.forget(capabilityId);
    this.platform.changes.data(capabilityId);
    // Activity reads it after "Sample data stopped…": the rows that went in are gone again.
    this.registry.addLifecycleEvent(capabilityId, ...said, actor);
    this.logger(`${capabilityId}: emptied again after its sample data stopped`);
  }

  /** Start over's emptying, under the tool's promotion lock: back up, drop and migrate again from scratch. */
  private async emptyNow(owner: Agent, capabilityId: string, sample?: boolean): Promise<string | null> {
    const cap = this.visibleActive(owner, capabilityId);
    const active = await this.loadVersion(capabilityId, cap.activeVersion!);
    // Asked to replay sample data it hasn't got: refused before anything is emptied.
    if (sample && !sampleOrNull(active.files)) throw new PlatformError("invalid_request", `${capabilityId} has no sample data to replay; start over without it`);
    const live = { capabilityId };
    let backup: string | null = null;
    if (await this.runtime.hasState(live)) {
      backup = `backup:start-over-${Date.now()}`;
      await this.runtime.copyState(live, { capabilityId, scratch: backup });
      const old = (await this.runtime.listStates(capabilityId, "backup:start-over-")).sort((a, b) => Number(b.split("-").at(-1)) - Number(a.split("-").at(-1)));
      for (const name of old.slice(3)) await this.runtime.dropState({ capabilityId, scratch: name });
    }
    await this.runtime.dropState(live);
    await this.runtime.migrate(live, migrationsOf(active.files), active.code);
    this.registry.dropWidgetCache(capabilityId);
    this.d.widgets.forget(capabilityId);
    this.platform.changes.data(capabilityId);
    this.registry.addLifecycleEvent(capabilityId, "start-over", "data emptied", owner.id);
    this.logger(`${capabilityId}: started over by ${owner.id}${backup ? ` (backup ${backup})` : ""}`);
    return backup;
  }

  /** Deleted (archived) capabilities, newest first: what the owner can restore. */
  archived(owner: Agent): { id: string; name: string; archivedAt: string }[] {
    requireOwner(owner);
    return this.registry
      .listArchivedCapabilities()
      .map((c) => ({ id: c.id, name: c.displayName ?? c.name, archivedAt: c.archivedAt! }));
  }

  /** A delete or a restore while a version of the tool goes live: refused, to be done again in a moment. */
  private notPromoting(capabilityId: string) {
    const what = this.platform.promotingNow(capabilityId);
    if (what) throw new PlatformError("conflict", `${what} right now; try again in a moment`);
  }

  restore(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    if (!this.registry.getCapability(capabilityId)?.archivedAt) throw new PlatformError("not_found", `${capabilityId} is not archived`);
    this.notPromoting(capabilityId);
    // Its name taken meanwhile (it was installed again): it comes back beside that one under a free name ("Notion 2"),
    // so the two can be told apart. Rename can give it back its name once the other is gone.
    const row = this.registry.getCapability(capabilityId)!;
    const name = row.displayName ?? row.name;
    const renamed = nameTaken(this.registry, slugify(name)) ? freeName(this.registry, name) : null;
    this.registry.setOwnerPrefs(capabilityId, { archivedAt: null, ...(renamed ? { displayName: renamed } : {}) });
    this.d.schedules.resumeFor(capabilityId);
    this.registry.addLifecycleEvent(capabilityId, "restore", renamed ? `as ${renamed}` : "", owner.id);
    this.logger(`${capabilityId} restored by ${owner.id}`);
  }
}

const latestOp = (m: CapabilityManifest, name: string) => m.operations.filter((o) => o.name === name).sort((a, b) => b.version - a.version)[0];
