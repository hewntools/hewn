// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listings read from this repo: the official MCP Registry's server.json, Glama's glama.json, and the
// Claude Code plugin (plugins/hewn/) with the marketplace that lists it (.claude-plugin/marketplace.json).
// Each one follows its own list's docs; these tests keep them in step with Hewn's version and files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { SKILL_PATH } from "@hewntools/core/skill.ts";

const ROOT = join(import.meta.dirname, "..");
const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const version = json("package.json").version;
const PLUGIN = join("plugins", "hewn");

describe("the official MCP Registry's server.json", () => {
  const s = json("server.json");

  test("names Hewn in the GitHub organisation's namespace, with the registry's own limits", () => {
    // https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx
    assert.equal(s.name, "io.github.hewntools/hewn");
    assert.match(s.$schema, /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/[\d-]+\/server\.schema\.json$/);
    assert.ok(s.description.length >= 1 && s.description.length <= 100, "description: at most 100 characters");
    assert.equal(s.websiteUrl, "https://hewn.tools/?source=mcp-registry");
    assert.deepEqual(s.repository, { url: "https://github.com/hewntools/hewn", source: "github" });
  });

  test("lists the npm package at this version (bump both with a release; publish to the registry after npm)", () => {
    assert.equal(s.version, version);
    assert.equal(s.packages.length, 1);
    const [p] = s.packages;
    assert.equal(p.registryType, "npm");
    assert.equal(p.registryBaseUrl, "https://registry.npmjs.org");
    assert.equal(p.identifier, "@hewntools/cli");
    assert.equal(p.version, version);
    // Hewn serves MCP over streamable HTTP where `hewn serve` listens (docs/agents.md).
    assert.deepEqual(p.transport, { type: "streamable-http", url: "http://127.0.0.1:7717/mcp" });
    assert.deepEqual(p.packageArguments, [{ type: "positional", value: "serve" }]);
  });
});

test("Glama's glama.json names who maintains the listing", () => {
  // https://glama.ai/mcp/faq#faq-claim-mcp-server, schema https://glama.ai/mcp/schemas/server.json
  const g = json("glama.json");
  assert.equal(g.$schema, "https://glama.ai/mcp/schemas/server.json");
  assert.deepEqual(Object.keys(g).sort(), ["$schema", "maintainers"]);
  assert.ok(g.maintainers.length > 0 && g.maintainers.every((m: unknown) => typeof m === "string" && m.length > 0));
});

describe("the Claude Code plugin", () => {
  const manifest = json(join(PLUGIN, ".claude-plugin", "plugin.json"));

  test("is named hewn, at Hewn's version, under the Skill's licence", () => {
    assert.equal(manifest.name, "hewn");
    assert.equal(manifest.version, version);
    assert.equal(manifest.license, "Apache-2.0");
    assert.equal(readFileSync(join(ROOT, PLUGIN, "LICENSE"), "utf8"), readFileSync(join(ROOT, "skills", "LICENSE"), "utf8"));
  });

  test("its MCP server is the address the owner gives, a Hewn on this machine by default", () => {
    // A fixed URL in a directory plugin must be https; a ${user_config.KEY} is allowed (claude.com/docs/plugins/pre-submission-checklist).
    assert.deepEqual(json(join(PLUGIN, ".mcp.json")), { mcpServers: { hewn: { type: "http", url: "${user_config.hewn_url}" } } });
    const opt = manifest.userConfig.hewn_url;
    assert.equal(opt.type, "string");
    assert.equal(opt.default, "http://127.0.0.1:7717/mcp");
    assert.ok(opt.title && opt.description);
  });

  test("its privacy policy is the section on hewn.tools about Hewn on your own machine", () => {
    // Anthropic's directory asks for one when a plugin connects to an MCP server (claude plugin validate --strict).
    assert.equal(manifest.privacyPolicyUrl, "https://hewn.tools/privacy#hewn");
  });

  test("its homepage link says it came from the plugin listing", () => {
    assert.equal(manifest.homepage, "https://hewn.tools/?source=claude-plugin");
  });

  test("its icon is Hewn's app icon, which the plugin directory takes once, at the first save", () => {
    // claude plugin validate --strict: a square PNG of 512 to 2048 px, under 2 MB; the listing never takes a later change.
    assert.equal(manifest.icon, ".claude-plugin/icon.png");
    assert.deepEqual(readFileSync(join(ROOT, PLUGIN, manifest.icon)), readFileSync(join(ROOT, "packages/host-workerd/web/icons/hewn-512.png")));
  });

  test("carries the Skill as npm run skill writes it", () => {
    assert.equal(readFileSync(join(ROOT, PLUGIN, SKILL_PATH), "utf8"), readFileSync(join(ROOT, SKILL_PATH), "utf8"), `${PLUGIN}/${SKILL_PATH} is stale: npm run skill`);
  });

  test("has a README of 40 words or more outside code, and only the files it needs", () => {
    const readme = readFileSync(join(ROOT, PLUGIN, "README.md"), "utf8").replace(/```[^]*?```/g, "");
    assert.ok(readme.split(/\s+/).filter(Boolean).length >= 40);
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", PLUGIN], { cwd: ROOT, encoding: "utf8" }).trim().split("\n").sort();
    assert.deepEqual(files, [".claude-plugin/icon.png", ".claude-plugin/plugin.json", ".mcp.json", "LICENSE", "README.md", SKILL_PATH].map((f) => `plugins/hewn/${f}`).sort());
  });

  test("the repo's marketplace lists it, so `claude plugin marketplace add hewntools/hewn` installs it", () => {
    const m = json(join(".claude-plugin", "marketplace.json"));
    assert.equal(m.name, "hewn");
    assert.ok(m.owner?.name);
    assert.deepEqual(m.plugins, [{ name: "hewn", source: "./plugins/hewn" }]);
  });
});
