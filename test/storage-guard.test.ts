// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

type Store = { get: (key: string) => string | null; set: (key: string, value: string) => void; remove: (key: string) => void };
const WEB = join(import.meta.dirname, "../packages/host-workerd/web");

/** A Storage held in a Map; `full`: every write throws, as with a full quota. */
const memoryStorage = (full = false) => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    m,
  };
};

test("storage that throws: the web client keeps a value for the page load, and Get started opens from Home once (follow-up to #839)", async () => {
  const refused = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  const local = memoryStorage(true);
  local.m.set("theme", "dark");
  const win: Record<string, unknown> = { addEventListener() {} };
  // Site storage turned off: reading sessionStorage itself throws. localStorage is full: reads work, writes throw.
  Object.defineProperty(win, "sessionStorage", { get: refused });
  Object.defineProperty(win, "localStorage", { get: () => local });
  Object.assign(globalThis, { document: { addEventListener() {}, hidden: false }, window: win });
  const kit = (await import(join(WEB, "kit.js"))) as { sessionStore: Store; localStore: Store };

  // Home's check: nothing kept yet, so Get started opens; then kept, so it doesn't open again on this page load.
  assert.equal(kit.sessionStore.get("hewn.getStarted.opened"), null);
  assert.doesNotThrow(() => kit.sessionStore.set("hewn.getStarted.opened", "1"));
  assert.equal(kit.sessionStore.get("hewn.getStarted.opened"), "1");
  assert.doesNotThrow(() => kit.sessionStore.remove("hewn.getStarted.opened"));
  assert.equal(kit.sessionStore.get("hewn.getStarted.opened"), null);

  // A full localStorage: what's there is read, a write that fails is kept for the page load and read back over it, and
  // the older value goes, so a reload doesn't bring it back.
  assert.equal(kit.localStore.get("theme"), "dark");
  kit.localStore.set("theme", "light");
  assert.equal(kit.localStore.get("theme"), "light");
  assert.equal(local.m.has("theme"), false);
  kit.localStore.remove("theme");
  assert.equal(kit.localStore.get("theme"), null);
});

test("the web client's pages read and write the browser's storage only through sessionStore and localStore", () => {
  // passkey.js is the signed-out page's own, without the toolkit: it guards its one key itself.
  const files = [...readdirSync(join(WEB, "app")).filter((f) => f.endsWith(".js")).map((f) => `app/${f}`), "boot.js", "kit.js"];
  const raw = files
    .flatMap((f) =>
      readFileSync(join(WEB, f), "utf8")
        .split("\n")
        .map((line, i) => [`${f}:${i + 1}`, line] as const)
        .filter(([, line]) => /\b(sessionStorage|localStorage)\s*\.\s*\w+/.test(line)),
    )
    .map(([at]) => at);
  assert.deepEqual(raw, []);
});
