// SPDX-License-Identifier: AGPL-3.0-or-later
// A tool as a file or a link. Share…: what a version would ship (its files, the scan, sample
// data), the bundle, and links to it (/share/<token>, one version each, until they expire or are
// revoked). Install from a file, a link or Official Tools: staged first so the owner can read it,
// then submitted (`Builds.submit`, builder "bundle"): the one gate a client's tool goes through
// too, so the same file rules and the same validation. Sample data: replayed after an
// install or Start over, and written by the owner as a new version. Owner only, but for what a
// link serves (the token is the authority there).
import { localOf } from "../local.ts";
import { type Agent, requireOwner } from "../auth.ts";
import { BundleError, bundleFormatOf, type BundleSummary, dependencyProblems, type Finding, type HubListing, type ListingSecret, LONG_RANDOM, type OwnValue, packBundle, readSample, readSummary, SAMPLE_FILE, type SampleCall, sampleOrNull, scanFiles, type ShelfTool, type Sidecar, type SidecarApp, type SuggestedSchedule, suggestedSchedules, unpackBundle } from "../bundle.ts";
import { PlatformError } from "../errors.ts";
import { type Cells, cellsFromSvg } from "../glyph.ts";
import { bytes, contentHash, text } from "../files.ts";
import { isManifestPath, manifestOf, manifestPath, normaliseManifest, toAppNames, writtenManifest } from "../manifest-names.ts";
import { abiBelow, abiOf, abiUnsupported, type CapabilityManifest, isConnection, MODEL_PROVIDERS, newestByName, sourceWords, stampSource, type ToolSource, validateManifest } from "../manifest.ts";
import type { Files } from "../ports.ts";
import type { BuildRow, ShareLink } from "../registry.ts";
import { randomToken, sha256 } from "../sha256.ts";
import { type BuildView, freeId, freeName, nameTaken, RESERVED_IDS, slugify } from "./builds.ts";
import { breather, Domain, madeByOfficial, shownWords } from "./context.ts";
import { type CodeFile, codeFiles, type CodeText, codeText } from "../code.ts";
import { MODEL_KEYS } from "./models.ts";
import { candidateFiles } from "./submissions.ts";
import { forkedFromLine, KEPT_LICENSE, LICENSE_CHOICES, licenseAuthor, licenseFile, NO_LICENSE, noticeLine } from "../licenses.ts";

/** A staged bundle (uploaded, not installed) is dropped after a day. */
const STAGED_MS = 24 * 3600_000;

/** How long a share link works, in days, as picked in Share… (null: until revoked). */
const LINK_DAYS = { "1d": 1, "7d": 7, "30d": 30, never: null } as const;
type LinkExpiry = keyof typeof LINK_DAYS;
const isLinkExpiry = (e: string): e is LinkExpiry => Object.hasOwn(LINK_DAYS, e);
/** The license the owner chose for a tool's shares (platform_kv), and the name for its copyright line (one, Hewn-wide). */
export const licenseKey = (capabilityId: string) => `share:license:${capabilityId}`;
const HOLDER_KEY = "share:copyright-holder";
/** A share link's token: Hewn makes 24 random bytes as base64url (32 characters); a token of another shape is no link. */
const SHARE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

export interface ShareCheck {
  id: string;
  name: string;
  version: number;
  /** The number the owner sees on it, and that the file carries (#784): `version` is Hewn's own (`hewn share --version`). */
  shown: number;
  /** Each version as the owner sees it, by Hewn's own number: "v1", or "v1 from a file" for one installed or updated from somewhere (#791). */
  words: Record<number, string>;
  versions: number[];
  files: number;
  findings: Finding[];
  sample: { calls: number } | null;
  /** A connection: it shares without sample data. */
  connection: boolean;
  /**
   * Why it can't be shared: one of the owner's own keys in it, or something shaped like a key (which no Hewn
   * would install: validation fails it), the first (`findings` has every one); or no sample data.
   */
  blocked: { kind: "secret" | "key"; file: string; line: number; label: string } | { kind: "no-sample" } | null;
  license: ShareLicense;
}

/**
 * The license a shared tool goes with (Share… › License): written into the bundle when it's packed, never a new
 * version of the tool. Preselected by origin: the owner's earlier choice for this tool, else what its manifest says,
 * else MIT for a tool built on this Hewn and all rights reserved for one that came from elsewhere. A fork (a version
 * the owner changed from an installed one, #731) is locked to the license of the version it was forked from, and its
 * notice names both authors (the owner's ruling on #825).
 */
/** A version changed from an installed one (#731), and what it keeps of its original: the license, the author, the LICENSE. */
interface Fork {
  manifest: CapabilityManifest;
  from: ToolSource["from"];
  app: string;
  by: string | null;
  id: string;
  original: string | undefined;
  /** The base version's files couldn't be read: its LICENSE is unknown, so the fork's own goes as it is (`original`). */
  unread: boolean;
}

export interface ShareLicense {
  /** An SPDX id, or "none": all rights reserved (no `license`, no LICENSE file). */
  id: string;
  why: "chosen" | "manifest" | "built-here" | "arrived-without" | "hewn" | "fork";
  /** The five on the sheet, each with its line; a manifest's other id is offered as it is. */
  choices: { id: string; label: string; line: string }[];
  /** The LICENSE file's first line, as it would be written: the copyright line (CC0: its waiver). */
  copyright: string;
  /** The name the owner gave for the copyright line, kept on this Hewn for all their tools; null: "the <tool> authors". */
  holder: string | null;
  /**
   * It came from elsewhere (a file, a link, Official Tools): someone else's work, so the owner's name never goes on it, and
   * a LICENSE it came with travels on, never replaced.
   */
  elsewhere: boolean;
  /** It came from elsewhere (not one of the Official Tools) with no license: the row says so, whatever is chosen. */
  arrivedWithout: boolean;
  /**
   * A fork: the app it was forked from and that app's author ("Hewn" for an Official App, else the name on the first
   * copyright line of the LICENSE it came with, null without one), and the line above the fork's own copyright line,
   * "Forked from Daily Brief by Hewn". Its license is that app's, locked; the copyright line is the owner's. `kept`: a
   * LICENSE that app came with goes with the fork, as it came.
   */
  fork: { app: string; by: string | null; line: string; kept: boolean } | null;
}

/**
 * What a tool's calls to another one do, from that tool's own operations, the strongest of them: "destructive" when one
 * deletes, else "write" when one writes, else "read"; null when you don't have that tool with all of them (nothing to
 * say yet). Whether one is hitl (ABI 2.9) isn't said here: that shows on the operation's own row.
 */
export type CallEffect = "read" | "write" | "destructive" | null;

/**
 * What the calls to another tool do, as the install sheet's row tags it: the most any of them does (read, write,
 * destructive), the same words the Operations fold under it shows. Null (Use) where any of them is unknown.
 */
const rowEffect = (ops: CallOp[]): CallEffect => (ops.every((o) => o.kind) ? EFFECT_RANK[Math.max(0, ...ops.map((o) => EFFECT_RANK.indexOf(o.kind as (typeof EFFECT_RANK)[number])))] : null);

/** One call to another tool, as the install sheet lists it: what it does, and its description (null where nothing says). */
export interface CallOp {
  kind: CallEffect;
  description: string | null;
}

/** Side effects from the mildest up: what a tool's calls to another one do is the strongest among them (rowEffect). */
const EFFECT_RANK = ["read", "write", "destructive"] as const;

/** A card in Official Tools (Q2): enough to choose, and whether you have it. */
export interface HubCard {
  id: string;
  name: string;
  line: string;
  tags: string[];
  version: number;
  official: true;
  /** A connection (it holds a service's sign-in) or any other tool. */
  kind: "capability" | "connection";
  /**
   * What it needs: hosts it reaches, a model tier, other tools. Nothing when it needs nothing. `settingHosts`: the
   * settings a host comes from (`config:NAME`), the owner's to set after install, such as a Ghost site's address,
   * each with the setting's description to name it by.
   */
  needs: { hosts: string[]; settingHosts: { name: string; description: string | null }[]; model: string | null; tools: string[] };
  /** Other tools it works with but doesn't need (marked optional, ABI 2.9): it runs without them. */
  worksWith: string[];
  /** The tools it needs (not those it works with) that you don't have yet, or not with the operations it calls: installed first, or its build fails. */
  missing: string[];
  installed: boolean;
  icon: { hue: number | null; saturation: number | null; glyph: Cells | null };
  images: string[];
  /** The Hewn release it ships with: its images' URLs carry it, so an upgrade's new screens aren't hidden by a cached old one. */
  release: string;
}

/** One of the Official Tools, its page (Q3): the card, its reading, its operations and versions. */
export interface HubDetail extends HubCard {
  purpose: string;
  summary: BundleSummary;
  operations: { name: string; description: string; sideEffect: string; hitl?: true }[];
  versions: HubListing["versions"];
  /** A connection that asks for a secret: the secret, in Hewn's words (its page's Secret card). */
  secretCard: ListingSecret | null;
  /** Your tool that it is (installed from Official Tools, under any name, or one of the same id): Open opens it. */
  installedAs: string | null;
}

