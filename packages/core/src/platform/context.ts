// SPDX-License-Identifier: AGPL-3.0-or-later
// What the platform's domains share. Platform (../platform.ts) is the facade every surface calls;
// each domain in this folder extends Domain and gets, once, the facade, the ports, the event bus,
// the cache of loaded versions and the other domains.
import type { AgentStore } from "../agents.ts";
import { type Agent, canSee } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import { contentHash, decodeVersion } from "../files.ts";
import type { CapabilityManifest } from "../manifest.ts";
import type { Blobs, CapabilityRuntime, CodeRef, Files, SecretStore, Workbench } from "../ports.ts";
import type { BuildRow, Registry, VersionRow } from "../registry.ts";
import type { ScheduleStore } from "../schedules.ts";
import type { Discovery } from "./discovery.ts";
import type { Presentation } from "./presentation.ts";
import type { Data } from "./data.ts";
import type { Sessions } from "./sessions.ts";
import type { Attachments } from "./attachments.ts";
import type { Instructions } from "./instructions.ts";
import type { Threads } from "./threads.ts";
import type { Grants } from "./grants.ts";
import type { Connections } from "./connections.ts";
import type { Models } from "./models.ts";
import type { Invocation } from "./invocation.ts";
import type { Schedules } from "./schedules.ts";
import type { Sharing } from "./sharing.ts";
import type { Submissions } from "./submissions.ts";
import type { Builds } from "./builds.ts";
import type { Validation } from "./validation.ts";
import type { Widgets } from "./widgets.ts";
import type { Housekeeping } from "./housekeeping.ts";
import type { Stalls } from "./stalls.ts";
import type { Trying } from "./trying.ts";
import type { Platform } from "../platform.ts";

/** Minimal event emitter (no node:events in the core). */
export class Events {
  private handlers = new Map<string, Set<(arg: any) => void>>();
  on(name: string, fn: (arg: any) => void) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(fn);
  }
  off(name: string, fn: (arg: any) => void) {
    this.handlers.get(name)?.delete(fn);
  }
  once(name: string, fn: (arg: any) => void) {
    const wrap = (arg: any) => (this.off(name, wrap), fn(arg));
    this.on(name, wrap);
  }
  emit(name: string, arg?: unknown) {
    for (const fn of [...(this.handlers.get(name) ?? [])]) fn(arg);
  }
}

export interface LoadedVersion {
  row: VersionRow;
  files: Files;
  code: CodeRef;
}

/** One of each domain, set up by Platform's constructor. */
export interface Domains {
  attachments: Attachments;
  builds: Builds;
  connections: Connections;
  data: Data;
  discovery: Discovery;
  grants: Grants;
  housekeeping: Housekeeping;
  instructions: Instructions;
  invocation: Invocation;
  models: Models;
  presentation: Presentation;
  schedules: Schedules;
  sharing: Sharing;
  sessions: Sessions;
  submissions: Submissions;
  stalls: Stalls;
  threads: Threads;
  trying: Trying;
  validation: Validation;
  widgets: Widgets;
}

/** What Platform hands each domain. */
export interface Shared {
  platform: Platform;
  /** Per-build live events: `${buildId}` → line; `${buildId}:done` → final view. */
  events: Events;
  /** Verified, decoded versions by content hash (immutable, so safe to keep). */
  loaded: Map<string, { files: Files; bundle: string }>;
  d: Domains;
}

/**
 * The base of every domain: the ports (Platform's own), the event bus, the loaded versions, and the
 * lookups they all make. A domain calls another's public methods through the facade
 * (`this.platform.readiness()`), as Platform's own `this.readiness()` did, so a wrapper put on a
 * Platform method still sees every call from another domain (a domain's calls to its own methods
 * stay inside it); what Platform doesn't offer it reaches through `this.d`
 * (`this.d.grants.offers()`). Settings a host or a test may change after start (`confirmWaitMs`,
 * `heartbeatMs` …) are read from the facade each time.
 */
/**
 * The Official Tool a tool's active version was installed from, unchanged since: its id on the shelf. Null for one the
 * owner built or changed.
 */
export function madeByOfficial(registry: Registry, capabilityId: string): string | null {
  const cap = registry.getCapability(capabilityId);
  if (!cap?.activeVersion || cap.archivedAt) return null;
  const row = registry.getVersion(capabilityId, cap.activeVersion);
  const source = row?.manifest.source;
  if (!row || source?.from !== "hub") return null;
  const made = registry.getBuild(row.buildId);
  return made?.builder === "bundle" && (made.request as { source?: { from?: string } }).source?.from === "hub" ? source.id : null;
}

