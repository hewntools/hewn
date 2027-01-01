// SPDX-License-Identifier: AGPL-3.0-or-later
// Invocation: an operation run through its contract, with the call chain's checks (scope, cycles, depth,
// deadline, readiness, declared calls, the owner's confirmation), stored secrets kept in, and the call log.
import { type Agent, requireOwner, requireScope } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import { Deadline, deadlineOf } from "../deadline.ts";
import { capEntries, capError, capLines, consoleLines, ERROR_CHARS, ISOLATE_CHARS, MAX_TAIL, RAW_CHARS, SECRET_CHARS, SECRET_NEEDLES } from "../abi.ts";
import { secretNeedles, secretsRefusal } from "../secrets.ts";
import { abiAtLeast, actsInOwnersName, type CapabilityManifest, compileSchema, connectOperation, type OperationManifest, opKey, schemaErrors, secretFor } from "../manifest.ts";
import type { ModelHandler } from "../models.ts";
import type { CallHandler, ExecutionTarget } from "../ports.ts";
import { CONFIRM_RESERVE_MS, KEPT_RESULT_MS, type Readiness, resolveHosts } from "./grants.ts";
import { Domain } from "./context.ts";
import { codeKey } from "./stalls.ts";
import { localOf } from "../local.ts";
import { sha256 } from "../sha256.ts";
import type { ConfirmationRoot } from "../registry.ts";


export interface InvokeRequest {
  capabilityId: string;
  operation: string;
  /** Contract version. Defaults to the highest available. */
  operationVersion?: number;
  input?: unknown;
}

/**
 * An operation's input as the failure record keeps it: values under names that look like
 * credentials (password, token, secret, key …) are masked. Stored secrets are redacted separately.
 */
export const maskInput = (v: unknown, depth = 0): unknown => {
  if (depth > 6 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => maskInput(x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, /pass(word)?|token|secret|api[-_]?key|private|credential|auth/i.test(k) ? "[hidden]" : maskInput(x, depth + 1)]));
};

export class Invocation extends Domain {
  /**
   * A call (see invokeIn), as its own agent's call: the calls it makes share `ended`, which settles once it's answered,
   * so a call it left waiting stops waiting then: a hitl call is run by a late allow, never inside a call that's over (#845).
   */
  async invoke(agent: Agent, req: InvokeRequest, trace: string[] = [agent.id], within: Deadline | number = Date.now() + CALL_DEADLINE_MS, opts: Parameters<Invocation["invokeIn"]>[4] = {}) {
    if (opts?.ended) return this.invokeIn(agent, req, trace, within, opts);
    let end = () => {};
    const ended = new Promise<void>((r) => (end = r));
    try {
      // spent: what of this agent's call kept from before (findDone) this run has had, once each.
      return await this.invokeIn(agent, req, trace, within, { ...opts, ended, spent: new Set<string>() });
    } finally {
      end();
    }
  }