/**
 * A later version of one of the Official Tools, for a tool of yours installed from it and not changed since: its
 * active version is one an install or an update from Official Tools made. Nothing updates without the owner's press.
 */
export interface HubUpdate {
  /** Your tool (its id, and its name as you see it). */
  capabilityId: string;
  name: string;
  /** The Official tool it is. */
  id: string;
  /** Your tool's version now, and the one an update makes (the next of yours: its numbers, not Official Tools'). */
  from: number;
  to: number;
  /** The Official tool's version yours came from, and the one Official Tools have now. */
  official: { from: number; to: number };
  /** What the newer version brings, in a line (the listing's line for it); null without one. */
  line: string | null;
  /** What each Official version since yours brings, newest first (the listing's lines; the first is `line`). */
  changes: { line: string; date: string }[];
  /**
   * The tools the new version needs (not those it works with) that you don't have, or not with the operations it
   * calls (the card's `missing`): until they're installed, its checks fail, so Update waits for them.
   */
  missing: string[];
  /**
   * Of `missing`, the tools you have at an older version: their own update brings what this one calls, so they update
   * first ("Update GitHub first"), and Update all starts this one after them.
   */
  behind: string[];
  /** Of `behind`, each one's id as you have it (its page), and those whose own update is on its way already. */
  behindAs: Record<string, string>;
  updating: string[];
  /** The owner said Not now to this version: the Inbox leaves it out until Official Tools have a newer one. */
  notNow: boolean;
  /** False once the owner chose not to be offered updates for this tool: only its page says one is there. */
  offered: boolean;
}

/** Per tool, the Official Tools version the owner said Not now to (kv). */
const UPDATES_NOT_NOW = "hubUpdates.notNow";
/** The tools the owner chose not to be offered updates for (kv). */
const UPDATES_NOT_OFFERED = "hubUpdates.notOffered";

/** What the install sheet shows before anything is installed. */
export interface BundlePreview {
  token: string;
  id: string;
  name: string;
  purpose: string;
  description: string | null;
  kind: "capability" | "connection";
  /** The version it was exported from. */
  version: number;
  from: ToolSource["from"];
  /** A link's: the host the file came from (where the link's redirects ended). */
  host: string | null;
  /** A link that redirected to another host: the host the link itself was on. */
  linkHost: string | null;
  summary: BundleSummary | null;
  /** Whose reading `summary` is: Hewn's, shipped with one of the Official Tools, or the owner's own builder's. */
  summaryBy: "hewn" | "yours" | null;
  /** With the owner's own reading: what it left out or cut short (`SummaryInput.cut`); otherwise null. */
  unread: string[] | null;
  /** What it will ask for once installed (grants still happen then). */
  /** `tools[].installed`: whether you have that tool with the operations it calls; one it needs that you don't have is installed first. */
  asks: { hosts: string[]; model: { tier?: string; model?: string; images: boolean } | null; tools: { id: string; operations: string[]; optional?: true; installed: boolean; effect: CallEffect; ops: CallOp[] }[]; secrets: string[]; config: string[] };
  /** Sample calls it ships with. */
  sample: number | null;
  /** One of the Official Tools: the schedules its listing suggests, each a switch on the sheet; none for a file or a link. */
  schedules: SuggestedSchedule[];
  /** The license it comes with (its manifest's SPDX id); null: none, all rights reserved. */
  license: string | null;
  /** It comes with a LICENSE file: with no `license`, that file is what the authors wrote (never read for an id). */
  licenseFile: boolean;
  files: number;
  /** Its name, or the first free "Name 2", "Name 3"… */
  suggestedName: string;
  operations: { name: string; description: string; sideEffect: string; hitl?: true }[];
  /** Its tile: the manifest's hue and saturation, and its 5×5 glyph (ui/icon.svg) when it has one. */
  icon: { hue: number | null; saturation: number | null; glyph: Cells | null };
}

/** Where a tool's file came from: a file, one of the Official Tools, or a link (`host` the file's, and `linkHost` the link's own when it redirected elsewhere). */
export interface BundleOrigin {
  from: ToolSource["from"];
  host?: string;
  linkHost?: string;
  /** From Official Tools: the operations of the tools it calls, as Official Tools have them (each kind on the install sheet before you have them). */
  shelfOps?: Record<string, { name: string; version?: number; sideEffect: string; description?: string }[]>;
}

interface Staged extends BundleOrigin {
  at: number;
  /** The owner's own reading of it (the intake's summary), once asked for. */
  summary?: BundleSummary;
}

/** What the intake reads to summarize a staged tool: its manifest, its text files (each line numbered), and what was left out or shortened. */
export interface SummaryInput {
  manifest: CapabilityManifest;
  files: { path: string; text: string }[];
  cut: string[];
  /** An agent wrote it and handed it over: who, what it says the tool is or changes (its own words), and for a change the files that differ. */
  submitted?: { by: string; says: string; changed?: string[] };
}

/** A reading with each finding's place kept only when it's in `files` (a file it has, a line that file has): Show never opens somewhere the reading made up. */
export function placed(summary: BundleSummary, files: Files): BundleSummary {
  const lines = (path: string) => (files[path] ? text(files[path]).split("\n").length : 0);
  const findings = summary.findings?.map(({ file, line, ...f }) => (file && lines(file) >= (line ?? 1) ? { ...f, file, ...(line ? { line } : {}) } : f));
  return { ...summary, ...(findings ? { findings } : {}) };
}

/** What the intake reads, at most, counted as it's sent (numbered): 40 KB of a file, 200 KB in all. */
const SUMMARY_FILE_BYTES = 40_000;
const SUMMARY_TOTAL_BYTES = 200_000;

/**
 * A tool's files as the intake reads them: each line numbered, migrations and code first, at most
 * 40 KB of each and 200 KB in all as sent; `cut` names what was left out (a file that isn't text, or
 * no room left) or cut short (and where).
 */
export function readable(all: Files): Omit<SummaryInput, "manifest"> {
  const rank = (p: string) => {
    if (isManifestPath(p)) return 1;
    const at = ["migrations/", "src/", "sample/", "tests/", "ui/"].findIndex((d) => p.startsWith(d));
    return at < 0 ? 9 : at + 2;
  };
  const paths = Object.keys(all).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const files: SummaryInput["files"] = [];
  const cut: string[] = [];
  let total = 0;
  for (const path of paths) {
    const b = all[path];
    if (b.includes(0)) {
      cut.push(`${path} (not text)`);
      continue;
    }
    const n = numbered(text(b), Math.min(SUMMARY_FILE_BYTES, SUMMARY_TOTAL_BYTES - total));
    if (!n.lines) {
      cut.push(path);
      continue;
    }
    files.push({ path, text: n.text });
    if (n.short) cut.push(`${path} (cut at line ${n.lines})`);
    total += n.bytes;
  }
  return { files, cut };
}

const ACRONYMS = new Set(["API", "ID", "URL", "SSH", "AWS", "IMAP", "SMTP", "HTTP", "HTTPS", "PAT", "OAUTH"]);
/**
 * A secret by the person's words, not its variable's, as the web says it (secret-words.js keyName): WEBHOOK_TOKEN is
 * "Webhook token", GITHUB_TOKEN of GitHub "GitHub token". A word that is the app's name is written as the app writes it.
 */
export function secretWords(name: string, app = ""): string {
  const own = new Map(app.split(/\s+/).filter(Boolean).map((w) => [w.toUpperCase(), w]));
  const whole = app.replace(/\s+/g, "").toUpperCase();
  const said = name.split(/[_\s]+/).filter(Boolean).map((word, k) => {
    const w = word.toUpperCase();
    if (whole && k === 0 && w === whole) return app;
    if (own.has(w)) return own.get(w)!;
    if (ACRONYMS.has(w)) return w === "OAUTH" ? "OAuth" : w;
    return k === 0 ? w[0] + w.slice(1).toLowerCase() : w.toLowerCase();
  });
  return said.join(" ") || name;
}

/** One of an app's secrets by its own part, its app's name in front of it gone (secret-words.js ownPart): TALLY_WEBHOOK_TOKEN of Tally is "Webhook token". */
export function secretOwnPart(name: string, app = ""): string {
  const parts = app.split(/\s+/).filter(Boolean).map((w) => w.toUpperCase());
  const words = name.split(/[_\s]+/).filter(Boolean);
  const up = words.map((w) => w.toUpperCase());
  const cut = parts.length && up[0] === parts.join("") ? 1 : parts.length && parts.every((w, i) => up[i] === w) ? parts.length : 0;
  return secretWords(words.length > cut ? words.slice(cut).join("_") : name, app);
}

export class Sharing extends Domain {
  // ---------- Share… ----------

