// SPDX-License-Identifier: AGPL-3.0-or-later
// Validation: a build's candidate checked step by step (manifest, bundle, contracts, migrations,
// tests, the UI and widgets, an upgrade dry run), then frozen and promoted, or held for the owner's
// review. The check and the promotion are separate steps: a candidate can be checked and never promoted.
import { PlatformError } from "../errors.ts";
import { dependencyProblems, LOCKFILES, LONG_RANDOM, ownValuesIn, readSample, SAMPLE_FILE, scanFiles } from "../bundle.ts";
import { countsSince, type KeysSince, lostRows, rowsSince } from "../abi.ts";
import { type Agent } from "../auth.ts";
import { agentHand, byOwner } from "./hands.ts";
import { deadlineOf } from "../deadline.ts";
import { fuzz } from "../fuzz.ts";
import { bytes, contentHash, encodeVersion, text, versionFiles } from "../files.ts";
import { MANIFEST_FILE, manifestPath, normaliseManifest, OLD_MANIFEST_FILE, oldNamesNote, writtenManifest } from "../manifest-names.ts";
import { abiAtLeast, actsInOwnersName, type CapabilityManifest, compileSchema, contractBreaks, isConnection, type JSONSchema, type OperationManifest, opKey, schemaErrors, secretFor, signInSecrets, sourceWords, stampSource, type ToolSource, validateManifest, widgetOf } from "../manifest.ts";
import { type Layout, markupFromData, type OwnWidgetOutput, ownViews, readLayouts, tapsPast, viewErrors, widgetsBuildProblems } from "../widgets.ts";
import { inspectRequest, type ModelHandler, structured } from "../models.ts";
import { migrationProblems, migrationsOf } from "../migrations.ts";
import type { Advisory, Audit, CallHandler, CheckResult, CheckWarning, CodeRef, ExecutionTarget, Files, StateRef, VisualCheckResult, VisualShot, VisualWidget } from "../ports.ts";
import type { BuildReview, BuildRow, GrantKind } from "../registry.ts";
import type { ApprovalMode } from "../agents.ts";
import type { SampleCall, TestCase } from "@hewntools/spec/cases.ts";
import { KEY_LOCKED, OWNERS_WORK_LOCKED } from "./builds.ts";
import { askedGrants, hostOf, optionalGrants, resolveHosts, wantedGrants } from "./grants.ts";
import { isPart } from "../passes.ts";
import { breather, Domain } from "./context.ts";
import { codeKey, FUZZ_OLD_VIA, NO_LOSS_BASE_VIA, NO_LOSS_VIA, STALL_MS } from "./stalls.ts";
import { dropFromHome } from "./widgets.ts";
import { widestDateText, widestDates } from "../widest-date.ts";

/** Why a version didn't go live: the tool moved under it while it was made active. */
export const MOVED_UNDER_IT = "the app changed while this went live (a rollback, another change, or it was deleted): nothing went live; retry it to build on the version live now";

/** A candidate that passed validation, held in memory: nothing about the tool has changed yet. */
export interface Candidate {
  manifest: CapabilityManifest;
  files: Files;
  code: CodeRef;
  /** The active version it was checked against. */
  base?: { manifest: CapabilityManifest; files: Files };
  /** Each operation's first passing result in the tests. */
  views: Map<string, unknown>;
  /** Its UI as the visual check rendered it (filled with the sample data when there is some): 1280 and 390 px wide, light and dark, the whole page. */
  shots?: VisualShot[];
  /** With `measure`: what the visual check measured for the builder to fix. */
  defects?: string[];
  /** Whether `shots` show the tool filled with its sample data (else empty). */
  sampled?: boolean;
  /** The build page's screenshot of it (light, dark): written again when it's promoted, so the page shows this candidate. */
  screenshot?: Uint8Array;
  screenshotDark?: Uint8Array;
  /** The widget sheet, when the UI's screenshot was taken too (else it's the screenshot). */
  widgetSheet?: Uint8Array;
  widgetSheetDark?: Uint8Array;
  /** With `check`: what failed (validation stops at the first). Such a candidate is never promoted. */
  failures?: string[];
  /** What the checks found that doesn't fail it: kept on the build, and on its review card when it's held. */
  warnings: CheckWarning[];
}

/**
 * The kinds of scratch state a validation run makes on its tool, each named `<kind>:<run id>`. `real`: a Polish's copy
 * of the owner's data, from before Polish was removed (#692), still swept at a restart.
 */
export const SCRATCH_KINDS = ["test", "visual", "dryrun", "sample", "real"];
/** The scratch states a validation run (a build's, a check's copy) makes on its tool: dropped when it's done, or swept at a restart. */
export const buildStates = (capabilityId: string, buildId: string): StateRef[] => SCRATCH_KINDS.map((k) => ({ capabilityId, scratch: `${k}:${buildId}` }));

/** The four renders of a candidate's screen a held build's review card shows (and a check returns): 1280 and 390 px, light and dark. */
export const REVIEW_SHOTS = ["desktop-light", "desktop-dark", "mobile-light", "mobile-dark"];
/** Where a held build keeps one of them. */
export const reviewShotKey = (buildId: string, name: string) => `screenshots/${buildId}/${name}.png`;

/**
 * What an agent's build that would lose the owner's data is told: rows gone or their keys changed, or a read that no
 * longer works or returns fewer records. Which and how many go to the build's transcript, which only the owner reads.
 */
export const NO_LOSS_FAILED = "the migrations would lose data on a copy of the app's data: rows gone or their keys changed, or a read that fails or returns fewer records after them (make each one keep every row with its key; the owner's build log has which and how many)";
/** How long the no-loss check's reads may take in all; those before the migrations get two thirds, unless they leave more. */
export const NO_LOSS_READS_MS = 30_000;
/** At most this many ids of one read are compared. */
const NO_LOSS_MAX_IDS = 10_000;
/** A read's result with more values than this (counted to there and no further) isn't looked through for ids. */
export const NO_LOSS_MAX_VALUES = 500_000;
/**
 * What an agent's build says when its migrations don't apply to the tool's data. The error itself may
 * quote that data, so it goes to the build's transcript, which only the owner reads.
 */
export const DRY_RUN_FAILED = "the upgrade dry run failed on a copy of the app's data: a migration doesn't apply to the data it holds now (make each one safe for the rows already there; the owner's build log has the error)";

/** The most hosts the hosts report names, one warning each; the rest are counted in one more. */
export const REPORTED_HOSTS = 20;

/** The most advisories (failing) or packages (warning) the advisories check names; the rest are counted. */
export const ADVISORIES_NAMED = 20;

/**
 * What a build says when one of the owner's stored secrets is in its files: never where, or which, which the
 * owner's build log has. Any build's, the owner's too: an agent that can see a tool can read its builds.
 */
export const OWN_KEY_FOUND = "a file holds one of the owner's stored secrets; the owner's build log says where";

/** How many times a builder may check its work in one attempt. */
export const MAX_CHECKS = 10;
/** Hewn's schema fuzz found something (fuzz.ts): the first line of its failure, the problems listed under it. */
export const FUZZ_FAILED = "Hewn's own tests called each operation with inputs its inputSchema accepts, and found problems";
/** The most a check's further parts of long pages may weigh (PNG bytes): 18 MB or less as JSON with its images. A page's parts are rarely over 2 MB. */
export const MAX_PARTS_BYTES = 10_000_000;

export class Validation extends Domain {
  /** Validate a build's candidate and promote it (or hold it for the owner's review). Throws with what failed. */
  async validateAndPromote(build: BuildRow, step: (message: string) => void, onTests: (passed: number, total: number) => void = () => {}): Promise<{ version: number } | { review: BuildReview }> {
    return this.promote(build, await this.validate(build, step, { onTests }), step);
  }

  /**
   * Steps 1 to 6: check a build's candidate (its workspace) without promoting it. The tool, its
   * versions and its data stay as they were, and the workspace stays (only the build page's
   * screenshot is kept), so it can be promoted later (`promote`), or not at all. `onTests` follows
   * the tests; `measure` has the visual check measure what a builder should fix, too. Throws with
   * what failed. `check` is a builder's check of its work in progress: it goes on after a failure
   * (the candidate lists them all), and leaves the build page's screenshot alone. `liveData: false`
   * leaves out the one step that runs the candidate on the tool's own data (the upgrade dry run): a
   * client's check, whose migrations run there only once submitted.
   */
  async validate(build: BuildRow, step: (message: string) => void, opts: { onTests?: (passed: number, total: number) => void; measure?: boolean; check?: boolean; liveData?: boolean } = {}): Promise<Candidate> {
    // What a check finds that doesn't fail the candidate. Every build's log keeps them, however validation ends (a
    // builder's check has them in its text instead).
    const warnings: CheckWarning[] = [];
    // Its files from a copy out of the builder's reach (read through its sandbox), never the workspace itself, which
    // a run may still change, and which Hewn's own steps (npm, bundling, the screen check) would read as Hewn. A
    // check validates such a copy already (`check`).
    const copyId = opts.check ? build.id : `${build.id}-validate`;
    try {
      if (!opts.check) await this.workbench.snapshot(build.id, copyId);
      return await this.validateSteps(build, step, opts, warnings, copyId);
    } finally {
      if (!opts.check) for (const w of warnings) step(`warning: ${warningText(w)}`);
      if (!opts.check) await this.workbench.remove(copyId).catch(() => {});
    }
  }