  /**
   * `record: false`: not written to the call log (Accounts' health checks, which run on every visit).
   * `readOnly`: a widget's call. Its own state may only be read, and the whole chain may run read
   * operations only, without a model (`readChain`, passed on to the operations it calls).
   * `origin`: who started the call chain (passed on to the operations it calls): an agent's
   * destructive call waits for the owner however many capabilities it goes through. `reaching`: the tools the chain may
   * reach, whose stored secrets each of its calls looks for (each call adds those it may reach: reachedFrom), passed on
   * too. `hitlStart`: the call is made inside a chain the owner started, or inside a hitl operation (ABI 2.9) they
   * allowed: a hitl operation it calls runs on that start, without asking again (#845).
   */
  async invokeIn(
    agent: Agent,
    req: InvokeRequest,
    trace: string[] = [agent.id],
    within: Deadline | number = Date.now() + CALL_DEADLINE_MS,
    { record = true, readOnly = false, readChain = readOnly, origin = agent, reloaded = false, confirmed, reaching = new Set<string>(), hitlStart = false, expectCode, confirmationId, root: rootIn, ended, spent = new Set<string>(), waitedOn: waitedIn }: { ended?: Promise<void>; spent?: Set<string>; waitedOn?: string; expectCode?: string; confirmationId?: string; record?: boolean; readOnly?: boolean; readChain?: boolean; origin?: Agent; reloaded?: boolean; confirmed?: { op: string; code: string }; reaching?: Set<string>; hitlStart?: boolean; root?: ConfirmationRoot } = {},
  ): Promise<{ capabilityId: string; operation: string; result: unknown; deprecated?: string }> {
    let deadline = deadlineOf(within, CALL_DEADLINE_MS);
    requireScope(agent, "invoke");
    const cap = this.visibleActive(agent, req.capabilityId);
    // trace = [origin caller, ...capabilities on the call path]
    if (trace.slice(1).includes(cap.id)) throw new PlatformError("forbidden", `call cycle: ${[...trace, cap.id].join(" → ")}`);
    if (trace.length > MAX_CALL_DEPTH) throw new PlatformError("forbidden", `call depth exceeds ${MAX_CALL_DEPTH}: ${[...trace, cap.id].join(" → ")}`);
    if (deadline.remaining() <= 0) throw new PlatformError("operation_failed", `call chain deadline exceeded: ${[...trace, cap.id].join(" → ")}`);
    const status = this.platform.readiness(cap.id);
    const signIn = connectOperation(this.activeManifest(cap.id));
    const isSignIn = !!signIn && req.operation === "connect";
    if (isSignIn && agent.kind !== "user") throw new PlatformError("forbidden", `connect is ${cap.id}'s sign-in step: only the owner runs it, under Connections in Hewn`);
    // The sign-in step fills the secrets, so it runs without them (everything else must be in place). Checked as the call
    // starts, and again right before its code gets what it may use (below).
    // `afterYes`: a call the owner said yes to (a late allow, a call that starts again on a new version, or one refused
    // right after the yes). Refused, one line in its log names what waits, or the yes ends in nothing the owner can see
    // (the agent is told, in the error). Agents that can see this app read its log too, not only the owner: the line names
    // only the app's own things (its settings, sites, secrets), a site from a setting by its setting, never the host the
    // owner set there. Another app, allowed or missing, is "another app": its id would tell an agent of an app it can't
    // see (readiness keeps that from any viewer but the owner). A model is "a model". Only what holds it back, once each.
    const logRefusedYes = (status: Readiness) => {
      const optional = new Set(status.optionalGrants ?? []);
      const named = (g: string) => (g.startsWith("capability:") ? "another app" : g.startsWith("model:") ? "a model" : g.startsWith("host:config:") ? `the site in ${g.slice(12)}` : g.replace(/^(host|secret):/, ""));
      const waits = status.suspended
        ? ["a resume"]
        : [...new Set([...status.pendingGrants.filter((g) => !optional.has(g)).map(named), ...status.missingConfig.filter((n) => !status.pendingGrants.includes(`host:config:${n}`)), ...status.missingSecrets, ...(status.missingDependencies.length ? ["another app"] : []), ...(status.missingModel ? ["a model"] : []), ...(status.unsupportedAbi ? ["a newer Hewn"] : [])])];
      this.capabilityLog(cap.id, trace.join(" → "), req, Date.now(), `ERROR not_ready: not run after the yes, since it waits for ${waits.join(", ") || "setup"}`, [], confirmationId);
    };
    const refuseUnready = (status: Readiness, afterYes = false) => {
      const missingOnlySecrets = !status.ready && !status.suspended && !status.unsupportedAbi && status.pendingGrants.length === (status.optionalGrants?.length ?? 0) && !status.missingConfig.length && !status.missingDependencies.length;
      if (!status.ready && !(isSignIn && missingOnlySecrets) && afterYes && record) logRefusedYes(status);
      if (!status.ready && !(isSignIn && missingOnlySecrets)) throw new PlatformError("not_ready", status.suspended ? `${cap.id} is suspended: ${status.suspended.reason}. It runs again once the owner resumes it` : `${cap.id} is not ready`, agent.kind === "user" ? status : this.platform.readiness(cap.id, agent));
    };
    refuseUnready(status, !!confirmed || !!confirmationId);
    const version = await this.loadVersion(cap.id, cap.activeVersion!);
    // A late allow runs only the code it was asked for (grants.ts runAllowed).
    if (expectCode && version.code.hash !== expectCode) throw new PlatformError("conflict", `${cap.displayName ?? cap.name} changed after the call was asked for, so it wasn't run`);
    const manifest = version.row.manifest;
    let yes = confirmed;
    const op = resolveOperation(manifest, req.operation, req.operationVersion);
    const key = opKey(op.name, op.version);
    if (readChain && op.sideEffect !== "read") throw new PlatformError("forbidden", `widgets are read-only: ${cap.id}/${key} is a ${op.sideEffect} operation`);
    // The agent's own call that a hitl call in it waits in, for a late allow to run (grants.ts runAllowed), passed on.
    const inputHash = trace.length === 1 ? sha256(JSON.stringify(req.input ?? {})) : "";
    const root: ConfirmationRoot | undefined = trace.length === 1 ? { capabilityId: cap.id, operation: key, input: req.input ?? {}, inputHash, code: version.code.hash } : rootIn;
    // A late allow ran this call after the agent stopped waiting: the agent's call again with the same input gets its
    // result, once, on the same code within KEPT_RESULT_MS, and it doesn't run again (#845). While that run goes, the
    // call waits for it, rather than asking the owner again.
    if (origin.kind === "agent" && agent === origin && trace.length === 1 && !confirmationId) {
      const running = this.d.grants.lateRun(agent.id, cap.id, key, inputHash);
      if (running) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = await Promise.race([running.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), Math.max(0, deadline.remaining() - CONFIRM_RESERVE_MS))))]);
        if (timer !== undefined) clearTimeout(timer);
        if (!done) throw new PlatformError("awaiting_confirmation", `${cap.id}/${key} is running now, on the owner's yes. Call it again with the same input in a moment to get its result.`);
      }
      const ran = this.registry.takeRanResult(agent.id, cap.id, key, inputHash, version.code.hash, new Date(Date.now() - KEPT_RESULT_MS).toISOString());
      if (ran) return { capabilityId: cap.id, operation: key, result: ran.result };
    }
    // A yes is for what the owner saw: on a call that started again on another version, it stands only for the same
    // operation in the same code.
    const saidYes = confirmed?.op === key && confirmed.code === version.code.hash;
    // hitl (ABI 2.9): it acts in the owner's name, so it runs at once only when the owner started the chain: their own
    // first call (Hewn's Run, the CLI: origin kind "user"), or the tool's own page's (origin kind "ui", which asks first
    // in its own words: the owner's ruling, 2026-12-28), nothing before it; or any call inside a chain they started, or
    // inside a hitl call they allowed (hitlStart): one yes covers the whole call (#845). Every other start waits for the
    // owner: an agent's, at the first hitl call in its chain. A destructive hitl operation waits by this rule alone, once.
    // Destructive without hitl keeps its own rule: an agent's call waits.
    // The page always counts as the owner: an agent's change to an app with a hitl operation waits for the owner's review
    // (Validation.decide, #823), so its code is Official, the owner's own, or reviewed by the owner.
    const ownPage = origin.kind === "ui" && origin.id === `ui:${cap.id}`;
    const ownerStarted = hitlStart || ((origin.kind === "user" || ownPage) && trace.length === 1);
    // A deprecated operation whose replacement is hitl counts as hitl (actsInOwnersName).
    const hitl = actsInOwnersName(manifest, op);
    const waits = hitl ? !ownerStarted : op.sideEffect === "destructive" && origin.kind === "agent";
    // An agent's hitl call that ran on the owner's yes in an earlier run of this agent's call (a late allow of another of
    // its calls runs it from the start, as does the agent's call again): its result, without running it twice nor
    // asking for it again (#845).
    const keepsDone = hitl && origin.kind === "agent" && !!root;
    if (waits && !saidYes && keepsDone) {
      const done = this.registry.findDone(origin.id, cap.id, key, sha256(JSON.stringify(req.input ?? {})), trace.slice(1).join(" → "), root!, version.code.hash, new Date(Date.now() - KEPT_RESULT_MS).toISOString(), spent);
      if (done) {
        spent.add(done.id);
        return { capabilityId: cap.id, operation: key, result: done.result };
      }
    }
    let waitedOn = waitedIn;
    if (waits && !saidYes) {
      // Input that can't run fails now, before the owner is asked: a yes to it would only end in that failure.
      const checkIn = compileSchema(op.inputSchema);
      if (!checkIn(req.input ?? {})) throw inputMismatch(key, schemaErrors(checkIn));
      // An agent's hitl call keeps the agent's own call it was reached in, with its code, for a late allow.
      waitedOn = await this.d.grants.confirmDestructive(origin, cap.id, key, req.input ?? {}, trace.slice(1), deadline, hitl && origin.kind === "agent" ? root : undefined, version.code.hash, ended);
      yes = { op: key, code: version.code.hash };
      // A hitl call the owner just said yes to runs from that yes, on a fresh deadline passed to the calls it makes: a
      // late yes leaves the wait only CONFIRM_RESERVE_MS of the old one, and a call that ran out after acting outside
      // Hewn (an issue posted) but before its own record of that would do it twice when tried again. Destructive keeps
      // the chain's deadline.
      if (hitl) deadline = new Deadline(Date.now() + CALL_DEADLINE_MS, deadline.modelLeftMs);
    }
    // What this call passes on to the calls it makes: the owner started the chain, or allowed this hitl call (it runs here
    // only then), so the hitl calls under it run on that.
    const startsHitl = ownerStarted || hitl;
    // Another version went live while this call loaded its code or waited for the owner's yes, before its code
    // started: it starts again on that one, once. (A call whose code is already running finishes on the old code.)
    // Changed again by then: refused, to be called again; not the tool's failure.
    if (this.registry.getCapability(cap.id)?.activeVersion !== cap.activeVersion) {
      if (reloaded) throw new PlatformError("conflict", `${cap.id} was updated twice while this call waited; call it again`);
      // A late allow's run keeps its code check (expectCode): the call starts again only on the code it was asked for.
      return this.invoke(agent, req, trace, deadline, { record, readOnly, readChain, origin, reloaded: true, confirmed: yes, reaching, hitlStart, expectCode, confirmationId, root: rootIn, ended, spent, waitedOn });
    }
    // The gate again, whole, right before the code gets its settings, sites and secrets (nothing async from here until
    // they're built): whatever changed since the call started (a wait for the owner's yes, a late run, its code loading)
    // refuses it as at the start, naming what's missing, rather than running it with a site the owner didn't allow.
    this.visibleActive(agent, req.capabilityId);
    const now = this.platform.readiness(cap.id);
    refuseUnready(now, !!yes);
    // Only what is declared, granted and stored reaches the capability; a secret that names its operations (ABI 2.9),
    // only those and the sign-in step. Every one it holds is still looked for in what comes back (ownSecrets).
    const declared = manifest.requires?.secrets?.map((s) => s.name) ?? [];
    const given = (manifest.requires?.secrets ?? []).filter((s) => secretFor(manifest, s, op)).map((s) => s.name);
    const secrets = Object.fromEntries(given.flatMap((n) => (this.secrets.get(cap.id, n) === undefined ? [] : [[n, this.secrets.get(cap.id, n)!]])));
    const config = this.registry.config(cap.id);
    const target: ExecutionTarget = {
      capabilityId: cap.id,
      code: version.code,
      state: { capabilityId: cap.id },
      hosts: resolveHosts(manifest, config),
      secrets,
      config: Object.fromEntries((manifest.config ?? []).filter((c) => config[c.name] !== undefined).map((c) => [c.name, config[c.name]])),
      caller: { kind: agent.kind, id: agent.kind === "capability" ? agent.id.replace(/^capability:/, "") : agent.id },
      deadline,
      ...(readOnly ? { readOnly: true } : {}),
      // The owner's zone and language (ABI 2.9), whoever calls: a bad stored value is never the call's failure.
      local: localOf({ timeZone: this.platform.timezone(), locale: this.platform.locale() }),
    };
    const declaredCalls = manifest.requires?.apps ?? [];
    // A destructive call further down the chain waiting for the owner: reported as such to whoever
    // started the chain, not as this operation's failure.
    let held: PlatformError | undefined;
    const onCall = async (c: { capabilityId: string; operation: string; input: unknown }) => {
      const deps = declaredCalls.filter((d) => d.id === c.capabilityId && d.operations.includes(c.operation));
      if (!deps.length) throw new PlatformError("forbidden", `${cap.id} did not declare ${c.capabilityId}/${c.operation} in requires.apps`);
      // A tool it works with but doesn't need (optional, ABI 2.9): the call fails naming it, and the calling code can
      // catch that and go on without it. The grant comes first: without it, a missing tool and an installed one fail
      // alike, so a tool can't learn which tools the owner keeps; only once allowed can it see one go missing.
      const optional = deps.every((d) => d.optional);
      if (!this.d.grants.granted(cap.id).has(`capability:${c.capabilityId}/${c.operation}`)) {
        if (optional) throw new PlatformError("not_allowed", `${c.capabilityId}/${c.operation} isn't installed, or ${cap.id} isn't allowed to call it yet`);
        throw new PlatformError("forbidden", `${cap.id} is not granted ${c.capabilityId}/${c.operation}`);
      }
      if (optional && !this.d.grants.offersTo(cap.id, c.capabilityId, c.operation)) {
        throw new PlatformError("not_installed", `${c.capabilityId} isn't installed any more, or doesn't offer ${c.operation}: ${cap.id} works with it but doesn't need it`);
      }
      const [name, v] = c.operation.split("@");
      // The tool that answers for the one it names: an Official tool installed under another id answers as it.
      const callee = this.d.grants.answerFor(cap.id, c.capabilityId);
      const principal: Agent = { id: `capability:${cap.id}`, kind: "capability", scopes: new Set(["invoke"]), capabilities: new Set([callee]) };
      try {
        const r = await this.invoke(principal, { capabilityId: callee, operation: name, operationVersion: Number(v), input: c.input }, [...trace, cap.id], deadline, { readChain, origin, reaching, hitlStart: startsHitl, root, ended, spent });
        return r.result;
      } catch (e) {
        if (e instanceof PlatformError && e.code === "awaiting_confirmation") held = e;
        throw e;
      }
    };
    const model = manifest.requires?.model;
    // Widgets never call a model: background refreshes would quietly drain the budget.
    const onModel = model && abiAtLeast(manifest, "2.2") && !readChain ? this.d.models.modelHandler(cap.id, model, deadline, trace[0]) : undefined;
    const started = Date.now();
    // A backstop for code that hands out credentials: no stored secret of a tool the call chain may reach leaves in a
    // result, an error or a log line. What to look for is worked out once the call is back: its own secrets as they're
    // stored then and as it was given them (another call may have refreshed them meanwhile), then those of the chain's
    // other tools as they're stored then (othersIn), in time that says nothing of them (sweep); one is hidden wherever it
    // turns up, in what the caller sent too. The tail taken off text the isolate cut (clean) comes from them, never from
    // the text. The call checks on a budget of its own (CHECK_BUDGET) and by its chain's deadline, taking turns with
    // other checks, one at a time in its chain (run).
    for (const id of this.reachedFrom(cap.id)) reaching.add(id);
    const budget = { left: this.platform.checkBudget };
    let executed: Awaited<ReturnType<Invocation["execute"]>>;
    // The idle report: a call keeps Hewn awake while it runs, and a write wants a backup. A widget's reads don't count:
    // the page that asked for them does, unless it was the page's own refresh.
    const sideEffect = readChain ? "read" : sideEffectOf(manifest, req);
    const endCall = readChain ? undefined : this.platform.activity.call();
    try {
      // A call of the tool's Remove sample data: the data is copied aside first, as the owner's Remove on Info does,
      // after any version going live (the promotion lock).
      if (!readChain && manifest.sampleData && abiAtLeast(manifest, "2.9") && removesSample(manifest, req)) {
        await this.platform.promotionLock(cap.id, () => this.d.data.keepSampleCopy(agent, version), `sample data is being removed from ${cap.id}`);
      }
      executed = await this.execute(manifest, target, req, onCall, onModel, trace.join(" → "), { raw: true });
    } catch (e) {
      if (held) {
        // A late allow's run keeps it, so the agent that asked can find how it went (the waiting call's id).
        if (record && confirmationId) this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR awaiting_confirmation: ${held.message}`, [], confirmationId);
        throw held;
      }
      const err = e as PlatformError;
      const hide = new Hide(this.ownSecrets(cap.id, declared, secrets), budget, deadline, this.othersIn(reaching, cap.id));
      // Cut to what's kept and passed on once stored secrets are out (execute's `raw`). A call that ran out of time is
      // told so in the platform's own words (timedOut), passed on as they are, never withheld for being checked past
      // its deadline.
      if (err instanceof Error && !(err as { timedOut?: boolean }).timedOut) err.message = capError(await clean(err.message, hide));
      const logs = await keptLines((err.details as { logs?: string[] } | undefined)?.logs ?? [], hide);
      // The sign-in step handles credentials: neither its message nor its console lines are kept. A call that
      // failed because the tools stopped responding was told already, as a stall (stalls.ts).
      if (!record || (err.details as { stalled?: boolean } | undefined)?.stalled) {
        // nothing kept
      } else if (isSignIn) this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${err.code ?? "internal"}: (sign-in failed; details aren't kept)`, [], confirmationId);
      else {
        this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${err.code ?? "internal"}: ${err.message}`, logs, confirmationId);
        // Held up by another tool's code (Hewn's tools stopped responding): not this tool's failure to fix.
        if (!(err.details as { heldUp?: boolean } | undefined)?.heldUp) this.noteFailure(cap.id, { caller: trace[0], via: trace.slice(1), operation: req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation, error: err.message, input: await hide.redactStart(JSON.stringify(maskInput(req.input ?? {})) ?? "{}", FAILURE_INPUT_CHARS), logs });
      }
      // Capability logs are for the user, not agents; what it threw, reached and whether its isolate stopped (abi.ts
      // Thrown) are the schema fuzz's: whichever of them the details hold.
      if (err.details && typeof err.details === "object" && !Array.isArray(err.details) && ["logs", "thrown", "reached", "crashed", "neverAnswers"].some((k) => k in (err.details as object))) {
        const { logs: _omit, thrown: _thrown, reached: _reached, crashed: _crashed, neverAnswers: _never, ...rest } = err.details as Record<string, unknown>;
        err.details = Object.keys(rest).length ? rest : undefined;
      }
      // What's left goes to the caller: it may name what the tool returned (a schema error names a property).
      if (err instanceof PlatformError && err.details !== undefined) err.details = await redactedAll(err.details, hide);
      throw e;
    } finally {
      endCall?.();
      // Its writes stay even when it fails: Home redraws the tool's widgets either way.
      if (sideEffect !== "read") {
        this.platform.activity.changed();
        this.platform.changes.data(cap.id);
      }
    }
    // `inserted` is validation's, not the caller's.
    const { secretUpdates, logs: rawLogs, inserted: _inserted, ...rest } = executed;
    // A tool's refreshed secrets are kept only once the call has succeeded and its result isn't withheld, all or none
    // (as no update is kept from an operation that fails; its writes to its database stay), and only within the
    // limits (abi.ts). They're looked for in what this call gives back if they're within them; if not, none of its
    // lines is kept.
    const updates: [string, string][] = [];
    for (const [name, value] of Object.entries(secretUpdates)) {
      if (given.includes(name) && typeof value === "string") updates.push([name, value]);
      else this.logger(`ignored secret update '${name}' from ${cap.id}: ${declared.includes(name) ? `not one ${key} is given` : "not declared"}`);
    }
    const tooLong = updates.filter(([, value]) => value.length > SECRET_CHARS).map(([name]) => name);
    // Whether they're within the limits, every stored value counting: asked first, before anything is worked out from
    // them, and again right before they're kept, as calls running at once may have refreshed others meanwhile.
    const refusal = () => {
      if (tooLong.length) return `set ${tooLong.join(" and ")} to more than ${SECRET_CHARS / 1024} KB, the most a stored secret can be`;
      const stored = this.everyStoredSecret(cap.id);
      const over = secretsRefusal(Object.values(stored), Object.values({ ...stored, ...Object.fromEntries(updates) }));
      return over ? `set its stored secrets to ${over}` : undefined;
    };
    const refused = updates.length ? refusal() : undefined;
    const pending = updates.length && !refused ? this.forms.sought(cap.id, updates.map(([, v]) => v), false) : [];
    const own = [...pending, ...this.ownSecrets(cap.id, declared, secrets)];
    const others = this.othersIn(reaching, cap.id);
    const hide = new Hide(own, budget, deadline, others);
    const input = () => hide.redactStart(JSON.stringify(maskInput(req.input ?? {})) ?? "{}", FAILURE_INPUT_CHARS);
    const operation = req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation;
    const fail = async (code: "operation_failed" | "forbidden", message: string, note: boolean, logs: string[]) => {
      if (record) this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${code}: ${message}`, isSignIn ? [] : logs, confirmationId);
      if (record && !isSignIn && note) this.noteFailure(cap.id, { caller: trace[0], via: trace.slice(1), operation, error: message, input: await input(), logs });
      this.logger(message);
      return new PlatformError(code, message);
    };
    // The result first, then the lines: past the call's budget or its deadline, what's left is withheld.
    const result = JSON.stringify(rest.result ?? null);
    const found = refused ? null : await hide.find(result);
    const logs = refused ? withheldLines(rawLogs) : await keptLines(rawLogs, hide);
    // A refreshed secret it can't keep (a sign-in that stops working next time): the tool's failure, said so.
    if (refused) throw await fail("operation_failed", `${cap.id} ${refused}, so ${updates.length > 1 ? "none of its updates were" : "it wasn't"} kept`, true, logs);
    const keep = () => {
      for (const [name, value] of updates) {
        this.secrets.set(cap.id, name, value);
        this.logger(`secret ${name} refreshed by ${cap.id}`);
      }
    };
    if (found !== null) {
      // Its own refresh isn't lost to the chain's other tools: when its result was too large to check for them all, its
      // updates are still kept if the result carries none of its own secrets, old or new (checked for those alone, on a
      // budget of their own).
      if (found === "budget" && pending.length && others.length && (await new Hide(own, { left: this.platform.checkBudget }, deadline).find(result)) === null && !refusal()) keep();
      // One of its own is the tool's bug, worth asking the builder to fix, and so is a result too large to check. Another
      // tool's in the chain is what that tool handed it (a value to work with, given back): not this one's to fix. Which
      // one is the first found, when it holds both.
      const mine = typeof found !== "string" && own.includes(found);
      const message =
        found === "budget"
          ? `${cap.id}/${rest.operation} returned a result too large to check for stored secrets, so it was withheld: return less at once (page it)`
          : found === "late"
            ? `${cap.id}/${rest.operation} ran out of time before its result was checked for stored secrets, so it was withheld`
            : `${cap.id}/${rest.operation} returned ${mine ? "one of its stored secrets" : "a stored secret of another app in its call chain"}; the result was withheld`;
      throw await fail("forbidden", message, mine || found === "budget", logs);
    }
    if (updates.length) {
      const late = refusal();
      if (late) throw await fail("operation_failed", `${cap.id} ${late}, so ${updates.length > 1 ? "none of its updates were" : "it wasn't"} kept`, true, logs);
      keep();
    }
    const used = resolveOperation(manifest, req.operation, req.operationVersion);
    const out = used.deprecated ? { ...rest, deprecated: `${rest.operation} is deprecated${used.deprecated.replacement ? `; use ${used.deprecated.replacement}` : ""}${used.deprecated.note ? ` (${used.deprecated.note})` : ""}` } : rest;
    if (record) this.capabilityLog(cap.id, trace.join(" → "), req, started, "ok", isSignIn ? [] : logs, confirmationId);
    // A hitl call that ran on the owner's yes keeps its result for a run of this agent's call again (findDone); the
    // agent's call gone through, nothing of it is kept that way any more (unless another of its calls still waits).
    if (keepsDone && waitedOn) {
      this.registry.keepDone(waitedOn, out.result);
      spent.add(waitedOn);
    }
    if (origin.kind === "agent" && agent === origin && trace.length === 1 && root) this.registry.clearDone(agent.id, root);
    return out;
  }

  /**
   * Contract-enforcing call: resolve operation, validate input, run, validate output. `via`: who called,
   * as the call log says it (the call path); what was running when Hewn stopped responding says so.
   */
  async execute(manifest: CapabilityManifest, target: ExecutionTarget, req: InvokeRequest, onCall?: CallHandler, onModel?: ModelHandler, via = target.caller?.id ?? "", { raw = false } = {}) {
    const op = resolveOperation(manifest, req.operation, req.operationVersion);
    const key = opKey(op.name, op.version);
    const input = req.input ?? {};
    const checkIn = compileSchema(op.inputSchema);
    if (!checkIn(input)) throw inputMismatch(key, schemaErrors(checkIn));
    // The runtime caps the error and console entries next to the tool's code, which can change them:
    // capped again here, before anything is kept or passed on. `raw` (a live call): to ISOLATE_CHARS, as entries, for
    // invoke to take stored secrets out of before it splits and cuts them (keptLines); else as lines, cut.
    const lines = (entries: unknown) => (raw ? capEntries(entries) : capLines(consoleLines(capEntries(entries))));
    const ran = await this.d.stalls.running({ capabilityId: target.capabilityId, state: target.state.scratch ?? "", what: key, caller: via, hash: codeKey(target.code) }, () => this.runtime.invoke(target, key, input, onCall, onModel)).catch((e: unknown) => {
      if (e instanceof Error) e.message = capError(e.message, raw ? ISOLATE_CHARS : ERROR_CHARS);
      const details = e instanceof PlatformError ? (e.details as { logs?: unknown } | undefined) : undefined;
      if (details && typeof details === "object" && "logs" in details) (e as PlatformError).details = { ...details, logs: lines(details.logs) };
      throw e;
    });
    const { output: result, secretUpdates, inserted = [] } = ran;
    const logs = lines(ran.logs);
    const checkOut = compileSchema(op.outputSchema);
    if (!checkOut(result)) {
      // Whether the call reached past its input rides on the error, not in what an agent sees (the schema fuzz reads it).
      throw Object.assign(new PlatformError("invalid_output", `implementation returned output violating ${key} outputSchema`, schemaErrors(checkOut)), ran.reached === true ? { reached: true } : {});
    }
    return { capabilityId: manifest.id, operation: key, result, secretUpdates, logs, inserted };
  }

  /** Per-capability call log (user-facing). Records who/what/outcome, never inputs or outputs. */
  private capabilityLog(id: string, caller: string, req: InvokeRequest, started: number, outcome: string, lines: string[], confirmationId?: string) {
    try {
      const now = new Date();
      // A late allow's run carries the waiting call's id (#<id>), so the agent that asked can find how it went.
      const op = `${req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation}${confirmationId && /^[\w-]+$/.test(confirmationId) ? ` #${confirmationId}` : ""}`;
      // One line: an error's message may break over several.
      this.registry.addCapabilityLog(id, now.toISOString(), `${now.toISOString()} ${caller} ${op} ${outcome.replace(/\s*\n\s*/g, " ")} ${now.getTime() - started}ms`, lines);
    } catch {
      // logging must never break a call
    }
  }

  /**
   * The tool's last failed calls (newest first, at most 10), for "Ask builder to fix this": what ran,
   * who started it, the error, the input and the last console lines. Owner only; never secrets (the
   * sign-in step isn't kept, and stored secrets are redacted as in the log, again when read: `via`).
   */
  private noteFailure(id: string, f: Omit<Failure, "at">) {
    try {
      const key = `failures:${id}`;
      const entry: Failure = { at: new Date().toISOString(), caller: f.caller, via: f.via, operation: f.operation, error: f.error.slice(0, 1000), input: f.input.slice(0, FAILURE_INPUT_CHARS), logs: f.logs.slice(-10).map((l) => l.slice(0, 300)) };
      // Kept no longer than the call log (Settings › Data › Keep call logs; 0 = forever).
      const days = this.platform.logRetentionDays();
      const since = days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : "";
      this.registry.setKv(key, [entry, ...(this.registry.getKv<Failure[]>(key) ?? [])].filter((x) => x.at >= since).slice(0, 10));
    } catch {
      // never breaks a call
    }
  }

  /**
   * The tool's failure records (noteFailure), stored secrets redacted again as a read of the log does, for one set after
   * a record was kept: a value a calling tool refreshed and handed this one before its own call ended, say.
   */
  async recentFailures(owner: Agent, capabilityId: string): Promise<Omit<Failure, "via">[]> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    const kept = this.registry.getKv<Failure[]>(`failures:${capabilityId}`) ?? [];
    const texts = kept.flatMap((f) => [f.error, f.input, ...f.logs]);
    // Ones kept before 0.4.16 say no `via`: read as the tool's own calls.
    const out = await this.storedSecretRedactor(capabilityId)(texts, kept.flatMap((f) => [f.error, f.input, ...f.logs].map(() => f.via ?? [])));
    let x = 0;
    return kept.map(({ via: _via, ...f }) => ({ ...f, error: out[x++], input: out[x++], logs: f.logs.map(() => out[x++]) }));
  }

  /** The last `n` lines of a capability's call log. */
  logLines(capabilityId: string, n: number): string[] {
    return this.registry.capabilityLogLines(capabilityId, n);
  }

  /**
   * A tool's call log, for the owner or an agent that may see it (`apps_logs`): its last `n` calls (default
   * 20, at most 100), newest first, an `operation`'s only if given ("name", or "name@2": the calls that asked for
   * version 2), each with the lines its code printed. Stored secrets are redacted again, for one set after a line
   * was kept. An agent's reads show in Activity, one row while it keeps reading: reading the log is reading the tool.
   */
  async callLog(agent: Agent, capabilityId: string, { n, operation, confirmationId }: { n?: number; operation?: string; confirmationId?: string } = {}): Promise<{ capabilityId: string; entries: CallLogEntry[] }> {
    requireScope(agent, ...LOG_SCOPES);
    const cap = this.visibleActive(agent, capabilityId);
    const count = Math.min(Math.max(Math.trunc(Number(n ?? LOG_N)) || LOG_N, 1), LOG_MAX_N);
    const matches = (op: string) => !operation || op === operation || (!operation.includes("@") && op.split("@")[0] === operation);
    const redact = this.storedSecretRedactor(cap.id);
    const heads = (await this.callLogHeads(cap.id, operation || confirmationId ? LOG_SCAN : count, redact)).filter((h) => matches(h.operation) && (!confirmationId || h.confirmationId === confirmationId)).slice(0, count);
    const entries = await this.callLogEntries(cap.id, heads.map((h) => h.id), redact);
    if (agent.kind !== "user") this.registry.noteLogRead(cap.id, agent.id);
    return { capabilityId: cap.id, entries: heads.flatMap((h) => entries.get(h.id) ?? []) };
  }

  /** The owner's view of a tool's last `n` calls, for Activity: each header, redacted again, with its row id and how many lines it has. */
  async callLogHeadsFor(owner: Agent, capabilityId: string, n: number): Promise<(Omit<CallLogEntry, "lines"> & { id: number; lineCount: number })[]> {
    requireOwner(owner);
    return this.callLogHeads(capabilityId, n);
  }

  /** One call's entry, for the owner (Activity opens a call to its lines). */
  async callLogEntryFor(owner: Agent, capabilityId: string, id: number): Promise<CallLogEntry> {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    const entry = (await this.callLogEntries(capabilityId, [id])).get(id);
    if (!entry) throw new PlatformError("not_found", "that call is no longer in the log");
    return entry;
  }

  private async callLogHeads(capabilityId: string, n: number, redact = this.storedSecretRedactor(capabilityId)) {
    const out: (Omit<CallLogEntry, "lines"> & { id: number; lineCount: number })[] = [];
    const rows = this.registry.capabilityLogHeadersWithIds(capabilityId, n);
    const texts = await redact(
      rows.map((r) => r.header),
      rows.map((r) => callLogHeader(r.header)?.via ?? []),
    );
    rows.forEach((r, x) => {
      const kept = callLogHeader(r.header);
      const head = texts[x] === TOO_MUCH ? kept && withheld(kept) : callLogHeader(texts[x]);
      if (head) out.push({ ...head, id: r.id, lineCount: r.lines });
    });
    return out;
  }

  private async callLogEntries(capabilityId: string, ids: number[], redact = this.storedSecretRedactor(capabilityId)): Promise<Map<number, CallLogEntry>> {
    const out = new Map<number, CallLogEntry>();
    const rows = this.registry.capabilityLogEntriesByIds(capabilityId, ids);
    const texts = await redact(
      rows.map((r) => r.entry),
      rows.map((r) => callLogEntry(r.entry)?.via ?? []),
    );
    rows.forEach((r, x) => {
      const kept = callLogEntry(r.entry);
      const e = texts[x] === TOO_MUCH ? kept && { ...withheld(kept), lines: kept.lines.length ? [TOO_MUCH] : [] } : callLogEntry(texts[x]);
      if (e) out.set(r.id, e);
    });
    return out;
  }

  /**
   * Replaces stored secrets (those each tool's live version declares, as they're stored when a batch is read) with
   * [secret] in a tool's call log as it's read, for one set after a line was kept, as each call looked for them: those
   * of the tools its chain may reach from its first tool (`via`'s first, or the tool itself: reachedFrom), of the tools
   * it came through (`via`) and of those the tool may call; the other tools' as sweep does. A batch's texts whose calls
   * looked for the same tools are checked together, in one turn (Hide.redactEach), one such group after another. A read
   * has a call's budget and deadline: past either, an entry is withheld (TOO_MUCH).
   */
  private storedSecretRedactor(capabilityId: string): (texts: string[], via: string[][]) => Promise<string[]> {
    const own = this.reachedFrom(capabilityId);
    const from = new Map<string, Set<string>>();
    const budget = { left: this.platform.checkBudget };
    const until = deadlineOf(undefined, CALL_DEADLINE_MS);
    return async (texts, via) => {
      const groups = new Map<string, { ids: string[]; at: number[] }>();
      via.forEach((path, x) => {
        const first = path[0] ?? capabilityId;
        const chain = from.get(first) ?? from.set(first, this.reachedFrom(first)).get(first)!;
        const ids = [...new Set([capabilityId, ...chain, ...path, ...own])];
        const key = ids.join("\n");
        (groups.get(key) ?? groups.set(key, { ids, at: [] }).get(key)!).at.push(x);
      });
      const out = [...texts];
      for (const { ids, at } of groups.values()) {
        const others = ids.filter((id) => id !== capabilityId).flatMap((id) => this.storedSought(id));
        const kept = await new Hide(this.storedSought(capabilityId), budget, until, others).redactEach(at.map((x) => texts[x]));
        at.forEach((x, k) => (out[x] = kept[k]));
      }
      return out;
    };
  }

  /** A tool and the tools it may call, MAX_CALL_DEPTH down (their live versions' requires.capabilities). */
  private reachedFrom(capabilityId: string): Set<string> {
    const reached = new Set([capabilityId]);
    for (let level = [capabilityId], depth = 0; level.length && depth < MAX_CALL_DEPTH; depth++) {
      level = level.flatMap((id) => (this.registry.getCapability(id)?.activeVersion ? (this.activeManifest(id).requires?.apps ?? []).map((d) => this.d.grants.answerFor(id, d.id)) : [])).filter((id) => !reached.has(id) && !!reached.add(id));
    }
    return reached;
  }

  /** What a call looks for of the other tools its chain may reach (`reaching`): their stored secrets as they are now. */
  private othersIn(reaching: Set<string>, capabilityId: string): Sought[] {
    return [...reaching].flatMap((id) => (id === capabilityId ? [] : this.storedSought(id)));
  }

  /** What's looked for of a tool's stored secrets (those its live version declares), none if it has none. */
  private storedSought(capabilityId: string): Sought[] {
    return this.forms.sought(capabilityId, Object.values(this.storedSecrets(capabilityId)));
  }

  /**
   * What a call of a tool looks for (Sought), none if it has no secrets: those `declared` as they're stored now, and
   * the values it was `given`.
   */
  private ownSecrets(capabilityId: string, declared: string[], given: Record<string, string>): Sought[] {
    const values = new Set(Object.values(given));
    for (const name of declared) {
      const v = this.secrets.get(capabilityId, name);
      if (v !== undefined) values.add(v);
    }
    return this.forms.sought(capabilityId, [...values]);
  }

  /** What tools' stored secrets are looked for as, shared by the calls and reads of the log that look for the same. */
  private readonly forms = new Forms();
}