  /** What sharing a version would ship, before it ships: the scan's findings and the sample data; blocked, and why. */
  async shareCheck(owner: Agent, capabilityId: string, version?: number): Promise<ShareCheck> {
    requireOwner(owner);
    const cap = this.visibleActive(owner, capabilityId);
    const v = version ?? cap.activeVersion!;
    const files = await this.shareFiles(capabilityId, v);
    // The owner's own keys are never sent back whole, not even to the owner: masked only.
    const findings = scanFiles(files, this.ownValues()).map((f) => ({ ...f, ...(f.kind === "secret" ? { text: f.masked } : {}), ...(f.kind === "secret" || keyShaped(f) ? { blocks: true as const } : {}) }));
    const sample = sampleOrNull(files);
    const secret = findings.find((f) => f.kind === "secret") ?? findings.find((f) => f.blocks);
    // A connection has no data of its own to show (its sign-in never travels), so it shares without sample data.
    const connection = isConnection(this.registry.getVersion(capabilityId, v)!.manifest);
    return {
      id: capabilityId,
      name: cap.displayName ?? cap.name,
      version: v,
      shown: this.platform.shownNumber(capabilityId, v),
      words: ((labels) => Object.fromEntries(this.registry.versions(capabilityId).map((x) => [x.version, shownWords(labels, x.version)])))(this.platform.versionLabels(capabilityId)),
      versions: this.registry.versions(capabilityId).map((x) => x.version),
      files: Object.keys(files).length,
      findings,
      sample: sample ? { calls: sample.length } : null,
      connection,
      blocked: secret ? { kind: secret.kind === "secret" ? "secret" : "key", file: secret.file, line: secret.line, label: secret.label } : !sample && !connection ? { kind: "no-sample" } : null,
      license: await this.shareLicense(capabilityId, v),
    };
  }

  /** A fork's base, when `version` is one (#731): the installed version it was changed from, its manifest and author. */
  private async forkOf(capabilityId: string, version: number): Promise<Fork | null> {
    const label = this.platform.versionLabels(capabilityId)?.get(version);
    if (!label?.forked) return null;
    const base = this.registry.getVersion(capabilityId, label.base.own);
    if (!base) return null;
    const hub = label.base.from === "hub";
    // The LICENSE the original came with, as it came (Official Apps have none: seeds/LICENSE covers them). A change in the
    // fork can't touch it: this one travels on.
    // Not read (its stored files missing): undefined, and the fork's own LICENSE stays as it is.
    const loaded = hub ? null : await this.loadVersion(capabilityId, label.base.own).then((v) => v, () => undefined);
    if (loaded === undefined) {
      // The fork's own LICENSE is then what credits and licenses it, as it is what travels. The fork may have changed
      // that copy, but nothing else is left to read.
      const own = await this.loadVersion(capabilityId, version).then((v) => fileText(v?.files.LICENSE), () => undefined);
      return { manifest: base.manifest, from: label.base.from, app: base.manifest.name, by: licenseAuthor(own), id: base.manifest.license ?? NO_LICENSE, original: own, unread: true };
    }
    const original = fileText(loaded?.files.LICENSE);
    // Official Apps are Hewn's; another's author is the one its own LICENSE names, if it came with one.
    const by = hub ? "Hewn" : licenseAuthor(original);
    // Its license: the manifest's, or Apache 2.0 for an Official App. A manifest that names none is all rights reserved,
    // whatever a LICENSE file says: its text is never read for a license (a few words in it can take rights away), and
    // it goes with the fork as it came.
    const id = base.manifest.license ?? (hub ? "Apache-2.0" : NO_LICENSE);
    return { manifest: base.manifest, from: label.base.from, app: base.manifest.name, by, id, original, unread: false };
  }

  /** The license a version would be shared under, and the choices. */
  private async shareLicense(capabilityId: string, version: number, known?: Fork | null): Promise<ShareLicense> {
    const m = this.registry.getVersion(capabilityId, version)!.manifest;
    const holder = this.registry.getKv<string>(HOLDER_KEY) ?? null;
    const year = new Date().getUTCFullYear();
    const fork = known === undefined ? await this.forkOf(capabilityId, version) : known;
    if (fork) {
      // Locked to the original's license (Official Apps are Apache-2.0, as seeds/LICENSE says); the owner's changes are
      // theirs, so their name goes on the fork's copyright line, under the line that names the original's author.
      const id = fork.id;
      const choices = LICENSE_CHOICES.some((c) => c.id === id) ? LICENSE_CHOICES : [...LICENSE_CHOICES, { id, label: id, line: "The license its manifest names." }];
      const copyright = noticeLine(id, { year, toolName: m.name, ...(holder ? { holder } : {}) });
      return { id, why: "fork", choices, copyright, holder, elsewhere: false, arrivedWithout: id === NO_LICENSE && fork.from !== "hub", fork: { app: fork.app, by: fork.by, line: forkedFromLine(fork.app, fork.by), kept: fork.original !== undefined && !fork.unread } };
    }
    const chosen = this.registry.getKv<string>(licenseKey(capabilityId));
    const own = m.license;
    // Official Tools are Apache-2.0 (seeds/LICENSE), also those installed before their manifests said so.
    const hewn = m.source?.from === "hub";
    const id = chosen ?? own ?? (hewn ? "Apache-2.0" : m.source ? NO_LICENSE : "MIT");
    const why = chosen ? "chosen" : own ? "manifest" : hewn ? "hewn" : m.source ? "arrived-without" : "built-here";
    const elsewhere = !!m.source;
    const other = [own, chosen].find((x) => x && !LICENSE_CHOICES.some((c) => c.id === x));
    const copyright = noticeLine(id, { year, toolName: m.name, ...(holder && !elsewhere ? { holder } : {}) });
    return { id, why, choices: [...LICENSE_CHOICES, ...(other ? [{ id: other, label: other, line: "The license its manifest names." }] : [])], copyright, holder, elsewhere, arrivedWithout: elsewhere && !hewn && !own, fork: null };
  }

