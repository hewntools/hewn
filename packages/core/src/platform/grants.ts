// SPDX-License-Identifier: AGPL-3.0-or-later
// Authority: whether a capability is ready, the grants it asks for and the owner approves, its
// secrets and config, delegated agents, and the owner's confirmation of agents' destructive calls.
import type { AgentDetails, ApprovalMode, PendingRequest } from "../agents.ts";
import { type Agent, requireOwner, requireScope, type Scope } from "../auth.ts";
import type { Deadline } from "../deadline.ts";
import { PlatformError } from "../errors.ts";
import { SECRET_CHARS } from "../abi.ts";
import { secretsRefusal } from "../secrets.ts";
import { grantAsKept, requiredApps } from "../manifest-names.ts";
import { abiOf, abiUnsupported, actsInOwnersName, type CapabilityManifest, confirmWords, connectOperation, type SecretStep, signInSecrets, isConnection, modelGrant, opKey } from "../manifest.ts";
import { resolveModel } from "../models.ts";
import type { Confirmation, ConfirmationRoot, GrantKind } from "../registry.ts";
import { randomToken, sha256 } from "../sha256.ts";
import { hostReachable, privateHost } from "../hosts.ts";
import type { BuildView } from "./builds.ts";
import { Domain, madeByOfficial } from "./context.ts";

/** What stands between a capability and being usable. Only the user can resolve it. */
export interface Readiness {
  ready: boolean;
  missingSecrets: string[];
  /** Declared config (non-secret settings) the owner hasn't filled in. */
  missingConfig: string[];
  pendingGrants: string[];
  /**
   * Pending grants for another tool's operations that the manifest marks optional (ABI 2.9), among pendingGrants: asked
   * for once that tool offers them, but the capability is ready without them. Missing when there are none.
   */
  optionalGrants?: string[];
  /** Pending grants the owner said no to for this version (Deny): nothing asks for them again until a new version. */
  declinedGrants?: string[];
  /**
   * Set when what the owner said no to is all that stands in the way (nothing else is missing):
   * nothing asks the owner about it (Home, the Inbox), and agents' access requests are refused.
   */
  onlySaidNo?: boolean;
  /** Declared callee operations that don't exist (callee missing, archived, or lacks that op@version); an optional one isn't listed. */
  missingDependencies: string[];
  /**
   * What it asks for that can't be allowed yet, since the thing it names isn't there (Grants.notThereYet): another app's
   * operation while that app isn't installed. Not in pendingGrants: it is asked for once the thing is there. Missing when
   * there are none.
   */
  waitingGrants?: string[];
  /**
   * The tools among missingDependencies that aren't installed, as against one installed without the operation. Each
   * with its name while Hewn still has it (null once it never had it), and `deleted` while it's among the deleted apps
   * (the owner restores it, its data with it), `connection` when it's one ("Telegram connection"). The web client adds
   * `official` (it's in Official Apps, to install from there), and the name, kind and `icon` from there. `answeredBy`: the
   * deleted copy that answered under another id ("telegram-2"), the one to name and restore. Missing when there are none.
   */
  notInstalled?: { id: string; name: string | null; deleted?: true; connection?: true; official?: boolean; icon?: { hue: number | null; saturation: number | null; glyph: [number, number][] | null }; answeredBy?: string }[];
  /**
   * The tools it works with but doesn't need (optional) that were deleted while it was allowed to call them, as
   * `notInstalled` names them: the deleted copy that answers (`answeredBy`), restored the same way. One it was never
   * allowed to call, or one removed for good, isn't here: nothing it does waits on it. Missing when there are none.
   */
  optionalGone?: { id: string; name: string | null; deleted: true; connection?: true; answeredBy?: string }[];
  /** Set when the active version needs a newer Hewn ABI than this Hewn has (e.g. after a downgrade). */
  unsupportedAbi?: string;
  /** Set when requires.model can't run yet (no model for the tier, no key, no known price …). */
  missingModel?: string;
  /** Set when a pinned model was retired: the platform's suggested successor, if it knows one. */
  retiredModel?: { model: string; successor?: string };
  /** Set while Hewn has it suspended (it kept Hewn's tools from responding): nothing runs it until the owner resumes it. */
  suspended?: { at: string; reason: string };
  /** For agents: what to ask the user to do. */
  userAction?: string;
}

export class Grants extends Domain {
  /** Late allows' runs going now, by the agent's call they run (lateKey). */
  private readonly lateRuns = new Map<string, Promise<LateRun>>();

  /** A late allow's run of this agent's call, while it goes: the agent's call again waits for it (invocation.ts). */
  lateRun(agentId: string, capabilityId: string, operation: string, inputHash: string): Promise<LateRun> | undefined {
    return this.lateRuns.get(lateKey(agentId, capabilityId, operation, inputHash));
  }