  /** `validate`'s steps; the checks add what they find that doesn't fail the candidate to `warnings`. */
  private async validateSteps(build: BuildRow, step: (message: string) => void, opts: { onTests?: (passed: number, total: number) => void; measure?: boolean; check?: boolean; liveData?: boolean }, warnings: CheckWarning[], copyId: string): Promise<Candidate> {
    const onTests = opts.onTests ?? (() => {});
    const id = build.capabilityId;
    const fail = (msg: string, problems: string[] = []): never => {
      throw new Error(listed(msg, problems));
    };
    // A failure the later steps can still run after. Validation stops at it, as at any other; a check
    // notes it and goes on, so the builder sees every one (and its UI, when the code bundles).
    const failures: string[] = [];
    const softFail = (msg: string, problems: string[] = []): void => {
      if (!opts.check) fail(msg, problems);
      failures.push(listed(msg, problems));
    };
    const workspace = await this.workbench.read(copyId);

    // 1. manifest: app.json, or capability.json (its name before 0.5.0; see manifest-names.ts)
    let file: string | undefined;
    try {
      file = manifestPath(workspace, "The workspace");
    } catch (e) {
      return fail((e as Error).message);
    }
    // REMOVED IN 0.6.0: "(or capability.json …)" in the message (manifest-names.ts); the check stays.
    if (!file) return fail(`${MANIFEST_FILE} missing (or ${OLD_MANIFEST_FILE}, its name before 0.5.0)`);
    let manifest: CapabilityManifest;
    try {
      manifest = JSON.parse(text(workspace[file]));
    } catch (e) {
      return fail(`${file} is not valid JSON: ${(e as Error).message}`);
    }
    // REMOVED IN 0.6.0 with the old names (manifest-names.ts), as are OLD_NAMES_STEP and the check's part for it.
    // Switching over: a manifest a person wrote (a client's check or submit, an install from a folder) that still uses
    // a name from before 0.5.0 is told so once, with the new name: a line of the build's log, and a check's own part.
    // Not a warning: nothing for the owner to fix. Hewn's own builds and shared files aren't told.
    const oldNames = build.builder === "submitted" || !!build.builder?.startsWith("copy:") ? oldNamesNote(manifest, file) : null;
    if (oldNames) step(`${OLD_NAMES_STEP}${oldNames}`);
    // The platform's own fields come from the version it changes (or, installing from a file, the install's), never the
    // builder. An update from Official Tools brings its own (the new version's); anything else keeps its base's, so a
    // change made after a rollback names where that version came from, not the version rolled back from.
    const baseRow = build.baseVersion ? this.registry.getVersion(id, build.baseVersion) : undefined;
    const source = installedFrom(build) ?? (baseRow ? baseRow.manifest.source : this.registry.getCapability(id)?.source) ?? null;
    const stamped = stampSource(manifest, source);
    if (JSON.stringify(stamped) !== JSON.stringify(manifest)) {
      manifest = stamped;
      workspace[file] = bytes(JSON.stringify(manifest, null, 2) + "\n");
      step(source ? `source kept: ${source.id} v${source.version}, ${sourceWords(source)}` : "removed fields the platform writes (source, hub, minVersion)");
    }
    const manifestErrors = validateManifest(manifest, id);
    if (manifest?.ui?.available && !workspace["ui/index.html"]) manifestErrors.push("ui.available but ui/index.html is missing");
    // A widget the tool draws itself: its layout file is there, and data can only land where it stays text.
    const { layouts, errors: layoutErrors } = manifestErrors.length ? { layouts: new Map<string, Layout>(), errors: [] } : readLayouts(manifest, workspace);
    manifestErrors.push(...layoutErrors);
    if (manifestErrors.length) fail("manifest invalid", manifestErrors);
    step("manifest valid");
    // From here on, one shape: requires.apps, whichever name it was written with.
    manifest = normaliseManifest(manifest);

    // 2. bundle (src/index.ts + npm dependencies), then: it exports exactly what the manifest declares.
    // npm runs on the machine, outside the builder's sandbox: registry versions only, and no npm settings
    // (read from the whole workspace: an .npmrc never becomes part of a version, but npm would read it).
    const npmProblems = dependencyProblems(workspace);
    if (npmProblems.length) fail("npm won't install this app's dependencies", npmProblems);
    const files = versionFiles(workspace);
    let bundled: { js: string; log: string[]; audit?: Audit };
    try {
      bundled = await this.workbench.bundle(copyId);
    } catch (e) {
      return fail(`bundling failed: ${(e as Error).message}`);
    }
    for (const line of bundled.log) step(line);
    // 2a. npm's advisories on its dependencies: one at high or critical fails it, one below warns, and so do
    // advisories that couldn't be checked (the registry out of reach). No dependencies, nothing to check.
    const audit = bundled.audit;
    if (audit && "unchecked" in audit) warnings.push({ check: "npm-advisories", message: `its dependencies weren't checked for known vulnerabilities: ${audit.unchecked}` });
    else if (audit) {
      const serious = audit.found.filter((a) => a.severity === "high" || a.severity === "critical");
      if (serious.length) softFail("a known vulnerability in its dependencies, high or critical (update the package to a version without it, or use another; for one a dependency pulls in, update that dependency, or pin the package with overrides in package.json)", serious.slice(0, ADVISORIES_NAMED).map(advisoryWords).concat(serious.length > ADVISORIES_NAMED ? [`and ${serious.length - ADVISORIES_NAMED} more`] : []));
      // One warning a package (its first advisory, and how many more), for at most ADVISORIES_NAMED packages.
      const lesser = audit.found.filter((a) => !serious.includes(a));
      const packages = [...new Set(lesser.map((a) => a.name))];
      for (const name of packages.slice(0, ADVISORIES_NAMED)) {
        const its = lesser.filter((a) => a.name === name);
        warnings.push({ check: "npm-advisories", message: `a known vulnerability in a dependency: ${advisoryWords(its[0])}${its.length > 1 ? `, and ${its.length - 1} more for ${name}` : ""}` });
      }
      if (packages.length > ADVISORIES_NAMED) warnings.push({ check: "npm-advisories", message: `and known vulnerabilities in ${packages.length - ADVISORIES_NAMED} more of its dependencies` });
      if (!audit.found.length) step("npm advisories: none known for its dependencies");
    }
    const code: CodeRef = { hash: contentHash(files, bundled.js), js: bundled.js };
    let exportedKeys: string[];
    try {
      // Loading runs its top-level code: written down like a call, for a candidate that never lets go.
      exportedKeys = await this.d.stalls.running({ capabilityId: id, state: `test:${build.id}`, what: "load", caller: "validation", hash: codeKey(code) }, () => this.runtime.describe(code));
    } catch (e) {
      const stalled = this.d.stalls.stalledRun(build.id);
      this.d.stalls.forgetRun(build.id);
      return fail(stalled ? `${stalled}, so Hewn's apps were restarted` : `implementation failed to load: ${(e as Error).message}`);
    }
    const exported = new Set(exportedKeys);
    const missing = manifest.operations.map((o) => opKey(o.name, o.version)).filter((k) => !exported.has(k));
    if (missing.length) softFail("implementation does not export declared operations", missing);
    step(`implementation exports ${[...exported].join(", ")}`);

    // 3. contract compatibility with the active version
    const base = build.baseVersion ? await this.loadVersion(id, build.baseVersion) : undefined;
    // A client (an agent's build or check) is told nothing of a tool it can't see.
    const viewer = this.viewerOf(build);
    const hidden = (callee: string) => !!viewer && !this.canSee(viewer, callee);
    if (base) {
      const breaks = contractBreaks(base.row.manifest, manifest, (key) => {
        // To a client, a tool it can't see that still uses the operation is one, never named.
        const users = this.d.grants.operationUsers(id, key);
        const shown = users.filter((u) => u.startsWith("schedule ") || !hidden(u));
        return shown.length < users.length ? [...shown, "an app you can't see"] : shown;
      });
      if (breaks.length) softFail("breaking change to a published operation contract (add a new operation version instead)", breaks);
      else {
        const removed = base.row.manifest.operations.map((o) => opKey(o.name, o.version)).filter((k) => !manifest.operations.some((o) => opKey(o.name, o.version) === k));
        step(`operation contracts compatible with active version${removed.length ? ` (removed deprecated ${removed.join(", ")})` : ""}`);
      }
    }
    // 3a. a widgets build changes widgets only: the capability's own contract, data and UI stay as they are
    if (build.kind === "widgets") {
      if (!base) fail("a widgets build needs an active version to add widgets to");
      const problems = widgetsBuildProblems({ manifest: base!.row.manifest, files: base!.files }, { manifest, files });
      if (problems.length) softFail("a widgets build changed more than widgets", problems);
      else step(`widgets only: ${manifest.widgets!.map((w) => w.name).join(", ")}`);
    }

    // 3b. declared callees exist and offer the pinned operation versions
    // One marked optional (ABI 2.9) may be missing: the tool is ready without it, and its calls to it fail until it's there.
    // To a client, a tool it can't see is as one that isn't there, installed or not; one the version it changes already
    // calls is taken as it stands, unchecked.
    const deps = (manifest.requires?.apps ?? []).flatMap((d) => d.operations.map((op) => ({ id: d.id, op, optional: !!d.optional })));
    const calledBefore = new Set((base?.row.manifest.requires?.apps ?? []).flatMap((c) => c.operations.map((op) => `${c.id}/${op}`)));
    // The tool that answers for one it names (standIn): an Official tool installed under another id answers as it.
    const hiddenCallee = (callee: string) => hidden(this.d.grants.answerFor(id, callee));
    const offered = (callee: string, op: string) => !hiddenCallee(callee) && this.d.grants.offersTo(id, callee, op);
    const badDeps = deps.filter((d) => d.id === id || (!d.optional && !offered(d.id, d.op) && !(hiddenCallee(d.id) && calledBefore.has(`${d.id}/${d.op}`)))).map((d) => (d.id === id ? `${d.id}: an app cannot call itself` : `${d.id}/${d.op} does not exist`));
    if (badDeps.length) softFail("requires.apps references unavailable operations", badDeps);
    if (deps.length) step(`calls ${deps.map((d) => `${d.id}/${d.op}${d.optional ? (offered(d.id, d.op) || hiddenCallee(d.id) ? " (optional)" : " (optional, not installed)") : ""}`).join(", ")}`);

    // 4. migrations are append-only and non-destructive
    const migrations = migrationsOf(files);
    const migrationErrors = migrationProblems(migrations, base ? migrationsOf(base.files) : []);
    if (migrationErrors.length) softFail("migrations rejected", migrationErrors);

    // 4b. the secret scan, of its own files: a known key shape fails, and so does one of the owner's stored
    // keys; a long random string warns, since a hash looks the same (not in npm's lockfile, whose integrity
    // hashes all look random). Each named by its file and line, never its value. The owner's keys are looked
    // for in a pass of their own, so what's said of a key shape is the same whether or not it's one of them,
    // and only where the answer stays the owner's (security-and-authority.md): never in an agent's check,
    // which would say whether a guess is one; a build is failed with OWN_KEY_FOUND alone, and where and which
    // go to the owner's build log (a build's log is one an agent may read). The owner's own builder learns
    // where from its check, to take it out.
    const found = scanFiles(files);
    const shapes = found.filter((f) => f.kind === "key" && f.label !== LONG_RANDOM);
    const random = found.filter((f) => f.kind === "key" && f.label === LONG_RANDOM && !LOCKFILES.includes(f.file));
    // Whose work this is, at any remove (its requester, its retries and fixes, the versions it's built on). A build
    // of, or carrying on from, a locked-out agent's work gets the lock's answer, whatever its files hold: nothing more
    // is learned from it. Checked and set with nothing awaited between, so of builds validating at once, one at most
    // finds one. The owner's builder learns where one is from its check, unless an agent had a hand in the work (it
    // could read what the builder did with it) or a version came from a file.
    const behind = this.d.builds.behind(build);
    const locked = !opts.check && this.d.builds.lockedOut(build, behind);
    const blind = behind.agents.size > 0 || behind.foreign;
    const own = !locked && (!opts.check || !blind) ? this.d.sharing.ownValues().filter((o) => typeof o !== "string" && o.kind === "secret") : [];
    const stored = ownValuesIn(files, own);
    if (stored.length && !opts.check) this.d.builds.lockForKey(build, behind, stored.map((f) => f.label));
    let storedFailure: string | undefined = locked ? (byOwner(build) ? OWNERS_WORK_LOCKED : KEY_LOCKED) : undefined;
    if (stored.length) {
      const detail = listed("one of the owner's stored secrets is in its files (take it out: a secret belongs in the secrets of a connection, never in the files)", stored.map((f) => `${f.file}:${f.line}: ${f.label}`));
      if (opts.check) storedFailure = detail;
      else {
        await this.workbench.note(build.id, `${new Date().toTimeString().slice(0, 8)} [platform] ${detail}`).catch(() => {});
        storedFailure = OWN_KEY_FOUND;
      }
    }
    if (shapes.length) softFail(`a secret in its files (a secret belongs in the secrets of a connection, never in the files; a test's fake is a word like "fake")`, shapes.map((f) => `${f.file}:${f.line}: ${f.label[0].toLowerCase()}${f.label.slice(1)}`));
    if (storedFailure) softFail(storedFailure);
    // One warning a file, at its first: a fixture full of hashes is one thing to look at.
    for (const file of new Set(random.map((f) => f.file))) {
      const here = random.filter((f) => f.file === file);
      const what = here.length === 1 ? "a long random string" : `${here.length} long random strings, the first here`;
      warnings.push({ check: "secret-scan", message: `${what}: if it's a secret, it belongs in the secrets of a connection, not in the app's files (a hash or an id can stay)`, file, line: here[0].line });
    }
    if (!shapes.length && !stored.length) step(`secret scan: no secrets in its files${random.length ? ` (${counted(random.length, "long random string")} to look at)` : ""}`);

    // 5. candidate test cases against fresh state
    const testState: StateRef = { capabilityId: id, scratch: `test:${build.id}` };
    const visualState: StateRef = { capabilityId: id, scratch: `visual:${build.id}` };
    const dryRun: StateRef = { capabilityId: id, scratch: `dryrun:${build.id}` };
    const sampleState: StateRef = { capabilityId: id, scratch: `sample:${build.id}` };
    // Sample calls run as they do after an install: nothing granted (no secrets, settings, hosts, other tools or model).
    // Validation's calls read the tool's settings and secrets through getters (abi.ts), for the schema fuzz.
    const watch = watchOf(manifest);
    const sampleTarget: ExecutionTarget = { capabilityId: id, code, state: sampleState, secrets: {}, config: {}, caller: { kind: "test", id: "sample" }, watch };
    // Each operation's first passing result in the tests: the widget sheet draws these, and a review shows them.
    const views = new Map<string, unknown>();
    // The hosts its code tried that it doesn't declare (no fetch goes out here: the runtime says which hosts were
    // refused), each with what tried it: an operation, or its screen. `config`: the call's, for a config:NAME host.
    const tried = new Map<string, Set<string>>();
    const triedBy = (what: string, config: Record<string, string> = {}) => (hosts: string[]) => {
      const declared = resolveHosts(manifest, config);
      // A config:NAME host whose value the call didn't have (a placeholder, or none) is that host all the same.
      const unresolved = (manifest.requires?.hosts ?? []).filter((x) => x.startsWith("config:")).flatMap((x) => [config[x.slice(7)] ?? "undefined", hostOf(config[x.slice(7)] ?? "") ?? ""]);
      for (const h of hosts) if (!declares(declared, h) && !unresolved.includes(h)) tried.set(h, (tried.get(h) ?? new Set()).add(what));
    };
    const opOf = (c: { operation: string; version?: number }) => {
      const op = caseOperation(manifest, c);
      return op ? opKey(op.name, op.version) : c.operation;
    };
    let rendered: { shots?: VisualShot[]; defects?: string[]; sampled?: boolean } = {};
    let kept: { screenshot?: Uint8Array; screenshotDark?: Uint8Array; widgetSheet?: Uint8Array; widgetSheetDark?: Uint8Array } = {};
    try {
      // One for all its loops of calls, so the time between them counts too.
      const breathe = breather();
      // Its code broke the stall rule (stalls.ts failed the build, or noted a check's copy): the rest isn't run, so a
      // build or a check restarts Hewn's tools once at most.
      const stopIfStalled = () => {
        const stalled = this.d.stalls.stalledRun(build.id);
        if (stalled) throw new Error(`${stalled}, so Hewn's apps were restarted; the rest wasn't run`);
        if (this.registry.getBuild(build.id)?.status === "failed") throw new Error("stopped: the build failed");
      };
      await this.runtime.dropState(testState);
      await this.runtime.migrate(testState, migrations, code);
      let cases: TestCase[];
      try {
        cases = readCases(workspace);
      } catch (e) {
        if (!opts.check) throw e;
        softFail(`tests/cases.json: ${(e as Error).message}`);
        cases = [];
      }
      if (!cases.length) softFail("tests/cases.json must contain at least one case");
      const untested = (manifest.widgets ?? []).filter((w) => !cases.some((c) => !c.expectError && `${c.operation}@${c.version ?? manifest.operations.filter((o) => o.name === c.operation).reduce((n, o) => Math.max(n, o.version), 0)}` === w.operation));
      if (untested.length) softFail("every widget needs a test case for its operation (a card widget's output must match a template; a widget with a layout must fill it)", untested.map((w) => `${w.name}: no case calls ${w.operation}`));
      // Run every case (not just up to the first failure) so the owner and the builder see the whole picture.
      const failed: string[] = [];
      onTests(0, cases.length);
      for (const [i, c] of cases.entries()) {
        await breathe();
        stopIfStalled();
        try {
          const op = caseOperation(manifest, c);
          const before = await this.runtime.countState(testState, code);
          // A case's operation is given the secrets it would be live (ABI 2.9 `operations`), and no others: the rest are withheld.
          const withheld = op ? (manifest.requires?.secrets ?? []).filter((s) => !secretFor(manifest, s, op)).map((s) => s.name) : [];
          const caseSecrets = c.secrets && withheld.length ? Object.fromEntries(Object.entries(c.secrets).filter(([name]) => !withheld.includes(name))) : c.secrets;
          const caseWatch = withheld.length ? { ...watch, secrets: watch.secrets.filter((name) => !withheld.includes(name)) } : watch;
          const { result, inserted } = await this.runCase(manifest, { capabilityId: id, code, state: testState, secrets: caseSecrets, config: c.config, watch: caseWatch, onRefusedHosts: triedBy(opOf(c), c.config) }, c, layouts);
          // A case that passed (one that expects an error is about the error, not what the call left behind).
          if (op && !c.expectError) undeclaredDelete(op, { before, after: await this.runtime.countState(testState, code), inserted }, `test '${c.name}'`);
          if (op && !c.expectError && !views.has(opKey(op.name, op.version))) views.set(opKey(op.name, op.version), result);
        } catch (e) {
          failed.push((e as Error).message);
        }
        onTests(i + 1 - failed.length, cases.length);
      }
      if (failed.length) softFail(`${failed.length} of ${cases.length} test cases failed`, failed);
      else if (cases.length) step(`${cases.length} test cases passed`);

      // 5a. sample data replays on a fresh state, as installing (or starting over) with it does
      let sample: SampleCall[] | null | undefined;
      try {
        sample = readSample(files);
      } catch (e) {
        softFail((e as Error).message);
      }
      // A new tool with a screen is seen in use (its screenshots, the passes after its build, sharing):
      // its builder writes sample data. An install brings what it has.
      const installing = build.builder === "bundle" || !!build.builder?.startsWith("copy:");
      if (sample === null && build.kind === "create" && manifest.ui?.available && !installing) softFail(`${SAMPLE_FILE} is missing: a new app with a screen needs sample data that fills it (see "sample/calls.json" in BRIEF.md)`);
      if (sample) {
        await this.runtime.dropState(sampleState);
        await this.runtime.migrate(sampleState, migrations, code);
        // What the migrations wrote (a counter's one row) isn't sample data: only the rows the sample calls add are.
        const migrated = await this.runtime.countState(sampleState, code);
        let replayed = true;
        for (const [i, c] of sample.entries()) {
          await breathe();
          stopIfStalled();
          const before = await this.runtime.countState(sampleState, code);
          let inserted: string[];
          try {
            ({ inserted } = await this.replayCall(manifest, { ...sampleTarget, onRefusedHosts: triedBy(opOf(c)) }, c, `on sample call ${i + 1}`, true));
          } catch (e) {
            softFail(`${SAMPLE_FILE} doesn't replay`, [`call ${i + 1} (${c.operation}): ${(e as Error).message}`, "sample calls run before anything is granted: local operations only, no secrets, config values, network, other apps or model"]);
            replayed = false;
            break;
          }
          const op = caseOperation(manifest, c);
          try {
            if (op) undeclaredDelete(op, { before, after: await this.runtime.countState(sampleState, code), inserted });
          } catch (e) {
            softFail(`${SAMPLE_FILE}: call ${i + 1} (${c.operation}): ${(e as Error).message}`);
            replayed = false;
            break;
          }
        }
        // From 2.9 the owner can remove what sample data wrote (spec/apps.md, Removing sample data): a built tool whose
        // sample data adds rows marks them. One whose sample data only reads, or only changes rows its migrations
        // wrote, needs nothing. The rule is the code's:
        // an install brings what it has, and a quick change of the owner's (builder "keep": sample data of their own,
        // a widget taken off) keeps the code it changes as it is.
        if (replayed && !manifest.sampleData && abiAtLeast(manifest, "2.9") && !installing && build.builder !== "keep" && Object.entries(await this.runtime.countState(sampleState, code)).some(([table, n]) => n > (migrated[table] ?? 0)))
          softFail(`${SAMPLE_FILE} adds rows, without "sampleData": from ABI 2.9 an app marks the rows its sample data adds (ctx.sample) and names the operations that count and remove them (see "sample/calls.json" in BRIEF.md)`);
        // Its marks: what the replay wrote is counted as sample data, or Remove sample data would never show.
        if (replayed && manifest.sampleData) {
          const [name, version] = manifest.sampleData.count.split("@");
          const counted = await this.replayCall(manifest, sampleTarget, { operation: name, version: Number(version) }, "to count its sample data").then(
            (r) => (r.result as { rows?: unknown } | undefined)?.rows,
            (e: unknown) => (e as Error).message,
          );
          if (typeof counted === "string") softFail(`${manifest.sampleData.count} fails after the sample data: ${counted}`);
          else if (!(Number(counted) > 0)) softFail(`${manifest.sampleData.count} counts no rows after the sample data replayed: write ctx.sample (true on its calls) into the rows they add`);
          else {
            // The confirm names the count, so the removal deletes that many: tried on a copy, the screenshots keep the sample.
            const copy: StateRef = { capabilityId: id, scratch: `sample-remove:${build.id}` };
            try {
              await this.runtime.copyState(sampleState, copy);
              const [rName, rVersion] = manifest.sampleData.remove.split("@");
              const removed = await this.replayCall(manifest, { ...sampleTarget, state: copy }, { operation: rName, version: Number(rVersion) }, "to remove its sample data").then(
                (r) => (r.result as { removed?: unknown } | undefined)?.removed,
                (e: unknown) => (e as Error).message,
              );
              if (typeof removed === "string") softFail(`${manifest.sampleData.remove} fails after the sample data: ${removed}`);
              else if (removed !== counted) softFail(`${manifest.sampleData.remove} removed ${removed} rows after the sample data, but ${manifest.sampleData.count} counted ${counted}: the count is what the removal deletes`);
              else {
                // What the owner added stays (#776): on a fresh copy, the first sample call that adds rows runs again as
                // the owner's own call (no ctx.sample), and the removal must leave the rows it added, on top of what it
                // leaves of the sample data alone (`kept`: rows its migrations wrote, say).
                const kept = await this.runtime.countState(copy, code);
                let checked = false;
                await this.runtime.dropState(copy);
                await this.runtime.copyState(sampleState, copy);
                for (const c of sample) {
                  const before = await this.runtime.countState(copy, code);
                  const ok = await this.replayCall(manifest, { ...sampleTarget, state: copy }, c, "as the owner's own").then(() => true, () => false);
                  if (!ok) continue;
                  const after = await this.runtime.countState(copy, code);
                  const own = Object.fromEntries(Object.entries(after).filter(([t, n]) => n > (before[t] ?? 0)).map(([t, n]) => [t, n - (before[t] ?? 0)]));
                  if (!Object.keys(own).length) continue;
                  const removedOwn = await this.replayCall(manifest, { ...sampleTarget, state: copy }, { operation: rName, version: Number(rVersion) }, "to remove its sample data").then(
                    async () => {
                      const left = await this.runtime.countState(copy, code);
                      return Object.entries(own).filter(([t, n]) => (left[t] ?? 0) < (kept[t] ?? 0) + n).map(([t, n]) => `${t} (${n} added, ${Math.max(0, (left[t] ?? 0) - (kept[t] ?? 0))} left)`);
                    },
                    (e: unknown) => (e as Error).message,
                  );
                  if (typeof removedOwn === "string") softFail(`${manifest.sampleData.remove} fails after a row of the owner's was added: ${removedOwn}`);
                  else if (removedOwn.length) softFail(`${manifest.sampleData.remove} deleted rows the owner added: after ${c.operation} ran without ctx.sample, ${removedOwn.join(", ")}: it may delete only rows written with ctx.sample`);
                  checked = true;
                  break;
                }
                if (!checked) step(`${manifest.sampleData.remove}: no sample call adds rows when run again as the owner's own, so what the owner adds wasn't tried`);
              }
            } finally {
              await this.runtime.dropState(copy).catch(() => {});
            }
          }
        }
        // A check whose sample data doesn't replay renders the UI empty only.
        if (replayed) step(`sample data replays (${sample.length} calls)`);
        else sample = undefined;
      }

      // The screenshot the build page shows, kept whether the check passed or not (a failed one shows
      // what broke). "(screenshot attached" in the log is what tells the build page there's one.
      const keep = async (v: { screenshot?: Uint8Array; screenshotDark?: Uint8Array }) => {
        if (opts.check) return;
        kept = { ...kept, screenshot: v.screenshot, screenshotDark: v.screenshotDark };
        await this.keepScreenshots(build, v);
      };
      // The widget sheet beside the UI's screenshot: kept on its own. "(widget sheet attached" tells the build page.
      const keepSheet = async (v: { screenshot?: Uint8Array; screenshotDark?: Uint8Array }) => {
        if (opts.check) return;
        kept = { ...kept, widgetSheet: v.screenshot, widgetSheetDark: v.screenshotDark };
        await this.keepScreenshots(build, { widgetSheet: v.screenshot, widgetSheetDark: v.screenshotDark });
      };

      // What each widget shows, read from the sample data before 5b draws the page on it (#979): a page that reads its
      // service as it opens is refused that read here, and the app may keep that it failed, which a widget on a new
      // install never shows. The widgets are drawn in 5c.
      const visualCheck = this.workbench.visualCheck;
      // A widget the tool draws changes with its layout file too, with not a word of the manifest changed.
      const layoutChanged = (manifest.widgets ?? []).some((w) => !!w.layout && !sameBytes(base?.files[w.layout], workspace[w.layout]));
      const widgetsChanged = !!manifest.widgets?.length && (build.kind === "widgets" || layoutChanged || JSON.stringify(manifest.widgets) !== JSON.stringify(base?.row.manifest.widgets));
      // What each widget shows on the sheet: with sample data, what a tool filled with it returns; else its test
      // case's result. A card's is its view; a widget the tool draws is its layout filled with that data.
      const cards = (manifest.widgets ?? []).filter((w) => !w.layout);
      const own = abiAtLeast(manifest, "2.8") ? (manifest.widgets ?? []).filter((w) => layouts.has(w.name)) : [];
      const sampled = new Map<string, unknown>();
      // Why a widget the tool draws has no sample data to be filled with: its call on it failed.
      const unsampled = new Map<string, string>();
      // A card's sample view is only for the sheet's picture: without a browser, there is none to take.
      const sheetOf = visualCheck && abiAtLeast(manifest, "2.3") ? visualCheck : undefined;
      // A widget the tool draws is filled on every build, not only one that changed a widget: what its operation
      // returns decides whether its layout can be filled, and filling takes no browser. The sheet is for a changed one.
      if (sample)
        for (const w of [...(widgetsChanged && sheetOf ? cards : []), ...own]) {
          await breathe();
          stopIfStalled();
          const [operation, version] = w.operation.split("@");
          const r = await this.replayCall(manifest, { ...sampleTarget, onRefusedHosts: triedBy(w.operation) }, { operation, version: Number(version) }, w.layout ? "to fill its widget" : "in the widget sheet").catch((e) => void (w.layout && unsampled.set(w.operation, (e as Error).message)));
          if (r && (w.layout || !viewErrors(r.result).length)) sampled.set(w.operation, r.result);
        }

      // 5b. the UI renders without errors on an empty tool, with a screenshot for the owner; with sample
      // data, again on a tool filled with it, and that's the screenshot (the tool in use, not empty)
      let shot = false;
      stopIfStalled();
      if (manifest.ui?.available && visualCheck && build.kind !== "widgets") {
        await this.runtime.dropState(visualState);
        await this.runtime.migrate(visualState, migrations, code);
        const { secrets, config } = standIns(manifest, cases, "visual-check");
        const check = (state: StateRef, measure: boolean) =>
          visualCheck(copyId, {
            ...(measure ? { measure } : {}),
            manifest: { ...manifest, status: { ready: true, missingSecrets: [], missingConfig: [], pendingGrants: [], missingDependencies: [] } },
            invoke: async (body) => {
              stopIfStalled();
              const { result } = await this.d.invocation.execute(
                manifest,
                { capabilityId: id, code, state, secrets, config, caller: { kind: "test", id: "visual-check" }, watch, onRefusedHosts: triedBy("its screen", config) },
                { capabilityId: id, operation: body.operation, operationVersion: body.operationVersion, input: body.input },
                async (call) => {
                  throw new PlatformError("operation_failed", `calls to ${call.capabilityId} aren't available in the visual check`);
                },
                refusedModel(manifest, "model calls aren't available in the visual check"),
                "in the visual check",
              );
              return { result };
            },
          });
        const measure = !!opts.measure;
        const empty = await check(visualState, measure && !sample);
        if (empty.skipped) step(`visual check skipped: ${empty.skipped}`);
        else {
          if (empty.errors.length) {
            await keep(empty);
            if (empty.screenshot) step("UI rendered with errors (screenshot attached)");
            softFail("UI didn't render cleanly", empty.errors);
          }
          const filled = sample ? await check(sampleState, measure) : undefined;
          const v = filled && !filled.skipped ? filled : empty;
          await keep(v);
          rendered = { shots: v.shots, defects: v.defects, sampled: v === filled };
          if (filled?.errors.length) {
            if (filled.screenshot) step("UI renders empty, but with errors once filled with its sample data (screenshot attached, with the sample data)");
            softFail("UI didn't render cleanly with its sample data", filled.errors);
          }
          if (!empty.errors.length && !filled?.errors.length)
            step(v === filled ? "UI renders without errors, empty and with its sample data (screenshot attached, with the sample data)" : "UI renders without errors (screenshot attached)");
          shot = true;
        }
      }

      // 5c. changed widgets, drawn in every size they offer (the screenshot; a sheet of its own when the UI's was
      // taken): with sample data, what each shows on a tool filled with it; else its test case's output
      stopIfStalled();
      // A widget the tool draws: its layout filled, and filled again with markup in every text of the data, which
      // must add no element and no tap target. Neither needs a browser.
      const drawn = new Map<string, OwnWidgetOutput>();
      if (own.length) {
        const unfilled: string[] = [];
        const leaked: string[] = [];
        const refused: string[] = [];
        const crowded: string[] = [];
        for (const w of own) {
          const data = sampled.has(w.operation) ? sampled.get(w.operation) : views.get(w.operation);
          if (data === undefined) continue;
          try {
            const filled = ownViews(layouts.get(w.name)!, data, w.sizes, undefined, abiAtLeast(manifest, "2.9"));
            drawn.set(w.name, filled);
            leaked.push(...markupFromData(layouts.get(w.name)!, data, w.sizes).map((m) => `${w.name}: ${m} (${w.layout})`));
            crowded.push(...tapsPast(layouts.get(w.name)!, data, w.sizes).map((m) => `${w.name}: ${m} (${w.layout})`));
            // A tap's input, as the layout wrote it and this data filled it, is one its operation takes.
            for (const [size, view] of Object.entries(filled))
              for (const tap of view.taps ?? []) {
                if (!("run" in tap)) continue;
                const op = manifest.operations.find((o) => opKey(o.name, o.version) === tap.run);
                const takes = op && compileSchema(op.inputSchema as JSONSchema);
                const errs = takes && !takes(tap.input) ? schemaErrors(takes) : [];
                if (errs.length) refused.push(`${w.name}: at ${size}, its tap on ${tap.run} sends ${JSON.stringify(tap.input).slice(0, 200)}, which ${tap.run} doesn't take: ${errs[0]} (${w.layout})`);
              }
          } catch (e) {
            unfilled.push(`${w.name}: ${(e as Error).message}`);
          }
        }
        // With sample data, that is what fills them. A widget whose call on it failed is filled with its test's
        // data, and the log says so: a line for each, and the lines after it name both where they aren't the same.
        for (const w of own) if (unsampled.has(w.operation)) step(`widget ${w.name}'s call on the sample data failed, so its test's data fills it: ${unsampled.get(w.operation)}`);
        const fromSample = own.filter((w) => sampled.has(w.operation)).length;
        const filledWith = fromSample === own.length ? "the sample data" : fromSample ? "the sample data or, where its call failed, a test's data" : "their tests' data";
        if (unfilled.length) softFail(`a widget's layout couldn't be filled with ${filledWith}`, unfilled);
        if (leaked.length) softFail("data became markup in a widget the app draws", leaked);
        if (refused.length) softFail("a widget's tap sends an input its operation doesn't take", [...new Set(refused)]);
        if (crowded.length) softFail("a widget has tap targets that take no tap", crowded);
        if (!unfilled.length && !leaked.length && !refused.length && !crowded.length && drawn.size) step(`its own widgets fill with ${filledWith}, and text in it stays text: ${[...drawn.keys()].join(", ")}`);
      }
      if (widgetsChanged && (cards.length || drawn.size) && sheetOf) {
        // What the check's lines call each widget: its title, and its name too when another widget has the same title.
        const titles = (manifest.widgets ?? []).map((w) => w.title || w.name);
        const label = (w: { name: string; title?: string }) => (titles.filter((t) => t === (w.title || w.name)).length > 1 ? `${w.title || w.name} (${w.name})` : w.title || w.name);
        const widgets = (manifest.widgets ?? []).flatMap((w): VisualWidget[] => {
          if (!w.layout) return [{ name: w.name, title: w.title, label: label(w), sizes: w.sizes, view: sampled.get(w.operation) ?? views.get(w.operation) ?? null }];
          return drawn.has(w.name) ? [{ name: w.name, title: w.title, label: label(w), sizes: w.sizes, view: drawn.get(w.name), layout: w.layout }] : [];
        });
        const v = await sheetOf(copyId, { manifest, widgets, invoke: async () => ({ result: null }) });
        if (v.skipped) step(`widget check skipped: ${v.skipped}`);
        else {
          for (const n of v.notes ?? []) step(n);
          await (shot ? keepSheet(v) : keep(v));
          const filled = sampled.size ? ", with the sample data" : "";
          const attached = shot ? "widget sheet attached" : "screenshot attached";
          if (v.errors.length) {
            if (v.screenshot) step(`widgets rendered with errors (${attached}${filled})`);
            softFail("widgets didn't render cleanly", v.errors);
          } else step(`widgets render in every size${v.notes?.length ? ", fit not measured" : ""} (${attached}${filled})`);
          // Each widget that shows a date is drawn again with every date in its data at its widest (#611): it is held
          // to its fit on any day, not only on the day of the check. Only its operation's output is changed, never
          // what's stored, and this sheet's picture isn't kept. A line today's drawing gave too isn't said again.
          const widest = (manifest.widgets ?? []).flatMap((w): VisualWidget[] => {
            const shown = widgets.find((x) => x.name === w.name);
            if (!shown) return [];
            const { data, changed } = widestDates(w.layout ? (sampled.has(w.operation) ? sampled.get(w.operation) : views.get(w.operation)) : shown.view);
            if (!changed) return [];
            if (!w.layout) return [{ ...shown, view: data }];
            try {
              return [{ ...shown, view: ownViews(layouts.get(w.name)!, data, w.sizes, undefined, abiAtLeast(manifest, "2.9")) }];
            } catch {
              return [];
            }
          });
          if (widest.length) {
            const wide = await sheetOf(copyId, { manifest, widgets: widest, invoke: async () => ({ result: null }) });
            // A widget's size that today's drawing failed already fails: what the widest drawing finds there isn't said
            // again (it would say it fits on the day of the check). Another line, once its dates are widened, is today's.
            // A line starts with the widget and its size as the sheet labels it ("widget Notes, small"); a title may hold a colon.
            const labels = widgets.flatMap((w) => w.sizes.map((s) => `widget ${w.label}, ${s}`)).sort((a, b) => b.length - a.length);
            const at = (e: string) => labels.find((l) => e.replace(/^console\.error: /, "").startsWith(`${l}:`) || e.replace(/^console\.error: /, "").startsWith(`${l}, `));
            const failedToday = new Set(v.errors.map(at).filter(Boolean));
            const today = new Set(v.errors.map((e) => widestDateText(e)));
            const only = wide.skipped ? [] : wide.errors.filter((e) => !failedToday.has(at(e)) && !today.has(widestDateText(e)));
            if (only.length)
              softFail(
                "a widget doesn't fit with its dates at their widest",
                only.map((e) => `${widestLine(e, at(e))} It fits on the day of the check, not with its dates at their widest: give the date room for its longest weekday, day and month, or show a short weekday at this size.`),
              );
            // Without the fit's fonts nothing was measured: it isn't said to fit.
            else if (!wide.skipped && !wide.errors.length)
              step(`widgets that show a date ${wide.notes?.length ? "drawn again with their dates at their widest, fit not measured" : "fit with their dates at their widest"}: ${widest.map((w) => w.name).join(", ")}`);
          }
        }
      }

      // 6. the upgrade on the tool's data, and Hewn's own no-loss check around it: after the candidate's migrations
      // every row keeps its key and none go in all, and the reads that take no input still return every record they
      // did. On a copy of the tool's data in Hewn when there is some (not a client's check: its migrations run there
      // only once submitted), else on the version it replaces, filled with that version's sample data.
      stopIfStalled();
      const ownData = opts.liveData !== false && (await this.runtime.hasState({ capabilityId: id }));
      if (ownData) await this.runtime.copyState({ capabilityId: id }, dryRun);
      // What it measures on the owner's data stays the owner's: a build an agent had a hand in (hands.ts) says only that
      // rows would be lost, and the owner's build log has which and how many (an agent writes both the migration and the
      // reads, so counts and ids would let it read the owner's data a bit at a time).
      const hidden = ownData && this.agentHand(build);
      /** A line for the owner's build log only (a check has none). */
      const note = async (line: string) => {
        if (!opts.check) await this.workbench.note(build.id, `${new Date().toTimeString().slice(0, 8)} [platform] ${line}`).catch(() => {});
      };
      const tell = async (line: string) => (hidden ? note(line) : step(line));
      // Measured only around new migrations (nothing else changes the data); a change without them calls none of its reads.
      const shipped = new Set(base ? migrationsOf(base.files).map((m) => m.name) : []);
      const changesData = migrations.some((m) => !shipped.has(m.name));
      const measured = changesData && (ownData || (base ? await this.fillWithSample(base, dryRun) : false));
      if (ownData || measured) {
        const where = ownData ? "a copy of the app's data" : "its sample data in the version it replaces";
        // The migrations Hewn sees as new (not what the candidate's code says it applied).
        const added = migrations.filter((m) => !shipped.has(m.name)).map((m) => m.name);
        // The keys are measured with the code of the version it replaces, never the candidate's (its isolate could
        // answer anything), into the copy itself; with no room left there, only the rows are counted.
        const keysCode = base?.code ?? code;
        // The rows per table first: with no room for the keys (markKeys or keysSince failing), they're what's compared.
        const counted = measured ? await this.runtime.countState(dryRun, keysCode) : {};
        let keyed = false;
        if (measured)
          try {
            await this.runtime.markKeys(dryRun, keysCode);
            keyed = true;
          } catch (e) {
            await tell(`no-loss check: rows counted, not their keys (${(e as Error).message})`);
            // A snapshot that failed part way leaves its pages in the copy's file (SQLite keeps a file's high-water mark,
            // and a limit can't go below it): the copy is made afresh, so the migrations meet the tool's own limit.
            await this.runtime.dropState(dryRun);
            if (ownData) await this.runtime.copyState({ capabilityId: id }, dryRun);
            else if (base) await this.fillWithSample(base, dryRun);
          }
        const start = Date.now();
        const readsBefore = measured && base ? await this.readIds(base.row.manifest, base.code, dryRun, { via: NO_LOSS_BASE_VIA, twice: true, until: start + (NO_LOSS_READS_MS * 2) / 3, onSkip: (line) => tell(`no-loss check: ${line}`) }) : new Map<string, ReadIds>();
        let applied: string[] | undefined;
        try {
          // Measured, the copy is migrated with the keys' code too (the migrations are SQL, run by Hewn's own code there).
          applied = await this.runtime.migrate(dryRun, migrations, measured ? keysCode : code);
        } catch (e) {
          const detail = `the upgrade dry run failed${ownData ? "" : ` on ${where}`}: ${(e as Error).message}`;
          const message = ownData ? await this.ownersDetail(build, detail, DRY_RUN_FAILED, { note: !opts.check }) : detail;
          if (!opts.check) throw new Error(message);
          softFail(message);
        }
        if (measured && applied) {
          let since: KeysSince | undefined;
          if (keyed)
            try {
              since = await this.runtime.keysSince(dryRun, keysCode);
            } catch (e) {
              await tell(`no-loss check: rows counted, not their keys (${(e as Error).message})`);
            }
          since ??= countsSince(counted, await this.runtime.countState(dryRun, keysCode));
          const lost = lostRows(since);
          const until = Math.max(start + NO_LOSS_READS_MS, Date.now() + NO_LOSS_READS_MS / 3);
          const readsAfter = readsBefore.size ? await this.readIds(manifest, code, dryRun, { via: NO_LOSS_VIA, only: new Set(readsBefore.keys()), until, onSkip: (line) => tell(`no-loss check: ${line}`) }) : new Map<string, ReadIds>();
          for (const [op, was] of readsBefore) {
            const now = readsAfter.get(op);
            if (!now || !("ids" in was)) continue;
            // A read that worked before and fails after: the breakage the copy is there to find.
            // Its error is the candidate's code's to word, so it may carry rows: the owner's build log only.
            if ("error" in now) {
              lost.push(`${op} fails after the migrations`);
              await note(`no-loss check: ${op} fails after the migrations: ${now.error}`);
              continue;
            }
            // Only a read that returns fewer records: one that shows the latest few shows others once rows are added.
            const gone = [...was.ids].filter((x) => !now.ids.has(x)).length;
            if (gone && now.ids.size < was.ids.size) lost.push(`${op} would no longer return ${gone} of the ${was.ids.size} records it returned`);
          }
          const what = `${added.length === 1 ? `migration ${added[0]}` : `migrations ${added.join(", ")}`} would lose data on ${where}`;
          if (lost.length && hidden) softFail(await this.ownersDetail(build, listed(what, lost), NO_LOSS_FAILED, { note: !opts.check }));
          else if (lost.length) softFail(what, lost);
          else {
            if (ownData) step(`upgrade dry-run ok (${added.join(", ")})`);
            step(`no data lost by the migrations on ${where}${hidden ? "" : ` (${rowsSince(since).before} rows kept)`}`);
          }
        } else if (applied && ownData) step(`upgrade dry-run ok (${added.length ? added.join(", ") : "no new migrations"})`);
      }
      stopIfStalled();

      // 7. Hewn's schema fuzz: every operation called with inputs its schema accepts, the edges a tool's code most often
      // forgets, on the candidate's sample data (a fresh state when it has none), a copy thrown away after. As for the
      // sample calls nothing is granted: no secrets, settings, hosts, other tools or model (fuzz.ts doesn't judge an
      // error after the call reached for one).
      if (!sample) {
        await this.runtime.dropState(sampleState);
        await this.runtime.migrate(sampleState, migrations, code);
      }
      // As the sample calls do (its code can't tell the fuzz from them), each by the deadline the fuzz gives it. A widgets
      // build fails only for the operations it adds (its code may change the others, so they're fuzzed and noted).
      const had = new Set(build.kind === "widgets" && base ? base.row.manifest.operations.map((o) => opKey(o.name, o.version)) : []);
      // A connection's sign-in step isn't called: it's the owner's alone, and starts a sign-in with the service (a
      // device code asked of github.com, say) that only the owner's Sign in may start.
      const signIn = (o: OperationManifest) => isConnection(manifest) && o.name === "connect";
      for (const o of manifest.operations.filter(signIn)) step(`schema fuzz: ${opKey(o.name, o.version)} left out (the sign-in step runs only when the owner signs in)`);
      const fuzzed = await fuzz(
        manifest.operations.filter((o) => !signIn(o)),
        {
          ...(had.size ? { judge: new Set(manifest.operations.map((o) => opKey(o.name, o.version)).filter((k) => !had.has(k))) } : {}),
          call: (op, f, until, judged) => this.replayCall(manifest, { ...sampleTarget, deadline: deadlineOf(until, 0) }, { operation: op.name, version: op.version, input: f.input }, judged ? `on ${f.label}` : `${FUZZ_OLD_VIA}, ${f.label}`),
          mark: () => this.runtime.markKeys(sampleState, code),
          since: () => this.runtime.keysSince(sampleState, code),
          between: async () => {
            await breathe();
            stopIfStalled();
          },
          skip: this.d.stalls.stalledOps(id, codeKey(code)),
        },
      );
      stopIfStalled();
      if (fuzzed.stalled) throw new Error("the schema fuzz stopped at a call that worked too long without a pause");
      for (const n of fuzzed.notes) step(`schema fuzz: ${n}`);
      if (fuzzed.problems.length) softFail(FUZZ_FAILED, fuzzed.problems);
      else step(`schema fuzz: ${fuzzed.calls} calls on ${fuzzed.operations} operations, nothing found`);
    } finally {
      this.d.stalls.forgetRun(build.id);
      // 6a. the hosts report, kept when a step above failed too: a host it tried beyond its declaration warns, never
      // fails (a tool may come to be allowed a new host; when it runs, a fetch to a host it isn't allowed is refused
      // anyway). A refusal told once its call was over is collected here (a fetch still going out when its call ends is
      // cancelled with it). At most REPORTED_HOSTS.
      triedBy("its code, after a call")(this.runtime.refusedHosts?.(build.id) ?? []);
      const hosts = [...tried];
      for (const [host, by] of hosts.slice(0, REPORTED_HOSTS)) warnings.push({ check: "hosts", host, message: `tried to reach ${host}, a host it doesn't declare (${[...by].slice(0, 5).join(", ")}${by.size > 5 ? ` and ${by.size - 5} more` : ""}): when it runs, that's refused` });
      if (hosts.length > REPORTED_HOSTS) warnings.push({ check: "hosts", message: `and ${hosts.length - REPORTED_HOSTS} more hosts it doesn't declare` });
      for (const s of buildStates(id, build.id)) await this.runtime.dropState(s).catch(() => {});
    }
    return {
      manifest,
      files,
      code,
      ...(base ? { base: { manifest: base.row.manifest, files: base.files } } : {}),
      views,
      ...(rendered.shots ? { shots: rendered.shots } : {}),
      ...(rendered.defects ? { defects: rendered.defects } : {}),
      ...(rendered.shots ? { sampled: rendered.sampled } : {}),
      ...(kept.screenshot ? { screenshot: kept.screenshot } : {}),
      ...(kept.screenshotDark ? { screenshotDark: kept.screenshotDark } : {}),
      ...(kept.widgetSheet ? { widgetSheet: kept.widgetSheet } : {}),
      ...(kept.widgetSheetDark ? { widgetSheetDark: kept.widgetSheetDark } : {}),
      ...(opts.check ? { failures } : {}),
      warnings,
    };
  }

