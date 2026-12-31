// SPDX-License-Identifier: AGPL-3.0-or-later
export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "not_ready"
  | "invalid_request"
  | "invalid_input"
  | "invalid_output"
  | "operation_failed"
  | "awaiting_confirmation"
  // A tool's call (ctx.call) to one it can do without (optional, ABI 2.9): not allowed yet, whether or not that tool is
  // installed; or allowed, and since gone. Only tool code sees these: an uncaught one fails its call as operation_failed.
  | "not_allowed"
  | "not_installed";

export class PlatformError extends Error {
  code: ErrorCode;
  details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