  /**
   * `viewer`: who is told, when not the owner. It is told nothing of another tool it can't see: whether that tool is
   * there, which of its operations are missing, which grants to it are asked for or said no to. What holds the tool back
   * is reckoned on everything all the same.
   */
  readiness(capabilityId: string, viewer?: Agent): Readiness {
    const sees = (callee: string) => !viewer || viewer.kind === "user" || this.canSee(viewer, callee);
    const shownGrant = (g: string) => !g.startsWith("capability:") || sees(this.answerFor(capabilityId, calleeOf(g)[0]));
    const manifest = this.activeManifest(capabilityId);
    const req = manifest.requires ?? {};
    const granted = this.granted(capabilityId);
    // Another tool's operation the manifest marks optional is asked for only once that tool offers it, and never holds it back.
    const optional = optionalGrants(manifest);
    const asked = askedGrants(manifest, (id, op) => this.offersTo(capabilityId, id, op)).filter((g) => !granted.has(g));
    // Another app that isn't there yet has nothing to allow (notThereYet): its ask waits, and is asked for once it's
    // there. A site whose setting names none stays asked: the screens ask for the address.
    const waitingGrants = asked.filter((g) => g.startsWith("capability:") && this.notThereYet(capabilityId, g));
    const pendingGrants = asked.filter((g) => !waitingGrants.includes(g));
    const optionalPending = pendingGrants.filter((g) => optional.has(g));
    const required = pendingGrants.filter((g) => !optional.has(g));
    const declined = pendingGrants.length ? this.registry.declinedGrants(capabilityId, this.registry.getCapability(capabilityId)!.activeVersion!) : new Set<string>();
    const declinedGrants = pendingGrants.filter((g) => declined.has(g));
    const requiredDeclined = required.filter((g) => declined.has(g));
    // An optional secret (ABI 2.9) never holds it back: it's added when the owner chooses.
    const missingSecrets = (req.secrets ?? []).filter((s) => !s.optional).map((s) => s.name).filter((n) => this.secrets.get(capabilityId, n) === undefined);
    const config = this.registry.config(capabilityId);
    // A value a host is derived from must name a host (it may predate the host declaration).
    const hostConfig = new Set((req.hosts ?? []).filter((h) => h.startsWith("config:")).map((h) => h.slice(7)));
    const missingConfig = (manifest.config ?? []).map((c) => c.name).filter((n) => config[n] === undefined || (hostConfig.has(n) && !hostOf(config[n])));
    const missingDependencies = (req.apps ?? []).filter((c) => !c.optional).flatMap((c) => c.operations.filter((op) => !this.offersTo(capabilityId, c.id, op)).map((op) => `${c.id}/${op}`));
    const unsupportedAbi = abiUnsupported(abiOf(manifest));
    const missingModel = req.model ? this.platform.modelProblem(req.model) : undefined;
    const suspended = this.platform.suspension(capabilityId);
    const ready = !required.length && !missingSecrets.length && !missingConfig.length && !missingDependencies.length && !unsupportedAbi && !missingModel && !suspended;
    const onlySaidNo = requiredDeclined.length > 0 && requiredDeclined.length === required.length && !missingSecrets.length && !missingConfig.length && !missingDependencies.length && !unsupportedAbi && !missingModel && !suspended;
    const shownPending = pendingGrants.filter(shownGrant);
    const shownOptional = optionalPending.filter(shownGrant);
    const shownDeclined = declinedGrants.filter(shownGrant);
    const shownSaidNo = requiredDeclined.filter(shownGrant);
    const shownMissing = missingDependencies.filter((d) => sees(d.split("/")[0]));
    const goneOf = (id: string) => {
      const row = this.registry.getCapability(this.answerFor(capabilityId, id));
      if (row?.activeVersion && !row.archivedAt) return [];
      // The deleted one that answered ("telegram-2", an Official tool installed again under another id) is the one
      // named and restored (`answeredBy`), not an older copy, or one removed for good, under the id it names. A viewer
      // that can't see that copy is told nothing of it (its name, that it's deleted, its kind): only what the id it
      // names says.
      const answered = row?.archivedAt && (row.id === id || sees(row.id)) ? row : undefined;
      const had = answered ?? this.registry.getCapability(id);
      const connection = !!had?.activeVersion && (() => { try { return isConnection(this.activeManifest(had.id)); } catch { return false; } })();
      return [{ id, name: had?.displayName ?? had?.name ?? null, ...(had?.archivedAt ? { deleted: true as const } : {}), ...(connection ? { connection: true as const } : {}), ...(had && had.id !== id && sees(had.id) ? { answeredBy: had.id } : {}) }];
    };
    const notInstalled = [...new Set(shownMissing.map((d) => d.split("/")[0]))].flatMap(goneOf);
    // Optional ones: deleted, and once allowed (a grant to it, as answerFor finds the copy it was for).
    const allowed = new Set(this.registry.capabilityGrants(capabilityId).map((g) => calleeOf(g.grant)[0]));
    const optionalGone = [...new Set((req.apps ?? []).filter((c) => c.optional && allowed.has(c.id) && sees(c.id)).map((c) => c.id))]
      .flatMap(goneOf)
      .filter((t): t is typeof t & { deleted: true } => !!t.deleted);
    return {
      ready,
      missingSecrets,
      missingConfig,
      pendingGrants: shownPending,
      ...(waitingGrants.filter(shownGrant).length ? { waitingGrants: waitingGrants.filter(shownGrant) } : {}),
      ...(shownOptional.length ? { optionalGrants: shownOptional } : {}),
      ...(shownDeclined.length ? { declinedGrants: shownDeclined } : {}),
      ...(onlySaidNo ? { onlySaidNo } : {}),
      missingDependencies: shownMissing,
      ...(notInstalled.length ? { notInstalled } : {}),
      ...(optionalGone.length ? { optionalGone } : {}),
      ...(unsupportedAbi ? { unsupportedAbi } : {}),
      ...(missingModel ? { missingModel } : {}),
      ...(req.model?.model && this.platform.retiredModel(req.model.model) ? { retiredModel: { model: req.model.model, ...this.platform.retiredModel(req.model.model) } } : {}),
      ...(suspended ? { suspended } : {}),
      ...(ready
        ? {}
        : {
            userAction: suspended
              ? `Hewn suspended it: ${suspended.reason}. It runs again once the owner resumes it in the Hewn web client (or with hewn resume ${capabilityId}), best after a fix.`
              : unsupportedAbi
              ? `It ${unsupportedAbi}: upgrade Hewn, or roll it back to a version this Hewn can run.`
              : missingModel && !required.length
              ? `It needs a model: ${missingModel}. The owner sets that up under Settings › AI › Models in the Hewn web client.`
              : missingDependencies.length && notInstalled.length && shownMissing.length === missingDependencies.length && shownMissing.every((d) => notInstalled.some((t) => t.id === d.split("/")[0]))
              ? `It needs ${notInstalled.map((t) => t.name ?? t.id).join(", ")}, which ${notInstalled.length > 1 ? "aren't" : "isn't"} installed: ${notInstalled.every((t) => t.deleted) ? "the owner restores what it needs from the deleted apps in the Hewn web client" : notInstalled.some((t) => t.deleted) ? "the owner restores the deleted ones in the Hewn web client and installs the others from Official Apps, and one that isn't there needs a change to this app" : "the owner installs what it needs from Official Apps in the Hewn web client, and one that isn't there needs a change to this app"}.`
              : missingDependencies.length
              ? `It depends on operations that no longer exist${shownMissing.length ? ` (${shownMissing.join(", ")})` : ""}; it needs a change.`
              : missingSecrets.length && missingSecrets.every((n) => signInSecrets(manifest).has(n)) && !required.length && !missingConfig.length
                ? `Needs the owner to sign in to the service (never in an agent): Connections in the Hewn web client.`
                : onlySaidNo
                ? `The owner said no to ${[...shownSaidNo, ...(shownSaidNo.length < requiredDeclined.length ? ["what it asks of apps you can't see"] : [])].join(", ")} for this version. It won't run until they allow it in the Hewn web client, or a change makes it work without it. Don't request access again.`
                : `Needs authorization by the owner (never paste secrets into an agent): open it in the Hewn web client. You can file a request with apps_request_access.`,
          }),
    };
  }