export class Domain {
  protected platform: Platform;
  protected d: Domains;
  protected registry: Registry;
  protected blobs: Blobs;
  protected runtime: CapabilityRuntime;
  protected workbench: Workbench;
  protected agentStore: AgentStore;
  protected secrets: SecretStore;
  protected schedules: ScheduleStore;
  protected logger: (message: string) => void;
  protected events: Events;
  protected loaded: Map<string, { files: Files; bundle: string }>;

  /** canSee (auth.ts), with Get started kept from agents and tools only as shipped (madeByOfficial). */
  protected canSee(agent: Agent, capabilityId: string): boolean {
    return canSee(agent, capabilityId, (id) => madeByOfficial(this.registry, id) === id);
  }

  constructor(s: Shared) {
    const p = (this.platform = s.platform);
    this.d = s.d;
    this.registry = p.registry;
    this.blobs = p.blobs;
    this.runtime = p.runtime;
    this.workbench = p.workbench;
    this.agentStore = p.agentStore;
    this.secrets = p.secrets;
    this.schedules = p.schedules;
    this.logger = p.logger;
    this.events = s.events;
    this.loaded = s.loaded;
  }

  /**
   * A stored version, its integrity checked against the hash it was promoted with. Kept decoded
   * for the next call unless `keep` is false (reading old versions' code, which never runs).
   */
  async loadVersion(capabilityId: string, version: number, { keep = true } = {}): Promise<LoadedVersion> {
    const row = this.registry.getVersion(capabilityId, version);
    if (!row) throw new PlatformError("not_found", `${capabilityId} has no version ${version}`);
    let v = this.loaded.get(row.contentHash);
    if (!v) {
      const raw = await this.blobs.get(`versions/${row.contentHash}.json`);
      if (!raw) throw new PlatformError("operation_failed", `v${version} of ${capabilityId} is missing from storage`);
      let decoded: { files: Files; bundle: string };
      try {
        decoded = decodeVersion(raw);
      } catch {
        throw new PlatformError("operation_failed", `v${version} of ${capabilityId} failed its integrity check`);
      }
      if (contentHash(decoded.files, decoded.bundle) !== row.contentHash) {
        throw new PlatformError("operation_failed", `v${version} of ${capabilityId} failed its integrity check`);
      }
      v = decoded;
      if (keep) this.loaded.set(row.contentHash, v);
    }
    return { row, files: v.files, code: { hash: row.contentHash, js: v.bundle } };
  }

  /**
   * Whether a tool's live state holds rows of its own (not only empty tables: every promoted tool has
   * those), read with `code` (its active version's). What a Polish may show the builder, if the owner lets it.
   */
  protected async hasOwnData(capabilityId: string, code: CodeRef): Promise<boolean> {
    if (!(await this.runtime.hasState({ capabilityId }))) return false;
    const tables = await this.runtime.countState({ capabilityId }, code).catch(() => ({}) as Record<string, number>);
    return Object.values(tables).some((n) => n > 0);
  }

  protected visibleActive(agent: Agent, capabilityId: string) {
    const cap = this.registry.getCapability(capabilityId);
    if (!cap || cap.activeVersion === null || cap.archivedAt || !this.canSee(agent, cap.id)) {
      throw new PlatformError("not_found", `no capability '${capabilityId}'`);
    }
    return cap;
  }

  activeManifest(capabilityId: string): CapabilityManifest {
    const cap = this.registry.getCapability(capabilityId)!;
    return this.registry.getVersion(capabilityId, cap.activeVersion!)!.manifest;
  }

  /** Every one of a tool's stored secrets by name, those its live version no longer declares included: what the limits count. */
  protected everyStoredSecret(capabilityId: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of this.secrets.names(capabilityId)) {
      const v = this.secrets.get(capabilityId, name);
      if (v !== undefined) out[name] = v;
    }
    return out;
  }

  /** A tool's stored secrets by name: those its live version declares (none without one). */
  protected storedSecrets(capabilityId: string): Record<string, string> {
    if (!this.registry.getCapability(capabilityId)?.activeVersion) return {};
    const out: Record<string, string> = {};
    for (const { name } of this.activeManifest(capabilityId).requires?.secrets ?? []) {
      const v = this.secrets.get(capabilityId, name);
      if (v !== undefined) out[name] = v;
    }
    return out;
  }

  protected mustBuild(buildId: string): BuildRow {
    const build = this.registry.getBuild(buildId);
    if (!build) throw new PlatformError("not_found", `no build '${buildId}'`);
    return build;
  }
}

/**
 * In a loop of calls into a tool (validation, a sample replay, due schedules), a turn of the event loop every 100 ms
 * or so. A call that settles without I/O never lets the event loop turn, so a long run of them would leave every
 * other request waiting. (On the workerd host each call crosses to the tools' process, so it yields anyway.) By
 * time, not per call: a turn per call adds seconds to hundreds of cases.
 */
export function breather() {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < 100) return;
    await new Promise((r) => setTimeout(r, 0));
    last = Date.now();
  };
}