  /**
   * Share… › License (owner only): the license this tool is shared under from now on, and the name for the copyright
   * line (on this Hewn, for every tool; empty: "the <tool> authors"). Remembered; no new version is made. `version`:
   * the one on the sheet (the live one when left out), and what comes back is for it. A fork's license is the
   * original's: another is refused.
   */
  async setShareLicense(owner: Agent, capabilityId: string, req: { license?: string; holder?: string | null; version?: number }): Promise<ShareLicense> {
    requireOwner(owner);
    const cap = this.visibleActive(owner, capabilityId);
    const version = req.version ?? cap.activeVersion!;
    if (!this.registry.getVersion(capabilityId, version)) throw new PlatformError("not_found", `${capabilityId} has no version ${version}`);
    const fork = await this.forkOf(capabilityId, version);
    if (req.license !== undefined && fork) {
      const locked = await this.shareLicense(capabilityId, version, fork);
      if (req.license !== locked.id) throw new PlatformError("invalid_request", `a fork keeps the license of ${locked.fork!.app}: ${locked.id}`);
    } else if (req.license !== undefined) {
      const own = this.registry.getVersion(capabilityId, version)!.manifest.license;
      if (typeof req.license !== "string" || (!LICENSE_CHOICES.some((c) => c.id === req.license) && req.license !== own)) throw new PlatformError("invalid_request", `license must be one of ${LICENSE_CHOICES.map((c) => c.id).join(", ")}${own ? `, or ${own}` : ""}`);
      this.registry.setKv(licenseKey(capabilityId), req.license);
    }
    if (req.holder !== undefined) {
      const name = typeof req.holder === "string" ? req.holder.trim() : "";
      if (name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new PlatformError("invalid_request", "the name must be one line of at most 80 characters");
      if (name) this.registry.setKv(HOLDER_KEY, name);
      else this.registry.deleteKv(HOLDER_KEY);
    }
    return this.shareLicense(capabilityId, version, fork);
  }

  /** The bundle (`<id>.hewn.zip`): refused while the check blocks it. */
  async shareBundle(owner: Agent, capabilityId: string, version?: number): Promise<{ name: string; bundle: Uint8Array }> {
    const check = refuseBlocked(await this.shareCheck(owner, capabilityId, version));
    // A fork's license is the one it came with, not a choice: the install keeps its own.
    if (check.license.why !== "fork") this.registry.setKv(licenseKey(capabilityId), check.license.id);
    const line = this.shareLine(capabilityId, check.version, "download", check.license.id);
    this.registry.addLifecycleEvent(capabilityId, "share", line.detail, owner.id, line.data);
    return this.packShare(capabilityId, check.version);
  }

  /**
   * A version as a bundle, with the sidecar saying which tool and version it is (the number the owner sees, #784), under its license: the manifest's
   * `license` (with ABI 2.7) and a LICENSE file with the copyright line; all rights reserved writes neither, but for a
   * fork, whose LICENSE names both authors.
   */
  private async packShare(capabilityId: string, version: number): Promise<{ name: string; bundle: Uint8Array }> {
    const files = await this.shareFiles(capabilityId, version);
    const row = this.registry.getVersion(capabilityId, version)!;
    const fork = await this.forkOf(capabilityId, version);
    const license = await this.shareLicense(capabilityId, version, fork);
    const written = writtenManifest(files);
    const { license: _, ...unlicensed } = written.manifest;
    const manifest: CapabilityManifest = license.id === NO_LICENSE ? unlicensed : { ...unlicensed, ...(abiBelow(abiOf(unlicensed), "2.7") ? { abi: "2.7" } : {}), license: license.id };
    files[written.path] = bytes(JSON.stringify(manifest, null, 2) + "\n");
    // A LICENSE the version came with (from elsewhere) is someone's notice: it travels on, never dropped or replaced.
    // Shared under the same license, it goes as it is; under another, the new one comes first and it follows, as it was.
    // A fork's is the original's LICENSE, as it came, whatever the fork did to its own copy. With none from the original,
    // the fork's own copy gives way to the fork's lines, at every license, as Hewn writes that file.
    const original = fork && !fork.unread ? fork.original : fileText(files.LICENSE);
    const notice = { year: new Date().getUTCFullYear(), toolName: manifest.name, ...(license.holder && !license.elsewhere ? { holder: license.holder } : {}) };
    // A fork under a license Hewn has no text for (its original has it), or locked at all rights reserved: the two lines
    // alone, above the original.
    const lines = license.fork && `${license.fork.line}\n${noticeLine(license.id, notice)}${license.id === NO_LICENSE ? "\nAll rights reserved." : ""}`;
    const file = license.id === NO_LICENSE ? lines || undefined : (licenseFile(license.id, { ...notice, ...(license.fork ? { forkedFrom: license.fork.line } : {}) }) ?? (original ? lines || undefined : undefined));
    // A fork's notice names both authors, always: its own first, then the one it came with, as it was.
    if (file && (!original || license.id !== row.manifest.license || license.fork)) files.LICENSE = bytes(original ? `${file}\n\n${KEPT_LICENSE}\n\n${original}` : file);
    const sidecar: Sidecar = { format: bundleFormatOf(files), hewn: this.platform.version ?? "dev", abi: abiOf(manifest), exportedAt: new Date().toISOString(), ...appKeys({ id: capabilityId, version: this.platform.shownNumber(capabilityId, version), hash: row.contentHash }) };
    return { name: `${capabilityId}.hewn.zip`, bundle: packBundle(files, sidecar) };
  }

  // ---------- Share… › Link ----------

  /**
   * A link to one version: `/share/<token>` serves its bundle until it expires or is revoked. The
   * same check as the file first (a blocked version gets no link). The token is returned here, once;
   * Hewn keeps only its hash.
   */
  async createShareLink(owner: Agent, capabilityId: string, req: { version?: number; expires?: string }): Promise<{ token: string; link: ShareLink }> {
    const expires = req.expires ?? "7d";
    if (!isLinkExpiry(expires)) throw new PlatformError("invalid_request", `expires must be ${Object.keys(LINK_DAYS).join(", ")}`);
    const check = refuseBlocked(await this.shareCheck(owner, capabilityId, req.version));
    const days = LINK_DAYS[expires];
    const token = randomToken(24);
    const id = randomToken(9);
    this.registry.insertShareLink({ id, tokenHash: sha256(token), capabilityId, version: check.version, expiresAt: days === null ? null : new Date(Date.now() + days * 86400_000).toISOString() });
    // A fork's license is the one it came with, not a choice: the install keeps its own.
    if (check.license.why !== "fork") this.registry.setKv(licenseKey(capabilityId), check.license.id);
    const line = this.shareLine(capabilityId, check.version, `link ${days === null ? "until revoked" : `for ${days} ${days === 1 ? "day" : "days"}`}`, check.license.id);
    this.registry.addLifecycleEvent(capabilityId, "share", line.detail, owner.id, line.data);
    return { token, link: this.registry.shareLinks(capabilityId).find((l) => l.id === id)! };
  }

  /**
   * A share's line in Activity (the steward on #804): "v1 from a file as a download, under Apache 2.0", or "v1 as a link
   * for 7 days, under MIT" ("until revoked"), the version as
   * the owner sees it (one installed from somewhere says from where), and the license as the Share sheet writes it.
   * `version` in its data is that number, for the chip Activity draws in place of "v1".
   */
  private shareLine(capabilityId: string, version: number, as: string, license: string): { detail: string; data: { version: number } } {
    const shown = this.platform.shownNumber(capabilityId, version);
    const from = this.platform.shownWords(capabilityId, version).replace(/^v\d+ ?/, "");
    const under = license === NO_LICENSE ? ", all rights reserved" : `, under ${LICENSE_CHOICES.find((l) => l.id === license)?.label ?? license}`;
    return { detail: `v${shown}${from ? ` ${from}` : ""} as a ${as}${under}`, data: { version: shown } };
  }

  /** A tool's links that still work, newest first: version, expiry and the download count. */
  shareLinks(owner: Agent, capabilityId: string): ShareLink[] {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    return this.registry.shareLinks(capabilityId);
  }

  /** Revoke: the link 404s from now on. */
  revokeShareLink(owner: Agent, capabilityId: string, id: string) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    const link = this.registry.shareLinks(capabilityId).find((l) => l.id === id);
    if (!link) throw new PlatformError("not_found", "That link has stopped already (revoked or expired).");
    this.registry.revokeShareLinks(capabilityId, id);
    this.registry.addLifecycleEvent(capabilityId, "share", `link to ${this.platform.shownWords(capabilityId, link.version)} revoked`, owner.id);
  }

  /**
   * What `/share/<token>` serves: the bundle of the version the link was made for. No owner: the
   * token is the authority, so anything that isn't a working link is the same not_found. Each file
   * served is counted, never who fetched it.
   */
  /** Whether a link still works: not revoked or expired, and its tool and version still there. */
  shareLinkWorks(token: string): boolean {
    return !!this.workingLink(token);
  }

  async sharedBundle(token: string): Promise<{ name: string; bundle: Uint8Array }> {
    const link = this.workingLink(token);
    if (!link) throw new PlatformError("not_found", "no such link");
    const shared = await this.packShare(link.capabilityId, link.version);
    this.registry.countShareDownload(link.id);
    return shared;
  }

  private workingLink(token: string) {
    const link = SHARE_TOKEN.test(token) ? this.registry.workingShareLink(sha256(token)) : undefined;
    const cap = link && this.registry.getCapability(link.capabilityId);
    return link && cap?.activeVersion && !cap.archivedAt && this.registry.getVersion(link.capabilityId, link.version) ? link : undefined;
  }

  /** A version's files as they travel: its own `source` goes (an install writes its own). */
  private async shareFiles(capabilityId: string, version: number): Promise<Files> {
    const v = await this.loadVersion(capabilityId, version);
    // A shared file holds the app names (toAppNames): Hewn before 0.5.0 can't install it, as it can't run ABI 2.9.
    // REMOVED IN 0.6.0: toAppNames (manifest-names.ts); `toAppNames(x) ?? x` becomes `x` and the line stays.
    const files = toAppNames(v.files) ?? v.files;
    const { path, manifest } = writtenManifest(files);
    if (!manifest.source) return { ...files };
    const { source: _, ...rest } = manifest;
    return { ...files, [path]: bytes(JSON.stringify(rest, null, 2) + "\n") };
  }

  /**
   * The owner's own stored values, each named: every tool's keys and the model providers' (these
   * block a share, and fail validation), and every tool's settings (these warn when sharing: a setting
   * may well be a city or a site anyone could write, and it's the owner's call).
   */
  ownValues(): OwnValue[] {
    const out: OwnValue[] = [];
    for (const c of [...this.registry.listActiveCapabilities(), ...this.registry.listArchivedCapabilities()]) {
      const name = c.displayName ?? c.name;
      for (const [k, value] of Object.entries(this.registry.config(c.id))) out.push({ value, label: `your ${name} setting ${k}`, kind: "setting" });
      const m = this.registry.getVersion(c.id, c.activeVersion!)?.manifest;
      // Named as the web names them: "your Notion secret". An app with two or more says which, by its name in words
      // ("your Tally secret (Webhook token)"), for the owner to know which one to change. A `label` (ABI 2.9) names
      // nothing: GitHub's two are "your GitHub secret (Token)" and "your GitHub secret (Post)".
      const secrets = m?.requires?.secrets ?? [];
      for (const s of secrets) {
        const value = this.secrets.get(c.id, s.name);
        if (value) out.push({ value, label: `your ${name} secret${secrets.length > 1 ? ` (${secretOwnPart(s.name, name)})` : ""}`, kind: "secret" });
      }
    }
    for (const p of MODEL_PROVIDERS) {
      const value = this.secrets.get(MODEL_KEYS, p);
      if (value) out.push({ value, label: `your ${p === "openai" ? "OpenAI" : p === "openrouter" ? "OpenRouter" : "Anthropic"} secret`, kind: "secret" });
    }
    return out;
  }

  // ---------- Install from a file ----------

  /** Stage an uploaded bundle: checked (format, size, ABI), kept until installed or a day old. */
  async stageBundle(owner: Agent, zip: Uint8Array, origin: BundleOrigin = { from: "file" }): Promise<BundlePreview> {
    requireOwner(owner);
    const { files, sidecar, manifest } = refuseUnreadable(zip);
    await this.dropOldStaged();
    const token = randomToken(24);
    const entry: Staged = { at: Date.now(), from: origin.from, ...(origin.host ? { host: origin.host } : {}), ...(origin.linkHost ? { linkHost: origin.linkHost } : {}), ...(origin.shelfOps ? { shelfOps: origin.shelfOps } : {}) };
    // The preview first: nothing is kept of a file that can't be shown.
    const preview = this.preview(token, files, sidecar, manifest, entry);
    await this.blobs.put(`bundles/${token}.zip`, zip);
    const staged = this.registry.getKv<Record<string, Staged>>("bundles:staged") ?? {};
    staged[token] = entry;
    this.registry.setKv("bundles:staged", staged);
    return preview;
  }

