// SPDX-License-Identifier: AGPL-3.0-or-later
// A connection's secret with its own setup steps (ABI 2.9, hewn #732): short numbered sentences with a link each, and a
// value the sheet offers to copy at a step (Telegram's bot username, #691).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type CapabilityManifest, validateManifest } from "@hewntools/core/manifest.ts";
import { installFrom, setup } from "./helpers.ts";

const SEEDS = resolve(import.meta.dirname, "../seeds");
const health = { name: "health", description: "d", version: 1, inputSchema: { type: "object" }, outputSchema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["connected", "expired", "broken"] }, detail: { type: "string" } } }, sideEffect: "read" };
const connection = (steps: unknown, abi = "2.9"): CapabilityManifest =>
  ({ id: "x", name: "X", purpose: "p", abi, kind: "connection", operations: [health], requires: { hosts: ["api.example.com"], secrets: [{ name: "API_TOKEN", description: "A token", steps }] } }) as CapabilityManifest;

describe("a secret's setup steps", () => {
  test("validate at ABI 2.9; refused at 2.8, naming the feature", () => {
    const steps = [{ text: "Open the token page.", link: "https://example.com/tokens" }, { text: "Copy it." }];
    assert.deepEqual(validateManifest(connection(steps), "x"), []);
    assert.deepEqual(validateManifest(connection(steps, "2.8"), "x"), ['"steps" in requires.secrets needs ABI 2.9, but the manifest declares 2.8: set "abi": "2.9"']);
  });

  test("a step is a sentence, with an https link and a known suggestion at most", () => {
    const errs = (steps: unknown) => validateManifest(connection(steps), "x").join("\n");
    assert.match(errs([{ text: "Open it.", link: "http://example.com" }]), /steps\/0\/link/);
    assert.match(errs([{ text: "Pick a name.", suggest: "password" }]), /steps\/0\/suggest/);
    assert.match(errs([{ text: "" }]), /steps\/0\/text/);
    assert.match(errs([{ text: "Open it.", note: "x" }]), /steps\/0 unexpected property "note"/);
    assert.match(errs([]), /steps/, "none at all is no steps: leave it out");
    assert.match(errs(Array.from({ length: 9 }, () => ({ text: "Again." }))), /steps/, "eight at most");
    assert.equal(errs([{ text: "Give it a username that ends in bot.", suggest: "bot_username" }]), "");
  });

  describe("on an installed connection", () => {
    let t: ReturnType<typeof setup>;
    beforeEach(() => void (t = setup()));
    afterEach(() => t.cleanup());

    test("the Allow sheet's key row carries them, Telegram's with the bot username to offer", async () => {
      await installFrom(t.platform, join(SEEDS, "telegram"));
      const items = t.platform.authorization("telegram").items as { grant: string; steps?: { text: string; link?: string; suggest?: string }[] }[];
      const steps = items.find((i) => i.grant === "secret:TELEGRAM_BOT_TOKEN")?.steps ?? [];
      assert.ok(steps.length >= 4);
      assert.equal(steps.filter((s) => s.suggest === "bot_username").length, 1);
      assert.ok(steps.some((s) => s.link === "https://t.me/BotFather"));
    });
  });

  test("every Official connection with a secret has its steps: whole sentences, links over https", () => {
    const seen: string[] = [];
    for (const d of readdirSync(SEEDS)) {
      const f = join(SEEDS, d, "capability.json");
      if (!existsSync(f)) continue;
      const m = JSON.parse(readFileSync(f, "utf8")) as CapabilityManifest;
      for (const s of m.requires?.secrets ?? []) {
        seen.push(d);
        assert.ok(s.steps?.length, `${d}: ${s.name} has no steps`);
        for (const step of s.steps!) {
          assert.match(step.text.replace(/\[|\]/g, ""), /^[A-Z].*[.:]$/u, `${d}: "${step.text}" is a whole sentence`);
          if (step.link) {
            assert.match(step.link, /^https:\/\//, `${d}: ${step.link}`);
            // The link sits on its own words, not on a bare address after the sentence.
            assert.equal(step.text.match(/\[[^\]]+\]/g)?.length, 1, `${d}: "${step.text}" marks the words its link is on`);
          } else assert.doesNotMatch(step.text, /\[|\]/, `${d}: "${step.text}" has no link to mark words for`);
        }
      }
    }
    assert.ok(seen.length >= 5, seen.join());
  });

  test("the bot username the sheet offers is one Telegram takes: 5–32 letters, digits or _, ending in bot", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../packages/host-workerd/web/app/grants.js"), "utf8");
    const from = src.indexOf("const BOT_WORDS");
    const body = src.slice(from, src.indexOf("};", src.indexOf("const botUsername", from)) + 2);
    const botUsername = new Function(`${body}; return botUsername;`)() as () => string;
    const names = new Set(Array.from({ length: 200 }, botUsername));
    for (const n of names) assert.match(n, /^hewn_[a-z]+_[a-z0-9]{2}_bot$/), assert.ok(n.length >= 5 && n.length <= 32, n);
    assert.ok(names.size > 50, "fresh each time");
  });
});
