// SPDX-License-Identifier: Apache-2.0
// What a tool's code exports, and the `ctx` each operation receives. Identical on every host.
//
//   import type { Ctx } from "@hewntools/spec/ctx.ts";
//   export const operations = {
//     "record_run@1"(input: { km: number }, { db }: Ctx) { … },
//   };
//
// A type-only import: it disappears when the tool is bundled, so tools have no runtime dependency.
import type { GenerateRequest, GenerateResult } from "./model.ts";

export interface Statement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  all(...params: unknown[]): Record<string, any>[];
  get(...params: unknown[]): Record<string, any> | undefined;
}

/** The tool's own SQLite database: synchronous. Schema changes go in migrations/. */
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  /** Runs `fn` in a transaction (SAVEPOINT, BEGIN and COMMIT aren't allowed in tool code). */
  transaction<T>(fn: () => T): T;
}

/**
 * The `code` of the error a call to an optional tool (ABI 2.9) fails with when it can't go through: `"not_allowed"`
 * until it is installed and the owner has allowed the operation (the same whether or not it is installed), and
 * `"not_installed"` once it was allowed and has gone since. Sample data, replayed before anything is allowed, gets
 * `"not_allowed"` for every call to another tool, optional or not. Any other failure has neither, and should not be caught.
 */
export type OptionalCallCode = "not_allowed" | "not_installed";

export interface Ctx {
  db: Db;
  /** The granted secret values, by name (connections only: `requires.secrets`). */
  secrets: Record<string, string>;
  /** The owner's values for the declared `config` (ABI 2.1). */
  config: Record<string, string>;
  /** Stores a refreshed secret (e.g. a rotated token). Dropped when the call is a widget's (read only). */
  updateSecret(name: string, value: string): void;
  /** Older spelling of updateSecret. */
  update_secret(name: string, value: string): void;
  /**
   * Calls another tool's operation ("op@N"), if `requires.capabilities` lists it and the owner granted it. A call to
   * one marked `optional` (ABI 2.9) that can't go through fails with an error whose `code` is an {@link OptionalCallCode},
   * and so does, in sample data, any call to another tool (`not_allowed`).
   */
  call(capabilityId: string, operation: string, input?: unknown): Promise<unknown>;
  /** Who made this call (informational). Another app's call has `kind` "capability" through ABI 2.x and "app" from ABI 3.0. */
  caller?: { kind: string; id: string };
  /**
   * True on the calls a sample replay makes (ABI 2.9): installing with sample data, Start over with it, and validation's
   * replay of sample/calls.json. Only the host sets it. A tool with `sampleData` marks what these calls write, to count
   * and remove later. Absent on every other call.
   */
  sample?: boolean;
  /** A model the host runs for the tool (ABI 2.2, with `requires.model`). */
  model?: { generate(req: GenerateRequest): Promise<GenerateResult> };
  /**
   * The owner's time zone (ABI 2.9), an IANA name such as "Europe/Stockholm", from their Settings: what "today" is, and
   * the zone to write a time in. Set on every call, whoever makes it. A tool reads it, never the runtime's own zone,
   * which needn't be the owner's.
   */
  timeZone: string;
  /**
   * The owner's language (ABI 2.9), a BCP 47 tag such as "en-GB", from their Settings: what a date or a number in the
   * words an operation writes is formatted with (`Intl.DateTimeFormat(ctx.locale, { timeZone: ctx.timeZone, … })`).
   * Set on every call. A widget's dates go in the layout's `<time>` instead, which Hewn writes out where the widget is drawn.
   */
  locale: string;
}

/** The module a tool exports: `operations`, keyed "name@version". */
export type Operations = Record<string, (input: unknown, ctx: Ctx) => unknown>;

/** Every `ctx` member, with the ABI version that introduced it. */
/** `when`: a member that is there only on some calls (`sample`: a sample replay's). */
export const CTX_MEMBERS: { name: keyof Ctx; since: string; when?: string }[] = [
  { name: "db", since: "2.0" },
  { name: "secrets", since: "2.0" },
  { name: "config", since: "2.1" },
  { name: "updateSecret", since: "2.0" },
  { name: "update_secret", since: "2.0" },
  { name: "call", since: "2.0" },
  { name: "caller", since: "2.0" },
  { name: "model", since: "2.2" },
  { name: "sample", since: "2.9", when: "a sample replay's call" },
  { name: "timeZone", since: "2.9" },
  { name: "locale", since: "2.9" },
];