  /** A staged bundle's preview again (the install sheet, reopened). */
  async stagedBundle(owner: Agent, token: string): Promise<BundlePreview> {
    requireOwner(owner);
    const s = await this.loadStaged(token);
    return this.preview(token, s.files, s.sidecar, s.manifest, s.staged);
  }

  /** The code browser on a staged bundle: its files, as they are (nothing to compare with). */
  async bundleCode(owner: Agent, token: string): Promise<{ version: number; base: null; files: CodeFile[] }> {
    requireOwner(owner);
    const s = await this.loadStaged(token);
    return { version: s.sidecar.app?.version ?? 1, base: null, files: codeFiles(s.files, null) };
  }

  async bundleFile(owner: Agent, token: string, path: string): Promise<CodeText> {
    requireOwner(owner);
    return codeText(path, (await this.loadStaged(token)).files, null);
  }

  /** What the intake reads to summarize a staged tool: its manifest and its files as `readable` gives them. */
  async summaryInput(owner: Agent, token: string): Promise<SummaryInput> {
    requireOwner(owner);
    const s = await this.loadStaged(token);
    return { manifest: s.manifest, ...readable(s.files) };
  }

  /**
   * Keep the owner's reading of a staged tool: the sheet shows it, and the install keeps it with its
   * build. A finding's place is kept only when it's in the tool (a file it has, a line that file has):
   * Show never opens somewhere the reading made up. Returns the reading as kept.
   */
  async keepSummary(owner: Agent, token: string, summary: BundleSummary): Promise<BundleSummary> {
    requireOwner(owner);
    const s = await this.loadStaged(token);
    const kept = placed(summary, s.files);
    const staged = this.registry.getKv<Record<string, Staged>>("bundles:staged") ?? {};
    if (staged[token]) staged[token].summary = kept;
    this.registry.setKv("bundles:staged", staged);
    return kept;
  }

  /** Forget a staged bundle (the sheet was cancelled). */
  async dropStaged(owner: Agent, token: string) {
    requireOwner(owner);
    await this.blobs.delete(`bundles/${token}.zip`);
    const staged = this.registry.getKv<Record<string, Staged>>("bundles:staged") ?? {};
    delete staged[token];
    this.registry.setKv("bundles:staged", staged);
  }

  /**
   * Install a staged bundle under `name` (its id comes from the name): its files submitted as a new
   * tool (builder "bundle", no base version), with `source` set to where it came from. `sample`:
   * replay its sample data once it's live. `schedules`: the operations of the schedules it suggests (one of Hewn's
   * tools) that the owner left on, set up once it's live; none unless named, and only those the sheet showed.
   */
  async installBundle(owner: Agent, token: string, req: { name: string; sample?: boolean; schedules?: string[] }): Promise<BuildView> {
    requireOwner(owner);
    const s = await this.loadStaged(token);
    const name = String(req.name ?? "").trim();
    if (!name) throw new PlatformError("invalid_request", "give it a name");
    const named = slugify(name);
    if (!named) throw new PlatformError("invalid_request", "the name needs a letter or a digit");
    if (RESERVED_IDS.has(named)) throw new PlatformError("invalid_request", `'${named}' is reserved; choose another name`);
    if (nameTaken(this.registry, named)) throw new PlatformError("conflict", `You already have an app called ${name}. Pick another name.`);
    // A deleted tool keeps its id (it's kept with its data, to bring back), not its name; nor does a tool of another
    // name on that id ("Todoist" on todoist-2 holds "Todoist 2"'s). This one takes the next free id, or that of a create
    // of its name that never went live (submit takes it over, or refuses while it builds).
    const id = freeId(this.registry, named);
    const source: ToolSource = { id: s.sidecar.app.id, name: s.manifest.name, version: s.sidecar.app.version, hash: s.sidecar.app.hash, from: s.staged.from, ...(s.staged.host ? { host: s.staged.host } : {}) };
    const sample = !!req.sample && !!s.files[SAMPLE_FILE];
    const schedules = chosenSchedules(req.schedules, s.staged.from === "hub" ? suggestedSchedules(s.sidecar.schedules, s.manifest) : []);
    const summary = s.staged.summary ?? hewnReading(s.sidecar, s.staged);
    // Submit writes the id, the name and `source` into its capability.json.
    const build = await this.d.builds.submit(owner, { files: s.files, id, name, builder: "bundle", request: `Installed ${sourceWords(source)}: ${s.manifest.name} v${source.version}`, source, sample, ...(summary ? { summary } : {}), ...(schedules.length ? { schedules } : {}) });
    await this.dropStaged(owner, token);
    return build;
  }

  private preview(token: string, files: Files, sidecar: Sidecar, m: CapabilityManifest, staged: Staged): BundlePreview {
    const sample = sampleOrNull(files);
    const model = m.requires?.model;
    const hewn = hewnReading(sidecar, staged);
    return {
      token,
      id: m.id,
      name: m.name,
      purpose: m.purpose,
      description: m.description ?? null,
      kind: isConnection(m) ? "connection" : "capability",
      version: sidecar.app?.version ?? 1,
      from: staged.from,
      host: staged.host ?? null,
      linkHost: staged.linkHost ?? null,
      summary: staged.summary ?? hewn,
      summaryBy: staged.summary ? "yours" : hewn ? "hewn" : null,
      unread: staged.summary ? readable(files).cut : null,
      asks: {
        hosts: m.requires?.hosts ?? [],
        model: model ? { ...(model.tier ? { tier: model.tier } : {}), ...(model.model ? { model: model.model } : {}), images: !!model.input?.includes("image") } : null,
        tools: (m.requires?.apps ?? []).map((c) => {
          const ops = this.callOps(c, staged.shelfOps);
          return { id: c.id, operations: c.operations, ...(c.optional ? { optional: true as const } : {}), installed: this.offersAll(c), effect: rowEffect(ops), ops };
        }),
        secrets: (m.requires?.secrets ?? []).map((x) => x.name),
        config: (m.config ?? []).map((x) => x.name),
      },
      sample: sample?.length ?? null,
      schedules: staged.from === "hub" ? suggestedSchedules(sidecar.schedules, m) : [],
      license: m.license ?? null,
      licenseFile: fileText(files.LICENSE) !== undefined,
      files: Object.keys(files).length,
      suggestedName: freeName(this.registry, m.name),
      operations: newestOperations(m),
      icon: { hue: m.hue ?? null, saturation: m.saturation ?? null, glyph: files["ui/icon.svg"] ? (cellsFromSvg(text(files["ui/icon.svg"])) ?? null) : null },
    };
  }


  private async loadStaged(token: string) {
    const staged = (this.registry.getKv<Record<string, Staged>>("bundles:staged") ?? {})[token];
    const zip = staged && Date.now() - staged.at < STAGED_MS ? await this.blobs.get(`bundles/${token}.zip`) : undefined;
    if (!staged || !zip) throw new PlatformError("not_found", "That file is gone (it's kept for a day). Choose it again.");
    return { ...refuseUnreadable(zip), staged };
  }

  private async dropOldStaged() {
    const staged = this.registry.getKv<Record<string, Staged>>("bundles:staged") ?? {};
    let changed = false;
    for (const [token, s] of Object.entries(staged)) {
      if (Date.now() - s.at < STAGED_MS) continue;
      await this.blobs.delete(`bundles/${token}.zip`);
      delete staged[token];
      changed = true;
    }
    if (changed) this.registry.setKv("bundles:staged", staged);
  }

  // ---------- Official Tools, shipped in the release, under + New ----------
  // (The methods keep the `hub` names of the Hub tab they served until 0.4.11.)

  /** The Official shelf as cards, in the shelf's order: installed when you have one from it (or one of the same id). */
  hubCards(owner: Agent, shelf: ShelfTool[]): HubCard[] {
    requireOwner(owner);
    return shelf.map((t) => this.card(t));
  }

  /**
   * Official Tools the owner hasn't installed, for the intake: when one covers a request, it names that one (the
   * owner installs it from its page) instead of drafting it again. Operations as `name@version`, the newest of each.
   */
  officialForIntake(owner: Agent, shelf: ShelfTool[]): { id: string; name: string; purpose: string; operations: string[]; kind?: "connection" }[] {
    requireOwner(owner);
    return shelf
      .filter((t) => this.installedAs(t) === null)
      .map((t) => {
        const m = manifestOf(t.files);
        const ops = [...newestByName(m.operations.filter((o) => !o.deprecated)).values()].map((o) => `${o.name}@${o.version}`);
        return { id: t.id, name: m.name, purpose: m.purpose, operations: ops, ...(isConnection(m) ? { kind: "connection" as const } : {}) };
      });
  }

