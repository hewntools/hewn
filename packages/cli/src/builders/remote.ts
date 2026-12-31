// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's builder and intake run by the host (HEWN_BUILD_URL), on its own model keys: the host can run
// them elsewhere, so this Hewn holds no model key, only its token for the service. The protocol is in
// docs/internal/remote-builder.md. Validation, tests and promotion stay in Hewn, as for any builder.
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fromBase64, isArtefact, toBase64 } from "@hewntools/core/files.ts";
import { type CheckJson, checkToJson } from "@hewntools/core/checks.ts";
import { builderPrompt, resumePrompt } from "./cli.ts";
import type { BuildJob, CapabilityBuilder } from "./types.ts";
import { readTree, writeTree } from "../workbench.ts";
import { intakeImages, parseIntake, partialReply, promptFor, schemaFor } from "../intake.ts";
import type { Intake } from "../intake.ts";
import type { JobModel } from "@hewntools/host-workerd/surface/host.ts";
import type { HostGenerateRequest, HostGenerateResult, HostModels } from "@hewntools/core/models.ts";
import { oldAppIdKeys } from "../old-names.ts";

export interface RemoteJobs {
  /** The service's base URL, e.g. https://builds.example.com/ (HEWN_BUILD_URL). */
  url: string;
  /** This Hewn's token for it (HEWN_BUILD_TOKEN): the only credential this Hewn holds. */
  token: string;
  /** What the owner sees it called (HEWN_BUILD_NAME). */
  label: string;
  fetch?: typeof fetch;
}

/** The remote builder and intake, when the environment names a service. */
export function remoteJobsFromEnv(env: NodeJS.ProcessEnv = process.env): RemoteJobs | undefined {
  if (!env.HEWN_BUILD_URL) return undefined;
  // The token goes with every request: https, except to this machine (a service beside Hewn, tests).
  const url = URL.canParse(env.HEWN_BUILD_URL) ? new URL(env.HEWN_BUILD_URL) : undefined;
  const local = url && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new Error("HEWN_BUILD_URL must be an https URL (http only to localhost)");
  return { url: env.HEWN_BUILD_URL, token: env.HEWN_BUILD_TOKEN ?? "", label: env.HEWN_BUILD_NAME || "Remote builder" };
}

const stamp = () => new Date().toTimeString().slice(0, 8);
const endpoint = (r: RemoteJobs, path: string) => new URL(path, r.url.endsWith("/") ? r.url : `${r.url}/`);

/**
 * A service failure: refused (it declined, e.g. over quota) or unavailable (bad token, gone) never retry;
 * paused (a build stopped part-way, its work kept by the service) waits for the owner's Continue.
 */
const failure = (message: string, kind?: "refused" | "unavailable" | "paused") => Object.assign(new Error(message), kind ? { [kind]: true } : {});

/** A path the service may write: relative, inside the workspace, and not an artefact (node_modules …). */
const writable = (p: string) => !!p && !p.startsWith("/") && !p.includes("\\") && !p.split("/").some((s) => s === "" || s === "." || s === "..") && !isArtefact(p);

/**
 * POST a JSON body and read the NDJSON events back as they come. A refusal may also arrive as the
 * status (402, 403 or 429 with `{ "refused": "…" }`).
 */