  /**
   * A builder's check of its work in progress (its `check` tool): every step validation runs, going
   * on after a failure, with the UI rendered filled with the sample data and what to fix measured on
   * it. Nothing about the tool or the build page changes. `liveData: false`: not the upgrade dry run
   * on the tool's own data (a client's check). `shots`: where the text says the renders are (`files`,
   * a builder's `screenshots/`; `attached`, all of them as images; `none`, left out).
   */
  async check(build: BuildRow, opts: { liveData?: boolean; shots?: ShotsShown } = {}): Promise<CheckResult> {
    const passed: string[] = [];
    let candidate: Candidate | undefined;
    let failures: string[];
    let oldNames: string | undefined;
    // A copy of the workspace out of the builder's reach: the builder goes on writing its own while
    // this one is checked, and bundling runs npm on it.
    const copy: BuildRow = { ...build, id: `${build.id}-check` };
    try {
      await this.workbench.snapshot(build.id, copy.id);
      candidate = await this.validate(copy, (l) => passed.push(l), { check: true, measure: true, ...(opts.liveData === false ? { liveData: false } : {}) });
      failures = candidate.failures ?? [];
    } catch (e) {
      // A step nothing after it can run without (the manifest, the bundle).
      failures = [(e as Error).message];
    } finally {
      this.d.stalls.forgetRun(copy.id);
      // The old names in use (manifest-names.ts) are a part of their own, not a step that passed.
      const at = passed.findIndex((l) => l.startsWith(OLD_NAMES_STEP));
      if (at >= 0) oldNames = passed.splice(at, 1)[0].slice(OLD_NAMES_STEP.length);
      await this.workbench.remove(copy.id).catch(() => {});
    }
    const defects = candidate?.defects ?? [];
    const warnings = candidate?.warnings ?? [];
    // The top of a long page shown, four images a call whatever its length (a session keeps every image
    // it was shown); the rest in files beside them, to open when needed.
    const shots = candidate?.shots ?? [];
    const images = shots.filter((s) => !isPart(s.name));
    // Within MAX_PARTS_BYTES (an answer crosses to the host's builder whole): what doesn't fit is left out, the phone's dark first.
    let room = MAX_PARTS_BYTES;
    const parts = shots.filter((s) => isPart(s.name) && (room -= s.png.length) >= 0);
    // Its UI renders unless it has none, or the build adds widgets only (they're drawn, but not shown back).
    const ui = candidate ? !!candidate.manifest.ui?.available && build.kind !== "widgets" : undefined;
    return { passed: !failures.length, text: checkText({ failures, warnings, defects, images: images.map((i) => i.name), parts: parts.map((i) => i.name), passed, ui, sampled: !!candidate?.sampled, shown: opts.shots ?? "files", oldNames }), failures, warnings, defects, images, ...(parts.length ? { parts } : {}) };
  }