  /** One of the Official Tools, its page: its card, Hewn's reading, its operations (the newest of each), its versions, and which of yours it is. */
  hubDetail(owner: Agent, shelf: ShelfTool[], id: string): HubDetail {
    requireOwner(owner);
    const t = shelfTool(shelf, id);
    const m = manifestOf(t.files);
    return { ...this.card(t), purpose: m.purpose, summary: t.listing.summary, operations: newestOperations(m), versions: t.listing.versions, secretCard: t.listing.secret ?? null, installedAs: this.installedAs(t) };
  }

  /** The code browser on an Official tool: its files as they ship (nothing to compare with). */
  hubCode(owner: Agent, shelf: ShelfTool[], id: string): { version: number; base: null; files: CodeFile[] } {
    requireOwner(owner);
    const t = shelfTool(shelf, id);
    return { version: t.listing.version, base: null, files: codeFiles(t.files, null) };
  }

  hubFile(owner: Agent, shelf: ShelfTool[], id: string, path: string): CodeText {
    requireOwner(owner);
    return codeText(path, shelfTool(shelf, id).files, null);
  }

  /** Which card image to hand out: one the tool has (`screen`, `widget`, or a dark one: `screen-dark`). The host reads the file. */
  hubImage(owner: Agent, shelf: ShelfTool[], id: string, name: string): { id: string; name: string } {
    requireOwner(owner);
    const t = shelfTool(shelf, id);
    if (!t.images.includes(name)) throw new PlatformError("not_found", `${t.id} has no ${name} image`);
    return { id: t.id, name };
  }

  /** An Official tool, staged to install (with Hewn's reading): the same sheet as a file's. */
  async hubStage(owner: Agent, shelf: ShelfTool[], id: string): Promise<BundlePreview> {
    requireOwner(owner);
    const t = shelfTool(shelf, id);
    // The tools it calls, as Official Tools have them: what each call does, on its install sheet, before you have them.
    const shelfOps = Object.fromEntries(
      (manifestOf(t.files).requires?.apps ?? []).flatMap((c) => {
        const o = shelf.find((x) => x.id === c.id);
        return o ? [[c.id, manifestOf(o.files).operations.map((x) => ({ name: x.name, ...(x.version !== undefined ? { version: x.version } : {}), sideEffect: x.sideEffect, ...(x.description ? { description: x.description } : {}) }))]] : [];
      }),
    );
    return this.stageBundle(owner, this.hubBundle(t), { from: "hub", shelfOps });
  }

  /** An Official tool as a bundle: its files, and Hewn's reading in the sidecar; made by this release. */
  private hubBundle(t: ShelfTool): Uint8Array {
    const m = manifestOf(t.files);
    return packBundle(t.files, { format: bundleFormatOf(t.files), hewn: this.platform.version ?? "dev", abi: abiOf(m), exportedAt: new Date().toISOString(), ...appKeys({ id: t.id, version: t.listing.version, hash: contentHash(t.files, "") }), summary: t.listing.summary, ...(t.listing.schedules ? { schedules: t.listing.schedules } : {}) });
  }

  /**
   * Your tools with a later version in Official Tools: each installed from there and unchanged since (its active
   * version came from an install or an update from Official Tools), in the shelf's order.
   */
  hubUpdates(owner: Agent, shelf: ShelfTool[]): HubUpdate[] {
    requireOwner(owner);
    const order = new Map(shelf.map((t, i) => [t.id, i]));
    return this.registry
      .listActiveCapabilities()
      .flatMap((c) => {
        const u = this.updateOf(c.id, shelf);
        // Its update (or another change) is on its way: it's no longer offered, and comes back if that one fails.
        return u && !this.updateOnItsWay(c.id) ? [u] : [];
      })
      .sort((a, b) => order.get(a.id)! - order.get(b.id)! || a.name.localeCompare(b.name));
  }

  /**
   * Update one of your tools to the version Official Tools have now: the next version of the same tool, through the
   * usual checks, its data, keys, settings, grants and schedules kept. Its id and name stay yours. One that asks for
   * more waits for the owner to allow it, as any new version does; one that needs a tool the owner doesn't have fails
   * its checks (validation's step 3b), and the tool stays on its version.
   */
  async hubUpdate(owner: Agent, shelf: ShelfTool[], capabilityId: string, after?: string): Promise<BuildView> {
    requireOwner(owner);
    const u = this.updateOf(capabilityId, shelf);
    if (!u) throw new PlatformError("conflict", `${capabilityId} has no update from Official Apps: it's at their version, or it was changed since it was installed`);
    const t = shelfTool(shelf, u.id);
    const cap = this.registry.getCapability(capabilityId)!;
    const mine = this.registry.getVersion(capabilityId, cap.activeVersion!)!.manifest;
    // Pressed while another change to it is on its way: the owner's words, not an agent's (submit's).
    try {
      this.d.builds.noChangeOnItsWay(capabilityId, "update it");
    } catch (e) {
      if (!(e instanceof PlatformError) || e.code !== "conflict") throw e;
      const paused = /is paused/.test(e.message);
      throw new PlatformError("conflict", paused ? `A change to ${mine.name} is paused. Continue or stop it on its build's page, then press Update again.` : `Another change to ${mine.name} is on its way. Press Update again once it's done.`, e.details);
    }
    // Needs a tool the owner has at an older version, whose update is on its way (Update all): it starts after that one.
    // Pressed on its own while that update is on its way: it waits for that one too. Gone live meanwhile: nothing missing.
    const needed = u.missing.length === 1 && u.behind.length === 1 ? this.d.grants.standIn(u.missing[0]) : undefined;
    const on = needed && this.registry.unfinishedBuild(needed);
    const waitFor = after ?? (on && on.builder === "bundle" ? on.id : undefined);
    const ab = waitFor !== undefined ? this.registry.getBuild(waitFor) : undefined;
    const waits = !!needed && !!ab && ab.builder === "bundle" && ab.capabilityId === needed && !["promoted", "failed", "cancelled"].includes(ab.status);
    if (after !== undefined && !waits && u.missing.length) throw new PlatformError("invalid_request", `after: the build of the update ${mine.name} waits for`);
    // Needs a tool the owner doesn't have: its checks would fail; say which, and that it goes first.
    if (u.missing.length && !waits) throw new PlatformError("conflict", `v${u.to} of ${mine.name} needs ${andWords(u.missing.map((id) => shelfName(shelf, id)))}: install ${u.missing.length === 1 ? "it" : "them"} first, then press Update.`, { missing: u.missing });
    const source: ToolSource = { id: t.id, name: manifestOf(t.files).name, version: t.listing.version, hash: contentHash(t.files, ""), from: "hub" };
    // Its id and name stay yours, and the record of where it came from moves to the new version. What it changed (its
    // request: the version list's line) is what Official Tools say it brings, never their numbers.
    const written = writtenManifest(t.files);
    const files = { ...t.files, [written.path]: bytes(JSON.stringify(stampSource({ ...written.manifest, id: capabilityId, name: mine.name }, source), null, 2) + "\n") };
    return this.d.builds.submit(owner, { files, capabilityId, baseVersion: cap.activeVersion!, builder: "bundle", request: u.changes.length ? u.changes.map((c) => c.line).join("; ") : `Updated from Official Apps to v${u.to}`, source, ...(waits ? { after: waitFor } : {}) });
  }

  /**
   * The Official tool a tool of yours is, as Official Tools made it: its active version came from an install or an
   * update from them, not a builder's, an agent's or a quick change. Its id there, or null.
   */
  madeByOfficialTools(capabilityId: string): string | null {
    return madeByOfficial(this.registry, capabilityId);
  }

  /** Not now to the update a tool has: the Inbox leaves it out until Official Tools have a newer version of it. */
  hubUpdateNotNow(owner: Agent, shelf: ShelfTool[], capabilityId: string): void {
    requireOwner(owner);
    const u = this.updateOf(capabilityId, shelf);
    if (!u) throw new PlatformError("conflict", `${capabilityId} has no update from Official Apps`);
    this.registry.setKv(UPDATES_NOT_NOW, { ...this.registry.getKv<Record<string, number>>(UPDATES_NOT_NOW), [capabilityId]: u.official.to });
  }

  /** Whether updates are offered for one of your tools (in the Inbox and as the band on its page). On by default. */
  setHubUpdatesOffered(owner: Agent, capabilityId: string, offered: boolean): void {
    requireOwner(owner);
    if (!this.registry.getCapability(capabilityId)) throw new PlatformError("not_found", `no app ${capabilityId}`);
    const off = new Set(this.registry.getKv<string[]>(UPDATES_NOT_OFFERED) ?? []);
    if (offered) off.delete(capabilityId);
    else off.add(capabilityId);
    this.registry.setKv(UPDATES_NOT_OFFERED, [...off]);
  }

