// SPDX-License-Identifier: AGPL-3.0-or-later
// Invocation: an operation run through its contract, with the call chain's checks (scope, cycles, depth,
// deadline, readiness, declared calls, the owner's confirmation), stored secrets kept in, and the call log.
import { type Agent, requireOwner, requireScope } from "../auth.ts";
import { PlatformError } from "../errors.ts";
import { type Deadline, deadlineOf } from "../deadline.ts";
import { capEntries, capError, capLines, consoleLines, ERROR_CHARS, ISOLATE_CHARS, MAX_TAIL, RAW_CHARS, SECRET_CHARS, SECRET_NEEDLES } from "../abi.ts";
import { secretNeedles, secretsRefusal } from "../secrets.ts";
import { abiAtLeast, type CapabilityManifest, compileSchema, connectOperation, type OperationManifest, opKey, schemaErrors } from "../manifest.ts";
import type { ModelHandler } from "../models.ts";
import type { CallHandler, ExecutionTarget } from "../ports.ts";
import { resolveHosts } from "./grants.ts";
import { Domain } from "./context.ts";
import { codeKey } from "./stalls.ts";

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
   * `record: false`: not written to the call log (Accounts' health checks, which run on every visit).
   * `readOnly`: a widget's call. Its own state may only be read, and the whole chain may run read
   * operations only, without a model (`readChain`, passed on to the operations it calls).
   * `origin`: who started the call chain (passed on to the operations it calls): an agent's
   * destructive call waits for the owner however many capabilities it goes through.
   */
  async invoke(
    agent: Agent,
    req: InvokeRequest,
    trace: string[] = [agent.id],
    within: Deadline | number = Date.now() + CALL_DEADLINE_MS,
    { record = true, readOnly = false, readChain = readOnly, origin = agent, reloaded = false, confirmed }: { record?: boolean; readOnly?: boolean; readChain?: boolean; origin?: Agent; reloaded?: boolean; confirmed?: { op: string; code: string } } = {},
  ): Promise<{ capabilityId: string; operation: string; result: unknown; deprecated?: string }> {
    const deadline = deadlineOf(within, CALL_DEADLINE_MS);
    requireScope(agent, "invoke");
    const cap = this.visibleActive(agent, req.capabilityId);
    // trace = [origin caller, ...capabilities on the call path]
    if (trace.slice(1).includes(cap.id)) throw new PlatformError("forbidden", `call cycle: ${[...trace, cap.id].join(" → ")}`);
    if (trace.length > MAX_CALL_DEPTH) throw new PlatformError("forbidden", `call depth exceeds ${MAX_CALL_DEPTH}: ${[...trace, cap.id].join(" → ")}`);
    if (deadline.remaining() <= 0) throw new PlatformError("operation_failed", `call chain deadline exceeded: ${[...trace, cap.id].join(" → ")}`);
    const status = this.platform.readiness(cap.id);
    const signIn = connectOperation(this.activeManifest(cap.id));
    const isSignIn = !!signIn && req.operation === "connect";
    if (isSignIn && agent.kind !== "user") throw new PlatformError("forbidden", `connect is ${cap.id}'s sign-in step: only the owner runs it, under Accounts in Hewn`);
    // The sign-in step fills the secrets, so it runs without them (everything else must be in place).
    const missingOnlySecrets = !status.ready && !status.suspended && !status.unsupportedAbi && !status.pendingGrants.length && !status.missingConfig.length && !status.missingDependencies.length;
    if (!status.ready && !(isSignIn && missingOnlySecrets)) throw new PlatformError("not_ready", status.suspended ? `${cap.id} is suspended: ${status.suspended.reason}. It runs again once the owner resumes it` : `${cap.id} is not ready`, status);
    const version = await this.loadVersion(cap.id, cap.activeVersion!);
    const manifest = version.row.manifest;
    let yes = confirmed;
    if (origin.kind === "agent" || readChain) {
      const op = resolveOperation(manifest, req.operation, req.operationVersion);
      const key = opKey(op.name, op.version);
      if (readChain && op.sideEffect !== "read") throw new PlatformError("forbidden", `widgets are read-only: ${cap.id}/${key} is a ${op.sideEffect} operation`);
      // A yes is for what the owner saw: on a call that started again on another version, it stands only for the same
      // operation in the same code.
      const saidYes = confirmed?.op === key && confirmed.code === version.code.hash;
      if (op.sideEffect === "destructive" && origin.kind === "agent" && !saidYes) await this.d.grants.confirmDestructive(origin, cap.id, key, req.input ?? {}, trace.slice(1), deadline), (yes = { op: key, code: version.code.hash });
    }
    // Another version went live while this call loaded its code or waited for the owner's yes, before its code
    // started: it starts again on that one, once. (A call whose code is already running finishes on the old code.)
    // Changed again by then: refused, to be called again; not the tool's failure.
    if (this.registry.getCapability(cap.id)?.activeVersion !== cap.activeVersion) {
      if (reloaded) throw new PlatformError("conflict", `${cap.id} was updated twice while this call waited; call it again`);
      return this.invoke(agent, req, trace, deadline, { record, readOnly, readChain, origin, reloaded: true, confirmed: yes });
    }
    // Only what is declared, granted and stored reaches the capability.
    const declared = manifest.requires?.secrets?.map((s) => s.name) ?? [];
    const secrets = Object.fromEntries(declared.flatMap((n) => (this.secrets.get(cap.id, n) === undefined ? [] : [[n, this.secrets.get(cap.id, n)!]])));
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
    };
    const declaredCalls = manifest.requires?.capabilities ?? [];
    // A destructive call further down the chain waiting for the owner: reported as such to whoever
    // started the chain, not as this operation's failure.
    let held: PlatformError | undefined;
    const onCall = async (c: { capabilityId: string; operation: string; input: unknown }) => {
      const dep = declaredCalls.find((d) => d.id === c.capabilityId && d.operations.includes(c.operation));
      if (!dep) throw new PlatformError("forbidden", `${cap.id} did not declare ${c.capabilityId}/${c.operation} in requires.capabilities`);
      if (!this.registry.grants(cap.id).has(`capability:${c.capabilityId}/${c.operation}`)) {
        throw new PlatformError("forbidden", `${cap.id} is not granted ${c.capabilityId}/${c.operation}`);
      }
      const [name, v] = c.operation.split("@");
      const principal: Agent = { id: `capability:${cap.id}`, kind: "capability", scopes: new Set(["invoke"]), capabilities: new Set([c.capabilityId]) };
      try {
        const r = await this.invoke(principal, { capabilityId: c.capabilityId, operation: name, operationVersion: Number(v), input: c.input }, [...trace, cap.id], deadline, { readChain, origin });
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
    // A backstop for code that hands out its credentials: no stored secret of this tool leaves in a result, an error or
    // a log line. What to look for is worked out once the call is back, from its secrets as they're stored then and as
    // it was given them (another call may have refreshed them meanwhile); one is hidden wherever it turns up, in what
    // the caller sent too. The tail taken off text the isolate cut (clean) comes from them, never from the text. The
    // call checks on a budget of its own (CHECK_BUDGET) and by its deadline.
    const budget = { left: this.platform.checkBudget, steps: 0 };
    let executed: Awaited<ReturnType<Invocation["execute"]>>;
    // The idle report: a call keeps Hewn awake while it runs, and a write wants a backup. A widget's reads don't count:
    // the page that asked for them does, unless it was the page's own refresh.
    const sideEffect = readChain ? "read" : sideEffectOf(manifest, req);
    const endCall = readChain ? undefined : this.platform.activity.call();
    try {
      executed = await this.execute(manifest, target, req, onCall, onModel, trace.join(" → "), { raw: true });
    } catch (e) {
      if (held) throw held;
      const err = e as PlatformError;
      const hide = new Hide(this.ownSecrets(cap.id, declared, secrets), budget, deadline);
      // Cut to what's kept and passed on once stored secrets are out (execute's `raw`).
      if (err instanceof Error) err.message = capError(await clean(err.message, hide));
      const logs = await keptLines((err.details as { logs?: string[] } | undefined)?.logs ?? [], hide);
      // The sign-in step handles credentials: neither its message nor its console lines are kept. A call that
      // failed because the tools stopped responding was told already, as a stall (stalls.ts).
      if (!record || (err.details as { stalled?: boolean } | undefined)?.stalled) {
        // nothing kept
      } else if (isSignIn) this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${err.code ?? "internal"}: (sign-in failed; details aren't kept)`, []);
      else {
        this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${err.code ?? "internal"}: ${err.message}`, logs);
        // Held up by another tool's code (Hewn's tools stopped responding): not this tool's failure to fix.
        if (!(err.details as { heldUp?: boolean } | undefined)?.heldUp) this.noteFailure(cap.id, { caller: trace[0], operation: req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation, error: err.message, input: await hide.redactStart(JSON.stringify(maskInput(req.input ?? {})) ?? "{}", FAILURE_INPUT_CHARS), logs });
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
      if (sideEffect !== "read") this.platform.activity.changed();
      // PROTOTYPE (hewn #249): the tool's number goes up, and its cached views count as old.
      if (sideEffect !== "read") (this.platform.dataChanges.set(req.capabilityId, (this.platform.dataChanges.get(req.capabilityId) ?? 0) + 1), this.registry.ageWidgetCache(req.capabilityId));
    }
    // `inserted` is validation's, not the caller's.
    const { secretUpdates, logs: rawLogs, inserted: _inserted, ...rest } = executed;
    // A tool's refreshed secrets are kept only once the call has succeeded and its result isn't withheld, all or none
    // (as no update is kept from an operation that fails; its writes to its database stay), and only within the
    // limits (abi.ts). They're looked for in what this call gives back if they're within them; if not, none of its
    // lines is kept.
    const updates: [string, string][] = [];
    for (const [name, value] of Object.entries(secretUpdates)) {
      if (declared.includes(name) && typeof value === "string") updates.push([name, value]);
      else this.logger(`ignored secret update '${name}' from ${cap.id}: not declared`);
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
    const pending = updates.length && !refused ? ToolSecrets.of(updates.flatMap(([, v]) => secretNeedles(v))) : undefined;
    const hide = new Hide([...(pending ? [pending] : []), ...this.ownSecrets(cap.id, declared, secrets)], budget, deadline);
    const input = () => hide.redactStart(JSON.stringify(maskInput(req.input ?? {})) ?? "{}", FAILURE_INPUT_CHARS);
    const operation = req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation;
    const fail = async (code: "operation_failed" | "forbidden", message: string, note: boolean, logs: string[]) => {
      if (record) this.capabilityLog(cap.id, trace.join(" → "), req, started, `ERROR ${code}: ${message}`, isSignIn ? [] : logs);
      if (record && !isSignIn && note) this.noteFailure(cap.id, { caller: trace[0], operation, error: message, input: await input(), logs });
      this.logger(message);
      return new PlatformError(code, message);
    };
    // The result first, then the lines: past the call's budget or its deadline, what's left is withheld.
    const result = JSON.stringify(rest.result ?? null);
    const found = refused ? null : await hide.find(result);
    const logs = refused ? withheldLines(rawLogs) : await keptLines(rawLogs, hide);
    // A refreshed secret it can't keep (a sign-in that stops working next time): the tool's failure, said so.
    if (refused) throw await fail("operation_failed", `${cap.id} ${refused}, so ${updates.length > 1 ? "none of its updates were" : "it wasn't"} kept`, true, logs);
    if (found !== null) {
      // One of its stored secrets is the tool's bug, worth asking the builder to fix, and so is a result too large to
      // check.
      const message =
        found === "budget"
          ? `${cap.id}/${rest.operation} returned a result too large to check for stored secrets, so it was withheld: return less at once (page it)`
          : found === "late"
            ? `${cap.id}/${rest.operation} ran out of time before its result was checked for stored secrets, so it was withheld`
            : `${cap.id}/${rest.operation} returned one of its stored secrets; the result was withheld`;
      throw await fail("forbidden", message, found !== "late", logs);
    }
    if (updates.length) {
      const late = refusal();
      if (late) throw await fail("operation_failed", `${cap.id} ${late}, so ${updates.length > 1 ? "none of its updates were" : "it wasn't"} kept`, true, logs);
      for (const [name, value] of updates) {
        this.secrets.set(cap.id, name, value);
        this.logger(`secret ${name} refreshed by ${cap.id}`);
      }
    }
    const used = resolveOperation(manifest, req.operation, req.operationVersion);
    const out = used.deprecated ? { ...rest, deprecated: `${rest.operation} is deprecated${used.deprecated.replacement ? `; use ${used.deprecated.replacement}` : ""}${used.deprecated.note ? ` (${used.deprecated.note})` : ""}` } : rest;
    if (record) this.capabilityLog(cap.id, trace.join(" → "), req, started, "ok", isSignIn ? [] : logs);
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
  private capabilityLog(id: string, caller: string, req: InvokeRequest, started: number, outcome: string, lines: string[]) {
    try {
      const now = new Date();
      const op = req.operationVersion ? `${req.operation}@${req.operationVersion}` : req.operation;
      // One line: an error's message may break over several.
      this.registry.addCapabilityLog(id, now.toISOString(), `${now.toISOString()} ${caller} ${op} ${outcome.replace(/\s*\n\s*/g, " ")} ${now.getTime() - started}ms`, lines);
    } catch {
      // logging must never break a call
    }
  }

  /**
   * The tool's last failed calls (newest first, at most 10), for "Ask builder to fix this": what ran,
   * who started it, the error, the input and the last console lines. Owner only; never secrets (the
   * sign-in step isn't kept, and stored secrets are redacted as in the log).
   */
  private noteFailure(id: string, f: { caller: string; operation: string; error: string; input: string; logs: string[] }) {
    try {
      const key = `failures:${id}`;
      const entry = { at: new Date().toISOString(), caller: f.caller, operation: f.operation, error: f.error.slice(0, 1000), input: f.input.slice(0, FAILURE_INPUT_CHARS), logs: f.logs.slice(-10).map((l) => l.slice(0, 300)) };
      // Kept no longer than the call log (Settings › Data › Keep call logs; 0 = forever).
      const days = this.platform.logRetentionDays();
      const since = days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : "";
      this.registry.setKv(key, [entry, ...(this.registry.getKv<(typeof entry)[]>(key) ?? [])].filter((x) => x.at >= since).slice(0, 10));
    } catch {
      // never breaks a call
    }
  }

  recentFailures(owner: Agent, capabilityId: string) {
    requireOwner(owner);
    this.visibleActive(owner, capabilityId);
    return this.registry.getKv<{ at: string; caller: string; operation: string; error: string; input: string; logs: string[] }[]>(`failures:${capabilityId}`) ?? [];
  }

  /** The last `n` lines of a capability's call log. */
  logLines(capabilityId: string, n: number): string[] {
    return this.registry.capabilityLogLines(capabilityId, n);
  }

  /**
   * A tool's call log, for the owner or an agent that may see it (`capabilities_logs`): its last `n` calls (default
   * 20, at most 100), newest first, an `operation`'s only if given ("name", or "name@2": the calls that asked for
   * version 2), each with the lines its code printed. Stored secrets are redacted again, for one set after a line
   * was kept. An agent's reads show in Activity, one row while it keeps reading: reading the log is reading the tool.
   */
  async callLog(agent: Agent, capabilityId: string, { n, operation }: { n?: number; operation?: string } = {}): Promise<{ capabilityId: string; entries: CallLogEntry[] }> {
    requireScope(agent, ...LOG_SCOPES);
    const cap = this.visibleActive(agent, capabilityId);
    const count = Math.min(Math.max(Math.trunc(Number(n ?? LOG_N)) || LOG_N, 1), LOG_MAX_N);
    const matches = (op: string) => !operation || op === operation || (!operation.includes("@") && op.split("@")[0] === operation);
    const redact = this.storedSecretRedactor(cap.id);
    const heads = (await this.callLogHeads(cap.id, operation ? LOG_SCAN : count, redact)).filter((h) => matches(h.operation)).slice(0, count);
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
    for (const r of this.registry.capabilityLogHeadersWithIds(capabilityId, n)) {
      const kept = callLogHeader(r.header);
      const text = await redact(r.header);
      const head = text === TOO_MUCH ? kept && withheld(kept) : callLogHeader(text);
      if (head) out.push({ ...head, id: r.id, lineCount: r.lines });
    }
    return out;
  }

  private async callLogEntries(capabilityId: string, ids: number[], redact = this.storedSecretRedactor(capabilityId)): Promise<Map<number, CallLogEntry>> {
    const out = new Map<number, CallLogEntry>();
    for (const r of this.registry.capabilityLogEntriesByIds(capabilityId, ids)) {
      const kept = callLogEntry(r.entry);
      const text = await redact(r.entry);
      const e = text === TOO_MUCH ? kept && { ...withheld(kept), lines: kept.lines.length ? [TOO_MUCH] : [] } : callLogEntry(text);
      if (e) out.set(r.id, e);
    }
    return out;
  }

  /**
   * Replaces the tool's stored secrets (those its live version declares) with [secret] in its call log as it's read,
   * for one set after a line was kept, worked out once for the read. A read has a call's budget and deadline: past
   * either, an entry is withheld (TOO_MUCH).
   */
  private storedSecretRedactor(capabilityId: string): (s: string) => Promise<string> {
    const needles = this.storedNeedles(capabilityId);
    const sets = needles.length ? [ToolSecrets.of(needles)] : [];
    const budget = { left: this.platform.checkBudget, steps: 0 };
    const until = deadlineOf(undefined, CALL_DEADLINE_MS);
    return (s) => new Hide(sets, budget, until).redact(s);
  }

  /** A tool's stored secrets (those its live version declares), as what to look for (secretNeedles). */
  private storedNeedles(capabilityId: string): string[] {
    return Object.values(this.storedSecrets(capabilityId)).flatMap(secretNeedles);
  }

  /**
   * What a call of a tool looks for (ToolSecrets), none if it has no secrets: those `declared` as they're stored now,
   * and the values it was `given`.
   */
  private ownSecrets(capabilityId: string, declared: string[], given: Record<string, string>): ToolSecrets[] {
    const values = new Set(Object.values(given));
    for (const name of declared) {
      const v = this.secrets.get(capabilityId, name);
      if (v !== undefined) values.add(v);
    }
    const needles = [...new Set([...values].flatMap(secretNeedles))];
    return needles.length ? [ToolSecrets.of(needles)] : [];
  }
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
  /** "ok", or "ERROR <code>: <message>". */
  outcome: string;
  ms: number;
  /** What its code printed, in order: "| " for console.log, info and debug, "! " for warn and error. */
  lines: string[];
}

/** A call-log header: "<at> <call path> <op> <outcome…> <ms>ms" (the call path may hold " → "). */
function callLogHeader(header: string): Omit<CallLogEntry, "lines"> | undefined {
  const m = /^(\S+) (.+?) ([a-z][a-z0-9_]*(?:@\d+)?) (ok|ERROR .*) (\d+)ms$/.exec(header);
  if (!m) return undefined;
  const path = m[2].split(" → ");
  return { at: m[1], caller: path[0], via: path.slice(1), operation: m[3], outcome: m[4], ms: Number(m[5]) };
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
 * counts its length × FORMS_PER_TOOL (× ToolSecrets.weight), whatever the secrets hold and whatever's found, so where
 * it runs out says nothing about them. Enough for a result of 32 Mi characters; past it, text is withheld (TOO_MUCH),
 * never passed on unchecked. A check lets other work run every YIELD_STEPS steps of its search, and stops at its call's
 * deadline, so however much a call has to check, Hewn keeps answering meanwhile.
 */
export const CHECK_BUDGET = 32 * 1024 * 1024 * FORMS_PER_TOOL;
const YIELD_STEPS = 256 * 1024;
/** In place of text a call, or a read of a log, had no budget or time left to check. */
export const TOO_MUCH = "[hidden: too much to check]";

/**
 * One tool's stored secrets as what's looked for (hidden), each form's KMP table built when it's first needed. `weight`:
 * how many tools' worth of forms they are, 1 within the limits (more only for secrets stored before them: a check counts
 * those coarsely).
 */
class ToolSecrets {
  readonly forms: string[];
  readonly tail: number;
  readonly weight: number;
  private readonly tables = new Map<string, Int32Array>();
  constructor(forms: string[], tail: number) {
    this.forms = forms;
    this.tail = tail;
    this.weight = Math.max(1, Math.ceil(forms.length / FORMS_PER_TOOL));
  }

  static of(needles: string[]): ToolSecrets {
    const { forms, tail } = hidden(needles);
    return new ToolSecrets(forms, tail);
  }

  table(form: string): Int32Array {
    return this.tables.get(form) ?? this.tables.set(form, kmpTable(form)).get(form)!;
  }
}

/**
 * How much a call, or a read of a log, may still check (`left`), and how many steps its checks have taken since other
 * work last ran (`steps`), all its texts together.
 */
interface Budget {
  left: number;
  steps: number;
}

/** What a call, or a read of a log, hides: `sets` on `budget`, and `tail`, the most any of them takes off text the isolate cut. */
class Hide {
  readonly sets: ToolSecrets[];
  readonly tail: number;
  private readonly budget: Budget;
  private readonly until?: Deadline;
  /** `until`: a call's deadline, past which a check stops, withholding what it was to check. */
  constructor(sets: ToolSecrets[], budget: Budget, until?: Deadline) {
    this.sets = sets;
    this.budget = budget;
    this.until = until;
    this.tail = sets.reduce((n, x) => Math.max(n, x.tail), TAIL_STEP);
  }

  /** `s` with each form found replaced by [secret], ones that overlap as one; TOO_MUCH past the budget or the deadline. */
  async redact(s: string): Promise<string> {
    if (!this.sets.length) return s;
    if (!this.charge(s)) return TOO_MUCH;
    const r = await run(search(s, this.sets, false), this.budget, this.until);
    return r ? redactAt(s, r.ends) : TOO_MUCH;
  }

  /**
   * The first `n` characters of `s` with stored secrets out, worked out from its first `n` + `tail` only: one that starts
   * before `n` ends within those, and goes whole. For what's kept of a long text, without checking all of it.
   */
  async redactStart(s: string, n: number): Promise<string> {
    if (s.length <= n) return this.redact(s);
    if (!this.sets.length) return s.slice(0, n);
    const head = s.slice(0, n + this.tail);
    if (!this.charge(head)) return TOO_MUCH;
    const r = await run(search(head, this.sets, false), this.budget, this.until);
    return r ? redactAt(head, r.ends, n) : TOO_MUCH;
  }

  /** The set of the first form found in `s`: null if none, "budget" past the budget, "late" past the deadline. */
  async find(s: string): Promise<ToolSecrets | null | "budget" | "late"> {
    if (!this.sets.length) return null;
    if (!this.charge(s)) return "budget";
    const r = await run(search(s, this.sets, true), this.budget, this.until);
    return r ? r.by : "late";
  }

  /** Whether there's budget left to check `s`, which then takes its share. */
  private charge(s: string): boolean {
    const cost = s.length * FORMS_PER_TOOL * this.sets.reduce((n, x) => n + x.weight, 0);
    if (cost > this.budget.left) return false;
    this.budget.left -= cost;
    return true;
  }
}

/**
 * Where `sets`' forms are in `s`: for each place one starts, the furthest end of one there (0: none; null when `first`),
 * and the set the first one found is of; `first`: done at that one. KMP, skipping ahead to where the form's first
 * LEAD characters are (seek): time linear in the text and the form, never in matches × length. A form whose first
 * characters aren't in `s` (looked for once for each) is passed over. Steps every STEP_BATCH steps it takes, and at its
 * end, saying how many: each character it compares, and each it passes over looking for a form's start.
 */
function* search(s: string, sets: ToolSecrets[], first: boolean): Generator<number, { ends: Int32Array | null; by: ToolSecrets | null }, void> {
  let ends: Int32Array | null = null;
  let by: ToolSecrets | null = null;
  const starts = new Map<string, number>();
  let steps = 0;
  for (const set of sets) {
    for (const f of set.forms) {
      if (!f || f.length > s.length) continue;
      const lead = f.slice(0, LEAD);
      let start = starts.get(lead);
      if (start === undefined) starts.set(lead, (start = yield* seek(s, lead, 0)));
      if (start < 0) continue;
      const table = set.table(f);
      for (let i = start, j = 0; i >= 0 && i < s.length; ) {
        if (++steps >= STEP_BATCH) {
          yield steps;
          steps = 0;
        }
        if (s.charCodeAt(i) === f.charCodeAt(j)) {
          i++;
          if (++j < f.length) continue;
          if (first) return { ends: null, by: set };
          ends ??= new Int32Array(s.length);
          ends[i - j] = Math.max(ends[i - j], i);
          by ??= set;
          j = table[j - 1];
        } else if (j > 0) j = table[j - 1];
        else {
          // Most often within the first stretch looked through (leadIn); past it, a stretch at a time (seek).
          const from = i + 1;
          i = leadIn(s, lead, from);
          if (i >= 0) steps += Math.ceil((i - from + 1) / SCAN_CHARS);
          else if (from + SEEK_CHARS < s.length) {
            steps += SEEK_CHARS / SCAN_CHARS;
            i = yield* seek(s, lead, from + SEEK_CHARS);
          } else steps += Math.ceil((s.length - from) / SCAN_CHARS);
        }
      }
    }
  }
  if (steps) yield steps;
  return { ends, by };
}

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
 * Runs a search, letting other work run every YIELD_STEPS steps, counted across the texts of one call or read (`pace`):
 * its result, or undefined once `until` has passed.
 */
async function run<T>(steps: Generator<number, T, void>, pace: { steps: number }, until?: Deadline): Promise<T | undefined> {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if ((pace.steps += r.value) >= YIELD_STEPS) {
      pace.steps = 0;
      await new Promise((ok) => setTimeout(ok, 0));
      if (until && until.remaining() <= 0) return undefined;
    }
  }
}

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

/** Console entries as the isolate handed them back: stored secrets out (clean), then as lines, cut to what the log keeps. */
async function keptLines(entries: string[], hide: Hide): Promise<string[]> {
  const kept: string[] = [];
  for (const e of entries) {
    // Its "| " or "! " stays, however little of it is kept.
    const mark = /^[|!] /.exec(e)?.[0] ?? "";
    const k = await clean(e, hide);
    kept.push(k.startsWith(mark) ? k : `${mark}${k}`);
  }
  return capLines(consoleLines(kept));
}

/** Console entries none of which could be checked, each withheld (TOO_MUCH). */
const withheldLines = (entries: string[]) => capLines(entries.map((e) => `${/^[|!] /.exec(e)?.[0] ?? ""}${TOO_MUCH}`));

/**
 * `s` with stored secrets out: each whole one; then, if the isolate cut it (ISOLATE_CHARS, ending in "…"), its last
 * `tail` characters, where part of one the cut went through could be; and what's left cut to RAW_CHARS. As much goes
 * whatever the text holds, so what goes says nothing about it; a tail over MAX_TAIL leaves only "…".
 */
async function clean(s: string, hide: Hide): Promise<string> {
  const cut = s.length >= ISOLATE_CHARS && s.endsWith("…");
  const kept = await hide.redact(cut ? s.slice(0, -1) : s);
  if (kept === TOO_MUCH) return kept;
  if (!cut) return kept.length > RAW_CHARS ? `${kept.slice(0, RAW_CHARS - 1)}…` : kept;
  return `${hide.tail > MAX_TAIL ? "" : kept.slice(0, Math.max(0, Math.min(RAW_CHARS - 1, kept.length - hide.tail)))}…`;
}

/** `v` with stored secrets out of every string in it, keys too, through arrays and objects (an error's details). */
async function redactedAll(v: unknown, hide: Hide, depth = 0): Promise<unknown> {
  if (typeof v === "string") return hide.redact(v);
  if (!v || typeof v !== "object") return v;
  if (depth > 6) {
    let s: string;
    try {
      s = JSON.stringify(v) ?? "";
    } catch {
      return "…";
    }
    return hide.redact(s);
  }
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    for (const x of v) out.push(await redactedAll(x, hide, depth + 1));
    return out;
  }
  const out: [string, unknown][] = [];
  for (const [k, x] of Object.entries(v)) out.push([await hide.redact(k), await redactedAll(x, hide, depth + 1)]);
  return Object.fromEntries(out);
}

/** A search run to its end at once (the tests'). */
const runNow = <T>(steps: Generator<number, T, void>): T => {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
};

/** `s` with each of `needles`, as they are, replaced by [secret], ones that overlap as one (the tests'). */
export const redacted = (s: string, needles: string[]) => redactAt(s, runNow(search(s, [new ToolSecrets(needles, 0)], false)).ends);

/** Whether one of `needles`, as it is, is in `s` (the tests'). */
export const contains = (s: string, needles: string[]) => runNow(search(s, [new ToolSecrets(needles, 0)], true)).by !== null;