  /**
   * One attempt's checks: one at a time (a second waits for the first), at most MAX_CHECKS, none
   * once the build is cancelled; `settled` when none is running.
   */
  checksFor(build: BuildRow, signal: AbortSignal, note: (line: string) => void): { run: (id: string) => Promise<CheckResult>; settled: () => Promise<void> } {
    let used = 0;
    let queue: Promise<unknown> = Promise.resolve();
    const refused = (text: string): CheckResult => ({ passed: false, text, failures: [text], warnings: [], defects: [], images: [] });
    const run = (_id: string) => {
      const next = queue.then(async (): Promise<CheckResult> => {
        if (signal.aborted) return refused("The build was cancelled.");
        if (++used > MAX_CHECKS) return refused(`No checks left: this attempt has had its ${MAX_CHECKS}. Fix what the last one showed and stop; Hewn validates your work when you do.`);
        note(`Checking its work (${used} of ${MAX_CHECKS})`);
        // A build an agent had a hand in checks on sample data: only each attempt's validation meets the owner's (step 6).
        const r = await this.check(build, this.agentHand(build) ? { liveData: false } : {});
        note(r.passed ? `Check passed${r.warnings.length ? ` with ${counted(r.warnings.length, "warning")}` : ""}${r.defects.length ? `, ${counted(r.defects.length, "thing")} measured on the screen to fix` : ""}` : `Check: ${counted(r.failures.length, "problem")} to fix`);
        return r;
      });
      queue = next.catch(() => {});
      return next;
    };
    return { run, settled: async () => void (await queue) };
  }