  /** The update Official Tools have for your tool, if it was installed from them and is unchanged since. */
  private updateOf(capabilityId: string, shelf: ShelfTool[]): HubUpdate | null {
    const cap = this.registry.getCapability(capabilityId);
    if (!cap?.activeVersion || cap.archivedAt) return null;
    const row = this.registry.getVersion(capabilityId, cap.activeVersion);
    const source = row?.manifest.source;
    if (!row || source?.from !== "hub") return null;
    const t = shelf.find((x) => x.id === source.id);
    if (!t || t.listing.version <= source.version) return null;
    // Unchanged: its active version is one Official Tools made (an install or an update), not a builder's, an agent's or a quick change.
    if (!this.madeByOfficialTools(capabilityId)) return null;
    const missing = this.missingFor(manifestOf(t.files));
    const behind = missing.filter((id) => this.isBehind(id, shelf));
    return { capabilityId, name: cap.displayName ?? cap.name, id: t.id, from: cap.activeVersion, to: this.registry.latestVersionNumber(capabilityId) + 1, official: { from: source.version, to: t.listing.version }, line: t.listing.versions.find((v) => v.version === t.listing.version)?.line ?? null, changes: t.listing.versions.filter((v) => v.version > source.version).sort((a, b) => b.version - a.version).map((v) => ({ line: v.line, date: v.date })), missing, behind, behindAs: Object.fromEntries(behind.map((id) => [id, this.d.grants.standIn(id)])), updating: behind.filter((id) => this.updateStarted(this.d.grants.standIn(id))), notNow: (this.registry.getKv<Record<string, number>>(UPDATES_NOT_NOW)?.[capabilityId] ?? 0) >= t.listing.version, offered: !(this.registry.getKv<string[]>(UPDATES_NOT_OFFERED) ?? []).includes(capabilityId) };
  }

  /** Your tool that is this one: installed from Official Tools (under any name) first, else one of the same id. */
  private installedAs(t: ShelfTool): string | null {
    const active = this.registry.listActiveCapabilities();
    return (active.find((c) => c.source?.from === "hub" && c.source.id === t.id) ?? active.find((c) => c.id === t.id))?.id ?? null;
  }

  /**
   * A tool from Official Apps you have (the one that answers calls to it), unchanged since, at an older version than
   * theirs: its update brings what you don't have of it yet. Not `updateOf`, which asks this of what it needs in turn.
   */
  private isBehind(id: string, shelf: ShelfTool[]): boolean {
    const mine = this.d.grants.standIn(id);
    const cap = this.registry.getCapability(mine);
    if (!cap?.activeVersion || cap.archivedAt) return false;
    const source = this.registry.getVersion(mine, cap.activeVersion)?.manifest.source;
    const t = shelf.find((x) => x.id === id);
    return !!t && source?.from === "hub" && source.id === id && t.listing.version > source.version && !!this.madeByOfficialTools(mine);
  }

  /**
   * Its update from Official Apps, started by the owner, on its way: what needs it waits for it (Update all starts it
   * after). Any other change on its way (an agent's, a builder's) isn't one: nothing comes of it by itself.
   */
  private updateStarted(capabilityId: string): boolean {
    const b = this.registry.unfinishedBuild(capabilityId);
    return !!b && b.builder === "bundle" && b.kind === "modify";
  }

  /** A change to the tool on its way, or waiting for the owner's Allow: its update isn't offered again meanwhile. */
  private updateOnItsWay(capabilityId: string): boolean {
    return !!this.registry.unfinishedBuild(capabilityId) || this.registry.buildsNotEnded(capabilityId).some((b) => b.status === "review");
  }

  /** The tools a manifest needs (not optional) that you don't have with every operation it calls. */
  private missingFor(m: CapabilityManifest): string[] {
    return (m.requires?.apps ?? []).filter((c) => !c.optional && !this.offersAll(c)).map((c) => c.id);
  }

  /** What the calls `c` names do, from the tool you have (see CallEffect). */
  /**
   * Each call to another tool, one for each operation in order: what it does and its description, from that tool when
   * you have it with all of them, else from Official Tools' copy (an install from there). Null kind where neither says:
   * until you have it. An operation the one read doesn't have counts as a write, as it always did.
   */
  private callOps(c: { id: string; operations: string[] }, shelfOps?: Staged["shelfOps"]): CallOp[] {
    const known: { name: string; version?: number; sideEffect: string; description?: string }[] | undefined = this.offersAll(c) ? this.activeManifest(this.d.grants.standIn(c.id)).operations : shelfOps?.[c.id];
    return c.operations.map((op) => {
      if (!known) return { kind: null, description: null };
      const [name, v] = op.split("@");
      const o = known.find((x) => x.name === name && (x.version === undefined || x.version === Number(v)));
      const kind = (EFFECT_RANK as readonly string[]).includes(o?.sideEffect ?? "") ? (o!.sideEffect as CallEffect) : "write";
      return { kind, description: o?.description?.trim() || null };
    });
  }

  /** Whether you have this tool with every operation another one calls (what validation holds a build to). */
  private offersAll(c: { id: string; operations: string[] }): boolean {
    return c.operations.every((op) => this.d.grants.offers(c.id, op));
  }

  private card(t: ShelfTool): HubCard {
    const m = manifestOf(t.files);
    return {
      id: t.id,
      name: m.name,
      kind: isConnection(m) ? "connection" : "capability",
      line: t.listing.line,
      tags: t.listing.tags,
      version: t.listing.version,
      official: true,
      needs: { hosts: (m.requires?.hosts ?? []).filter((x) => !x.startsWith("config:")), settingHosts: (m.requires?.hosts ?? []).filter((x) => x.startsWith("config:")).map((x) => ({ name: x.slice(7), description: (m.config ?? []).find((c) => c.name === x.slice(7))?.description?.trim() || null })), model: m.requires?.model ? (m.requires.model.tier ?? "model") : null, tools: (m.requires?.apps ?? []).filter((c) => !c.optional).map((c) => c.id) },
      worksWith: (m.requires?.apps ?? []).filter((c) => c.optional).map((c) => c.id),
      missing: this.missingFor(m),
      installed: this.installedAs(t) !== null,
      icon: { hue: m.hue ?? null, saturation: m.saturation ?? null, glyph: t.files["ui/icon.svg"] ? (cellsFromSvg(text(t.files["ui/icon.svg"])) ?? null) : null },
      images: t.images,
      release: this.platform.version ?? "dev",
    };
  }

  // ---------- sample data ----------

  /** After an install from a file went live: replay its sample data if the owner asked for it. Never fails the build. */
  async afterInstall(build: BuildRow, step: (message: string) => void) {
    if (build.kind !== "create" || build.builder !== "bundle" || !(build.request as { sample?: boolean }).sample) return;
    const id = build.capabilityId;
    // Under its promotion lock, as Start over replays it, so a version queued meanwhile can't migrate the data while it does.
    const r = await this.platform.promotionLock(id, async () => {
      const r = await this.replaySample(id, build.requestedBy).catch((e) => ({ calls: 0, of: 0, failed: { index: 0, operation: "", error: (e as Error).message } }));
      // Sample data that stopped part way leaves no rows of it, as on Start over: the app starts empty. Never fails the build:
      // a version that's live stays live, and the step says what's left.
      // Any stop empties it, the first call too (it may have written before it failed); none when there was no sample data to replay.
      const emptied = r.failed && r.of > 0 ? await this.d.data.emptyAgain(id, build.requestedBy, ["sample", "Data emptied after sample data stopped"]).then(() => true, (e) => (step(`emptying it again failed: ${(e as Error).message}`), false)) : false;
      return { ...r, emptied };
    }, `${id} is getting its sample data`);
    step(r.failed ? `sample data stopped at call ${r.failed.index + 1} (${r.failed.operation}): ${r.failed.error}${r.emptied ? "; none of it was kept" : ""}` : `sample data: ${r.calls} calls`);
  }

  /**
   * Replay the active version's sample data on its live state, in order, with nothing granted
   * (as validation checked it). A failing call stops it and says which; the tool stays. One entry
   * in Activity, not one per call.
   */
  async replaySample(capabilityId: string, actor: string): Promise<{ calls: number; of: number; failed?: { index: number; operation: string; error: string } }> {
    const cap = this.registry.getCapability(capabilityId);
    if (!cap?.activeVersion) throw new PlatformError("not_found", `${capabilityId} is not active`);
    const v = await this.loadVersion(capabilityId, cap.activeVersion);
    const calls = readSample(v.files);
    if (!calls) throw new PlatformError("not_found", `${capabilityId} has no sample data`);
    // In the owner's zone and language, as the owner's own calls are (ctx.timeZone): a sample dated "yesterday" is the
    // day before the owner's today, also near midnight.
    const local = localOf({ timeZone: this.platform.timezone(), locale: this.platform.locale() });
    const target = { capabilityId, code: v.code, state: { capabilityId }, secrets: {}, config: {}, caller: { kind: "user", id: actor }, local };
    const breathe = breather();
    try {
      for (const [i, c] of calls.entries()) {
        await breathe();
        try {
          await this.d.validation.replayCall(v.row.manifest, target, c, undefined, true);
        } catch (e) {
          const failed = { index: i, operation: c.operation, error: (e as Error).message };
          this.registry.addLifecycleEvent(capabilityId, "sample", `Sample data stopped after ${i} of ${calls.length} ${calls.length === 1 ? "call" : "calls"}\n${opName(c.operation)} didn't run: ${failed.error}`, actor);
          return { calls: i, of: calls.length, failed };
        }
      }
    } finally {
      // Its writes don't go through invoke, and those of a replay that stopped part way stay: Home redraws either way.
      this.platform.changes.data(capabilityId);
    }
    this.registry.dropWidgetCache(capabilityId);
    this.d.widgets.forget(capabilityId);
    this.registry.addLifecycleEvent(capabilityId, "sample", `Sample data: ${calls.length} calls`, actor);
    return { calls: calls.length, of: calls.length };
  }