  /**
   * The tool that answers when another names `capabilityId` in requires.capabilities: the one of that id while it's
   * live; else the owner's live tool installed from Official Tools as that one under another id ("Todoist 2", from
   * when a deleted Todoist held the id), the oldest if there are more; else `capabilityId` as it is. Only Official
   * Tools count: a tool's file or link can say it is any tool. Grants keep naming `capabilityId`, as the manifest does.
   */
  standIn(capabilityId: string): string {
    const cap = this.registry.getCapability(capabilityId);
    if (cap?.activeVersion && !cap.archivedAt) return capabilityId;
    const same = this.registry.listActiveCapabilities().filter((c) => c.source?.from === "hub" && c.source.id === capabilityId);
    return same.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0]?.id ?? capabilityId;
  }

  /**
   * The tool that answers `caller`'s calls to `target`: the one its grants to `target` were last approved for, while
   * that one is live, else standIn(target). A deleted original brought back doesn't take the calls back unasked.
   * When nothing live answers, the deleted one that would (deletedAnswer): it's named, restored and allowed as itself,
   * so what was allowed for it still counts once it's back.
   */
  answerFor(caller: string, target: string): string {
    for (const g of this.registry.capabilityGrants(caller)) {
      if (calleeOf(g.grant)[0] !== target) continue;
      const bound = g.answeredBy ?? target;
      const cap = this.registry.getCapability(bound);
      if (cap?.activeVersion && !cap.archivedAt) return bound;
    }
    const stand = this.standIn(target);
    const live = this.registry.getCapability(stand);
    return live?.activeVersion && !live.archivedAt ? stand : (this.deletedAnswer(caller, target) ?? stand);
  }

  /**
   * The deleted tool that answered `caller`'s calls to `target`: the one its grants were last approved for, else the
   * one deleted last among `target` and the Official tool installed under another id ("telegram-2"). Undefined when none
   * is in the deleted apps.
   */
  private deletedAnswer(caller: string, target: string): string | undefined {
    const deleted = (id: string) => {
      const cap = this.registry.getCapability(id);
      return !!cap?.activeVersion && !!cap.archivedAt;
    };
    const last = (ids: string[]) =>
      ids.map((id) => this.registry.getCapability(id)!).sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "") || a.id.localeCompare(b.id))[0]?.id;
    // Grants bound to more than one deleted copy: the one deleted last, as below.
    const bound = [...new Set(this.registry.capabilityGrants(caller).filter((g) => calleeOf(g.grant)[0] === target).map((g) => g.answeredBy ?? target))].filter(deleted);
    if (bound.length) return last(bound);
    return last(this.registry.listArchivedCapabilities().filter((c) => c.activeVersion && (c.id === target || (c.source?.from === "hub" && c.source.id === target))).map((c) => c.id));
  }

  /**
   * What `capabilityId` is allowed ("host:…", "capability:id/op@v"…). A grant to call another tool counts only while the
   * tool it was approved for is the one that answers (answerFor): one approved for a Notion the owner deleted doesn't
   * carry over to the Notion installed since, which may be signed in to another account. The owner is asked again.
   * A site from a setting ("host:config:NAME") counts only while the setting names a host: an Allow given before any site
   * was named covers none, so the site waits on its row once one is (kept from before 0.5.1 too, read the same way).
   */
  granted(capabilityId: string): Set<string> {
    const all = this.registry.grants(capabilityId);
    for (const g of this.registry.capabilityGrants(capabilityId)) {
      const [target] = calleeOf(g.grant);
      if ((g.answeredBy ?? target) !== this.answerFor(capabilityId, target)) all.delete(g.grant);
    }
    const config = this.registry.config(capabilityId);
    for (const g of all) if (g.startsWith("host:config:") && !hostOf(config[g.slice(12)] ?? "")) all.delete(g);
    return all;
  }

  /**
   * The setting a site grant comes from ("host:config:NAME" gives NAME), while that setting names no host. An Allow for
   * it would cover no site (granted), so none is given (notThereYet). Undefined for any other grant, and once the
   * setting names a host.
   */
  unnamedSite(capabilityId: string, grant: string): string | undefined {
    if (!grant.startsWith("host:config:")) return undefined;
    const name = grant.slice(12);
    return hostOf(this.registry.config(capabilityId)[name] ?? "") ? undefined : name;
  }

  /** The tool a grant is approved for, as the registry keeps it: null when it's the one the grant names. */
  answeredBy(capabilityId: string, grant: string): string | null {
    if (!grant.startsWith("capability:")) return null;
    const [target] = calleeOf(grant);
    const answers = this.answerFor(capabilityId, target);
    return answers === target ? null : answers;
  }

  /**
   * Why an ask can't be allowed yet, when the thing it names isn't there: an Allow counts only for what was there when
   * it was given. Every way to allow (approve-all, approve-one, an update's Allow card, a quick change's Allow) asks
   * this first. Undefined: it can be allowed.
   * - A site from a setting that names no host yet (unnamedSite): it stays among what's asked (pendingGrants), and the
   *   screens ask for the address first.
   * - Another app's operation, while no app under that id has ever been live here (a deleted one still counts as there:
   *   it's named, restored and allowed as itself): it waits (waitingGrants), and the registry refuses such a grant too.
   */
  notThereYet(capabilityId: string, grant: string): string | undefined {
    const unnamed = this.unnamedSite(capabilityId, grant);
    if (unnamed) return `${unnamed} names no site yet, so set the address first and then allow the site it names`;
    if (!grant.startsWith("capability:")) return undefined;
    const [target] = calleeOf(grant);
    if (this.registry.getCapability(this.answerFor(capabilityId, target))?.activeVersion) return undefined;
    return `${target} isn't installed, so there's nothing to answer until it is.`;
  }

  /**
   * The owner allows what they saw: the one rule for an Allow of everything (approve-all, an update's Allow card). Of
   * `asked`, what can be allowed now (notThereYet) and was shown as something to allow: in `shown`, the grants the screen
   * listed. Without a list (an older client), an ask to another app that went live here after `since`, when the ask was
   * made, is left asked: the owner saw it as "isn't installed", or not at all.
   */
  allowableNow(capabilityId: string, asked: string[], shown: string[] | undefined, since: string): string[] {
    const seen = shown && new Set(shown.map((g) => grantAsKept(g))); // app: as capability: through 0.5.x (REMOVED IN 0.6.0, manifest-names.ts)
    return asked.filter((g) => !this.notThereYet(capabilityId, g) && (seen ? seen.has(g) : !this.liveSince(capabilityId, g, since)));
  }

  /** What it asks that could be allowed now, not said no to: after an Allow of everything, what it didn't give (not shown). */
  leftAsked(capabilityId: string): string[] {
    const r = this.readiness(capabilityId);
    return r.pendingGrants.filter((g) => !this.notThereYet(capabilityId, g) && !(r.declinedGrants ?? []).includes(g));
  }

  /** Whether `grant` asks to call an app that first went live here after `since`. */
  private liveSince(capabilityId: string, grant: string, since: string): boolean {
    if (!grant.startsWith("capability:")) return false;
    const first = this.registry.firstLive(this.answerFor(capabilityId, calleeOf(grant)[0]));
    return !!first && first > since;
  }

  /** Whether the tool that answers for `capabilityId` (standIn), live, offers `name@version`. */
  offers(capabilityId: string, opRef: string): boolean {
    return this.offeredBy(this.standIn(capabilityId), opRef);
  }

  /** Whether the tool that answers `caller`'s calls to `target` (answerFor) offers `name@version`. */
  offersTo(caller: string, target: string, opRef: string): boolean {
    return this.offeredBy(this.answerFor(caller, target), opRef);
  }

  /** Whether the active, non-archived capability `id` itself offers `name@version`. */
  private offeredBy(id: string, opRef: string): boolean {
    const cap = this.registry.getCapability(id);
    if (!cap?.activeVersion || cap.archivedAt) return false;
    const [name, v] = opRef.split("@");
    return this.activeManifest(id).operations.some((o) => o.name === name && o.version === Number(v));
  }

  /** What the platform knows still uses `capabilityId`'s `op@N`: capabilities that declare it, schedules that run it. */
  operationUsers(capabilityId: string, key: string): string[] {
    const caps = this.usedBy(capabilityId).filter((u) => u.operations.includes(key)).map((u) => u.id);
    const schedules = this.schedules.list(capabilityId).filter((s) => opKey(s.operation, s.operationVersion) === key).map((s) => `schedule ${s.id}`);
    return [...caps, ...schedules];
  }

  /** Capabilities whose active version calls this one (for "Used by" and delete warnings). */
  usedBy(capabilityId: string): { id: string; name: string; operations: string[] }[] {
    return this.registry
      .listActiveCapabilities()
      .map((c) => ({ c, ops: (this.activeManifest(c.id).requires?.apps ?? []).filter((d) => d.id !== c.id && this.answerFor(c.id, d.id) === capabilityId).flatMap((d) => d.operations) }))
      .filter((x) => x.ops.length)
      .map(({ c, ops }) => ({ id: c.id, name: c.displayName ?? c.name, operations: [...new Set(ops)] }));
  }

  /**
   * Everything the active version asks for, shaped for an authorization screen
   * ("Weekly Review wants to: read Running Log list_runs@1 …").
   */
  authorization(capabilityId: string) {
    const manifest = this.activeManifest(capabilityId);
    const req = manifest.requires ?? {};
    const granted = this.granted(capabilityId);
    const items: { grant: string; kind: "capability" | "host" | "secret" | "model"; approved: boolean; label: string; sideEffect?: string; /** the tool answering is deleted: sideEffect is what it did */ missing?: true; hitl?: boolean; target?: string; description?: string; steps?: SecretStep[]; afterSave?: string; secretLabel?: string; signIn?: boolean; set?: boolean; host?: string | null; optional?: boolean; setAt?: string | null }[] = [];
    // Optional as optionalGrants has it: an operation also named in an entry without "optional" is needed.
    const optional = optionalGrants(manifest);
    for (const c of req.apps ?? []) {
      // The tool that answers its calls to this one (answerFor): an Official tool installed under another id is named and linked as itself.
      const answers = this.answerFor(capabilityId, c.id);
      const callee = this.registry.getCapability(answers);
      const calleeName = callee?.displayName ?? callee?.name ?? c.id;
      for (const op of c.operations) {
        // An optional tool that isn't there (or lacks the operation) has nothing to allow yet; one already allowed stays
        // listed, so the owner can see it and revoke it while that tool is gone.
        if (c.optional && !this.offersTo(capabilityId, c.id, op) && !granted.has(`capability:${c.id}/${op}`)) continue;
        const [name, v] = op.split("@");
        // A deleted tool (answerFor gives it while nothing live answers) still says what the operation does, so its row
        // asks the same as once it's back: `missing` marks it isn't there now.
        const offered = this.offersTo(capabilityId, c.id, op);
        const m = offered || (callee?.activeVersion && callee.archivedAt) ? this.activeManifest(answers).operations.find((o) => o.name === name && o.version === Number(v)) : undefined;
        items.push({
          grant: `capability:${c.id}/${op}`,
          kind: "capability",
          approved: granted.has(`capability:${c.id}/${op}`),
          label: `${m?.sideEffect === "read" ? "read" : m?.sideEffect ?? "use"} ${calleeName}: ${op}`,
          sideEffect: m?.sideEffect ?? "missing",
          ...(offered ? {} : { missing: true as const }),
          ...(m?.hitl ? { hitl: true } : {}),
          target: answers,
          description: m?.description ?? "(not available)",
          ...(optional.has(`capability:${c.id}/${op}`) ? { optional: true } : {}),
        });
      }
    }
    const values = this.registry.config(capabilityId);
    for (const h of req.hosts ?? []) {
      const derived = h.startsWith("config:") ? h.slice(7) : undefined;
      const host = derived ? (hostOf(values[derived] ?? "") ?? null) : h;
      const label = derived ? `connect to the host in ${derived} (${host ?? "not set yet"})` : `connect to ${hostWords(h)}`;
      const about = derived ? manifest.config?.find((c) => c.name === derived)?.description : undefined;
      items.push({ grant: `host:${h}`, kind: "host", approved: granted.has(`host:${h}`), label, host, ...(about ? { description: about } : {}) });
    }
    // When each was last set (#674: "Set 12 Dec" on a connection's page), never its value; null for one never set here.
    const setAt = req.secrets?.length ? this.registry.secretsSetAt(capabilityId) : new Map<string, string>();
    const signIn = signInSecrets(manifest);
    for (const s of req.secrets ?? []) {
      // An optional secret (ABI 2.9) is nothing to allow: the owner adds it on the connection's page, when they choose.
      items.push({ grant: `secret:${s.name}`, kind: "secret", approved: granted.has(`secret:${s.name}`), label: `use secret ${s.name}`, description: s.description, ...(s.steps ? { steps: s.steps } : {}), ...(s.afterSave ? { afterSave: s.afterSave } : {}), ...(s.optional ? { optional: true } : {}), ...(signIn.has(s.name) ? { signIn: true } : {}), set: this.secrets.get(capabilityId, s.name) !== undefined, setAt: setAt.get(s.name) ?? null });
    }
    if (req.model) {
      const g = modelGrant(req.model);
      const r = resolveModel(req.model, this.platform.modelSettings_());
      const images = req.model.input?.includes("image") ? ", with images" : "";
      const label = req.model.tier ? `use a ${req.model.tier} model${images} (${"model" in r ? r.model : "not set yet"})` : `use ${req.model.model}${images}`;
      items.push({ grant: g, kind: "model", approved: granted.has(g), label, description: "Spends from your model budget (Settings › AI › Models)" });
    }
    const config = (manifest.config ?? []).map((c) => ({ name: c.name, description: c.description, value: values[c.name] ?? null, ...(c.suggested !== undefined ? { suggested: c.suggested } : {}) }));
    return { items, config, requests: this.registry.accessRequests(capabilityId) };
  }

  /** Agents may ask the owner for access on a capability's behalf; only the owner can approve. */
  requestAccess(agent: Agent, capabilityId: string, note: string) {
    requireScope(agent, "invoke", "create", "modify");
    this.visibleActive(agent, capabilityId);
    // The owner already answered: what they said no to is all it lacks.
    const status = this.readiness(capabilityId, agent);
    if (status.onlySaidNo) throw new PlatformError("forbidden", status.userAction!);
    this.registry.addAccessRequest(capabilityId, agent.id, note.slice(0, 500));
    this.registry.addGrantEvent(capabilityId, "request", this.readiness(capabilityId).pendingGrants.join(", "), agent.id);
    this.logger(`${agent.id} requests access for ${capabilityId}: ${note.slice(0, 120)}`);
    return { ...this.readiness(capabilityId, agent), requested: true };
  }

  /**
   * Approve everything the active version requests that the owner was shown (owner only, allowableNow): `shown`, the
   * grants the screen listed to allow. Returns what was newly approved.
   */
  approveGrants(owner: Agent, capabilityId: string, shown?: unknown): string[] {
    requireOwner(owner);
    const by = owner.id;
    const list = Array.isArray(shown) ? shown.filter((g): g is string => typeof g === "string") : undefined;
    const active = this.registry.getCapability(capabilityId)?.activeVersion;
    const since = (active && this.registry.getVersion(capabilityId, active)?.createdAt) || new Date().toISOString();
    const pendingGrants = this.allowableNow(capabilityId, this.readiness(capabilityId).pendingGrants, list, since);
    for (const g of pendingGrants) {
      const [kind, ...rest] = g.split(":");
      this.registry.approveGrant(capabilityId, kind as GrantKind, rest.join(":"), by, this.answeredBy(capabilityId, g));
      this.registry.clearDecline(capabilityId, g);
      this.registry.addGrantEvent(capabilityId, "approve", g, by);
    }
    if (pendingGrants.length) this.logger(`grants approved for ${capabilityId} by ${by}: ${pendingGrants.join(", ")}`);
    this.registry.clearAccessRequests(capabilityId);
    return pendingGrants;
  }

  /** Approve one requested grant (owner only), e.g. "host:api.example.com". Must be one the active version asks for. */
  approveGrant(owner: Agent, capabilityId: string, grant: string) {
    requireOwner(owner);
    grant = grantAsKept(grant); // app: as capability: through 0.5.x (REMOVED IN 0.6.0, manifest-names.ts)
    const { pendingGrants, waitingGrants } = this.readiness(capabilityId);
    const asked = pendingGrants.includes(grant) || !!waitingGrants?.includes(grant);
    const notThere = asked ? this.notThereYet(capabilityId, grant) : undefined;
    if (notThere) throw new PlatformError("invalid_request", notThere);
    if (!asked) throw new PlatformError("invalid_request", `${capabilityId} doesn't request '${grant}' (or it's already approved)`);
    const [kind, ...rest] = grant.split(":");
    this.registry.approveGrant(capabilityId, kind as GrantKind, rest.join(":"), owner.id, this.answeredBy(capabilityId, grant));
    this.registry.clearDecline(capabilityId, grant);
    this.registry.addGrantEvent(capabilityId, "approve", grant, owner.id);
    this.logger(`grant ${grant} approved for ${capabilityId} by ${owner.id}`);
    const after = this.readiness(capabilityId);
    // What's left is only optional (it runs without it), or only what the owner said no to: agents' requests are answered.
    if (after.pendingGrants.length === (after.optionalGrants?.length ?? 0) || after.onlySaidNo) this.registry.clearAccessRequests(capabilityId);
  }

  /**
   * Say no to one grant the active version asks for (owner only, Deny). It stays unapproved, so the
   * tool stays not ready, but nothing asks for it again (Home, Inbox, agents' access requests) until
   * a new version; Authorize still allows it any time.
   */
  declineGrant(owner: Agent, capabilityId: string, grant: string) {
    requireOwner(owner);
    grant = grantAsKept(grant); // app: as capability: through 0.5.x (REMOVED IN 0.6.0, manifest-names.ts)
    // A secret is set or not: there's nothing to say no to (Revoke or `hewn secrets rm` removes one).
    if (!/^(host|capability|model):./.test(grant)) throw new PlatformError("invalid_request", `only a host, another app's operation or a model can be declined, not '${grant}'`);
    const { pendingGrants, waitingGrants } = this.readiness(capabilityId);
    const notThere = waitingGrants?.includes(grant) ? this.notThereYet(capabilityId, grant) : undefined;
    if (notThere) throw new PlatformError("invalid_request", notThere);
    if (!pendingGrants.includes(grant)) throw new PlatformError("invalid_request", `${capabilityId} doesn't request '${grant}' (or it's already approved)`);
    this.registry.declineGrant(capabilityId, grant, this.registry.getCapability(capabilityId)!.activeVersion!, owner.id);
    this.registry.addGrantEvent(capabilityId, "decline", grant, owner.id);
    this.logger(`grant ${grant} declined for ${capabilityId} by ${owner.id}`);
    // Agents' requests are answered once what the owner said no to is all it lacks.
    if (this.readiness(capabilityId).onlySaidNo) this.registry.clearAccessRequests(capabilityId);
  }

  /** Revoke one approved grant ("secret:NAME" / "host:x"), owner only. The capability goes not ready. */
  revokeGrant(owner: Agent, capabilityId: string, grant: string) {
    requireOwner(owner);
    grant = grantAsKept(grant); // app: as capability: through 0.5.x (REMOVED IN 0.6.0, manifest-names.ts)
    const [kind, ...rest] = grant.split(":");
    if (kind !== "secret" && kind !== "host" && kind !== "capability" && kind !== "model") throw new PlatformError("invalid_request", `bad grant '${grant}'`);
    this.registry.revokeGrant(capabilityId, kind, rest.join(":"));
    this.registry.addGrantEvent(capabilityId, "revoke", grant, owner.id);
    this.logger(`grant ${grant} revoked for ${capabilityId} by ${owner.id}`);
  }

  /** The hosts a tool's calls run with now (as invocation resolves them). */
  private reachable(capabilityId: string): string[] {
    return resolveHosts(this.activeManifest(capabilityId), this.registry.config(capabilityId));
  }

  /** The owner's day now ("2026-12-14"), in their time zone: a blocked site's count is for it. */
  private today(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: this.platform.timezone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  /** The host's word: a live tool's fetch to `host` was blocked (it's not among the sites it may reach). Counted for Info. */
  noteBlockedSite(capabilityId: string, host: string) {
    if (!this.registry.getCapability(capabilityId)) return;
    // One it may reach was refused only where it ran with no hosts (its sample data replayed): not a blocked site.
    if (hostReachable(host.toLowerCase(), this.reachable(capabilityId))) return;
    this.registry.noteBlockedSite(capabilityId, host.toLowerCase(), this.today(), BLOCKED_SITES_KEPT);
  }

  /** The sites a tool tried and Hewn blocked (owner only), with how often today: Info's rows, each with Allow and Ignore. */
  blockedSites(owner: Agent, capabilityId: string): { host: string; today: number; lastAt: string; allowable: boolean }[] {
    requireOwner(owner);
    const today = this.today();
    // A site it can reach now (allowed since, declared by a newer version, or the host a setting now names) isn't blocked.
    const reachable = this.reachable(capabilityId);
    return this.registry
      .blockedSites(capabilityId)
      .filter((s) => !hostReachable(s.host, reachable))
      .map((s) => ({ host: s.host, today: s.day === today ? s.count : 0, lastAt: s.lastAt, allowable: allowableSite(s.host) }));
  }

  /**
   * Allow (owner only): a new version of the tool, its manifest alone changed, that declares `host` among the hosts it
   * reaches, its ask approved as it goes live: a declared host like any other, in its version history, kept by later versions as
   * any declared host is. One site by name: never a bare `*`, a pattern, an address or a name on the owner's network.
   */
  async allowSite(owner: Agent, capabilityId: string, host: string): Promise<BuildView> {
    requireOwner(owner);
    if (!this.registry.getCapability(capabilityId)?.activeVersion) throw new PlatformError("not_found", `no app ${capabilityId}`);
    const site = host.trim().toLowerCase();
    if (!allowableSite(site)) throw new PlatformError("invalid_request", site.includes("*") ? `'${site}' isn't one site: Allow adds one site by its name, never a pattern like *` : `'${site}' isn't a site's name on the internet`);
    // Allow is on a blocked row: a site this tool tried and can't reach now (as Info lists them), not any host (asking
    // for one is a change to the tool).
    if (hostReachable(site, this.reachable(capabilityId))) throw new PlatformError("invalid_request", `${capabilityId} can reach ${site} already`);
    if (!this.registry.blockedSites(capabilityId).some((b) => b.host === site)) throw new PlatformError("invalid_request", `${capabilityId} hasn't tried to reach ${site}: Allow is for a site it tried and Hewn blocked`);
    // The build, answered at once (the web client waits for it, as for a model change): its promotion approves the host
    // and puts the row away.
    return this.d.builds.siteOnlyModify(owner, capabilityId, site);
  }

  /** Ignore (owner only): the blocked site's row is put away, and stays away however often the tool tries again. */
  ignoreSite(owner: Agent, capabilityId: string, host: string) {
    requireOwner(owner);
    if (!this.registry.getCapability(capabilityId)) throw new PlatformError("not_found", `no app ${capabilityId}`);
    this.registry.dropBlockedSite(capabilityId, host.trim().toLowerCase(), true);
  }

  /**
   * Removing a connection's secret disconnects the account: the capabilities granted to call it
   * lose those grants too, so signing in again later doesn't quietly restore them (the owner
   * approves each again).
   */
  deleteSecret(owner: Agent, capabilityId: string, name: string) {
    requireOwner(owner);
    this.secrets.delete(capabilityId, name);
    this.d.connections.forgetHealth(capabilityId);
    this.registry.addAuthorityEvent({ actor: owner.id, action: "secret_removed", subject: name, capabilityId });
    this.logger(`secret ${name} removed for ${capabilityId} by ${owner.id}`);
    const manifest = this.activeManifest(capabilityId);
    if (!isConnection(manifest)) return;
    // An optional secret (ABI 2.9) gone leaves the connection connected: what uses it says it's missing.
    if (manifest.requires?.secrets?.find((s) => s.name === name)?.optional) return;
    for (const [holder, grant] of this.registry.grantsTo(capabilityId)) {
      this.registry.revokeGrant(holder, "capability", grant.slice("capability:".length));
      this.registry.addGrantEvent(holder, "revoke", grant, owner.id);
      this.logger(`grant ${grant} revoked for ${holder}: ${capabilityId} was disconnected`);
    }
  }

  /** Delegated agents (owner only). */
  agents(owner: Agent): AgentDetails[] {
    requireOwner(owner);
    // A deleted tool an agent was switched off for isn't named; restored, it stays off.
    const there = new Set(this.registry.listActiveCapabilities().map((c) => c.id));
    return this.agentStore.list().map((a) => ({ ...a, except: a.except.filter((id) => there.has(id)) }));
  }

  updateAgent(owner: Agent, id: string, change: { scopes?: Scope[]; capabilities?: "*" | string[]; approvalMode?: ApprovalMode } | "revoke") {
    requireOwner(owner);
    const before = change !== "revoke" && change.approvalMode ? this.agentStore.approvalMode(id) : undefined;
    this.agentStore.update(id, change);
    if (change === "revoke") this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_revoked", subject: id });
    else {
      if (change.scopes) this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_scopes", subject: id, detail: change.scopes.join(" ") });
      if (change.capabilities) this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_capabilities", subject: id, detail: change.capabilities === "*" ? "*" : change.capabilities.join(" ") });
      if (change.approvalMode && change.approvalMode !== before) this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_approval_mode", subject: id, detail: change.approvalMode });
    }
    const what = change === "revoke" ? "revoked" : [change.scopes && `scopes set to ${change.scopes.join(", ") || "none"}`, change.capabilities && `capabilities set to ${change.capabilities === "*" ? "all" : change.capabilities.join(", ") || "none"}`, change.approvalMode && `approval mode ${change.approvalMode}`].filter(Boolean).join(", ");
    this.logger(`agent ${id} ${what} by ${owner.id}`);
  }

  /** Agents waiting for the owner's approval (OAuth authorization requests). */
  pendingAgents(owner: Agent): PendingRequest[] {
    requireOwner(owner);
    return this.agentStore.pending();
  }

  decideAgent(owner: Agent, requestId: string, d: { approve: false } | { approve: true; name?: string; scopes?: Scope[]; capabilities?: "*" | string[]; approvalMode?: ApprovalMode }): { agentId?: string } {
    requireOwner(owner);
    const request = this.agentStore.pending().find((p) => p.id === requestId);
    // The mode it has now: a reconnect keeps its own, a new agent starts as "wait". Logged only when the sheet changed it.
    const before = d.approve && d.approvalMode ? (request?.current?.approvalMode ?? "wait") : undefined;
    const r = this.agentStore.decide(requestId, d);
    if (d.approve) {
      const agent = this.agentStore.list().find((a) => a.id === r.agentId);
      if (d.approvalMode && d.approvalMode !== before) this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_approval_mode", subject: r.agentId!, detail: d.approvalMode });
      this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_connected", subject: r.agentId!, detail: `${agent?.scopes.join(" ") ?? ""}${agent && agent.capabilities !== "*" ? ` · only ${agent.capabilities.join(" ")}` : ""}${request?.via === "tunnel" ? " · via tunnel" : ""}` });
    } else this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_declined", subject: request?.clientName ?? "agent" });
    this.logger(d.approve ? `agent ${r.agentId} approved (${(d.scopes ?? []).join(", ") || "requested scopes"}) by ${owner.id}` : `agent connection request declined by ${owner.id}`);
    return r;
  }

  /** The agents that can use a tool, and those that can't (owner only): each by its default, or as the owner switched it here. */
  capabilityAgents(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    return this.agentStore.forTool(capabilityId, (id) => madeByOfficial(this.registry, id) === id);
  }

  /**
   * Switch one agent on or off for a tool (owner only), over its default: one that sees every tool
   * can be kept off this one, one limited to some can be given it. Its open sessions see it at once.
   */
  setCapabilityAgent(owner: Agent, capabilityId: string, agentId: string, canUse: boolean) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    if (typeof canUse !== "boolean") throw new PlatformError("invalid_request", "canUse must be true or false");
    this.agentStore.setTool(agentId, capabilityId, canUse);
    this.registry.addAuthorityEvent({ actor: owner.id, action: "agent_tool", subject: agentId, capabilityId, detail: canUse ? "on" : "off" });
    this.logger(`agent ${agentId} ${canUse ? "can use" : "can no longer use"} ${capabilityId} (by ${owner.id})`);
    return this.agentStore.forTool(capabilityId, (id) => madeByOfficial(this.registry, id) === id).find((a) => a.id === agentId)!;
  }

  /** Secrets stored under another key (a backup from another machine): they count as not set until set again. */
  unreadableSecrets(owner: Agent): { capabilityId: string; name: string }[] {
    requireOwner(owner);
    return (this.secrets.unreadable?.() ?? []).map((k) => ({ capabilityId: k.slice(0, k.indexOf("/")), name: k.slice(k.indexOf("/") + 1) }));
  }

  /** Store a secret the active version declares (owner only). Values never pass through agents. */
  setSecret(owner: Agent, capabilityId: string, name: string, value: string) {
    requireOwner(owner);
    const declared = (this.activeManifest(capabilityId).requires?.secrets ?? []).some((s) => s.name === name);
    if (!declared) throw new PlatformError("invalid_request", `${capabilityId} does not declare secret ${name}`);
    if (value.length > SECRET_CHARS) throw new PlatformError("invalid_request", `${name} is too long: a secret is at most ${SECRET_CHARS} characters`);
    const stored = this.everyStoredSecret(capabilityId);
    const refused = secretsRefusal(Object.values(stored), Object.values({ ...stored, [name]: value }));
    if (refused) throw new PlatformError("invalid_request", `${name} would take ${capabilityId}'s stored secrets to ${refused}`);
    this.secrets.set(capabilityId, name, value);
    this.d.connections.forgetHealth(capabilityId);
    this.registry.addAuthorityEvent({ actor: owner.id, action: "secret_set", subject: name, capabilityId });
    this.logger(`secret ${name} set for ${capabilityId}`);
  }

  /**
   * Set a value for declared config (owner only). Config is not secret: agents never set it, but
   * it may be shown and exported. A value a host is derived from must name a host.
   * An Allow for a site that comes from a setting covers the site it named (the owner, 2027-01-01): a value that names
   * another host takes it off, and the site waits for Allow again. Same host, another path or scheme: it stays.
   * Returns the grants it took off, the ones that now wait for Allow after a change of site (those, or one already
   * waiting), and the host the value names (for a host setting).
   */
  setConfig(owner: Agent, capabilityId: string, name: string, value: string): { revoked: string[]; waits: string[]; host?: string } {
    requireOwner(owner);
    const m = this.activeManifest(capabilityId);
    if (!(m.config ?? []).some((c) => c.name === name)) throw new PlatformError("invalid_request", `${capabilityId} does not declare config ${name}`);
    const clean = value.trim();
    if (!clean || clean.length > 2000) throw new PlatformError("invalid_request", `${name} must be 1–2000 characters`);
    if ((m.requires?.hosts ?? []).includes(`config:${name}`) && !hostOf(clean)) throw new PlatformError("invalid_request", `${name} must be a URL or host name (its host is what ${capabilityId} may connect to)`);
    const { revoked, changed, before, host } = this.writeConfig(owner.id, capabilityId, name, clean, (m.requires?.hosts ?? []).includes(`config:${name}`));
    // The site that now waits for Allow after a change from another site: just taken off, or waiting since an earlier
    // save (a second address typed before Allow). A first value with nothing allowed asks nothing here: the page's head
    // and the Allowed to row ask for it.
    const grant = `host:config:${name}`;
    const waits = changed && (revoked.length > 0 || !!before) && !this.registry.grants(capabilityId).has(grant) ? [grant] : [];
    return { revoked, waits, ...(host ? { host } : {}) };
  }

  /**
   * The one write of a setting's value (Grants.setConfig, and an update's Allow card through Builds.allowWith): no other
   * code calls registry.setConfig. For a setting a host comes from (`hostSetting`), a value whose host is new or
   * changed (from none too) takes the stored Allow for it off, since it covered the host it named when given, or none.
   * The owner's no to it goes too: a no to one site isn't a no to another. Same host, another path or scheme: both
   * stay. The trail records the host, not the value. Returns what it took off, and the host before and now.
   */
  writeConfig(by: string, capabilityId: string, name: string, clean: string, hostSetting: boolean): { revoked: string[]; changed: boolean; before?: string; host?: string } {
    const before = hostSetting ? hostOf(this.registry.config(capabilityId)[name] ?? "") : undefined;
    this.registry.setConfig(capabilityId, name, clean, by);
    this.d.connections.forgetHealth(capabilityId);
    const host = hostSetting ? hostOf(clean) : undefined;
    this.registry.addAuthorityEvent({ actor: by, action: "config_set", subject: name, capabilityId, detail: host ? `host ${host}` : `${clean.length} characters` });
    this.logger(`config ${name} set for ${capabilityId} by ${by}`);
    const grant = `host:config:${name}`;
    const changed = !!host && before !== host;
    if (changed) this.registry.clearDecline(capabilityId, grant);
    const revoked = changed && this.registry.grants(capabilityId).has(grant) ? [grant] : [];
    for (const g of revoked) {
      this.registry.revokeGrant(capabilityId, "host", g.slice(5));
      this.registry.addGrantEvent(capabilityId, "revoke", g, by);
      this.logger(`grant ${g} revoked for ${capabilityId}: ${name} names ${host} now${before ? `, not ${before}` : ""}`);
    }
    return { revoked, changed, ...(before ? { before } : {}), ...(host ? { host } : {}) };
  }

  // ---------- confirmations: agents' destructive calls, and hitl calls the owner didn't start ----------

  /**
   * An agent's call to a destructive operation, and a hitl call (ABI 2.9) whose chain the owner didn't start, runs
   * only once the owner confirms exactly that call (same caller, operation and input, reached the same way: `via`). It
   * waits a while for the decision; if none comes, it fails with awaiting_confirmation and stays on the owner's list.
   * A destructive call goes through when called again with the same input after the owner confirms. `ended`: a call
   * stops waiting once the agent's call it's in is answered. A hitl call keeps
   * the agent's own call it was reached in (`root`): an allow after the agent stopped waiting runs that call, and its
   * result waits for the agent's next call with the same input. A rejection is reported once.
   * The wait ends CONFIRM_RESERVE_MS before the call chain's deadline, so the agent gets
   * awaiting_confirmation (and what to do) rather than the chain's plain timeout, and a call
   * confirmed in time has that long to run.
   */
  async confirmDestructive(agent: Agent, capabilityId: string, operation: string, input: unknown, via: string[] = [], deadline?: Deadline, root?: ConfirmationRoot, code?: string, ended?: Promise<void>): Promise<string> {
    const hash = sha256(JSON.stringify(input));
    const route = via.join(" → ");
    const existing = this.registry.findConfirmation(agent.id, capabilityId, operation, hash, route, root);
    const take = (c: Confirmation): string => {
      if (c.status === "approved") {
        this.registry.setConfirmation(c.id, "used");
        // A yes kept for a late allow's run is for the code the owner was asked about: an app the run reaches that
        // changed since doesn't run on it.
        if (c.root && c.codeHash && code && c.codeHash !== code) {
          const cap = this.registry.getCapability(capabilityId);
          throw new PlatformError("conflict", `${cap?.displayName ?? cap?.name ?? capabilityId} changed after the call was asked for, so it wasn't run`);
        }
        return c.id;
      }
      this.registry.setConfirmation(c.id, "reported");
      throw new PlatformError("forbidden", `the owner rejected ${capabilityId}/${operation} with this input`);
    };
    if (existing && existing.status !== "pending") return take(existing);
    let id = existing?.id;
    if (!id) {
      if (this.registry.pendingConfirmations().length >= 50) throw new PlatformError("conflict", "too many calls are waiting for the owner's confirmation");
      id = randomToken(12);
      // root: a late allow runs the agent's own call it was reached in (a hitl call's).
      this.registry.addConfirmation({ id, agentId: agent.id, capabilityId, operation, inputHash: hash, input, route, ...(root ? { root } : {}), ...(code ? { code } : {}) });
      this.logger(`${agent.id} asks to run ${this.waitWords(capabilityId, operation)} ${capabilityId}/${operation}${via.length ? ` (through ${via.join(" → ")})` : ""}: waiting for the owner`);
    }
    const decided = await new Promise<boolean>((resolve) => {
      const wait = Math.max(0, Math.min(this.platform.confirmWaitMs, (deadline?.remaining() ?? Infinity) - CONFIRM_RESERVE_MS));
      // on/off with the same function (once wraps it, which off can't find): a call that stopped waiting leaves nothing
      // listening, which is how a late allow knows to run the call itself.
      const timer = setTimeout(() => (this.events.off(`confirm:${id}`, done), resolve(false)), wait);
      const done = () => (clearTimeout(timer), this.events.off(`confirm:${id}`, done), resolve(true));
      this.events.on(`confirm:${id}`, done);
      // The agent's call it's part of was answered (another of its calls stopped waiting first): this one stops waiting
      // too, so an allow now is a late one, run once (decideConfirmation), never inside a call that's over.
      ended?.then(() => (clearTimeout(timer), this.events.off(`confirm:${id}`, done), resolve(false)));
    });
    const c = this.registry.getConfirmation(id)!;
    if (decided && c.status !== "pending") return take(c);
    const through = via.length ? ` (reached through ${via.join(" → ")})` : "";
    // A hitl call the owner allows after this is run by that allow, once: a call again with the same input gets its result.
    const then = this.waitingHitl(capabilityId, operation) && c.root
      ? `Tell them; once they allow it, it runs then. Call it again with the same input within ${KEPT_RESULT_MS / 60_000} minutes of their yes to get its result, once, on the same code. After that, a call is a new ask: first read apps_logs (appId "${c.root.capabilityId}", confirmationId "${id}"), and call again only if it shows no run.`
      : "Tell them; once they confirm, call it again with the same input.";
    throw new PlatformError("awaiting_confirmation", `${capabilityId}/${operation}${through} is ${this.waitWords(capabilityId, operation)}: the owner must confirm it in Hewn first. ${then}`, { confirmationId: id });
  }

  /** What a waiting call is, by its operation's kind: "destructive", or "acting in the owner's name (HITL)". */
  private waitWords(capabilityId: string, operation: string) {
    return this.waitingHitl(capabilityId, operation) ? "acting in the owner's name (HITL)" : "destructive";
  }

  private waitingOperation(capabilityId: string, operation: string) {
    const [name, v] = operation.split("@");
    if (!this.registry.getCapability(capabilityId)?.activeVersion) return undefined;
    return this.activeManifest(capabilityId).operations.find((o) => o.name === name && o.version === Number(v));
  }

  /** Whether the waiting call acts in the owner's name: hitl, or deprecated for a hitl operation (actsInOwnersName). */
  private waitingHitl(capabilityId: string, operation: string): boolean {
    const op = this.waitingOperation(capabilityId, operation);
    return !!op && actsInOwnersName(this.activeManifest(capabilityId), op);
  }

  /**
   * Calls waiting for the owner (owner only): agents' destructive calls, and hitl calls the owner didn't start. Each
   * with its operation's kind, whether it is hitl, and the confirm words for it (`confirmWords`), from the
   * record, never a page.
   */
  confirmations(owner: Agent): (Confirmation & { sideEffect: string | null; hitl: boolean; confirm: ReturnType<typeof confirmWords> | null; description: string | null })[] {
    requireOwner(owner);
    return this.registry.pendingConfirmations().map((c) => {
      const op = this.waitingOperation(c.capabilityId, c.operation);
      return { ...c, sideEffect: op?.sideEffect ?? null, hitl: this.waitingHitl(c.capabilityId, c.operation), confirm: op ? confirmWords(op, c.input) : null, description: op?.description ?? null };
    });
  }

  /**
   * Allow all N: several waiting calls of one operation from one agent, allowed at once. Each
   * stays its own confirmation (and its own line on the authority trail); never across agents,
   * tools or operations.
   */
  approveConfirmations(owner: Agent, ids: string[]) {
    requireOwner(owner);
    const calls = [...new Set(ids)].map((id) => this.registry.getConfirmation(id));
    if (!calls.length || calls.some((c) => !c || c.status !== "pending")) throw new PlatformError("not_found", "no such call waiting for confirmation");
    const [first] = calls as Confirmation[];
    if (calls.some((c) => c!.agentId !== first.agentId || c!.capabilityId !== first.capabilityId || c!.operation !== first.operation)) throw new PlatformError("invalid_request", "allowing several calls at once is for one agent's calls of one operation");
    // A hitl call (ABI 2.9) is allowed one at a time: each yes is for the one call, and the input, the owner saw.
    if (calls.length > 1 && this.waitingHitl(first.capabilityId, first.operation)) throw new PlatformError("invalid_request", "hitl calls are allowed one at a time");
    // A late allow (decideConfirmation's `ran`) is the one call's own: one by itself here runs, and its result is given.
    if (calls.length === 1) {
      const { ran } = this.decideConfirmation(owner, first.id, true);
      return ran ? ran.then((r) => ({ ok: true as const, approved: 1, ran: r })) : { ok: true as const, approved: 1 };
    }
    for (const c of calls) this.decideConfirmation(owner, c!.id, true);
    return { ok: true as const, approved: calls.length };
  }

  /**
   * The owner's answer to a waiting call. A hitl call (ABI 2.9) whose caller stopped waiting is run by the allow itself,
   * once: the agent's own call it was reached in, with the input the owner saw, only on the code it was asked for (the
   * owner's ruling, 2026-12-28), with any hitl call inside it on this one yes (#845). `ran` gives its result or why it
   * failed, and the result waits for the agent's next call with the same input. Any other allowed call runs when its
   * caller calls again with the same input.
   */
  decideConfirmation(owner: Agent, id: string, approve: boolean): { ok: true; ran?: Promise<LateRun> } {
    requireOwner(owner);
    const c = this.registry.getConfirmation(id);
    if (!c || c.status !== "pending") throw new PlatformError("not_found", "no such call waiting for confirmation");
    // Late: nobody waits for it now, and it was kept for a late allow (a hitl call, with the agent's call it was reached
    // in). One the agent made itself runs on this yes, spent here; one reached through another app is taken by that call
    // when the run reaches it.
    const late = approve && !this.events.has(`confirm:${id}`) && !!c.root;
    this.registry.setConfirmation(id, approve ? (late && !c.route ? "used" : "approved") : "rejected");
    this.registry.addAuthorityEvent({ actor: owner.id, action: approve ? "destructive_confirmed" : "destructive_rejected", subject: c.agentId, capabilityId: c.capabilityId, detail: c.operation });
    this.logger(`${approve ? "confirmed" : "rejected"} ${c.agentId}'s ${c.capabilityId}/${c.operation} (by ${owner.id})${late ? ", run now" : ""}`);
    if (late) {
      // While it runs, the agent's call again with the same input waits for it (lateRun), rather than asking again.
      const key = lateKey(c.agentId, c.root!.capabilityId, c.root!.operation, c.root!.inputHash);
      // A run of that agent's call is going already (another of its calls allowed late): that run takes this yes when
      // it reaches this call, so no second run starts (it would repeat what the first already ran). A yes it doesn't
      // reach isn't left for another call to take.
      // If that run ends without reaching this call, this yes gets a run of its own (what the first ran gives its result,
      // findDone).
      const going = this.lateRuns.get(key);
      const ran: Promise<LateRun> = going
        ? going.then((first) => {
            if (this.registry.getConfirmation(id)?.status === "approved") return this.runAllowed(owner, c);
            return first.error ? first : { ...first, call: { capabilityId: c.capabilityId, operation: c.operation } };
          })
        : this.runAllowed(owner, c);
      this.lateRuns.set(key, ran);
      void ran.finally(() => {
        if (this.lateRuns.get(key) === ran) this.lateRuns.delete(key);
      });
      return { ok: true, ran };
    }
    this.events.emit(`confirm:${id}`);
    return { ok: true };
  }

  /**
   * A late allow's run (see decideConfirmation): the agent's own call the waiting call was reached in, as it would have
   * run on an allow in time (the owner's yes for the waiting call, on the code it was asked for, and for any hitl call
   * after it in the chain; any other call that waits is asked for as the agent's would be), with the waiting call's id
   * in the tool's log. Its result is kept for the agent's next call with the same input. Never throws.
   */
  private async runAllowed(owner: Agent, c: Confirmation): Promise<LateRun> {
    const root = c.root!;
    try {
      const cap = this.registry.getCapability(root.capabilityId);
      if (!cap?.activeVersion || cap.archivedAt) throw new PlatformError("not_found", `${cap?.displayName ?? cap?.name ?? root.capabilityId} isn't installed now, so the call wasn't run`);
      const code = (await this.loadVersion(root.capabilityId, cap.activeVersion)).code.hash;
      if (code !== root.code) throw new PlatformError("conflict", `${cap.displayName ?? cap.name} changed after the call was asked for, so it wasn't run`);
      const agent = this.agentStore.get(c.agentId);
      if (!agent) throw new PlatformError("not_found", `the agent that asked isn't connected now, so the call wasn't run`);
      const [name, v] = root.operation.split("@");
      // expectCode: the code checked here is the code that runs, even if a version goes live in between. The yes is
      // passed in for a call the agent made itself; one reached through another app takes its record when reached.
      const out = await this.d.invocation.invoke(agent, { capabilityId: root.capabilityId, operation: name, operationVersion: Number(v), input: root.input }, [agent.id], undefined, { expectCode: root.code, ...(c.route ? {} : { confirmed: { op: c.operation, code: root.code } }), confirmationId: c.id });
      // A call reached through another app that this run didn't reach: the yes isn't left for another call to take, and
      // what ran is the agent's call it was in.
      const reached = !c.route || this.registry.getConfirmation(c.id)?.status !== "approved";
      this.registry.keepRanResult(c.id, out.result);
      return { result: out.result, call: reached ? { capabilityId: c.capabilityId, operation: c.operation } : { capabilityId: root.capabilityId, operation: root.operation } };
    } catch (e) {
      // Not reached: the yes isn't left for another call to take.
      if (this.registry.getConfirmation(c.id)?.status === "approved") this.registry.setConfirmation(c.id, "used");
      const error = { code: e instanceof PlatformError ? e.code : "operation_failed", message: e instanceof Error ? e.message : String(e) };
      // One refused before it ran leaves no call in Activity: Hewn's log has it.
      if (error.code === "not_found" || error.code === "conflict") this.logger(`${c.agentId}'s ${c.capabilityId}/${c.operation}, allowed after it stopped waiting, wasn't run: ${error.message}`);
      if (error.code === "awaiting_confirmation") {
        this.logger(`${c.agentId}'s ${c.capabilityId}/${c.operation}, allowed after it stopped waiting, ran and stopped at a call that waits for the owner`);
        const id = (e as PlatformError).details && ((e as PlatformError).details as { confirmationId?: unknown }).confirmationId;
        const w = typeof id === "string" ? this.registry.getConfirmation(id) : undefined;
        if (w?.status === "pending") return { error, waiting: { id: w.id, capabilityId: w.capabilityId, operation: w.operation } };
      }
      return { error };
    }
  }
}

