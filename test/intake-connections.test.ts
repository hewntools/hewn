// SPDX-License-Identifier: AGPL-3.0-or-later
// What the intake is told about connections: they sign in with a pasted key or token, or a plain sign-in,
// never OAuth, so it doesn't suggest or draft one to a service that only lets apps in through OAuth.
import assert from "node:assert/strict";
import { test } from "node:test";
import { intakePrompt, parseIntake, SCHEMA } from "@hewntools/cli/intake.ts";
import { AGENT_TOOLS } from "@hewntools/spec/agents.ts";

const rule = /How a connection signs in, today: with an API key or personal access token the owner creates in the service and pastes into Hewn, or with a sign-in step[^\n]*Never OAuth[^\n]*Google Calendar[^\n]*Spotify[^\n]*Only suggest, list or draft connections to services that offer a key, a token or a plain sign-in\. When the owner asks for an OAuth-only one, say plainly in "message" that Hewn can't connect to it yet, and offer what works/;

test("intake: connections are a key, a token or a plain sign-in, never OAuth, when creating and changing", () => {
  const ask = (content: string) => [{ role: "user" as const, content }];
  assert.match(intakePrompt({ mode: "create", messages: ask("Which services can I connect? Give me some examples.") }), rule);
  assert.match(intakePrompt({ mode: "modify", capabilityId: "x", messages: ask("Add my Google Calendar") }), rule);
  // No OAuth-only service as an example of what a connection wraps.
  const examples = /A service that needs a secret \(a key or token\) or a login \(([^)]*)\)/.exec(intakePrompt({ mode: "create", messages: ask("x") }))?.[1] ?? "";
  assert.ok(examples, "the connection examples are there");
  assert.doesNotMatch(examples, /Google|Gmail|Spotify|Strava|Outlook/);
});

test("agents creating a tool are told the same", () => {
  const create = AGENT_TOOLS.find((t) => t.name === "apps_create")!;
  assert.match(create.description, /signs in with a secret the user pastes \(the key or token the service gives\), or with a username-and-password sign-in step; services that only allow OAuth \(Google Calendar, Gmail, Spotify…\) can't be connected yet/);
});

test("intake: Official Apps the owner hasn't installed are listed, and one that covers the request is named, not drafted again", () => {
  const ask = [{ role: "user" as const, content: "Put my overdue Todoist tasks on Home" }];
  const official = [{ id: "todoist", name: "Todoist", purpose: "Your Todoist tasks.", operations: ["list_tasks@1"], kind: "connection" as const }];
  for (const mode of ["create", "modify"] as const) {
    const p = intakePrompt({ mode, capabilityId: "x", messages: ask, official });
    assert.match(p, /Official Apps the owner hasn't installed[^\n]*\n- "Todoist" \(todoist\) \[connection\]: "Your Todoist tasks\." \[list_tasks@1\]/);
    assert.match(p, /don't draft it again, and don't draft a connection of your own to that service: reply kind "answer"[^\n]*Put its id in "official"/);
    assert.match(p, /When one of these covers what the request needs \([^)]*\), and none of the owner's existing capabilities already does, don't draft it again/);
    assert.match(p, /named as "the Official <its name> connection" for a connection and "the Official <its name> app" otherwise/);
    assert.match(p, /Only when the owner asks to build their own[^\n]*draft it as usual/);
    // The owner's own connection to the service, under another id than the Official one's: theirs is used.
    assert.match(p, /When one of the owner's existing capabilities \(listed above\) already covers that need, under whatever id or name[^\n]*use theirs as usual, and don't name an Official one for it/);
    assert.ok(p.indexOf("The owner's existing capabilities:") < p.indexOf("Official Apps the owner hasn't installed"), "the list it points to is above it");
  }
  assert.doesNotMatch(intakePrompt({ mode: "create", messages: ask }), /Official Apps the owner hasn't installed/, "none left to offer: not mentioned");
  assert.ok(SCHEMA.required.includes("official"));
  // Ids only, at most three, no duplicates; Hewn keeps those that ship with it.
  const reply = parseIntake(JSON.stringify({ kind: "answer", message: "Install it.", official: ["todoist", "todoist", "../x", "https://a.b", "github", "notion", "garmin"] }), "create");
  assert.deepEqual(reply, { kind: "answer", message: "Install it.", official: ["todoist", "github", "notion"] });
  assert.deepEqual(parseIntake(JSON.stringify({ kind: "answer", message: "Hi.", official: [] }), "create"), { kind: "answer", message: "Hi." });
});