/**
 * One check's look at `texts` for tool `id`'s `values` (the tests'), with forms kept as Hewn keeps them, or (`fresh`)
 * held by nothing, so the check works them out again each time its search goes on: what it kept, and how many sets of
 * forms were worked out meanwhile. `other`: looked for as another tool's in a call's chain (sweep).
 */
export async function checkedNow(texts: string[], values: string[], { fresh = false, until = Date.now() + CALL_DEADLINE_MS, other = false } = {}) {
  const built = checkStats.built;
  const forms = fresh ? new Forms(0, 0, () => ({ deref: () => undefined })) : new Forms();
  const sought = forms.sought("tool", values);
  const kept = await new Hide(other ? [] : sought, { left: CHECK_BUDGET }, deadlineOf(until, CALL_DEADLINE_MS), other ? sought : []).redactEach(texts);
  return { kept, built: checkStats.built - built };
}

/** The scopes an agent reads a tool's log with: any that lets it call, make or change tools. */
const LOG_SCOPES = ["invoke", "create", "modify"] as const;
/** How many calls a read of the log returns unless asked, and at most. */
const LOG_N = 20;
const LOG_MAX_N = 100;
/** How many of the newest calls a read filtered by operation looks through. */
const LOG_SCAN = 2000;
/** How much of a failed call's input its failure record keeps. */
const FAILURE_INPUT_CHARS = 2000;