  /** Whether an agent had a hand in `build`'s work (hands.ts). */
  private agentHand(build: BuildRow): boolean {
    return agentHand(this.d.builds.behind(build));
  }

  /**
   * Whose say a build goes live on: undefined for the owner's own; else the approval mode of the agents whose build it
   * is, the strictest of them. That's its requester, and for a retry the requester of every build it retries
   * (`retryOf`: the owner's Retry, Continue or "Ask builder to fix" on a failed build; with `autoRetryOf`, Hewn's own
   * after a restart): the owner's retry of an agent's build is that agent's build. Not the builds that made the
   * versions it's built on: those went live already. A walk that can't be followed to its end waits.
   */
  private approvalOf(build: BuildRow): ApprovalMode | undefined {
    const agents = new Set<string>();
    const seen = new Set<string>();
    for (let b: BuildRow | undefined = build; b; ) {
      if (seen.has(b.id) || seen.size >= 2000) return "wait";
      seen.add(b.id);
      if (!byOwner(b)) agents.add(b.requestedBy);
      const { retryOf, autoRetryOf } = b.request as { retryOf?: string; autoRetryOf?: string };
      const from = retryOf ?? autoRetryOf;
      if (!from) break;
      b = this.registry.getBuild(from);
      if (!b) return "wait";
    }
    if (!agents.size) return undefined;
    return [...agents].some((a) => this.agentStore.approvalMode(a) === "wait") ? "wait" : "live";
  }

  /**
   * A message about the candidate's code run on the tool's own data: the error may quote that data.
   * A build only the owner had a hand in says it as it is; one an agent had a hand in (whose log the
   * agent reads, and builds_wait streams) says `generic`, and the error goes to the build's
   * transcript, which only the owner reads (`note`: a check's copy has none to keep).
   */
  private async ownersDetail(build: BuildRow, detail: string, generic: string, { note = true } = {}): Promise<string> {
    if (!this.agentHand(build)) return detail;
    if (note) await this.workbench.note(build.id, `${new Date().toTimeString().slice(0, 8)} [platform] ${detail}`).catch(() => {});
    return generic;
  }

  /** The build page's screenshot of a build, light and dark, and its widget sheet when it has its own. */
  private async keepScreenshots(build: BuildRow, v: { screenshot?: Uint8Array; screenshotDark?: Uint8Array; widgetSheet?: Uint8Array; widgetSheetDark?: Uint8Array }) {
    if (v.screenshot) await this.blobs.put(`screenshots/${build.id}.png`, v.screenshot);
    if (v.screenshotDark) await this.blobs.put(`screenshots/${build.id}-dark.png`, v.screenshotDark);
    if (v.widgetSheet) await this.blobs.put(`screenshots/${build.id}-widgets.png`, v.widgetSheet);
    if (v.widgetSheetDark) await this.blobs.put(`screenshots/${build.id}-widgets-dark.png`, v.widgetSheetDark);
  }

  /**
   * 7. freeze a validated candidate, then promote it (8) or hold it for the owner's review. The owner's own build
   * goes live. An agent's, or the owner's retry of one (`approvalOf`), follows the agent's approval mode, as it is
   * now: on Checking required ("wait") everything waits; in Auto Mode ("live") what asks for new access or a new
   * setting against the live version as it is now waits (`asksOf`), as do a change to a connection (live or with it)
   * and a build whose version moved under it (a rollback, another change: the owner's Allow refuses it,
   * approveBuild). A fix the owner asked for of a held build
   * ("Ask builder to fix") waits again: they haven't allowed it yet. A held one keeps its four renders for the card.
   */
  async promote(build: BuildRow, candidate: Candidate, step: (message: string) => void): Promise<{ version: number } | { review: BuildReview }> {
    const { files, code } = candidate;
    if (candidate.failures?.length) throw new Error("a candidate that failed its check isn't promoted");
    // A later check of the same build (another pass) may have drawn over the build page's screenshot.
    await this.keepScreenshots(build, candidate);
    await this.blobs.put(`versions/${code.hash}.json`, encodeVersion(code.hash, files, code.js));
    this.loaded.set(code.hash, { files, bundle: code.js });
    // Decided and made live under the tool's promotion lock: no other version goes live, and no rollback, delete or
    // restore happens, between the decision and the version going live.
    return this.platform.promotionLock(build.capabilityId, () => this.decide(build, candidate, step));
  }

  /** `promote`'s decision and activation, under the tool's promotion lock. */
  /** Who a build's checks and outcome are told to when it isn't the owner's: the agent as it is now (one gone sees nothing). */
  private viewerOf(build: BuildRow): Agent | undefined {
    if (byOwner(build)) return undefined;
    return this.agentStore.get(build.requestedBy) ?? { id: build.requestedBy, kind: "agent", scopes: new Set(), capabilities: new Set() };
  }

  /**
   * Whether `manifests` make the tool act in the owner's name (#845). "has": one has a hitl operation (one added counts,
   * one removed too). "uses": it may call another tool's, in the tool that answers for the one it names (answerFor: an
   * Official tool installed under another id): one it holds an approved grant to (`grants`), whoever can see that tool,
   * as the grant was the owner's to give; or one a manifest asks for. `cut`: of those asked for, only in a tool the
   * agent can see, the answer for whether the change waits: whether it does says nothing of the owner's other tools (as
   * `asked` in decide), and a call to one left out from the page waits for the owner anyway (a hitl call the owner
   * didn't start). The owner's card has the whole answer.
   */
  private hitlIn(build: BuildRow, manifests: (CapabilityManifest | undefined)[], grants: boolean, cut: boolean): "has" | "uses" | undefined {
    const versions = manifests.filter((m): m is CapabilityManifest => !!m);
    if (versions.some((m) => m.operations.some((o) => actsInOwnersName(m, o)))) return "has";
    const viewer = cut ? this.viewerOf(build) : undefined;
    // Another tool's operation, by its key ("post_issue@1"), as the live version of the tool answering for it has it.
    const actsFor = (named: string, key: string, seen: boolean) => {
      const callee = this.d.grants.answerFor(build.capabilityId, named);
      if (named === build.capabilityId || callee === build.capabilityId || (seen && viewer && !this.canSee(viewer, callee))) return false;
      const c = this.registry.getCapability(callee);
      const m = c?.activeVersion ? this.registry.getVersion(callee, c.activeVersion)?.manifest : undefined;
      const op = m?.operations.find((o) => opKey(o.name, o.version) === key);
      return !!m && !!op && actsInOwnersName(m, op);
    };
    const asked = versions.flatMap((m) => (m.requires?.apps ?? []).flatMap((c) => c.operations.map((key) => [c.id, key] as const)));
    const granted = grants
      ? [...this.registry.grants(build.capabilityId)].filter((g) => g.startsWith("capability:")).map((g) => g.slice("capability:".length).split("/") as [string, string])
      : [];
    return granted.some(([named, key]) => actsFor(named, key, false)) || asked.some(([named, key]) => actsFor(named, key, true)) ? "uses" : undefined;
  }