async function stream(r: RemoteJobs, path: string, body: unknown, onEvent: (e: Record<string, any>) => void, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await (r.fetch ?? fetch)(endpoint(r, path), { method: "POST", headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json", accept: "application/x-ndjson" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
    throw new Error(`${r.label} couldn't be reached: ${(e as Error).message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let j: Record<string, unknown> = {};
    try {
      j = JSON.parse(text);
    } catch {
      // not JSON
    }
    if (typeof j.refused === "string") throw failure(j.refused, "refused");
    if (res.status === 401 || res.status === 403) throw failure(`${r.label} didn't accept this Hewn's token (HTTP ${res.status})`, "unavailable");
    throw new Error(`${r.label}: HTTP ${res.status}${typeof j.error === "string" ? `: ${j.error}` : ""}`);
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read().catch((e) => {
      if (signal?.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
      throw new Error(`${r.label} went away mid-way: ${(e as Error).message}`);
    });
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      let e: Record<string, any>;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      onEvent(e);
    }
  }
  if (pending.trim()) {
    try {
      onEvent(JSON.parse(pending));
    } catch {
      // a torn last line
    }
  }
}

/** POST a JSON body to the service; anything but a 2xx throws. */
async function post(r: RemoteJobs, path: string, body: unknown, signal?: AbortSignal) {
  const res = await (r.fetch ?? fetch)(endpoint(r, path), { method: "POST", headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** The workspace becomes the tree the service sent: every path checked before anything is written, and files it doesn't list deleted. */
function replaceWorkspace(r: RemoteJobs, workspace: string, files: Record<string, unknown>) {
  const returned = new Map<string, Uint8Array>();
  for (const [p, b] of Object.entries(files)) {
    if (typeof b !== "string" || !writable(p)) throw new Error(`${r.label} returned a path Hewn won't write: ${p.slice(0, 120)}`);
    returned.set(p, fromBase64(b));
  }
  for (const p of Object.keys(readTree(workspace))) if (!returned.has(p)) rmSync(join(workspace, p), { force: true });
  writeTree(workspace, Object.fromEntries(returned));
}

/**
 * The builder: the workspace goes to the service, the builder's activity streams back into the
 * transcript, and the workspace it returns replaces this one. Then Hewn validates it as always.
 * When Hewn offers `check`, the service's builder may check its work as it goes: a `check` event
 * with the workspace as it is, checked here, and the result posted back.
 */
export function remoteBuilder(r: RemoteJobs): CapabilityBuilder {
  return {
    name: "remote",
    build: async (job: BuildJob) => {
      const write = (line: string) => appendFileSync(job.logPath, `${stamp()} ${line}\n`);
      write(`===== attempt ${job.attempt}${job.pass ? `, the ${job.pass.name} pass` : ""}: ${r.label} =====`);
      const files = Object.fromEntries(Object.entries(readTree(job.workspace)).map(([p, b]) => [p, toBase64(b)]));
      let result: Record<string, string> | undefined;
      let error: Record<string, any> | undefined;
      let done = false;
      // One check at a time, in the order asked; each answered to the service, which waits for it.
      let checking = Promise.resolve();
      // Once the stream has ended, a check still waiting its turn touches nothing: it answers that the build ended.
      let ended = false;
      // A check as sent: the workspace written as it is, checked, and the result (or why it couldn't run) for the service.
      const check = async (c: { id: string; files?: unknown }): Promise<CheckJson | { error: string }> => {
        try {
          if (c.files && typeof c.files === "object") replaceWorkspace(r, job.workspace, c.files as Record<string, unknown>);
          const checked = checkToJson(await job.check!(c.id));
          write(`check ${c.id}: ${checked.passed ? "passed" : "failed"}`);
          return checked;
        } catch (e) {
          write(`check ${c.id} couldn't run: ${(e as Error).message}`);
          return { error: (e as Error).message };
        }
      };
      const answer = (c: { id: string; files?: unknown }) =>
        (checking = checking.then(async () => {
          const out = ended ? { error: "the build ended" } : await check(c);
          await post(r, `v1/builds/${encodeURIComponent(job.buildId)}/checks/${c.id}`, out, job.signal).catch((e) => write(`check ${c.id}: couldn't send the result: ${(e as Error).message}`));
        }));
      try {
        await stream(
          r,
          "v1/builds",
          // `session`: one per build, so the service may resume its own session on a later attempt (the prompt stays whole).
          // `pause`: this Hewn shows a `{ paused }` outcome as paused, with Continue and Stop (an older one gets `refused`).
          // `check`: Hewn answers `check` events (a service that doesn't know it builds without).
          // `pass`: this attempt is a pass on a candidate that validated (the prompt says what it asks), for the service to label or price.
          // `resumePrompt` (a later attempt): what a local builder says when it resumes its session, for a service that keeps one.
          // `appId`, and `capabilityId` beside it (REMOVED IN 0.6.0: `...oldAppIdKeys(…)`; the rest stays): a host's builder before 0.5.0 reads only `capabilityId`.
          { buildId: job.buildId, session: job.buildId, pause: true, appId: job.capabilityId, ...oldAppIdKeys(job.capabilityId), kind: job.kind, attempt: job.attempt, ...(job.retryOf ? { retryOf: job.retryOf } : {}), ...(job.feedback ? { feedback: job.feedback } : {}), ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}), ...(job.check ? { check: true } : {}), ...(job.pass ? { pass: job.pass.name } : {}), prompt: builderPrompt(job), ...(job.attempt > 1 ? { resumePrompt: resumePrompt(job) } : {}), files },
          (e) => {
            if (typeof e.activity === "string") {
              write(e.activity);
              job.onActivity?.(e.activity);
            }
            if (typeof e.model === "string") job.onModel?.(e.model);
            // What the host charged for this attempt, in its own unit; shown as given.
            if (e.charge && typeof e.charge.amount === "number" && typeof e.charge.unit === "string") job.onCharge?.({ amount: e.charge.amount, unit: e.charge.unit });
            // One file mid-build (the icon, written first), so Home and the build page show it while it builds.
            // The final `files` event still replaces the whole tree.
            if (e.file && typeof e.file.path === "string" && typeof e.file.content === "string" && writable(e.file.path)) {
              try {
                writeTree(job.workspace, { [e.file.path]: fromBase64(e.file.content) });
              } catch {
                // Can't be written as sent (a file where a directory is): it's only a preview, skip it.
              }
            }
            if (e.check && typeof e.check.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(e.check.id) && job.check) void answer(e.check);
            if (e.files && typeof e.files === "object") result = e.files;
            if (e.done === true) done = true;
            if (typeof e.refused === "string") error = { refused: e.refused };
            else if (typeof e.paused === "string") error = { paused: e.paused };
            else if (typeof e.error === "string") error = e;
          },
          job.signal,
        );
      } finally {
        // Whatever the outcome (finished, refused, paused, failed, cancelled): no check runs after the attempt.
        ended = true;
        await checking;
      }
      if (error?.refused) throw failure(error.refused, "refused");
      // Paused even without a note (`{ "paused": "" }`): Hewn has words of its own.
      if (error && "paused" in error) throw failure(error.paused || "The builder's host paused it.", "paused");
      if (error) throw failure(error.error, error.unavailable ? "unavailable" : undefined);
      // The stream closing early (the service crashed, a proxy cut it) isn't a finished build.
      if (!done) throw new Error(`${r.label} ended without finishing`);
      if (!result) throw new Error(`${r.label} finished without returning the workspace`);
      // The returned tree is the whole candidate.
      replaceWorkspace(r, job.workspace, result);
    },
  };
}