/** A call-log entry whose text a read ran out of budget for: when, who and what as kept (none of a secret is in those). */
const withheld = <T extends Omit<CallLogEntry, "lines">>(head: T): T => ({ ...head, outcome: head.outcome === "ok" ? "ok" : `${/^ERROR [a-z_]+: /.exec(head.outcome)?.[0] ?? "ERROR internal: "}${TOO_MUCH}` });

/** One call in a tool's call log. `caller` is who started it; `via`, the tools it went through to this one. */
export interface CallLogEntry {
  at: string;
  caller: string;
  via: string[];
  operation: string;
  /** A call a late allow ran: the id of the call that waited (its awaiting_confirmation's confirmationId). */
  confirmationId?: string;
  /** "ok", or "ERROR <code>: <message>". */
  outcome: string;
  ms: number;
  /** What its code printed, in order: "| " for console.log, info and debug, "! " for warn and error. */
  lines: string[];
}

/** A failed call's record (noteFailure). `via`: the tools it went through to this one (records kept before 0.4.16 have none). */
interface Failure {
  at: string;
  caller: string;
  via?: string[];
  operation: string;
  error: string;
  input: string;
  logs: string[];
}

/** A call-log header: "<at> <call path> <op> <outcome…> <ms>ms" (the call path may hold " → "). */
function callLogHeader(header: string): Omit<CallLogEntry, "lines"> | undefined {
  const m = /^(\S+) (.+?) ([a-z][a-z0-9_]*(?:@\d+)?)(?: #([\w-]+))? (ok|ERROR .*) (\d+)ms$/.exec(header);
  if (!m) return undefined;
  const path = m[2].split(" → ");
  return { at: m[1], caller: path[0], via: path.slice(1), operation: m[3], ...(m[4] ? { confirmationId: m[4] } : {}), outcome: m[5], ms: Number(m[6]) };
}

/** A whole entry: its header (one an error broke over lines, before 0.4.12, is joined), then its lines, indented by two spaces. */
function callLogEntry(entry: string): CallLogEntry | undefined {
  const all = entry.split("\n");
  const first = all.findIndex((l, i) => i > 0 && l.startsWith("  "));
  const head = callLogHeader(all.slice(0, first < 0 ? all.length : first).join(" ").replace(/\s+/g, " "));
  return head && { ...head, lines: first < 0 ? [] : all.slice(first).map((l) => l.replace(/^ {2}/, "")) };
}

/** The operation's side effect, or "read" for one that doesn't resolve (execute reports that). */
const sideEffectOf = (m: CapabilityManifest, req: InvokeRequest) => {
  try {
    return resolveOperation(m, req.operation, req.operationVersion).sideEffect;
  } catch {
    return "read";
  }
};

export function resolveOperation(m: CapabilityManifest, name: string, version?: number): OperationManifest {
  const candidates = m.operations.filter((o) => o.name === name);
  const op = version === undefined ? candidates.sort((a, b) => b.version - a.version)[0] : candidates.find((o) => o.version === version);
  if (!op) {
    throw new PlatformError("not_found", `${m.id} has no operation ${version ? opKey(name, version) : name}`, {
      available: m.operations.map((o) => opKey(o.name, o.version)),
    });
  }
  return op;
}

/** How long a whole call chain may take (an agent's call and every capability call it causes). */
export const CALL_DEADLINE_MS = 30_000;

/** Whether a call is of the tool's `sampleData.remove` (an operation it doesn't have isn't: execute says so). */
function removesSample(manifest: CapabilityManifest, req: InvokeRequest): boolean {
  try {
    const op = resolveOperation(manifest, req.operation, req.operationVersion);
    return opKey(op.name, op.version) === manifest.sampleData?.remove;
  } catch {
    return false;
  }
}

/** Invalid operation input, naming missing required fields in the message (details keep every schema error). */
export function inputMismatch(key: string, errors: string[]): PlatformError {
  const missing = errors.map((e) => /^\$ Instance does not have required property "(.+)"/.exec(e)?.[1]).filter(Boolean);
  return new PlatformError("invalid_input", `input does not match ${key} inputSchema${missing.length ? ` (missing ${missing.join(", ")})` : ""}`, errors);
}

/** Maximum capability → capability nesting (origin caller excluded). */
export const MAX_CALL_DEPTH = 3;

/**
 * What a call looks for of `values` (their `forms`): each as it is and as text written with it gets it, its "/" as
 * "\\/" too, each JSON-escaped up to twice (in a string, and in JSON written inside one; one nested deeper isn't looked
 * for), and one over several lines as a call log keeps it: its header on one line, its lines indented
 * (FORMS_PER_NEEDLE at most). `tail`: what goes from the end of text the isolate cut (clean), the longest form's length
 * rounded up to TAIL_STEP.
 */
function hidden(values: Iterable<string>): { forms: string[]; tail: number } {
  const out = new Set<string>();
  for (const v of values) {
    // One with nothing JSON escapes and no "/" reads the same in every form.
    if (!ESCAPED.test(v)) {
      out.add(v);
      continue;
    }
    for (let f of v.includes("/") ? [v, v.replaceAll("/", "\\/")] : [v]) for (let level = 0; level < 3; level++, f = JSON.stringify(f).slice(1, -1)) out.add(f);
    if (v.includes("\n")) out.add(v.replace(/\s*\n\s*/g, " ")).add(v.replace(/\n/g, "\n  | ")).add(v.replace(/\n/g, "\n  ! "));
  }
  let longest = 0;
  for (const f of out) longest = Math.max(longest, f.length);
  return { forms: [...out], tail: Math.max(1, Math.ceil(longest / TAIL_STEP)) * TAIL_STEP };
}
const TAIL_STEP = 1024;
const ESCAPED = /["\\/\u0000-\u001f\ud800-\udfff]/;
/** The most forms `hidden` makes of one value: 2 (as it is, and "/" as "\\/") × 3 (escaped 0 to 2 times), and 3 over lines. */
const FORMS_PER_NEEDLE = 9;
/** The most forms a tool's stored secrets give within the limits on them (abi.ts). */
export const FORMS_PER_TOOL = FORMS_PER_NEEDLE * SECRET_NEEDLES;

/**
 * How much a call, or a read of a log, checks for stored secrets (Platform.checkBudget, this unless said): each text
 * counts its length × FORMS_PER_TOOL (× Sought.weight), whatever the secrets hold and whatever's found, so where it
 * runs out says nothing about them. Enough for a result of 32 Mi characters; past it, text is withheld (TOO_MUCH), never
 * passed on unchecked. Checks take turns (run), every YIELD_STEPS steps of their searches let other work run, and a
 * check stops at its call's deadline, so however much calls have to check, Hewn keeps answering meanwhile.
 */
export const CHECK_BUDGET = 32 * 1024 * 1024 * FORMS_PER_TOOL;
const YIELD_STEPS = 256 * 1024;
/** How many checks search at once across Hewn, one per call chain (run). */
const CHECKS_AT_ONCE = 2;
/**
 * What the forms Hewn keeps between checks may take, their values and tables included (Forms). One tool's at the limits
 * take under 48 MiB with every table built (at most 31 characters of forms for each of its 256 Ki, at 2 bytes, and 4
 * bytes each in a table); a set over half of this is never kept.
 */
const CACHE_BYTES = 64 * 1024 * 1024;
/** How many sets of forms Hewn keeps between checks (one for each tool's values looked for), however small. */
const CACHE_SETS = 64;
/** In place of text a call, or a read of a log, had no budget or time left to check. */
export const TOO_MUCH = "[hidden: too much to check]";

/**
 * What the tests read: the most checks seen searching at once, how many sets of forms were worked out, turns taken, and
 * characters swept for other tools' forms (sweep).
 */
export const checkStats = { most: 0, built: 0, turns: 0, swept: 0 };

/**
 * The steps spent working out forms and their tables since a check last counted them (ToolSecrets): they're worked out
 * within a check's turn, so the check counts them as its own (run).
 */
let building = 0;

/**
 * One tool's stored secrets as what's looked for (hidden), each form's KMP table built when it's first needed. `weight`:
 * how many tools' worth of forms they are, 1 within the limits (more only for secrets stored before them: a check counts
 * those coarsely).
 */
class ToolSecrets {
  readonly forms: string[];
  readonly tail: number;
  readonly weight: number;
  private readonly chars: number;
  private tableChars = 0;
  private readonly tables = new Map<string, Int32Array>();
  private keyed?: [Int32Array, Int32Array];
  constructor(forms: string[], tail: number) {
    this.forms = forms;
    this.tail = tail;
    this.weight = Math.max(1, Math.ceil(forms.length / FORMS_PER_TOOL));
    this.chars = forms.reduce((n, f) => n + f.length, 0);
  }

  static of(needles: string[]): ToolSecrets {
    const { forms, tail } = hidden(needles);
    const set = new ToolSecrets(forms, tail);
    checkStats.built++;
    building += set.chars;
    return set;
  }

  /** What its forms and the tables built so far take at most: 2 bytes a character, 4 for each in a table, and 8 a form hashed. */
  bytes(): number {
    return this.chars * 2 + this.tableChars * 4 + (this.keyed ? this.forms.length * 8 : 0);
  }

  /** Each form's two hashes (sweep), worked out when first needed. */
  hashes(): [Int32Array, Int32Array] {
    if (!this.keyed) {
      const [a, b] = hashKeys();
      this.keyed = [Int32Array.from(this.forms, (f) => hashOf(f, a)), Int32Array.from(this.forms, (f) => hashOf(f, b))];
      building += this.chars * 2;
    }
    return this.keyed;
  }

  table(form: string): Int32Array {
    let table = this.tables.get(form);
    if (!table) {
      this.tables.set(form, (table = kmpTable(form)));
      this.tableChars += form.length;
      building += form.length;
    }
    return table;
  }
}

/**
 * Tools' stored secrets as what's looked for (ToolSecrets), shared by every check that looks for the same values of a
 * tool, and kept while those stay the same: `most` bytes (CACHE_BYTES; the values, the forms and the tables built when
 * a set was last got) and `sets` sets (CACHE_SETS) at most among all tools, the least recently used going first. A set
 * over half of `most` is never kept, so it doesn't push out the rest: each check works it out again. A check holds its
 * forms only while it searches (Sought, held by `hold`), so the calls waiting for their turn, however many, hold none.
 */
export class Forms {
  /** The least recently used first. */
  private readonly kept: { id: string; values: string[]; set: ToolSecrets; bytes: number }[] = [];
  private readonly most: number;
  private readonly sets: number;
  private readonly hold: (set: ToolSecrets) => { deref(): ToolSecrets | undefined };
  constructor(most = CACHE_BYTES, sets = CACHE_SETS, hold: (set: ToolSecrets) => { deref(): ToolSecrets | undefined } = (set) => new WeakRef(set)) {
    this.most = most;
    this.sets = sets;
    this.hold = hold;
  }

  /**
   * What a check of tool `id` looks for of `values`, worked out when its search first needs it (in its turn): none if
   * none of them is one to hide (secretNeedles). `kept: false` for a call's refreshed values, which are its own: never
   * kept, so they don't push out what calls share.
   */
  sought(id: string, values: string[], kept = true): Sought[] {
    const unique = [...new Set(values)];
    if (!unique.some((v) => secretNeedles(v).length)) return [];
    return [new Sought(kept ? () => this.get(id, unique) : () => formsOf(unique), this.hold)];
  }

  private get(id: string, values: string[]): ToolSecrets {
    const at = this.kept.findIndex((e) => e.id === id && e.values.length === values.length && e.values.every((v, i) => v === values[i]));
    const entry = at < 0 ? { id, values, set: formsOf(values), bytes: 0 } : this.kept.splice(at, 1)[0];
    entry.bytes = entry.set.bytes() + values.reduce((n, v) => n + v.length * 2, 0);
    if (entry.bytes > this.most / 2) return entry.set;
    this.kept.push(entry);
    let bytes = 0;
    for (const e of this.kept) bytes += e.bytes;
    while (bytes > this.most || this.kept.length > this.sets) bytes -= this.kept.shift()!.bytes;
    return entry.set;
  }
}

/** What's looked for of a tool's `values` (secretNeedles, hidden). */
const formsOf = (values: string[]) => ToolSecrets.of([...new Set(values.flatMap(secretNeedles))]);

/**
 * One tool's forms as a check looks for them (ToolSecrets): worked out when its search first needs them, then held only
 * weakly, so a check waiting for its turn keeps none of them alive, and got again each time its search goes on (from
 * Forms, which works them out again if they went meanwhile). `tail` and `weight` are the set's, known once it's got.
 */
class Sought {
  private held?: { deref(): ToolSecrets | undefined };
  private known?: { tail: number; weight: number };
  private readonly make: () => ToolSecrets;
  private readonly hold: (set: ToolSecrets) => { deref(): ToolSecrets | undefined };
  constructor(make: () => ToolSecrets, hold: (set: ToolSecrets) => { deref(): ToolSecrets | undefined }) {
    this.make = make;
    this.hold = hold;
  }

  get(): ToolSecrets {
    const set = this.held?.deref();
    if (set) return set;
    const made = this.make();
    this.held = this.hold(made);
    this.known = { tail: made.tail, weight: made.weight };
    return made;
  }

  get tail(): number {
    return (this.known ?? this.get()).tail;
  }

  get weight(): number {
    return (this.known ?? this.get()).weight;
  }
}

/** How much a call, or a read of a log, may still check, all its texts together. */
interface Budget {
  left: number;
}

/**
 * What a call, or a read of a log, hides: `sets` (the tool's own, looked for as search does) and `others` (the other
 * tools' its chain may reach, as sweep does), on `budget`. Each check takes one turn (run), however many texts it looks
 * at, and works out its sets in it.
 */
class Hide {
  readonly sets: Sought[];
  readonly others: Sought[];
  private readonly budget: Budget;
  private readonly until: Deadline;
  /** `until`: the call chain's deadline (a read's own), past which a check stops, withholding what it was to check. */
  constructor(sets: Sought[], budget: Budget, until: Deadline, others: Sought[] = []) {
    this.sets = sets;
    this.others = others;
    this.budget = budget;
    this.until = until;
  }

  /** The most any of its sets takes off text the isolate cut (clean): worked out from them, never from the text. */
  get tail(): number {
    return [...this.sets, ...this.others].reduce((n, x) => Math.max(n, x.tail), TAIL_STEP);
  }

  private get none(): boolean {
    return !this.sets.length && !this.others.length;
  }

  /** `s` with each form found replaced by [secret], ones that overlap as one; TOO_MUCH past the budget or the deadline. */
  async redact(s: string): Promise<string> {
    return (await this.redactEach([s]))[0];
  }

  /** Each of `texts` as `redact` gives it, one after another in one check: TOO_MUCH for each past the budget or the deadline. */
  async redactEach(texts: string[]): Promise<string[]> {
    if (this.none || !texts.length) return texts;
    const out: string[] = [];
    await run(this.each(texts, out), this.until);
    return texts.map((_, x) => out[x] ?? TOO_MUCH);
  }

  private *each(texts: string[], out: string[]): Generator<number, true, void> {
    for (let x = 0; x < texts.length; x++) out[x] = this.charge(texts[x]) ? redactAt(texts[x], yield* this.ends(texts[x])) : TOO_MUCH;
    return true;
  }

  /** Where its sets' forms are in `s`, as search says it: the tool's own, then the others'. */
  private *ends(s: string): Generator<number, Int32Array | null, void> {
    const own = this.sets.length ? (yield* search(s, this.sets, false)).ends : null;
    const theirs = this.others.length ? (yield* sweep(s, this.others, false)).ends : null;
    if (!own || !theirs) return own ?? theirs;
    for (let i = 0; i < own.length; i++) own[i] = Math.max(own[i], theirs[i]);
    return own;
  }

  /**
   * The first `n` characters of `s` with stored secrets out, worked out from its first `n` + `tail` only: one that starts
   * before `n` ends within those, and goes whole. For what's kept of a long text, without checking all of it.
   */
  async redactStart(s: string, n: number): Promise<string> {
    if (s.length <= n) return this.redact(s);
    if (this.none) return s.slice(0, n);
    return (await run(this.start(s, n), this.until)) ?? TOO_MUCH;
  }

  private *start(s: string, n: number): Generator<number, string, void> {
    const head = s.slice(0, n + this.tail);
    return this.charge(head) ? redactAt(head, yield* this.ends(head), n) : TOO_MUCH;
  }

  /**
   * The set a form in `s` is of, null if none, "budget" past the budget, "late" past the deadline: the first of the
   * tool's own found, else the first of the others'. The others' are swept all through whatever's found.
   */
  async find(s: string): Promise<Sought | null | "budget" | "late"> {
    if (this.none) return null;
    const r = await run(this.first(s), this.until);
    return r === undefined ? "late" : r;
  }

  private *first(s: string): Generator<number, Sought | null | "budget", void> {
    if (!this.charge(s)) return "budget";
    const own = this.sets.length ? (yield* search(s, this.sets, true)).found : -1;
    if (own >= 0) return this.sets[own];
    const theirs = this.others.length ? (yield* sweep(s, this.others, true)).found : -1;
    return theirs < 0 ? null : this.others[theirs];
  }

  /** Whether there's budget left to check `s`, which then takes its share. */
  private charge(s: string): boolean {
    const cost = s.length * FORMS_PER_TOOL * [...this.sets, ...this.others].reduce((n, x) => n + x.weight, 0);
    if (cost > this.budget.left) return false;
    this.budget.left -= cost;
    return true;
  }
}

/**
 * Where `sets`' forms are in `s`: for each place one starts, the furthest end of one there (0: none; null when
 * `first`), and the set of one found (its index, -1: none); `first`: done at the first found. KMP, skipping ahead to
 * where the form's first LEAD characters are (seek): time linear in the text and the form, never in matches × length.
 * Each lead is looked for once, for all the forms that start with it, each going on from the first place it is after
 * where that form's own search got to, and those going on from a place compare as far as they start alike together;
 * forms whose lead isn't in `s` are passed over. Each form takes the steps its own search would. Steps every STEP_BATCH
 * steps it takes, and at its end, saying how many: each character it compares, and each it passes over looking for a
 * form's start. It lets go of a form and its table at each step and gets them again after (Sought), so a search waiting
 * for its turn keeps no forms alive.
 */
function* search(s: string, sets: Pick<Sought, "get">[], first: boolean): Generator<number, { ends: Int32Array | null; found: number }, void> {
  let ends: Int32Array | null = null;
  let found = -1;
  let steps = 0;
  // What it holds of the forms, in these alone: none before each yield, got again after (formsAt).
  let forms: string[] = [];
  let tables: Int32Array[] = [];
  let f = "";
  let table: Int32Array = NO_TABLE;
  // The forms, by their first LEAD characters: each lead is looked for once, for all the forms that start with it.
  const leads = new Map<string, [number, number][]>();
  for (let x = 0; x < sets.length; x++) {
    forms = sets[x].get().forms;
    for (let k = 0; k < forms.length; k++) {
      f = forms[k];
      if (!f || f.length > s.length) continue;
      const lead = f.slice(0, LEAD);
      (leads.get(lead) ?? leads.set(lead, []).get(lead)!).push([x, k]);
    }
  }
  [forms, f] = [[], ""];
  for (const [lead, those] of leads) {
    let p = yield* seek(s, lead, 0);
    if (p < 0) continue;
    // Where each form goes on from: the first place the lead is at or after it, as each form's own search would.
    const at = new Int32Array(those.length).fill(p);
    [forms, tables] = formsAt(sets, those);
    // How far the forms start alike: the ones that go on from a place compare that far together, as one, with any one's
    // table (each one's is the same that far), and only then each on its own.
    const alike = sameStart(forms);
    steps += alike * forms.length;
    const going: number[] = [];
    for (;;) {
      // The next place to look for the lead from: where the first of its forms goes on.
      let from = s.length;
      going.length = 0;
      for (let m = 0; m < those.length; m++) {
        // One whose own search went past here already goes on from where it got to.
        if (at[m] > p) from = Math.min(from, at[m]);
        else going.push(m);
      }
      steps += Math.ceil(those.length / SCAN_CHARS);
      let i = p;
      let j = 0;
      f = forms[0];
      table = tables[0];
      while (j < alike && i < s.length) {
        if (++steps >= STEP_BATCH) {
          [forms, tables, f, table] = [[], [], "", NO_TABLE];
          yield steps;
          steps = 0;
          [forms, tables] = formsAt(sets, those);
          [f, table] = [forms[0], tables[0]];
        }
        if (s.charCodeAt(i) === f.charCodeAt(j)) {
          i++;
          j++;
        } else if (j > 0) j = table[j - 1];
        else break;
      }
      for (const m of going) {
        // Each on its own from where they parted, as far as its own search would have gone from `p`.
        f = forms[m];
        table = tables[m];
        let k = i;
        let n = j;
        if (n === alike) {
          for (;;) {
            if (n === f.length) {
              found = those[m][0];
              if (first) return { ends: null, found };
              ends ??= new Int32Array(s.length);
              ends[k - n] = Math.max(ends[k - n], k);
              n = table[n - 1];
            }
            if (++steps >= STEP_BATCH) {
              [forms, tables, f, table] = [[], [], "", NO_TABLE];
              yield steps;
              steps = 0;
              [forms, tables] = formsAt(sets, those);
              [f, table] = [forms[m], tables[m]];
            }
            if (k >= s.length) break;
            if (s.charCodeAt(k) === f.charCodeAt(n)) {
              k++;
              n++;
            } else if (n > 0) n = table[n - 1];
            else break;
          }
        }
        at[m] = k + 1;
        from = Math.min(from, at[m]);
      }
      f = "";
      table = NO_TABLE;
      // Most often within the first stretch looked through (leadIn); past it, a stretch at a time (seek).
      if (from >= s.length) break;
      p = leadIn(s, lead, from);
      if (p >= 0) steps += Math.ceil((p - from + 1) / SCAN_CHARS);
      else if (from + SEEK_CHARS < s.length) {
        steps += SEEK_CHARS / SCAN_CHARS;
        [forms, tables] = [[], []];
        p = yield* seek(s, lead, from + SEEK_CHARS);
        [forms, tables] = formsAt(sets, those);
      } else steps += Math.ceil((s.length - from) / SCAN_CHARS);
      if (p < 0) break;
    }
    [forms, tables] = [[], []];
  }
  if (steps) yield steps;
  return { ends, found };
}

/** How many characters `forms` start with alike. */
function sameStart(forms: string[]): number {
  let n = forms[0].length;
  for (const f of forms) {
    let k = 0;
    while (k < n && f.charCodeAt(k) === forms[0].charCodeAt(k)) k++;
    n = k;
  }
  return n;
}

/** The forms `those` name ([set, form]) and their KMP tables (built when first needed). */
function formsAt(sets: Pick<Sought, "get">[], those: [number, number][]): [string[], Int32Array[]] {
  const forms: string[] = [];
  const tables: Int32Array[] = [];
  for (const [x, k] of those) {
    const got = sets[x].get();
    forms.push(got.forms[k]);
    tables.push(got.table(got.forms[k]));
  }
  return [forms, tables];
}
const NO_TABLE = new Int32Array(0);

/**
 * Where `lead` next is in `s` from `from` (-1: nowhere), looked for SEEK_CHARS at a time (a search for so few characters
 * takes time linear in what it looks through), stepping after each: SCAN_CHARS characters passed over count as a step.
 */
function* seek(s: string, lead: string, from: number): Generator<number, number, void> {
  for (let at = from; at < s.length; at += SEEK_CHARS) {
    const found = leadIn(s, lead, at);
    if (found >= 0) {
      yield Math.ceil((found - at + 1) / SCAN_CHARS);
      return found;
    }
    yield Math.ceil(Math.min(SEEK_CHARS, s.length - at) / SCAN_CHARS);
  }
  return -1;
}
/** Where `lead` first starts in `s` at `at` or after, before `at` + SEEK_CHARS; -1 if nowhere there. */
function leadIn(s: string, lead: string, at: number): number {
  const end = at + SEEK_CHARS;
  if (end >= s.length) return s.indexOf(lead, at);
  // One that starts before `end`, the rest of it after.
  const i = s.slice(at, end + lead.length - 1).indexOf(lead);
  return i < 0 ? -1 : at + i;
}
const LEAD = 4;
const SEEK_CHARS = 64 * 1024;
/**
 * The characters a search for a form's start passes over that take as long as a step of KMP, or less: on text made to
 * slow it (one character a lead starts with, over and over), about 7 ns each on this machine against about 4 ns a step,
 * counted as an eighth, so other work still runs every 2 Mi characters at most; on other text, far faster.
 */
const SCAN_CHARS = 8;
const STEP_BATCH = 4096;

/** For each prefix of `f`, the length of the longest shorter prefix that also ends it (KMP's failure table). */
function kmpTable(f: string): Int32Array {
  const table = new Int32Array(f.length);
  for (let i = 1, k = 0; i < f.length; i++) {
    while (k > 0 && f.charCodeAt(i) !== f.charCodeAt(k)) k = table[k - 1];
    if (f.charCodeAt(i) === f.charCodeAt(k)) k++;
    table[i] = k;
  }
  return table;
}

/**
 * Where `sets`' forms are in `s`, as search says it (the set of one found: the first found), in time that grows with
 * the text's length and its forms' lengths alone, never with what the text holds or how far it goes alike with one. For
 * each length a form has, every stretch of the text that long is hashed (two rolling hashes, keyed for each run of Hewn:
 * hashKeys) and compared with each form that long: none passed over, none left early, whatever's found. A stretch whose
 * hashes match a form's counts as found, so one that isn't it is hidden too; no text can be made so without the form.
 * For the stored secrets of the other tools a call's chain may reach, so a tool that hands back what its caller sends
 * can't be used to time a search for them. `first`: whether any is found, and which set (no `ends`), swept all through
 * as well. Steps for each stretch and each form compared; it holds the forms' hashes only.
 */
function* sweep(s: string, sets: Pick<Sought, "get">[], first: boolean): Generator<number, { ends: Int32Array | null; found: number }, void> {
  let ends: Int32Array | null = null;
  let found = -1;
  let steps = 0;
  const [a, b] = hashKeys();
  checkStats.swept += s.length;
  for (const { n, one, two, set } of sweepPlan(s, sets)) {
    // What the character leaving a stretch counted for in its hashes.
    const outA = powerOf(a, n - 1);
    const outB = powerOf(b, n - 1);
    let ha = 0;
    let hb = 0;
    for (let i = 0; i < s.length; i++) {
      const out = i < n ? 0 : s.charCodeAt(i - n);
      const c = s.charCodeAt(i);
      ha = (Math.imul((ha - Math.imul(out, outA)) | 0, a) + c) | 0;
      hb = (Math.imul((hb - Math.imul(out, outB)) | 0, b) + c) | 0;
      if (i + 1 >= n) {
        for (let k = 0; k < one.length; k++) {
          if (ha === one[k] && hb === two[k]) {
            if (found < 0) found = set[k];
            if (first) continue;
            ends ??= new Int32Array(s.length);
            ends[i + 1 - n] = Math.max(ends[i + 1 - n], i + 1);
          }
        }
      }
      if ((steps += 1 + one.length) >= STEP_BATCH) {
        yield steps;
        steps = 0;
      }
    }
  }
  if (steps) yield steps;
  return { ends, found };
}

/** The lengths `sets`' forms have, up to `s`'s, each with its forms' hashes and sets: worked out from the forms, not held. */
function sweepPlan(s: string, sets: Pick<Sought, "get">[]): { n: number; one: Int32Array; two: Int32Array; set: Int32Array }[] {
  const by = new Map<number, [number, number, number][]>();
  for (let x = 0; x < sets.length; x++) {
    const got = sets[x].get();
    const [one, two] = got.hashes();
    got.forms.forEach((f, k) => {
      if (f.length && f.length <= s.length) (by.get(f.length) ?? by.set(f.length, []).get(f.length)!).push([one[k], two[k], x]);
    });
  }
  return [...by].map(([n, those]) => ({ n, one: Int32Array.from(those, (t) => t[0]), two: Int32Array.from(those, (t) => t[1]), set: Int32Array.from(those, (t) => t[2]) }));
}

/**
 * The keys of sweep's two hashes (polynomials in them over 2^32): odd, of the largest order, and random for each run of
 * Hewn, so what the text holds can't be made to land on a form's hashes. Drawn when first needed (workerd draws no
 * random values at a module's start).
 */
const hashKeys = (): [number, number] => (keys ??= [key(), key()]);
let keys: [number, number] | undefined;
const key = () => (crypto.getRandomValues(new Uint32Array(1))[0] & ~7) | 5;

/** `f`'s hash with key `k`, as sweep works out a stretch's. */
function hashOf(f: string, k: number): number {
  let h = 0;
  for (let i = 0; i < f.length; i++) h = (Math.imul(h, k) + f.charCodeAt(i)) | 0;
  return h;
}

/** Key `k` to the power `e`, over 2^32. */
function powerOf(k: number, e: number): number {
  let r = 1;
  for (let x = k, n = e; n > 0; n >>>= 1, x = Math.imul(x, x)) if (n & 1) r = Math.imul(r, x);
  return r;
}

/**
 * Checks take turns, first come first served: CHECKS_AT_ONCE search at once across Hewn at most, one per call chain (its
 * deadline; a read of a log has one of its own), and one that has searched YIELD_STEPS lets other work run, then gives
 * its turn to the next waiting, if any. So however many calls are checked at once, only so many searches run and
 * hold forms (Sought), and a chain with much to check holds up others a turn at a time. A turn passes from whichever
 * check gives it up (all within the one platform).
 */
const turns = { running: new Set<Deadline>(), waiting: [] as { chain: Deadline; go: () => void }[] };

/** Whether `chain` got a turn, "now" when one was free, "waited" once one came; false once its deadline passes while it waits. */
function takeTurn(chain: Deadline): Promise<"now" | "waited" | false> {
  return new Promise((done) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let asking = true;
    const entry = {
      chain,
      go: () => {
        started = true;
        if (timer !== undefined) clearTimeout(timer);
        done(asking ? "now" : "waited");
      },
    };
    // Its deadline may move on (a model's wait is added back to it): it's out only once that has passed.
    const arm = () => {
      timer = setTimeout(
        () => {
          if (chain.remaining() > 0) return arm();
          const i = turns.waiting.indexOf(entry);
          if (i < 0) return;
          turns.waiting.splice(i, 1);
          done(false);
        },
        Math.max(0, chain.remaining()),
      );
    };
    checkStats.turns++;
    turns.waiting.push(entry);
    nextTurns();
    asking = false;
    if (!started) arm();
  });
}

function giveTurn(chain: Deadline) {
  turns.running.delete(chain);
  nextTurns();
}

/** Starts the first waiting checks of chains not running one, while there's room. */
function nextTurns() {
  for (let i = 0; i < turns.waiting.length && turns.running.size < CHECKS_AT_ONCE; ) {
    const { chain, go } = turns.waiting[i];
    if (turns.running.has(chain)) {
      i++;
      continue;
    }
    turns.waiting.splice(i, 1);
    turns.running.add(chain);
    checkStats.most = Math.max(checkStats.most, turns.running.size);
    go();
  }
}

/**
 * How many steps the checks have searched since other work last ran. A turn passes in a promise, so checks that follow
 * one another would run on without a break: counted across them all, every YIELD_STEPS lets other work run.
 */
let searched = 0;

/**
 * Runs a search in turns (takeTurn): its result, or undefined once `until`, its chain's deadline, has passed. One that
 * has its turn at once searches until it lets other work run, whenever it starts (a timed-out call's lines are checked
 * so); one that had to wait for it searches nothing past the deadline. What it works out of its forms meanwhile counts
 * as its steps (building).
 */
async function run<T>(steps: Generator<number, T, void>, until: Deadline): Promise<T | undefined> {
  const turn = await takeTurn(until);
  if (!turn) return undefined;
  let holding = true;
  try {
    if (turn === "waited" && until.remaining() <= 0) return undefined;
    for (;;) {
      const r = steps.next();
      searched += building;
      building = 0;
      if (r.done) return r.value;
      if ((searched += r.value) >= YIELD_STEPS) {
        searched = 0;
        // After other work, then behind everyone waiting, if anyone is: the next starts at once, so one check's steps
        // and the next one's are never run without other work between them.
        await new Promise((ok) => setTimeout(ok, 0));
        if (until.remaining() <= 0) return undefined;
        if (turns.waiting.length) {
          holding = false;
          giveTurn(until);
          if (!(await takeTurn(until))) return undefined;
          holding = true;
          if (until.remaining() <= 0) return undefined;
        }
      }
    }
  } finally {
    if (holding) giveTurn(until);
  }
}

/** A search run in turns as a check's is (the tests'), and how many checks hold or wait for a turn. */
export const inTurns = run;
export const turnsNow = () => ({ running: turns.running.size, waiting: turns.waiting.length });

/** `s` with what `ends` marks replaced by [secret], ones that overlap as one; to `stop` of it only (one starting before it whole). */
function redactAt(s: string, ends: Int32Array | null, stop = s.length): string {
  if (!ends) return s.slice(0, stop);
  let text = "";
  let at = 0;
  for (let i = 0; i < stop; i++) {
    if (!ends[i]) continue;
    let end = ends[i];
    for (let k = i + 1; k < end; k++) end = Math.max(end, ends[k]);
    text += `${s.slice(at, i)}[secret]`;
    at = end;
    i = end - 1;
  }
  return text + s.slice(at, Math.max(at, stop));
}

/** Console entries as the isolate handed them back: stored secrets out (cleanEach), then as lines, cut to what the log keeps. */
async function keptLines(entries: string[], hide: Hide): Promise<string[]> {
  const kept = await cleanEach(entries, hide);
  // Its "| " or "! " stays, however little of it is kept.
  const marked = kept.map((k, x) => {
    const mark = /^[|!] /.exec(entries[x])?.[0] ?? "";
    return k.startsWith(mark) ? k : `${mark}${k}`;
  });
  return capLines(consoleLines(marked));
}

/** Console entries none of which could be checked, each withheld (TOO_MUCH). */
const withheldLines = (entries: string[]) => capLines(entries.map((e) => `${/^[|!] /.exec(e)?.[0] ?? ""}${TOO_MUCH}`));

/**
 * `s` with stored secrets out: each whole one; then, if the isolate cut it (ISOLATE_CHARS, ending in "…"), its last
 * `tail` characters, where part of one the cut went through could be; and what's left cut to RAW_CHARS. As much goes
 * whatever the text holds, so what goes says nothing about it; a tail over MAX_TAIL leaves only "…". All of `texts` in
 * one check.
 */
async function cleanEach(texts: string[], hide: Hide): Promise<string[]> {
  const cut = texts.map((s) => s.length >= ISOLATE_CHARS && s.endsWith("…"));
  const kept = await hide.redactEach(texts.map((s, x) => (cut[x] ? s.slice(0, -1) : s)));
  return kept.map((k, x) => {
    if (k === TOO_MUCH) return k;
    if (!cut[x]) return k.length > RAW_CHARS ? `${k.slice(0, RAW_CHARS - 1)}…` : k;
    return `${hide.tail > MAX_TAIL ? "" : k.slice(0, Math.max(0, Math.min(RAW_CHARS - 1, k.length - hide.tail)))}…`;
  });
}
const clean = async (s: string, hide: Hide) => (await cleanEach([s], hide))[0];

/** `v` with stored secrets out of every string in it, keys too, through arrays and objects (an error's details), in one check. */
async function redactedAll(v: unknown, hide: Hide): Promise<unknown> {
  const texts: string[] = [];
  everyString(v, (s) => (texts.push(s), s));
  const kept = await hide.redactEach(texts);
  let x = 0;
  return everyString(v, () => kept[x++]);
}

/** `v` with `f` applied to every string in it, keys too, through arrays and objects, and to what's deeper than 6 as JSON. */
function everyString(v: unknown, f: (s: string) => string, depth = 0): unknown {
  if (typeof v === "string") return f(v);
  if (!v || typeof v !== "object") return v;
  if (depth > 6) {
    let s: string;
    try {
      s = JSON.stringify(v) ?? "";
    } catch {
      return "…";
    }
    return f(s);
  }
  if (Array.isArray(v)) return v.map((x) => everyString(x, f, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [f(k), everyString(x, f, depth + 1)]));
}

/** A search run to its end at once (the tests'). */
const runNow = <T>(steps: Generator<number, T, void>): T => {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
};

/** `needles` as they are, as a search gets them: the same set each time, or one worked out again each time if `fresh`. */
const soughtNow = (needles: string[], fresh: boolean) => {
  const set = new ToolSecrets(needles, 0);
  return [{ get: () => (fresh ? new ToolSecrets(needles, 0) : set) }];
};

/** `s` with each of `needles`, as they are, replaced by [secret], ones that overlap as one (the tests'). */
export const redacted = (s: string, needles: string[], fresh = false) => redactAt(s, runNow(search(s, soughtNow(needles, fresh), false)).ends);

/** Whether one of `needles`, as it is, is in `s` (the tests'). */
export const contains = (s: string, needles: string[], fresh = false) => runNow(search(s, soughtNow(needles, fresh), true)).found >= 0;

/**
 * `s` as `redacted` gives it, swept as another tool's (the tests'; `first`: only whether one is found), the steps the
 * sweep took, and whether it marked where (`ends`).
 */
export const swept = (s: string, needles: string[], first = false) => {
  const steps = sweep(s, soughtNow(needles, false), first);
  let taken = 0;
  for (;;) {
    const r = steps.next();
    if (r.done) return { text: redactAt(s, r.value.ends), found: r.value.found >= 0, steps: taken, marked: r.value.ends !== null };
    taken += r.value;
  }
};