  private async decide(build: BuildRow, candidate: Candidate, step: (message: string) => void): Promise<{ version: number } | { review: BuildReview }> {
    const { manifest, files, code, base, views } = candidate;
    // A held one's card shows its warnings (its log has them from validation).
    const warnings = candidate.warnings ?? [];
    const mode = (build.request as { fixOf?: string }).fixOf ? "wait" : this.approvalOf(build);
    const cap = this.registry.getCapability(build.capabilityId);
    const builtOn = this.registry.getBuild(build.id)?.baseVersion ?? build.baseVersion;
    const moved = mode === "live" && ((builtOn ?? null) !== (cap?.activeVersion ?? null) || !!cap?.archivedAt);
    const live = cap?.activeVersion ? this.registry.getVersion(build.capabilityId, cap.activeVersion)?.manifest : undefined;
    // What the owner is asked for: an optional tool that isn't installed is left out (it's asked for once it is). For a
    // client's build, so is one it can't see: whether the build waits for review says nothing of the owner's other tools.
    const viewer = this.viewerOf(build);
    const asked = askedGrants(manifest, (callee, op) => (!viewer || this.canSee(viewer, this.d.grants.answerFor(build.capabilityId, callee))) && this.d.grants.offersTo(build.capabilityId, callee, op));
    const asks = mode === "live" ? asksOf(live, manifest, asked) : undefined;
    // Rule 2 (#845): an agent's change in Auto Mode to a tool that acts in the owner's name, live or with this change,
    // waits for the owner's review: its page's calls count as the owner's, so the code behind them is never an agent's
    // the owner hasn't seen. Whether it waits is by what the agent can see (`cut`); the card has the whole answer.
    const hitlOf = (cut: boolean) => (mode === "live" ? this.hitlIn(build, [live, manifest], true, cut) : undefined);
    const hitl = hitlOf(false);
    const hitlSeen = hitl && hitlOf(true);
    // The owner's pick B (#845): a change that makes a tool act in the owner's name for the first time (its first hitl
    // operation, or its first allowed use of another tool's) on a tool an agent's version of went live unreviewed waits
    // for the owner's review of all of it, as a new tool's: the agent's code under it was never seen. Whoever asked, the
    // owner too. Not an install or an Official Apps update: all of its code is new, and none of it an agent's.
    const bundled = build.builder === "bundle" && (build.request as { manifestOnly?: unknown }).manifestOnly !== true && !(build.request as { filesOnly?: unknown }).filesOnly;
    const firstOf = (cut: boolean) => (!bundled && live && !this.hitlIn(build, [live], true, cut) ? this.hitlIn(build, [manifest], false, cut) : undefined);
    const unreviewed = () => this.registry.agentVersionUnreviewed(build.capabilityId);
    // By what the agent can see alone: a review of all of it changes what the agent sees of its build (every
    // operation listed, the code read), so one that comes only from a tool it can't see isn't one.
    const whole = firstOf(true) && unreviewed() ? firstOf(true) : undefined;
    // What the agent can't be told: a reason that comes only from a tool it can't see.
    const unseen = hitl && !hitlSeen ? (["hitl"] as const) : undefined;
    // The operations this change takes HITL off: the card names each one (#1015).
    const hitlRemoved = hitlTakenOff(live, manifest);
    // An agent's change in Auto Mode to a connection, live or with this change, waits for the owner's review: every
    // connection, Official or not, whether its secret is stored yet or not (a new one too).
    const connection = mode === "live" && [live, manifest].some((m) => !!m && isConnection(m));
    const held = mode === "wait" || asks || moved || hitlSeen || whole || connection ? (base && !whole ? reviewOf(base, { manifest, files }, code.hash, views, asked) : newToolReview(manifest, code.hash, views)) : undefined;
    const review = held && { ...held, ...(mode === "wait" ? { approval: "wait" as const } : {}), ...(asks ? { asks } : {}), ...(moved ? { moved: true as const } : {}), ...(hitl ? { hitl } : {}), ...(hitlRemoved.length ? { hitlRemoved } : {}), ...(whole ? { whole } : {}), ...(connection ? { connectionHeld: true as const } : {}), ...(unseen ? { unseen: [...unseen] } : {}), allow: allowOf(manifest, asks?.grants ?? held.changes?.newGrants ?? asked) };
    if (review) {
      const shots = (candidate.shots ?? []).filter((s) => REVIEW_SHOTS.includes(s.name));
      for (const s of shots) await this.blobs.put(reviewShotKey(build.id, s.name), s.png);
      await this.workbench.remove(build.id);
      return { review: { ...review, ...(shots.length ? { shots: shots.map((s) => s.name) } : {}), ...(warnings.length ? { warnings } : {}), sample: !!files[SAMPLE_FILE] } };
    }
    // An owner's or an agent's build whose version moved meanwhile: it fails, before anything changes (as approveBuild's).
    if ((builtOn ?? null) !== (cap?.activeVersion ?? null) || cap?.archivedAt) throw new Error(MOVED_UNDER_IT);
    // What the owner chose with a quick change (manifestOnlyModify's `approve`: a model, an Allow's host) is approved as
    // the version goes live, in the same transaction. Only for an owner's manifest-only build, only what the new
    // manifest asks for, whatever else a request holds.
    const marks = build.request as { site?: unknown; approve?: unknown; manifestOnly?: unknown; widget?: unknown };
    const wanted = new Set(wantedGrants(manifest));
    // An ask whose thing isn't there yet (notThereYet) has nothing to allow: it waits, as with every other Allow.
    const chosen = marks.manifestOnly === true && byOwner(build) && Array.isArray(marks.approve) ? marks.approve.filter((g): g is string => typeof g === "string" && wanted.has(g) && !this.d.grants.notThereYet(build.capabilityId, g)) : [];
    const site = typeof marks.site === "string" && chosen.includes(`host:${marks.site}`) ? marks.site : undefined;
    // A widget the owner deleted (manifestOnlyModify's `widget`) leaves Home in the same transaction, if it's gone.
    const gone = marks.manifestOnly === true && byOwner(build) && typeof marks.widget === "string" && !widgetOf(manifest, marks.widget) ? marks.widget : undefined;
    const withVersion = chosen.length || gone
      ? () => {
          for (const g of chosen) {
            // Checked again in the transaction: an app removed for good meanwhile has nothing to allow.
            if (this.d.grants.notThereYet(build.capabilityId, g)) continue;
            const [kind, ...rest] = g.split(":");
            this.registry.approveGrant(build.capabilityId, kind as GrantKind, rest.join(":"), build.requestedBy, this.d.grants.answeredBy(build.capabilityId, g));
            this.registry.addGrantEvent(build.capabilityId, "approve", g, build.requestedBy);
          }
          if (site) this.registry.dropBlockedSite(build.capabilityId, site, false);
          if (gone) dropFromHome(this.registry, build.capabilityId, gone);
        }
      : undefined;
    // The owner's OK (#869): the owner's own build, with no agent in it, whose code doesn't come from a version without
    // the OK (the owner's ruling, 2026-12-28). A build of all new code (an install or an Official Apps update, from a
    // file, a link or Official Apps) or the first version has it. A build on the live version (Change…, a quick change,
    // widgets) keeps that version's OK: a change the owner asks for on code they didn't OK doesn't OK it.
    const keepsCode = marks.manifestOnly === true || !!(build.request as { filesOnly?: unknown }).filesOnly;
    const allNew = build.builder === "bundle" && !keepsCode;
    const ownerOk = mode === undefined && (allNew || !cap?.activeVersion || this.registry.getVersion(build.capabilityId, cap.activeVersion)?.ownerOk === true);
    return { version: await this.activate(build, manifest, files, code, step, ownerOk, withVersion) };
  }

  /**
   * 8. promote a frozen candidate: back up live state, migrate it, make the version active, under the tool's promotion
   * lock (one at a time per tool; a rollback waits for it, a delete or a restore is refused meanwhile). `builtOn`: the
   * version it was built on, which must be the live one, on a tool not deleted, when the lock is taken; else it fails
   * before anything changes. It's the owner's approval on review, so the version goes live with the owner's OK (#869).
   */
  async promoteVersion(build: BuildRow, manifest: CapabilityManifest, files: Files, code: CodeRef, step: (message: string) => void, builtOn?: number | null, withIt?: (version: number) => void): Promise<number> {
    return this.platform.promotionLock(build.capabilityId, async () => {
      const now = this.registry.getCapability(build.capabilityId);
      if (builtOn !== undefined && ((now?.activeVersion ?? null) !== builtOn || now?.archivedAt)) throw new Error(MOVED_UNDER_IT);
      return this.activate(build, manifest, files, code, step, true, withIt);
    });
  }

  /**
   * `promoteVersion`'s work, under the tool's promotion lock (the caller holds it). `withIt`: what goes live with the
   * version in the same transaction (the owner's Allow: the grants it names and the values it took). `ownerOk`: it goes
   * live with the owner's OK, stored with the version (#869).
   */
  private async activate(build: BuildRow, manifest: CapabilityManifest, files: Files, code: CodeRef, step: (message: string) => void, ownerOk: boolean, withIt?: (version: number) => void): Promise<number> {
    const id = build.capabilityId;
    const migrations = migrationsOf(files);
    const next = this.registry.latestVersionNumber(id) + 1;
    const live: StateRef = { capabilityId: id };
    let backup: StateRef | null = null;
    // Calls aren't held meanwhile: if it has to go back to the backup, it says that calls since may have been undone.
    const from = new Date();
    if (await this.runtime.hasState(live)) {
      backup = { capabilityId: id, scratch: `backup:before-v${next}-${Date.now()}` };
      await this.runtime.copyState(live, backup);
      // Per-promotion backups are a safety net for this step; nightly backups are the archive. Keep 3.
      const backups = (await this.runtime.listStates(id, "backup:before-v")).sort((a, b) => Number(b.split("-").at(-1)) - Number(a.split("-").at(-1)));
      for (const old of backups.slice(3)) await this.runtime.dropState({ capabilityId: id, scratch: old });
      step(`state backed up`);
    }
    let applied: string[];
    try {
      applied = await this.runtime.migrate(live, migrations, code);
    } catch (e) {
      throw new Error(await this.ownersDetail(build, `migrations failed on the app's data: ${(e as Error).message}`, "a migration failed on the app's data as it went live (the owner's build log has the error)"));
    }
    if (applied.length) step(`migrations applied: ${applied.join(", ")}`);

    const before = this.registry.getCapability(id)?.activeVersion ?? null;
    const installed = installedFrom(build);
    try {
      this.registry.transaction(() => {
        // Stored as the app's files have it (either name, REMOVED IN 0.6.0 with manifest-names.ts), so a Hewn from before
        // 0.5.0 reading the same database finds its callees; read in one shape (registry toVersion).
        this.registry.insertVersion({ capabilityId: id, version: next, manifest: writtenManifest(files).manifest, contentHash: code.hash, buildId: build.id, ownerOk });
        this.registry.promote({ id, name: manifest.name, purpose: manifest.purpose, version: next });
        // Installed from a file (or updated from Official Tools): where it came from becomes the record every later
        // version is stamped from.
        if (installed) this.registry.setSource(id, installed);
        withIt?.(next);
      });
    } catch (e) {
      // Nothing of it went live, but its migrations ran on the tool's data: back to its backup from just before them
      // (still under the lock), or, a tool that had none, its data goes. Its values are checked before it migrates, so
      // this is a failure of Hewn's own database.
      if (applied.length || !backup) {
        await (backup ? this.runtime.copyState(backup, live) : this.runtime.dropState(live));
        // Calls made meanwhile may be undone: a widget that redrew for one redraws again.
        this.platform.changes.data(id);
        if (applied.length) {
          const c = this.registry.getCapability(id);
          const name = c?.displayName ?? c?.name ?? id;
          const hm = (d: Date) => d.toISOString().slice(11, 19);
          const said = `the update failed: its data went back to the backup from just before it, so calls that changed ${name} while it was updating (${hm(from)}–${hm(new Date())} UTC) may have been undone`;
          step(said);
          // The tool's own log and the owner's Activity say it too: data written then is gone.
          const at = new Date().toISOString();
          this.registry.addCapabilityLog(id, at, `${at} hewn ${said}`, []);
          this.registry.addLifecycleEvent(id, "update-undone", said, "platform");
        }
      }
      throw e;
    }
    this.platform.activity.changed();
    this.platform.changes.data(id);
    // Grants this version no longer asks for go: asking again later means asking the owner again.
    const wanted = new Set(wantedGrants(manifest));
    for (const g of this.registry.storedGrants(id)) {
      if (wanted.has(g)) continue;
      const [kind, ...rest] = g.split(":");
      this.registry.revokeGrant(id, kind as GrantKind, rest.join(":"));
      this.registry.addGrantEvent(id, "revoke", g, "platform");
      step(`grant ${g} dropped: v${next} doesn't ask for it`);
    }
    // A quick change (the manifest only, no builder: another tier, a widget removed) isn't a new
    // ask: what the owner said no to stays said no to, for what this version still asks for.
    if (build.kind === "modify" && build.request.manifestOnly && before) this.registry.carryDeclines(id, before, next, wanted);
    await this.workbench.remove(build.id).catch(() => {});
    return next;
  }

  /**
   * The version a candidate replaces, its migrations applied and filled with its own sample data on `state`: the
   * no-loss check's ground when Hewn holds no data of the tool (a client's check). False when it has no sample data.
   * That version's code, as the no-loss check's reads of it: a call of an operation that stalled in that code isn't made, and
   * one that stalls now isn't the build's (stalls.ts) and ends the filling there.
   */
  private async fillWithSample(base: { row: { manifest: CapabilityManifest }; files: Files; code: CodeRef }, state: StateRef): Promise<boolean> {
    let calls: SampleCall[] | null = null;
    try {
      calls = readSample(base.files);
    } catch {
      return false;
    }
    if (!calls?.length) return false;
    await this.runtime.dropState(state);
    await this.runtime.migrate(state, migrationsOf(base.files), base.code);
    const target: ExecutionTarget = { capabilityId: state.capabilityId, code: base.code, state, secrets: {}, config: {}, caller: { kind: "test", id: "sample" }, watch: watchOf(base.row.manifest) };
    const stalled = this.d.stalls.stalledOps(state.capabilityId, codeKey(base.code));
    for (const c of calls) {
      const op = caseOperation(base.row.manifest, c);
      if (op && stalled.has(opKey(op.name, op.version))) continue;
      const stalledNow = await this.replayCall(base.row.manifest, target, c, NO_LOSS_BASE_VIA, true).then(
        () => false,
        (e: unknown) => !!(e instanceof PlatformError && (e.details as { stalled?: boolean } | undefined)?.stalled),
      );
      if (stalledNow) break;
    }
    return true;
  }

