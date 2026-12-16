// SPDX-License-Identifier: AGPL-3.0-or-later
// workerd's own network filter, on the pinned workerd: the "internet" service Hewn's processes send a tool's requests
// through allows public addresses only (`allow = ["public"]`), and nothing with HEWN_NETWORK=off (`allow = []`). Hewn's
// egress gate refuses a host outside a tool's grant first; this is what holds when a granted name points somewhere
// private. workerd's server was rewritten (C++ to Rust) between 1.20261006 and 1.20261201: this checks the new one.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { workerdBinary } from "@hewntools/cli/app-dir.ts";
import { freePort } from "./workerd-helpers.ts";

let dir: string;
let local: Server;
let localPort: number;
let hits = 0;
const children: ChildProcess[] = [];
/** Each network's workerd: where its worker fetches what it's asked to (`?url=`), through that network only. */
const ports: Record<string, number> = {};

// As in the supervisor's config (config, toolsConfig): the network service, and a worker whose only way out is it.
const NETWORKS = { public: '["public"]', off: "[]", local: '["local"]' };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "hewn-network-"));
  local = createServer((_req, res) => (hits++, res.end("reached")));
  localPort = await new Promise<number>((r) => local.listen(0, "127.0.0.1", () => r((local.address() as { port: number }).port)));
  writeFileSync(
    join(dir, "main.js"),
    `export default {
  async fetch(req) {
    const url = new URL(req.url).searchParams.get("url");
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return Response.json({ status: res.status, body: await res.text() });
    } catch (e) {
      return Response.json({ error: String(e?.message ?? e) });
    }
  },
};
`,
  );
  for (const [name, allow] of Object.entries(NETWORKS)) {
    const port = await freePort();
    ports[name] = port;
    writeFileSync(
      join(dir, `${name}.capnp`),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .w),
    (name = "internet", network = (allow = ${allow}, tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const w :Workerd.Worker = (
  modules = [ (name = "main.js", esModule = embed "main.js") ],
  compatibilityDate = "2025-09-01",
  globalOutbound = "internet",
);
`,
    );
    const child = spawn(workerdBinary(), ["serve", join(dir, `${name}.capnp`)], { stdio: ["ignore", "ignore", "pipe"] });
    children.push(child);
    let stderr = "";
    child.stderr!.on("data", (b: Buffer) => void (stderr += b));
    for (let i = 0; ; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/?url=${encodeURIComponent("http://192.0.2.1/")}`, { signal: AbortSignal.timeout(8000) }).catch(() => undefined);
      if (res) break;
      if (i > 100) throw new Error(`${name}: workerd didn't start\n${stderr}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

after(() => {
  for (const c of children) c.kill();
  local?.close();
  rmSync(dir, { recursive: true, force: true });
});

const through = async (network: string, url: string) => (await (await fetch(`http://127.0.0.1:${ports[network]}/?url=${encodeURIComponent(url)}`)).json()) as { status?: number; error?: string };

test("the control: a network that allows local addresses reaches the local server, so a refusal below is the filter's", async () => {
  const before = hits;
  assert.deepEqual(await through("local", `http://127.0.0.1:${localPort}/`), { status: 200, body: "reached" });
  assert.equal(hits, before + 1);
});

test("public only: loopback, this machine's names and the private, link-local and shared ranges are refused, and nothing reaches the local server", async () => {
  const before = hits;
  for (const url of [
    `http://127.0.0.1:${localPort}/`,
    `http://localhost:${localPort}/`,
    `http://[::1]:${localPort}/`,
    `http://[::ffff:127.0.0.1]:${localPort}/`,
    `http://127.8.9.1:${localPort}/`,
    `http://0.0.0.0:${localPort}/`,
    "http://169.254.169.254/latest/meta-data/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
  ]) {
    const r = await through("public", url);
    // The filter's own refusal, not an address that just doesn't answer.
    assert.match(r.error ?? "", /is not allowed/, `${url}: ${JSON.stringify(r)}`);
  }
  assert.equal(hits, before, "a refused request reached the local server");
});

test("off: nothing goes out, the local server included", async () => {
  const before = hits;
  for (const url of [`http://127.0.0.1:${localPort}/`, "http://192.0.2.1/", "https://example.com/"]) {
    const r = await through("off", url);
    assert.match(r.error ?? "", /is not allowed/, `${url}: ${JSON.stringify(r)}`);
  }
  assert.equal(hits, before);
});
