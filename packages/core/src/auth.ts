// SPDX-License-Identifier: AGPL-3.0-or-later
import { PlatformError } from "./errors.ts";

import { SCOPES, type Scope } from "@hewntools/spec/agents.ts";
export { SCOPES, type Scope };

/**
 * Principal kinds. "user" is the owner acting directly (local CLI, web session);
 * "agent" is a delegated MCP client; "ui" is a capability UI; "widget" is a widget on Home
 * (read-only, one operation). Owner-only actions require "user".
 */
export type PrincipalKind = "user" | "agent" | "ui" | "capability" | "schedule" | "widget";

export interface Agent {
  id: string;
  kind: PrincipalKind;
  scopes: ReadonlySet<Scope>;
  /** Capability ids this agent may see, or "*" for all. */
  capabilities: "*" | ReadonlySet<string>;
  /** With "*": the tools the owner switched it off for (on each tool's page). */
  except?: ReadonlySet<string>;
  /** A tool's page (kind "ui"): the live version its frame was opened at, and the tool's `liveCount` then (#869). */
  uiOpened?: { version: number; liveCount: number };
}

export interface AgentInfo {
  id: string;
  scopes: Scope[];
  capabilities: "*" | string[];
  /** With "*": the tools the owner switched it off for. */
  except: string[];
}

/** The user is root authority. Only local admin tooling (the CLI) acts as the user. */
export const USER: Agent = { id: "user", kind: "user", scopes: new Set(SCOPES), capabilities: "*" };

/** The owner in a web session (logged as "web"). */
export const WEB_USER: Agent = { id: "web", kind: "user", scopes: new Set(SCOPES), capabilities: "*" };

export function requireScope(agent: Agent, ...anyOf: Scope[]): void {
  if (!anyOf.some((s) => agent.scopes.has(s))) {
    throw new PlatformError("forbidden", `agent '${agent.id}' lacks scope: ${anyOf.join(" or ")}`);
  }
}

/** Owner-only: grants, secrets, delegated agents. Never reachable by agents, whatever their scopes. */
export function requireOwner(principal: Agent): void {
  if (principal.kind !== "user") throw new PlatformError("forbidden", `'${principal.id}' cannot perform owner actions`);
}

/** Get started, the tool Hewn opens on a new home: for the owner and its own screen only. */
export const GET_STARTED = "get-started";

/**
 * Every tool but the ones it was switched off for, or only the ones on its list. Get started as shipped is no agent's
 * and no other tool's: they don't see it, so they can't call it. `asShipped` says whether the tool with that id is
 * the one from Official Tools (a tool of the owner's that took its name is theirs like any other); without it, any
 * tool with Get started's id is kept from them.
 */
export function canSee(agent: Agent, capabilityId: string, asShipped: (id: string) => boolean = () => true): boolean {
  if (capabilityId === GET_STARTED && (agent.kind === "agent" || agent.kind === "capability") && asShipped(capabilityId)) return false;
  return agent.capabilities === "*" ? !agent.except?.has(capabilityId) : agent.capabilities.has(capabilityId);
}

export function validScopes(scopes: string[]): Scope[] {
  const bad = scopes.filter((s) => !(SCOPES as readonly string[]).includes(s));
  if (bad.length) throw new PlatformError("invalid_request", `unknown scopes: ${bad.join(", ")}`);
  return scopes as Scope[];
}