  /**
   * What each read that takes no input returns on `state`, as the `id`s in it (the no-loss check's second signal:
   * a record a read returned before the migrations should still be there after), or the error it failed with;
   * `only`: these reads. `twice` (the old version's, between the keys' snapshot and the migrations): read-only, as a
   * widget's call (a read that writes fails, and is left out), and called twice, keeping the ids both calls returned
   * (a read that picks at random keeps none). One that stalled in this code isn't called (`onSkip` says so): it would restart
   * Official Tools, the live ones with them. One that stalls now (on workerd;
   * `via` says whose code it is, stalls.ts) is left out with the reads after it, so the check restarts them once at
   * most; one past its deadline, or held up by another tool, is left out. Each call ends by `until` (its deadline), and past it the rest aren't called. Read-only is the
   * isolate's own wrapper (abi.ts readOnlyDb): it keeps honest code from writing, not an adversary.
   */
  private async readIds(manifest: CapabilityManifest, code: CodeRef, state: StateRef, opts: { via: string; only?: Set<string>; twice?: boolean; until: number; onSkip?: (line: string) => Promise<void> | void }): Promise<Map<string, ReadIds>> {
    const out = new Map<string, ReadIds>();
    const target: ExecutionTarget = { capabilityId: state.capabilityId, code, state, secrets: {}, config: {}, caller: { kind: "test", id: "no-loss" }, watch: watchOf(manifest), deadline: deadlineOf(opts.until, 0), ...(opts.twice ? { readOnly: true } : {}) };
    const stalled = this.d.stalls.stalledOps(state.capabilityId, codeKey(code));
    const reads = manifest.operations
      .filter((op) => {
        const required = (op.inputSchema as { required?: unknown[] } | undefined)?.required;
        return op.sideEffect === "read" && !(Array.isArray(required) && required.length);
      })
      .map((op) => ({ op, key: opKey(op.name, op.version) }))
      .filter((r) => !opts.only || opts.only.has(r.key));
    /** One call: its ids, its error, or why it's left out (`skip`, saying why; `stop`: a stall, nothing more is called). */
    const call = async (op: OperationManifest): Promise<{ ids: Set<string> } | { error: string } | { skip: string; stop?: true }> => {
      try {
        const r = await this.replayCall(manifest, target, { operation: op.name, version: op.version }, opts.via);
        if (!within(r.result, NO_LOSS_MAX_VALUES)) return { skip: `its result has more than ${NO_LOSS_MAX_VALUES.toLocaleString("en-US")} values` };
        return { ids: idsIn(r.result) };
      } catch (e) {
        const details = (e instanceof PlatformError ? e.details : undefined) as { stalled?: boolean; heldUp?: boolean } | undefined;
        const message = (e as Error).message;
        if (details?.stalled) return { skip: "stalled", stop: true };
        if (details?.heldUp) return { skip: "another app held Hewn's apps up while it ran" };
        if (/timed out \(call chain deadline\)$/.test(message)) return { skip: `the reads' ${NO_LOSS_READS_MS / 1000} s were up` };
        if (opts.twice && /read-only: refused/.test(message)) return { skip: "it writes when it reads" };
        return { error: message };
      }
    };
    for (const [i, { op, key }] of reads.entries()) {
      if (stalled.has(key)) {
        await opts.onSkip?.(`${key} left out (it stalled before)`);
        continue;
      }
      if (Date.now() >= opts.until) {
        await opts.onSkip?.(`${reads.slice(i).map((x) => x.key).join(", ")} not called (its reads' ${NO_LOSS_READS_MS / 1000} s were up)`);
        break;
      }
      let r = await call(op);
      if (opts.twice && "ids" in r) {
        const again = Date.now() < opts.until ? await call(op) : { skip: `the reads' ${NO_LOSS_READS_MS / 1000} s were up` };
        r = "ids" in again ? { ids: new Set([...r.ids].filter((x) => again.ids.has(x))) } : again;
      }
      if ("stop" in r && r.stop) {
        const rest = reads.slice(i + 1).map((x) => x.key);
        await opts.onSkip?.(`${key} left out (it worked for more than ${STALL_MS / 1000} seconds without a pause, so Hewn's apps were restarted)${rest.length ? `, and ${rest.join(", ")} not called` : ""}`);
        break;
      }
      if ("skip" in r) {
        await opts.onSkip?.(`${key} left out (${r.skip})`);
        continue;
      }
      // Before the migrations a read that fails has nothing to compare (one that worked is called after, if only to see it still works).
      if (opts.twice && "error" in r) continue;
      out.set(key, r);
    }
    return out;
  }

  /**
   * One sample call (sample/calls.json), through the contract, with nothing granted: the target
   * has no hosts (no network), and other tools and the model refuse. Validation and installs both
   * replay sample data this way. `via`: what a stall names it by ("on sample call 2").
   */
  async replayCall(manifest: CapabilityManifest, target: ExecutionTarget, c: SampleCall, via?: string, sample = false) {
    return this.d.invocation.execute(
      manifest,
      // A sample replay's call has ctx.sample (ABI 2.9), so the tool marks what it writes as sample data.
      sample && abiAtLeast(manifest, "2.9") ? { ...target, caller: { kind: target.caller?.kind ?? "test", id: target.caller?.id ?? "sample", sample: true } } : target,
      { capabilityId: manifest.id, operation: c.operation, operationVersion: c.version, input: c.input ?? {} },
      // Nothing is granted, so a call to another tool fails as any call before the owner's Allow does: `not_allowed`,
      // which a tool can read to show "not yet" rather than an error (spec/apps.md, Sample data).
      async (call) => {
        throw new PlatformError("not_allowed", `sample data can't call other apps (${call.capabilityId})`);
      },
      manifest.requires?.model && abiAtLeast(manifest, "2.2")
        ? async () => {
            throw new PlatformError("forbidden", "sample data can't use the model");
          }
        : undefined,
      via,
    );
  }

  private async runCase(manifest: CapabilityManifest, target: ExecutionTarget, c: TestCase, layouts = new Map<string, Layout>()) {
    const label = `test '${c.name}'`;
    try {
      const declared = manifest.requires?.apps ?? [];
      // A widget's operation is tested as it runs: read-only, read calls only, no model, and its output drawable.
      const op = manifest.operations.find((o) => o.name === c.operation && (c.version === undefined || o.version === c.version));
      // Every widget that shows this operation's result: two may share one (two layouts over the same data).
      const widgets = op && abiAtLeast(manifest, "2.3") ? (manifest.widgets ?? []).filter((w) => w.operation === opKey(op.name, op.version)) : [];
      const [widget] = widgets;
      const mock: CallHandler = async (call) => {
        const key = `${call.capabilityId}/${call.operation}`;
        if (!declared.some((d) => d.id === call.capabilityId && d.operations.includes(call.operation))) {
          throw new PlatformError("forbidden", `${manifest.id} did not declare ${key} in requires.apps`);
        }
        const answers = this.d.grants.answerFor(manifest.id, call.capabilityId);
        if (widget && this.registry.getCapability(answers)?.activeVersion) {
          const [name, v] = call.operation.split("@");
          const callee = this.activeManifest(answers).operations.find((o) => o.name === name && o.version === Number(v));
          if (callee && callee.sideEffect !== "read") throw new PlatformError("forbidden", `widgets are read-only: ${key} is a ${callee.sideEffect} operation`);
        }
        if (!c.calls || !(key in c.calls)) {
          // An optional tool's call with no mock fails as it does while that tool isn't there: the case tests that path.
          if (declared.filter((d) => d.id === call.capabilityId && d.operations.includes(call.operation)).every((d) => d.optional)) throw new PlatformError("not_allowed", `${key} isn't installed, or ${manifest.id} isn't allowed to call it yet`);
          throw new PlatformError("operation_failed", `no mock for ${key} in test case '${c.name}' ("calls")`);
        }
        return c.calls[key];
      };
      const replies = [...(c.model ?? [])];
      const requirement = manifest.requires?.model;
      const fakeModel: ModelHandler | undefined =
        requirement && abiAtLeast(manifest, "2.2") && !widget
          ? async (raw) => {
              const r = inspectRequest(raw, requirement.input?.includes("image") ?? false);
              const next = replies.shift();
              if (!next) throw new PlatformError("operation_failed", `no model reply left in test case '${c.name}' ("model": a list of { "text" } or { "json" } replies)`);
              if ("error" in next) throw new PlatformError("operation_failed", next.error);
              const text = next.text ?? JSON.stringify(next.json ?? null);
              const json = r.schema ? structured(text, r.schema) : next.json;
              return { text, ...(json !== undefined ? { json } : {}), usage: { inputTokens: 0, outputTokens: 0 }, cost: 0, model: "test/fake" };
            }
          : undefined;
      const { result, inserted } = await this.d.invocation.execute(
        manifest,
        { ...target, caller: { kind: "test", id: "validation" }, ...(widget ? { readOnly: true } : {}) },
        { capabilityId: manifest.id, operation: c.operation, operationVersion: c.version, input: c.input },
        mock,
        fakeModel,
        `on ${label}`,
      );
      if (c.expectError) throw new Error(`${label}: expected an error, got ${JSON.stringify(result)}`);
      // A card's output matches a template. A widget the tool draws returns data, which must fill its layout.
      for (const w of widgets) {
        const layout = w.layout ? layouts.get(w.name) : undefined;
        if (layout) {
          try {
            ownViews(layout, result, w.sizes, undefined, abiAtLeast(manifest, "2.9"));
          } catch (e) {
            throw new Error(`${label}: widget ${w.name}: ${(e as Error).message}`);
          }
        }
        const problems = w.layout ? [] : viewErrors(result);
        if (problems.length) throw new Error(`${label}: widget ${w.name} returned something no template can draw: ${problems.join("; ")}`);
      }
      if (c.expect !== undefined && !matches(c.expect, result)) {
        throw new Error(`${label}: expected ${JSON.stringify(c.expect)}, got ${JSON.stringify(result)}`);
      }
      return { result, inserted };
    } catch (e) {
      if (e instanceof PlatformError && c.expectError) return { result: undefined, inserted: [] };
      if (e instanceof PlatformError) {
        // Its details as a tool's author reads them: not what it threw, reached or whether its isolate stopped (fuzz.ts's).
        const shown = e.details && typeof e.details === "object" && !Array.isArray(e.details) ? Object.fromEntries(Object.entries(e.details).filter(([k]) => !["thrown", "reached", "crashed", "neverAnswers"].includes(k))) : e.details;
        throw new Error(`${label}: ${e.code}: ${e.message}${shown && (typeof shown !== "object" || Object.keys(shown).length) ? " " + JSON.stringify(shown) : ""}`);
      }
      throw e;
    }
  }
}

/**
 * Hewn's own check of a call's side effect, whatever the tool's tests expect: an operation that leaves a table with
 * fewer rows (or drops it) and adds none to it deletes, and only one declared `destructive` may (it asks the owner
 * before an agent runs it, and can't be scheduled). Rows are counted per table before and after the call; `inserted`
 * is the tables a statement inserted into during it (the db wrapper's). A table that lost rows but got new ones is a
 * replace (a tag set swapped for a smaller one, delete-then-insert, INSERT OR REPLACE), a normal write. Not caught: an
 * overwrite that keeps the count, or a delete that also inserts into the same table.
 */
function undeclaredDelete(op: OperationManifest, call: { before: Record<string, number>; after: Record<string, number>; inserted: string[] }, label?: string) {
  if (op.sideEffect === "destructive") return;
  const { before, after } = call;
  const added = new Set(call.inserted);
  // Fewer rows, or gone (dropped, even empty).
  const fewer = Object.keys(before).filter((t) => (!(t in after) || after[t] < before[t]) && !added.has(t.toLowerCase()));
  if (fewer.length) throw new Error(`${label ? `${label}: ` : ""}${op.name} leaves ${fewer.join(", ")} with fewer rows and adds none: declare it destructive`);
}

/** Whether `declared` has `host` ("*.example.com": any name under it), as the egress gate reads a tool's hosts. */
const declares = (declared: string[], host: string): boolean => declared.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h));

/** The operation a test case or sample call runs: its version, or the highest. */
const caseOperation = (m: CapabilityManifest, c: { operation: string; version?: number }) =>
  m.operations.filter((o) => o.name === c.operation && (c.version === undefined || o.version === c.version)).sort((a, b) => b.version - a.version)[0];

/**
 * The settings and secrets a candidate's screen runs with where nothing of the owner's is given (the visual check, Try
 * it): the test cases' own, else a placeholder for each it declares.
 */
export function standIns(manifest: CapabilityManifest, cases: TestCase[], word: string): { secrets: Record<string, string>; config: Record<string, string> } {
  return {
    secrets: cases.find((c) => c.secrets)?.secrets ?? Object.fromEntries((manifest.requires?.secrets ?? []).map((x) => [x.name, word])),
    config: cases.find((c) => c.config)?.config ?? Object.fromEntries((manifest.config ?? []).map((x) => [x.name, word])),
  };
}

/** A model handler that refuses, for a candidate that declares the model (ABI 2.2 on); none for one that doesn't. */
export const refusedModel = (manifest: CapabilityManifest, why: string): ModelHandler | undefined =>
  manifest.requires?.model && abiAtLeast(manifest, "2.2")
    ? async () => {
        throw new PlatformError("operation_failed", why);
      }
    : undefined;

export function readCases(files: Files): TestCase[] {
  const raw = files["tests/cases.json"];
  if (!raw) return [];
  const cases = JSON.parse(text(raw));
  if (!Array.isArray(cases)) throw new Error("tests/cases.json must be an array");
  return cases;
}