/**
 * How a late allow's run went: its result and the call that ran (the one the owner allowed, or the agent's call it was
 * in, when the run didn't reach it), or why it failed. `waiting`: it stopped at a call of its own that waits for
 * the owner (a destructive call further down), the one the owner answers now.
 */
export type LateRun = { result?: unknown; call?: { capabilityId: string; operation: string }; error?: { code: string; message: string }; waiting?: { id: string; capabilityId: string; operation: string } };

const lateKey = (agentId: string, capabilityId: string, operation: string, inputHash: string) => JSON.stringify([agentId, capabilityId, operation, inputHash]);

/** How long a late allow's result waits for the agent's call again, from the owner's yes (#845). */
export const KEPT_RESULT_MS = 30 * 60_000;

/** How long before the call chain's deadline an agent's wait for the owner ends (see confirmDestructive). */
export const CONFIRM_RESERVE_MS = 5_000;

/** A declared host as the owner reads it: "*.example.com" is any site ending in .example.com. */
export const hostWords = (h: string) => (h.startsWith("*.") ? `any site ending in ${h.slice(1)}` : h);

/** The host name in a URL or bare host ("https://example.com/blog" → "example.com"), if valid. */
export function hostOf(value: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return /^[a-z0-9.-]+$/.test(host) && host.includes(".") ? host : undefined;
}

