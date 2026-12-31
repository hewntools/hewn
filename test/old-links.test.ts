// SPDX-License-Identifier: AGPL-3.0-or-later
// The web client's old addresses (web/app/old-links.js, hewn #996): a bookmark or an Inbox row from before 0.5.0 opens
// the page it opened before, under its new address, until 0.6.0. Hewn itself writes only the new ones.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type InboxItem, inboxLink } from "@hewntools/host-workerd/surface/web.ts";

const { newAddress } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/old-links.js"))) as { newAddress: (hash: string) => string | null };

test("an old address opens its page under the new one", () => {
  assert.equal(newAddress("#/new/tools"), "#/new/apps");
  assert.equal(newAddress("#/new/tools?guide=get-started"), "#/new/apps?guide=get-started");
  assert.equal(newAddress("#/new/tools/plant-log"), "#/new/apps/plant-log");
  // An Inbox row stored before 0.5.0 held this link to Get started.
  assert.equal(newAddress("#/new/tools/get-started?install=1"), "#/new/apps/get-started?install=1");
  assert.equal(newAddress("#/activity?capability=running-log"), "#/activity?app=running-log");
  assert.equal(newAddress("#/activity?capability=running-log&view=calls"), "#/activity?app=running-log&view=calls");
  assert.equal(newAddress("#/activity?view=calls&capability=running-log"), "#/activity?view=calls&app=running-log");
  assert.equal(newAddress("#/activity?capability=a&app=b"), "#/activity?app=b", "one that says both is read by its app");
});

test("any other address is left as it is", () => {
  for (const hash of ["", "#/", "#/new", "#/new/apps", "#/new/apps/plant-log?install=1", "#/new/toolsy", "#/activity", "#/activity?app=x", "#/activity?agent=you", "#/c/tools", "#/c/x?capability=y", "#/settings"]) assert.equal(newAddress(hash), null, hash);
});

test("Hewn writes only the new addresses: the Inbox's links, and the web client's own", () => {
  const getStarted = { kind: "get-started", getStarted: { id: "get-started" } } as unknown as InboxItem;
  assert.equal(inboxLink(getStarted), "/#/new/apps/get-started?install=1");
  const web = join(import.meta.dirname, "../packages/host-workerd/web");
  const files = readdirSync(web, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js") && !f.endsWith("old-links.js"));
  for (const f of files) {
    const text = readFileSync(join(web, f), "utf8");
    assert.doesNotMatch(text, /#\/new\/tools|#\/activity\?capability=/, f);
  }
});

test("a tab's trail kept from before the update: Back goes to the page, under its new address", async () => {
  const { tabTrail, backTo } = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/trail.js"))) as {
    tabTrail: (store: () => unknown) => { read: () => { page: string; hash: string }[]; moved: (hash: string, y?: number) => number | null };
    backTo: (trail: { page: string; hash: string }[], label: string, href: string) => { label: string; href: string };
  };
  const kept = new Map<string, string>([["hewn.trail", JSON.stringify([{ page: "#/new/tools", hash: "#/new/tools?guide=get-started", y: 900 }, { page: "#/new/tools/plant-log", hash: "#/new/tools/plant-log" }])]]);
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const tab = tabTrail(() => store);
  // The reload after the update: the page on screen is under its new address now.
  tab.moved("#/new/apps/plant-log");
  assert.deepEqual(backTo(tab.read(), "Official Apps", "#/new/apps"), { label: "Official Apps", href: "#/new/apps?guide=get-started" });
  assert.equal(tab.moved("#/new/apps?guide=get-started", 0), 900, "back to the list, where it was scrolled");
});