/** Subset match: every key in `expected` must match in `actual`; "$any" matches any present value. */
export function matches(expected: unknown, actual: unknown): boolean {
  if (expected === "$any") return actual !== undefined;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(e, actual[i]));
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") return false;
    return Object.entries(expected).every(([k, v]) => matches(v, (actual as Record<string, unknown>)[k]));
  }
  return expected === actual;
}

/** A build the owner started (the web client or the CLI): never held, and its log says things as they are (hands.ts). */
export { byOwner };

/**
 * What the owner's one Allow on a held build gives and takes (`BuildReview.allow`): `grants`, exactly what the card names
 * (what's new against the live version; a new tool: all it asks for), and what the version declares for values: its
 * settings and keys (a connection that signs in gets its keys by signing in) and the model it asks for.
 */
const allowOf = (m: CapabilityManifest, grants: string[]): NonNullable<BuildReview["allow"]> => ({
  grants,
  ...(grants.some((g) => optionalGrants(m).has(g)) ? { optional: grants.filter((g) => optionalGrants(m).has(g)) } : {}),
  settings: (m.config ?? []).map((c) => ({ name: c.name, description: c.description, ...(c.suggested !== undefined ? { suggested: c.suggested } : {}) })),
  // An optional key is added later, when the owner chooses; one the sign-in step fills comes by signing in.
  keys: (m.requires?.secrets ?? []).filter((s) => !s.optional && !signInSecrets(m).has(s.name)).map((s) => ({ name: s.name, description: s.description })),
  ...((m.requires?.secrets ?? []).some((s) => !s.optional && signInSecrets(m).has(s.name)) ? { signIn: true as const } : {}),
  // Every secret it declares, when there are two or more: the card names each of them by its key in words among all
  // of them, even one asked for alone (the owner's ruling, 2026-12-26: "Tally secret (Webhook token)").
  ...((m.requires?.secrets ?? []).length > 1 ? { secretNames: (m.requires?.secrets ?? []).map((s) => s.name) } : {}),
  ...(m.requires?.model ? { model: m.requires.model } : {}),
});

/** A new tool held for the owner: everything in it is new. */
const newToolReview = (manifest: CapabilityManifest, contentHash: string, views: Map<string, unknown>): BuildReview => ({ contentHash, connection: isConnection(manifest), newOperations: reviewOps(manifest.operations, views) });

/**
 * What a candidate asks for that the live version doesn't (a new tool: all of it): grants (a host, a key, another
 * tool's operations, a model) and settings, a setting or a key whose description, label or kind changed among them
 * (its words ask the owner for a value). In Auto Mode these wait for the owner; undefined, nothing new.
 */
function asksOf(live: CapabilityManifest | undefined, candidate: CapabilityManifest, asked: string[] = wantedGrants(candidate)): BuildReview["asks"] {
  const had = new Set(live ? wantedGrants(live) : []);
  const grants = asked.filter((g) => !had.has(g));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const hadSettings = new Map((live?.config ?? []).map((c) => [c.name, c]));
  const hadKeys = new Map((live?.requires?.secrets ?? []).map((s) => [s.name, s]));
  const settings = [
    ...(candidate.config ?? []).filter((c) => !hadSettings.has(c.name) || !same(hadSettings.get(c.name), c)).map((c) => c.name),
    // A key whose words changed, or which operations it's given, or whether it's optional (ABI 2.9); and a new optional
    // key, which asks for no grant of its own.
    ...(candidate.requires?.secrets ?? []).filter((s) => (hadKeys.has(s.name) ? !same(hadKeys.get(s.name), s) : !!s.optional)).map((s) => s.name),
  ];
  return grants.length || settings.length ? { grants, settings } : undefined;
}

/** Operations as a review card shows them: what each takes, and what it returned in its first passing test. */
function reviewOps(ops: OperationManifest[], views: Map<string, unknown>): BuildReview["newOperations"] {
  const key = (o: OperationManifest) => opKey(o.name, o.version);
  return ops.map((o) => ({ key: key(o), description: o.description, sideEffect: o.sideEffect, ...(o.hitl ? { hitl: true as const } : {}), inputs: Object.keys((o.inputSchema as { properties?: object }).properties ?? {}), ...(views.has(key(o)) ? { example: shortJson(views.get(key(o))) } : {}) }));
}

const sameBytes = (a?: Uint8Array, b?: Uint8Array) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/** A change held for the owner, as its card shows it: what's new, and everything else that differs from the live version. */
function reviewOf(base: { manifest: CapabilityManifest; files: Files }, candidate: { manifest: CapabilityManifest; files: Files }, contentHash: string, views: Map<string, unknown>, asked: string[] = wantedGrants(candidate.manifest)): BuildReview {
  const key = (o: OperationManifest) => opKey(o.name, o.version);
  const had = new Map(base.manifest.operations.map((o) => [key(o), o]));
  const newOperations = reviewOps(candidate.manifest.operations.filter((o) => !had.has(key(o))), views);
  const ui = (f: Files) => Object.keys(f).filter((p) => p.startsWith("ui/")).sort();
  const uiChanged = JSON.stringify(ui(base.files)) !== JSON.stringify(ui(candidate.files)) || ui(candidate.files).some((p) => !sameBytes(base.files[p], candidate.files[p]));
  const oldMigrations = new Set(migrationsOf(base.files).map((m) => m.name));
  const oldGrants = new Set(wantedGrants(base.manifest));
  const strip = (o: OperationManifest) => JSON.stringify({ description: o.description, inputSchema: o.inputSchema, outputSchema: o.outputSchema });
  const now = new Set(candidate.manifest.operations.map(key));
  return {
    contentHash,
    connection: isConnection(candidate.manifest),
    newOperations,
    changes: {
      ui: uiChanged,
      migrations: migrationsOf(candidate.files).map((m) => m.name).filter((n) => !oldMigrations.has(n)),
      newGrants: asked.filter((g) => !oldGrants.has(g)),
      changedOperations: candidate.manifest.operations.filter((o) => had.has(key(o)) && strip(had.get(key(o))!) !== strip(o)).map(key),
      removedOperations: [...had.keys()].filter((k) => !now.has(k)),
    },
  };
}

/** A value as indented JSON, cut to a readable size (long arrays to their first items). */
function shortJson(v: unknown, max = 1200): string {
  const trim = (x: unknown, depth: number): unknown => {
    if (Array.isArray(x)) return [...x.slice(0, 3).map((y) => trim(y, depth + 1)), ...(x.length > 3 ? [`… ${x.length - 3} more`] : [])];
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, depth > 3 ? "…" : trim(y, depth + 1)]));
    return typeof x === "string" && x.length > 120 ? `${x.slice(0, 120)}…` : x;
  };
  const out = JSON.stringify(trim(v, 0), null, 2) ?? "null";
  return out.length > max ? `${out.slice(0, max)}\n…` : out;
}

/**
 * Where a build's tool came from: only an install from a file (builder "bundle", which only the
 * owner's install makes) says, never what an agent put in its request.
 */
function installedFrom(build: BuildRow): ToolSource | undefined {
  return build.builder === "bundle" ? (build.request as { source?: ToolSource }).source : undefined;
}

/** A tool's declared settings and secrets, by name: validation's calls read them through getters (ExecutionTarget.watch). */
const watchOf = (m: CapabilityManifest) => ({ config: (m.config ?? []).map((c) => c.name), secrets: (m.requires?.secrets ?? []).map((s) => s.name) });

/** A read's ids for the no-loss check, or the error it failed with. */
type ReadIds = { ids: Set<string> } | { error: string };

/** Whether a result holds at most `max` values (any depth), counted no further than `max`. */
export function within(v: unknown, max: number): boolean {
  let left = max;
  const walk = (x: unknown): boolean => {
    if (--left < 0) return false;
    if (Array.isArray(x)) return x.every(walk);
    if (x && typeof x === "object") return Object.values(x).every(walk);
    return true;
  };
  return walk(v);
}

/** Every `id` in a result (any depth), as strings: the records a read returned; at most NO_LOSS_MAX_IDS. */
export function idsIn(v: unknown, out = new Set<string>()): Set<string> {
  if (out.size >= NO_LOSS_MAX_IDS) return out;
  if (Array.isArray(v)) for (const x of v) idsIn(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      if (k === "id" && (typeof x === "string" || typeof x === "number")) {
        if (out.size < NO_LOSS_MAX_IDS) out.add(String(x));
      } else idsIn(x, out);
    }
  return out;
}

/** A message with its list under it, as validation reports a failure. */
const listed = (msg: string, problems: string[]) => (problems.length ? `${msg}:\n  - ${problems.join("\n  - ")}` : msg);
/** "1 problem", "3 problems". */
const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/**
 * Where a check's renders go: a builder's `screenshots/` (the four shown too); for a client, the four
 * as images (`four`, a long page's further parts named but left out) or all of them (`all`); or nowhere.
 */
export type ShotsShown = "files" | "four" | "all" | "none";

/** What the text says of the renders: `images`, the top of each; `parts`, the rest of a long page. */
function shotsText(images: string[], parts: string[], shown: ShotsShown): string {
  if (shown === "none") return "rendered and measured, the screenshots left out (screenshots: false).";
  const where = shown === "files" ? `attached, and in ${images.map((n) => `screenshots/${n}.png`).join(", ")}.` : `attached (${images.join(", ")}).`;
  const rest = !parts.length
    ? ""
    : shown === "files"
      ? ` A long page shows its top part; the rest is in ${parts.map((n) => `screenshots/${n}.png`).join(", ")} (top to bottom): open those to see it.`
      : shown === "all"
        ? ` A long page shows its top part; the rest follows it (${parts.join(", ")}, top to bottom).`
        : ` A long page shows its top part; the rest (${parts.join(", ")}, top to bottom) is left out: check again with screenshots: "all" to see it.`;
  return `${where}${rest} Open every one and fix what looks broken, cramped, cut off or unreadable.`;
}

/** An advisory in a line: "tiny-dep (<1.0.1): Prototype pollution (high, https://…)". */
const advisoryWords = (a: Advisory) => `${a.name}${a.range ? ` (${a.range})` : ""}${a.through?.length ? `, through ${a.through.slice(0, 3).join(", ")}` : ""}: ${a.title} (${a.severity}${a.url ? `, ${a.url}` : ""})`;

/** A build's log line (and a check's part) for the names from before 0.5.0 a manifest a person wrote still uses. REMOVED IN 0.6.0. */
const OLD_NAMES_STEP = "old names: ";

/** A warning in one line: "secret-scan: a long random string (src/data.ts:12)". */
export const warningText = (w: CheckWarning) => `${w.check}: ${w.message}${w.file ? ` (${w.file}${w.line ? `:${w.line}` : ""})` : ""}`;

/**
 * What a builder reads back from its check. `images`: the renders' names; `passed`: the steps that
 * passed; `ui`: whether its UI should have rendered (unknown when validation stopped early);
 * `sampled`: whether the renders show the sample data; `parts`: the rest of a long page; `shown`:
 * where the renders are.
 */
function checkText(c: { failures: string[]; warnings: CheckWarning[]; defects: string[]; images: string[]; parts: string[]; passed: string[]; ui: boolean | undefined; sampled: boolean; shown: ShotsShown; oldNames?: string }): string {
  const { failures, warnings, defects, images, parts, passed, ui, sampled, shown, oldNames } = c;
  const list = (lines: string[]) => lines.map((l) => `- ${l.replace(/ \(screenshot attached[^)]*\)/, "")}`).join("\n");
  const skipped = passed.find((l) => /visual check skipped/.test(l));
  return [
    failures.length ? `FAIL: ${counted(failures.length, "problem")}. Fix ${failures.length === 1 ? "it" : "them"}, then check again.` : `PASS: validation would accept this.${warnings.length || defects.length || (images.length && shown !== "none") ? " Look at what follows before you stop." : ""}`,
    failures.length ? `What failed:\n${list(failures)}` : "",
    warnings.length ? `Warnings (they don't fail it; the owner sees each one on the build, so fix what you can):\n${list(warnings.map(warningText))}` : "",
    defects.length ? `Measured on the UI (fix these too: on the phone first, keep it working from 375 px up):\n${list(defects)}` : "",
    oldNames ? `Names to change before Hewn 0.6.0 (they work until then):\n${list([oldNames])}` : "",
    images.length
      ? `Your UI ${sampled ? "filled with your sample data" : "empty (there's no sample/calls.json to fill it)"}, at 1280 and 390 px wide, light and dark: ${shotsText(images, parts, shown)}`
      : ui === false
        ? ""
        : `No screenshots: the UI wasn't rendered${skipped ? ` (${skipped})` : ui === undefined ? " (fix the failures first)" : ""}.`,
    passed.length ? `What passed:\n${list(passed)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A widget's line with ", with its dates at their widest" after its label and what follows the label before its colon. */
function widestLine(e: string, label: string | undefined): string {
  const start = label ? e.indexOf(label) + label.length : -1;
  const colon = start >= 0 ? e.indexOf(":", start) : -1;
  return colon < 0 ? e : `${e.slice(0, colon)}, with its dates at their widest${e.slice(colon)}`;
}

/**
 * The operations (their names) this change takes HITL off: `live` has every version of it marked hitl, and `next` has
 * a version of it without the mark (a published operation keeps its mark, so that's a new version). One whose unmarked
 * version is already live, or one removed altogether, isn't one: this change takes nothing off it.
 */
export function hitlTakenOff(live: CapabilityManifest | undefined, next: CapabilityManifest): string[] {
  if (!live) return [];
  const unmarkedLive = new Set(live.operations.filter((o) => !o.deprecated && !actsInOwnersName(live, o)).map((o) => o.name));
  const marked = new Set(live.operations.filter((o) => actsInOwnersName(live, o) && !unmarkedLive.has(o.name)).map((o) => o.name));
  const off = next.operations.filter((o) => marked.has(o.name) && !o.deprecated && !actsInOwnersName(next, o)).map((o) => o.name);
  return [...new Set(off)];
}