/**
 * The intake: one session per conversation (`session`), each turn a request whose answer streams
 * back as it is written. Hewn writes the prompt and reads the reply, as with a local CLI; the service
 * runs the model on its keys, with web lookup.
 */
export function remoteIntake(r: RemoteJobs, run: JobModel = {}): Intake {
  return async (req, onProgress, signal) => {
    let text = "";
    let result: string | undefined;
    let error: Record<string, any> | undefined;
    // `attachments`: the images the owner attached (text files are in the prompt), for the service to show the model.
    const images = intakeImages(req).map(({ kind, name, mediaType, data }) => ({ kind, name, mediaType, data }));
    await stream(
      r,
      "v1/intake",
      { session: req.session ?? null, mode: req.mode, prompt: await promptFor(req, { web: true }), schema: schemaFor(req), ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}), ...(images.length ? { attachments: images } : {}) },
      (e) => {
        if (typeof e.text === "string") {
          text += e.text;
          onProgress?.(partialReply(text));
        }
        if (typeof e.activity === "string") onProgress?.({ activity: e.activity });
        // What this turn cost, in the host's unit: recorded for "Credits used", never shown in the chat.
        if (e.charge && typeof e.charge === "object") onProgress?.({ charge: e.charge });
        if (typeof e.result === "string") result = e.result;
        if (typeof e.refused === "string") error = { refused: e.refused };
        else if (typeof e.error === "string") error = e;
      },
      signal,
    );
    if (error?.refused) throw failure(error.refused, "refused");
    if (error) throw failure(`intake failed: ${error.error}`, error.unavailable ? "unavailable" : undefined);
    if (!result) throw new Error(`intake failed: ${r.label} returned no reply`);
    return parseIntake(result, req.mode, req.current);
  };
}

/**
 * A model call as a host with HEWN_BUILD_URL takes it: `appId`, and `capabilityId` beside it, REMOVED IN 0.6.0 (a host's builder
 * before 0.5.0 reads only `capabilityId`).
 */
const generateBody = ({ capabilityId, ...rest }: HostGenerateRequest) => ({ appId: capabilityId, ...oldAppIdKeys(capabilityId), ...rest });

/**
 * Tools' model calls on the host's keys (hosted): one JSON request per `ctx.model.generate`, one
 * JSON reply. A refusal (any status, `{ refused }`) is final and goes to the tool's caller as is;
 * a failed call may still carry the charge for a model that answered.
 */
export function remoteGenerate(r: RemoteJobs): HostModels {
  return async (req, signal) => {
    let res: Response;
    try {
      res = await (r.fetch ?? fetch)(endpoint(r, "v1/generate"), { method: "POST", headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(generateBody(req)), signal });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new Error(`${r.label} couldn't be reached: ${(e as Error).message}`);
    }
    const text = await res.text().catch(() => "");
    let j: Record<string, any> = {};
    try {
      j = JSON.parse(text);
    } catch {
      // not JSON
    }
    if (typeof j.refused === "string") throw failure(j.refused, "refused");
    if (!res.ok && (res.status === 401 || res.status === 403)) throw failure(`${r.label} didn't accept this Hewn's token (HTTP ${res.status})`, "unavailable");
    // A failed call, whatever the status: its charge still counts; `stop: "max_tokens"` is a reply
    // cut off at the tool's limit (half a reply is no reply, even with a 200).
    if (!res.ok || typeof j.error === "string" || j.stop === "max_tokens" || typeof j.text !== "string")
      throw Object.assign(new Error(typeof j.error === "string" ? j.error : res.ok ? `${r.label} returned no reply` : `HTTP ${res.status}`), j.charge ? { charge: j.charge } : {}, typeof j.stop === "string" ? { stop: j.stop } : {});
    return j as HostGenerateResult;
  };
}