  /** Write it yourself: sample/calls.json as a new version (no builder; validation replays it). */
  async setSample(owner: Agent, capabilityId: string, json: string): Promise<BuildView> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    try {
      readSample({ [SAMPLE_FILE]: bytes(json) });
    } catch (e) {
      throw new PlatformError("invalid_request", (e as Error).message);
    }
    return this.d.builds.filesOnlyModify(owner, capabilityId, { [SAMPLE_FILE]: bytes(json.trimEnd() + "\n") }, "sample data, written by you");
  }
}

/** The suggested schedules the owner left on (by operation), as the build carries them: one the sheet didn't show is refused. */
function chosenSchedules(chosen: unknown, suggested: SuggestedSchedule[]): { operation: string; cadence: string }[] {
  if (chosen === undefined) return [];
  if (!Array.isArray(chosen) || chosen.some((x) => typeof x !== "string")) throw new PlatformError("invalid_request", "schedules: the operations of the suggested schedules to set up");
  return [...new Set(chosen as string[])].map((op) => {
    const s = suggested.find((x) => x.operation === op);
    if (!s) throw new PlatformError("invalid_request", suggested.length ? `${op} isn't one of the schedules it suggests (${suggested.map((x) => x.operation).join(", ")})` : "it suggests no schedules");
    return { operation: s.operation, cadence: s.cadence };
  });
}

/**
 * Which app and version a shared app file holds, as hewn-bundle.json says it: `app` alone. A Hewn before 0.5.0, which
 * reads `tool`, refuses a file from 0.5.0 by its format first (bundleFormatOf), so `tool` would serve nobody.
 */
const appKeys = (app: SidecarApp) => ({ app });

/**
 * Hewn's own reading, shipped with one of the Official Tools (where it's Hewn's to write; staged as such by
 * Hewn itself), when it's well-formed. A file's or a link's hewn-bundle.json could say anything, so
 * theirs is never shown as Hewn's: the owner's builder reads those.
 */
function hewnReading(sidecar: Sidecar, staged: Staged): BundleSummary | null {
  return staged.from === "hub" ? readSummary(sidecar.summary) : null;
}

/**
 * A file's text with each line numbered ("  12| …"), up to `room` bytes as sent: how many lines went
 * in, and whether it was cut. When not even its first line fits (minified code), as much of that line
 * as there's room for; with less than 1 KB left, nothing.
 */
function numbered(raw: string, room: number): { text: string; bytes: number; lines: number; short: boolean } {
  const out: string[] = [];
  let used = 0;
  for (const [i, line] of raw.split("\n").entries()) {
    const row = `${String(i + 1).padStart(4)}| ${line}`;
    const size = bytes(row).length + 1;
    if (used + size <= room) {
      out.push(row);
      used += size;
      continue;
    }
    if (!out.length && room >= 1_000) {
      out.push(text(bytes(row).subarray(0, room)));
      used = room;
    }
    return { text: out.join("\n"), bytes: used, lines: out.length, short: true };
  }
  return { text: out.join("\n"), bytes: used, lines: out.length, short: false };
}

/** A share check that lets the version go, or the reason it can't (the same for a file and a link). */
function refuseBlocked(check: ShareCheck): ShareCheck {
  if (check.blocked?.kind === "secret" || check.blocked?.kind === "key") {
    const keys = check.findings.filter((f) => f.blocks);
    const what = (f: Finding) => (f.kind === "secret" ? `is ${f.label}` : `${f.label[0].toLowerCase()}${f.label.slice(1)}`);
    throw new PlatformError("conflict", `${keys.map((f) => `${f.file}:${f.line} ${what(f)}`).join(", ")}, so remove ${keys.length > 1 ? "them" : "it"} and share again${keys.some((f) => f.kind !== "secret") ? " (an app with a secret in it doesn't install anywhere)" : ""}.`, { blocked: check.blocked });
  }
  if (check.blocked?.kind === "no-sample") throw new PlatformError("conflict", `${check.id} has no sample data (${SAMPLE_FILE}), and an app needs it to be shared. Ask the builder to add some, or write it yourself.`, { blocked: check.blocked });
  return check;
}

/** Shaped like a key (an API key, a token, a private key; not a long random string, which only warns): it blocks a share, as validation fails it. */
const keyShaped = (f: Finding) => f.kind === "key" && f.label !== LONG_RANDOM;

/** A bundle's files, sidecar and manifest, or the reason it can't be installed here. */
function refuseUnreadable(zip: Uint8Array): { files: Files; sidecar: Sidecar; manifest: CapabilityManifest } {
  const refuse = (message: string, details: Record<string, unknown> = {}): never => {
    throw new PlatformError("invalid_request", message, { refusal: "unreadable", ...details });
  };
  let unpacked;
  try {
    unpacked = unpackBundle(zip);
  } catch (e) {
    if (e instanceof BundleError) refuse(e.message, e.newer ? { refusal: "newer" } : {});
    throw e;
  }
  // app.json, or capability.json (its name before 0.5.0; see manifest-names.ts). unpackBundle refused neither or both.
  const file = manifestPath(unpacked.files)!;
  let manifest: CapabilityManifest;
  try {
    manifest = JSON.parse(text(unpacked.files[file]));
  } catch {
    return refuse(`Its ${file} isn't valid JSON.`);
  }
  if (typeof manifest?.id !== "string" || typeof manifest?.name !== "string") refuse(`Its ${file} has no id or name.`);
  const tooNew = abiUnsupported(abiOf(manifest));
  if (tooNew) refuse(`${manifest.name} ${tooNew}. Upgrade Hewn to install it.`, { refusal: "newer", abi: abiOf(manifest) });
  // Checked as the install will see it: the platform's own fields (source, hub, minVersion) are written there.
  const problems = validateManifest(stampSource(manifest, null), manifest.id);
  if (problems.length) refuse(`Its ${file} isn't one Hewn can install: ${problems.slice(0, 3).map((p) => p.replace(/\.$/, "")).join("; ")}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""}.`, { problems });
  const app = unpacked.sidecar.app;
  if (typeof app?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(app.id) || !Number.isInteger(app.version) || app.version < 1 || typeof app.hash !== "string" || !/^[0-9a-f]{64}$/.test(app.hash)) refuse("Its hewn-bundle.json doesn't say which app and version it is.");
  const deps = dependencyProblems(unpacked.files);
  if (deps.length) refuse(`Hewn won't install ${manifest.name}: ${deps.join("; ")}.`, { refusal: "dependencies", problems: deps });
  // What the install will submit, held to submit's rules now: a file the install would refuse isn't
  // staged. Its paths, size and file count were read above; what's left is what a tool never keeps.
  try {
    candidateFiles(unpacked.files);
  } catch (e) {
    if (!(e instanceof PlatformError)) throw e;
    const { refused = [], problems = [] } = (e.details ?? {}) as { refused?: { path: string }[]; problems?: string[] };
    const paths = refused.map((r) => r.path);
    const named = paths.length > 4 ? `${paths.slice(0, 4).join(", ")} and ${paths.length - 4} more` : paths.join(", ");
    refuse(
      paths.length
        ? `Hewn won't install ${manifest.name}: it carries ${named}, which an app never keeps (a builder's settings, files Hewn writes for builders, or build output). Whoever shared it can share it again without ${paths.length === 1 ? "it" : "them"}.`
        : `Hewn won't install ${manifest.name}: ${problems[0] ?? e.message}.`,
      { refused, problems },
    );
  }
  return { ...unpacked, manifest: normaliseManifest(manifest) };
}

/** A tool on the shelf, or not_found. */
/** One of the Official Tools' name, by its id (the id itself when it isn't one of them). */
function shelfName(shelf: ShelfTool[], id: string): string {
  const t = shelf.find((x) => x.id === id);
  return t ? manifestOf(t.files).name : id;
}

/** "A", "A and B", "A, B and C". */
function andWords(xs: string[]): string {
  return xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
}

function shelfTool(shelf: ShelfTool[], id: string): ShelfTool {
  const t = shelf.find((x) => x.id === id);
  if (!t) throw new PlatformError("not_found", `${id} isn't one of the Official Apps`);
  return t;
}

/** Its operations as a person reads them: the newest version of each (deprecated ones left out), in the manifest's order. */
function newestOperations(m: CapabilityManifest): { name: string; description: string; sideEffect: string; hitl?: true }[] {
  return [...newestByName(m.operations.filter((o) => !o.deprecated)).values()].map((o) => ({ name: o.name, description: o.description ?? "", sideEffect: o.sideEffect, ...(o.hitl ? { hitl: true as const } : {}) }));
}

/** An operation in words, for the owner: "add_item@1" → "Add item". */
function opName(op: string): string {
  const w = op.split("@")[0].replaceAll("_", " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** A LICENSE file's text, or undefined without one: a blank one counts as none. */
const fileText = (file: Uint8Array | undefined): string | undefined => {
  const t = file ? text(file) : "";
  return t.trim() ? t : undefined;
};
