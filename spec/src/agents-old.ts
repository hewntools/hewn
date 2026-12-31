// SPDX-License-Identifier: Apache-2.0
// The agent tools' old names. Hewn 0.5.0 renamed the eleven capabilities_* tools to apps_* (appId for capabilityId).
// A Hewn answers a call to an old name through 0.5.x, with the old inputs and the old result, and lists only the new
// names unless its switch says both. REMOVED IN 0.6.0: this file and every use of it, and with it what else exists only
// for the old words:
// - spec/src/agents.ts: `oldAppId` and `keptBuild` (capabilityId beside appId in what builds_* and schedules_* return).
// - packages/host-workerd/src/mcp.ts: its OLD NAMES block, and the lines marked REMOVED IN 0.6.0 (capabilityId taken
//   by widgets_show and schedules_*, and returned beside appId by them and builds_*).
// - packages/host-workerd/src/surface/widget-app.ts: `appOf`'s capabilityId, for a widget shown before 0.5.0.
// - test/mcp-old-names.test.ts.
import { AGENT_TOOLS, type AgentTool } from "./agents.ts";
import type { JSONSchema } from "./manifest.ts";

/** The release that removes the old names. */
export const OLD_TOOLS_REMOVED_IN = "0.6.0";

/** Each old tool name, and the tool that replaces it. AGENT_TOOLS has only the new ones. */
export const OLD_AGENT_TOOL_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  ["list", "get", "invoke", "create", "modify", "request_access", "add_widgets", "check", "pack", "submit", "logs"].map((n) => [`capabilities_${n}`, `apps_${n}`]),
);

/** The new name `name` replaces, if it is an old one. */
export const newToolName = (name: string): string | undefined => (Object.hasOwn(OLD_AGENT_TOOL_NAMES, name) ? OLD_AGENT_TOOL_NAMES[name] : undefined);

/** Where an old name's result says it is going (a field of its own; `deprecated` is an operation's, on invoke). */
export const OLD_TOOL_NOTE_FIELD = "toolRenamed";

/** What a call to an old name hears with its answer: when the name goes, and what to call. */
export const oldToolNote = (old: string) =>
  `${old} is removed in Hewn ${OLD_TOOLS_REMOVED_IN}: call ${OLD_AGENT_TOOL_NAMES[old]} instead, which says app where this says capability (appId for capabilityId).`;

/** The old words, by the new: a property's name, and a value of create's kind. */
const OLD_KEYS: Record<string, string> = { appId: "capabilityId", apps: "capabilities" };
const oldKey = (k: string) => OLD_KEYS[k] ?? k;

/** A schema in the old words: appId as capabilityId, apps_list's apps as capabilities, create's kind "app" as "capability". */
export function oldSchema(s: JSONSchema): JSONSchema {
  if (!s || typeof s !== "object" || Array.isArray(s)) return s;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "properties" && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v as Record<string, JSONSchema>).map(([p, ps]) => [oldKey(p), oldSchema(ps)]));
    else if (k === "required" && Array.isArray(v)) out[k] = v.map((p) => oldKey(String(p)));
    else if (k === "enum" && Array.isArray(v)) out[k] = v.map((e) => (e === "app" ? "capability" : e));
    else if ((k === "items" || k === "additionalProperties") && v && typeof v === "object") out[k] = oldSchema(v as JSONSchema);
    else if (k === "anyOf" && Array.isArray(v)) out[k] = v.map((x) => oldSchema(x as JSONSchema));
    else out[k] = v;
  }
  return out as JSONSchema;
}

/** A new tool's definition under its old name, as a Hewn lists it when its switch lists both. */
export function oldDefinition<T extends Pick<AgentTool, "name" | "title" | "description" | "inputSchema" | "outputSchema">>(t: T, old: string): T {
  return {
    ...t,
    name: old,
    title: `${t.title} (old name)`,
    description: `The old name of ${t.name}, removed in Hewn ${OLD_TOOLS_REMOVED_IN}: call ${t.name} instead. It takes and returns capabilityId where ${t.name} says appId. ${t.description}`,
    inputSchema: oldSchema(t.inputSchema),
    ...(t.outputSchema ? { outputSchema: oldSchema(t.outputSchema) } : {}),
  };
}

/** The old names' definitions, for a reader of the spec that wants them (a Hewn never lists them by default). */
export const OLD_AGENT_TOOLS: AgentTool[] = Object.entries(OLD_AGENT_TOOL_NAMES).map(([old, name]) => {
  const t = AGENT_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name} for the old name ${old}`);
  return oldDefinition(t, old);
});