/** Hosts a call may reach: declared hosts, with "config:NAME" replaced by the host in that value. */
export function resolveHosts(m: CapabilityManifest, config: Record<string, string>): string[] {
  return (m.requires?.hosts ?? []).flatMap((h) => {
    if (!h.startsWith("config:")) return [h];
    const host = hostOf(config[h.slice(7)] ?? "");
    return host ? [host] : [];
  });
}

/**
 * A site Allow can add: one host name on the public internet, never a pattern (a bare `*`, `*.x`), anything cut short
 * ("…"), or a name on the owner's own network (`localhost`, `*.local`, one word), which tools can't reach anyway.
 */
export const allowableSite = (host: string) => !privateHost(host) && host.length <= 253 && /^(?=.*[a-z])[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(host) && !host.split(".").some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"));

/** How many blocked sites Hewn keeps for a tool (Info's rows): one past them isn't kept. */
export const BLOCKED_SITES_KEPT = 20;

/** The grants for another tool's operations that a manifest marks optional (ABI 2.9): it is ready without them. */
export function optionalGrants(manifest: CapabilityManifest): Set<string> {
  // Either name: a manifest as written reaches these too (requiredApps, manifest-names.ts).
  // REMOVED IN 0.6.0: requiredApps(m) becomes m.requires?.apps ?? [] (manifest-names.ts); the line stays.
  const grants = (optional: boolean) => requiredApps(manifest).filter((c) => !!c.optional === optional).flatMap((c) => c.operations.map((op) => `capability:${c.id}/${op}`));
  // One also declared without "optional" is needed.
  const needed = new Set(grants(false));
  return new Set(grants(true).filter((g) => !needed.has(g)));
}

/** What a manifest asks the owner for now: every grant it wants, but an optional tool's operation only once that tool offers it. */
export function askedGrants(manifest: CapabilityManifest, offers: (capabilityId: string, op: string) => boolean): string[] {
  const optional = optionalGrants(manifest);
  return [...new Set(wantedGrants(manifest))].filter((g) => !optional.has(g) || offers(...calleeOf(g)));
}

/** The tool and its operation in a grant "capability:id/op@v". */
const calleeOf = (grant: string): [string, string] => {
  const [id, op] = grant.slice("capability:".length).split("/");
  return [id, op];
};

/** Every grant a manifest asks for ("secret:NAME", "host:…", "capability:id/op@v", "model:…"). */
export function wantedGrants(manifest: CapabilityManifest): string[] {
  const req = manifest.requires ?? {};
  return [
    // An optional secret (ABI 2.9) is never asked for: the owner adds it when they choose.
    ...(req.secrets ?? []).filter((s) => !s.optional).map((s) => `secret:${s.name}`),
    ...(req.hosts ?? []).map((h) => `host:${h}`),
    // REMOVED IN 0.6.0: requiredApps(m) becomes m.requires?.apps ?? [] (manifest-names.ts); the line stays.
    ...requiredApps(manifest).flatMap((c) => c.operations.map((op) => `capability:${c.id}/${op}`)),
    ...(req.model ? [modelGrant(req.model)] : []),
  ];
}
