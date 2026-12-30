// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { config as supervisorConfig } from "@hewntools/cli/supervisor/index.ts";
import { STORAGE_KEYS } from "@hewntools/cli/supervisor/format.ts";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { readConfig, writeConfig } from "@hewntools/cli/config.ts";
import { openHome } from "@hewntools/cli/home.ts";
import { normalizePublicUrl } from "@hewntools/core/platform.ts";
import { b64url, verifyAssertion, verifyRegistration } from "@hewntools/core/webauthn.ts";
import { linkOrigin } from "@hewntools/host-workerd/surface/index.ts";
import { startPublicServer } from "@hewntools/test-host/server.ts";
import { FakeAuthenticator } from "./fake-authenticator.ts";
import { FIXTURES, installFrom, installSeed, serve, setup } from "./helpers.ts";

const SITE = { origin: "https://hewn.example.com", rpId: "hewn.example.com" };

describe("passkeys: WebAuthn verification", () => {
  test("a passkey registers, then signs in", async () => {
    const a = await FakeAuthenticator.make();
    const reg = await verifyRegistration(await a.create({ challenge: "c1", rp: { id: SITE.rpId } }, SITE.origin), { ...SITE, challenge: "c1" });
    assert.equal(reg.credentialId, b64url(a.id));
    assert.equal(reg.key.alg, -7);
    const out = await verifyAssertion(await a.get("c2", SITE.rpId, SITE.origin), { ...SITE, challenge: "c2" }, { key: reg.key, signCount: 0 });
    assert.equal(out.signCount, 0);
  });

  test("refused: another origin, another site, another challenge, a bad signature, no user verification", async () => {
    const a = await FakeAuthenticator.make();
    const reg = await verifyRegistration(await a.create({ challenge: "c", rp: { id: SITE.rpId } }, SITE.origin), { ...SITE, challenge: "c" });
    const stored = { key: reg.key, signCount: 0 };
    await assert.rejects(verifyAssertion(await a.get("x", SITE.rpId, "https://evil.example"), { ...SITE, challenge: "x" }, stored), /made for https:\/\/evil\.example/);
    await assert.rejects(verifyAssertion(await a.get("x", "evil.example", SITE.origin), { ...SITE, challenge: "x" }, stored), /another site/);
    await assert.rejects(verifyAssertion(await a.get("x", SITE.rpId, SITE.origin), { ...SITE, challenge: "y" }, stored), /challenge/);
    const forged = await a.get("x", SITE.rpId, SITE.origin);
    const other = await FakeAuthenticator.make();
    forged.signature = (await other.get("x", SITE.rpId, SITE.origin)).signature;
    await assert.rejects(verifyAssertion(forged, { ...SITE, challenge: "x" }, stored), /signature/);
    a.flags = 0x01;
    await assert.rejects(verifyAssertion(await a.get("x", SITE.rpId, SITE.origin), { ...SITE, challenge: "x" }, stored), /user verification/);
    await assert.rejects(verifyRegistration(await a.create({ challenge: "c", rp: { id: SITE.rpId } }, SITE.origin), { ...SITE, challenge: "c" }), /user verification/);
  });

  test("a counter that goes backwards (a cloned authenticator) is refused", async () => {
    const a = await FakeAuthenticator.make();
    a.counter = 5;
    const reg = await verifyRegistration(await a.create({ challenge: "c", rp: { id: SITE.rpId } }, SITE.origin), { ...SITE, challenge: "c" });
    const ok = await verifyAssertion(await a.get("x", SITE.rpId, SITE.origin), { ...SITE, challenge: "x" }, { key: reg.key, signCount: 5 });
    assert.equal(ok.signCount, 6);
    a.counter = 3;
    await assert.rejects(verifyAssertion(await a.get("x", SITE.rpId, SITE.origin), { ...SITE, challenge: "x" }, { key: reg.key, signCount: 6 }), /counter/);
  });
});

describe("the public URL", () => {
  test("https and a domain name only; stored as its origin", () => {
    assert.equal(normalizePublicUrl("https://Hewn.Example.com/"), "https://hewn.example.com");
    assert.equal(normalizePublicUrl("https://hewn.example.com:8443"), "https://hewn.example.com:8443");
    assert.throws(() => normalizePublicUrl("http://hewn.example.com"), /https/);
    assert.throws(() => normalizePublicUrl("https://hewn.example.com/hewn"), /no path/);
    assert.throws(() => normalizePublicUrl("https://203.0.113.4"), /domain name/);
    assert.throws(() => normalizePublicUrl("https://localhost"), /domain name/);
    assert.throws(() => normalizePublicUrl("hewn.example.com"), /look like/);
  });

  test("the same address set again logs nothing in Activity; a new one, or clearing it, logs once (#660)", () => {
    const t = setup();
    try {
      const logged = () => t.platform.registry.authorityEvents().filter((e) => e.action === "public_url_set").map((e) => e.subject);
      t.platform.setPublicUrl(USER, "https://hewn.example.com");
      // What an upgrade or a start does: the address as it was, written the same or not.
      t.platform.setPublicUrl(USER, "https://hewn.example.com");
      t.platform.setPublicUrl(USER, "https://Hewn.Example.com/");
      assert.deepEqual(logged(), ["https://hewn.example.com"]);
      assert.equal(t.platform.setPublicUrl(USER, "https://hewn.example.com").url, "https://hewn.example.com", "it still answers with the address");
      t.platform.setPublicUrl(USER, "https://hewn.example.org");
      t.platform.setPublicUrl(USER, null);
      t.platform.setPublicUrl(USER, null);
      assert.deepEqual(logged().sort(), ["https://hewn.example.com", "https://hewn.example.org", "none"]);
    } finally {
      t.cleanup();
    }
  });

  test("a link given to an agent (a pack's download): the local address; on the public listener the public URL, else a forwarded host that is a host name", () => {
    assert.equal(linkOrigin("http://127.0.0.1:7717", false, "https://hewn.example.com"), "http://127.0.0.1:7717");
    assert.equal(linkOrigin("https://anything.example", true, "https://hewn.example.com"), "https://hewn.example.com");
    assert.equal(linkOrigin("https://tunnel.example.net:8443", true, undefined), "https://tunnel.example.net:8443");
    for (const bad of ["https://evil.example/x", "https://a@b.example", "https://a b", "https://a..b", "https://-a.example", "https://"]) assert.equal(linkOrigin(bad, true, undefined), undefined, bad);
  });
});

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

describe("hewn url --listen: the public listener on the network", () => {
  test("an IPv4 address of this machine; off (or loopback) goes back to loopback only", () => {
    const home = openHome(mkdtempSync(join(tmpdir(), "hewn-listen-")));
    assert.equal(writeConfig(home, { publicListen: "192.168.1.50" }).publicListen, "192.168.1.50");
    assert.equal(readConfig(home).publicListen, "192.168.1.50");
    for (const bad of ["hewn.example.com", "192.168.1", "300.1.1.1", "::1", "192.168.1.50:7718"]) assert.throws(() => writeConfig(home, { publicListen: bad }), /IPv4/, bad);
    assert.equal(writeConfig(home, { publicListen: "127.0.0.1" }).publicListen, undefined);
    writeConfig(home, { publicListen: "10.0.0.2" });
    assert.equal(writeConfig(home, { publicListen: null }).publicListen, undefined);
  });

  test("0.0.0.0 (every interface, as in a container) is one socket, not a second one on the same port", () => {
    const base = { dir: "/d", keys: STORAGE_KEYS, port: 7717, publicPort: 7718, supervisorPort: 1, data: "/d", assets: { web: "/w", ui: "/u", docs: "/d", spec: "/s" }, channel: { tools: "unix:/d/run/tools.sock", calls: "unix:/d/run/platform.sock" } };
    const sockets = (publicListen?: string) => [...supervisorConfig({ ...base, publicListen }).matchAll(/address = "([^"]+)", http = \(\), service = \(name = "main", entrypoint = "Public"\)/g)].map((m) => m[1]);
    assert.deepEqual(sockets(), ["127.0.0.1:7718"]);
    assert.deepEqual(sockets("192.168.1.50"), ["127.0.0.1:7718", "192.168.1.50:7718"]);
    assert.deepEqual(sockets("0.0.0.0"), ["0.0.0.0:7718"]);
    const home = openHome(mkdtempSync(join(tmpdir(), "hewn-listen-")));
    assert.equal(writeConfig(home, { publicListen: "0.0.0.0" }).publicListen, "0.0.0.0");
  });
});

describe("remote web access: the public listener on the public URL", () => {
  let t: ReturnType<typeof setup>;
  let server: Server;
  let pub: Server;
  const logs: string[] = [];
  const port = (s: Server) => (s.address() as AddressInfo).port;

  /** A request as the reverse proxy forwards it: the browser's Host, Origin and cookie. */
  const http = (to: Server, path: string, o: { method?: string; host?: string; cookie?: string; origin?: string; fetchSite?: string; navigate?: boolean; body?: unknown } = {}) =>
    new Promise<Res>((res, rej) => {
      const body = o.body !== undefined ? JSON.stringify(o.body) : undefined;
      const r = request(
        {
          host: "127.0.0.1",
          port: port(to),
          path,
          method: o.method ?? (body ? "POST" : "GET"),
          headers: {
            host: o.host ?? "hewn.example.com",
            ...(o.cookie ? { cookie: o.cookie } : {}),
            ...(o.origin ? { origin: o.origin } : {}),
            ...(o.fetchSite ? { "sec-fetch-site": o.fetchSite } : {}),
            ...(o.navigate ? { "sec-fetch-dest": "document" } : {}),
            ...(path.startsWith("/api/") || path.startsWith("/passkey/") ? { "x-hewn-ui": "1" } : {}),
            ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
          },
        },
        (m) => {
          let text = "";
          m.on("data", (d) => (text += d));
          m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body: text }));
        },
      );
      r.on("error", rej);
      r.end(body);
    });
  const web = (path: string, o: Parameters<typeof http>[2] = {}) => http(pub, path, { origin: "https://hewn.example.com", ...o });
  const cookieOf = (r: Res) => [r.headers["set-cookie"]].flat().find((c) => c?.startsWith("__Host-hewn_web="));
  const session = (setCookie: string) => setCookie.split(";")[0];
  const signInWithLink = async () => session(cookieOf(await web(`/auth?ticket=${t.platform.createWebTicket(USER)}`))!);

  before(async () => {
    t = setup();
    await installSeed(t.platform);
    await installFrom(t.platform, resolve(FIXTURES, "ui-counter"), "UI Counter");
    server = await serve(t.platform, t.home, { log: (l) => void logs.push(l) });
    pub = await startPublicServer(server, 0, (l) => void logs.push(l));
  });
  after(async () => {
    await new Promise((r) => pub.close(r));
    await new Promise((r) => server.close(r));
    t.cleanup();
  });

  test("without a public URL, only MCP and OAuth answer (as for a tunnel)", async () => {
    assert.equal((await web("/")).status, 404);
    assert.equal((await web("/.well-known/oauth-authorization-server")).status, 200);
  });

  test("signed out on the public URL: the sign-in link from the server, no other way in", async () => {
    t.platform.setPublicUrl(USER, "https://hewn.example.com");
    const page = await web("/");
    assert.equal(page.status, 401);
    assert.match(page.body, /hewn open --print/);
    assert.doesNotMatch(page.body, /id="passkey"/, "no passkey button before a passkey exists");
    assert.equal((await web("/api/capabilities")).status, 401);
    assert.equal((await web("/api/passkeys/options", { body: {} })).status, 401, "adding a passkey needs a session");
  });

  test("a sign-in link: a Secure __Host- cookie, then the offer to add a passkey", async () => {
    const r = await web(`/auth?ticket=${t.platform.createWebTicket(USER)}`);
    assert.equal(r.status, 200);
    assert.match(r.body, /url=\/#\/passkey"/);
    // hewn open <id> --print: the passkey's offer, then the tool's page.
    assert.match((await web(`/auth?ticket=${t.platform.createWebTicket(USER)}&app=ui-counter`)).body, /url=\/#\/passkey\?then=app\/ui-counter"/);
    const c = cookieOf(r)!;
    assert.match(c, /HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=/);
    assert.doesNotMatch(c, /Domain=/i);
    const remote = await web("/api/remote", { cookie: session(c) });
    assert.equal(remote.status, 200);
    const body = JSON.parse(remote.body);
    assert.equal(body.url, "https://hewn.example.com");
    assert.equal(body.here, "public");
    assert.deepEqual(body.records.map((x: { name: string }) => x.name), ["hewn.example.com"], "one name: no wildcard");
    assert.equal((await web("/api/remote", { cookie: session(c).replace("__Host-hewn_web", "hewn_web") })).status, 401, "the local cookie name isn't accepted on the public URL");
  });

  test("the public web client refuses other origins, capability UIs (opaque origins) included", async () => {
    const cookie = await signInWithLink();
    assert.equal((await web("/api/remote", { cookie, origin: "null" })).status, 403, "a capability UI (an opaque origin)");
    assert.equal((await web("/api/remote", { cookie, origin: "https://other.hewn.example.com" })).status, 403);
    assert.equal((await web("/api/remote", { cookie, origin: "http://hewn.example.com" })).status, 403, "not over plain http");
    const page = await web("/", { cookie });
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-security-policy"]), /frame-src https:\/\/hewn\.example\.com\/apps\/ https:\/\/hewn\.example\.com\/tools\/ https:\/\/hewn\.example\.com\/try\/ https:\/\/hewn\.example\.com\/widget-frame;/);
  });

  test("the signed-out page asks whether this browser is signed in after all: only Hewn's own page is answered, only with a session", async () => {
    const page = await web("/");
    assert.equal(page.status, 401);
    assert.match(page.body, /<main class="signin" id="signed-out">/);
    assert.match(page.body, /<script type="module" src="\/passkey.js"><\/script>/);
    assert.equal((await web("/api/session", { fetchSite: "same-origin" })).status, 401, "no session: nothing");
    const cookie = await signInWithLink();
    const yes = await web("/api/session", { cookie, fetchSite: "same-origin" });
    assert.equal(yes.status, 200);
    assert.deepEqual(JSON.parse(yes.body), { signedIn: true });
    assert.equal(yes.headers["cache-control"], "no-store");
    assert.match(String(yes.headers["set-cookie"]), /^__Host-hewn_next=agents;.*Max-Age=0/, "no note to go to Agents after the next sign-in link");
    assert.equal(yes.headers["access-control-allow-origin"], undefined);
    assert.equal((await web("/api/session", { cookie, origin: "https://evil.example" })).status, 403, "another site's page");
    assert.equal((await web("/api/session", { cookie, origin: "", fetchSite: "cross-site" })).status, 403, "another site's link");
    assert.equal((await web("/api/session", { cookie, origin: "", fetchSite: "same-site" })).status, 403, "a page on another name under the same site");
    // A client that sends neither (not a browser's page): answered as every other API GET, since the cookie came with it.
    assert.equal((await web("/api/session", { cookie, origin: "" })).status, 200, "neither header");
  });

  test("a page load another site started, one under the same domain too, is answered as signed out, cookie or not; Hewn's own loads, typed addresses and apps' links aren't", async () => {
    const cookie = await signInWithLink();
    const load = (fetchSite?: string, path = "/") => web(path, { cookie, origin: "", navigate: true, ...(fetchSite ? { fetchSite } : {}) });
    for (const elsewhere of ["same-site", "cross-site"]) {
      const page = await load(elsewhere);
      assert.equal(page.status, 401, elsewhere);
      assert.match(page.body, /<main class="signin" id="signed-out">/);
      assert.equal((await load(elsewhere, "/approve?code=ABC-123")).status, 401, `${elsewhere}: an agent's approval`);
    }
    for (const own of ["same-origin", "none", undefined]) assert.equal((await load(own)).status, 200, String(own));
    assert.equal((await web("/approve", { cookie, origin: "", navigate: true, fetchSite: "same-origin" })).headers.location, "/#/agents");
    // Not a page load: the page's own question, answered as before.
    assert.equal((await web("/api/session", { cookie, fetchSite: "same-origin" })).status, 200);
  });

  test("the web client and the signed-out page keep no handle for the page that opened them (Cross-Origin-Opener-Policy)", async () => {
    assert.equal((await web("/")).headers["cross-origin-opener-policy"], "same-origin", "signed out");
    assert.equal((await web("/approve?code=ABC-123")).headers["cross-origin-opener-policy"], "same-origin", "an agent's approval, signed out");
    assert.equal((await web("/", { cookie: await signInWithLink() })).headers["cross-origin-opener-policy"], "same-origin", "the web client");
    assert.equal((await web(`/auth?ticket=${t.platform.createWebTicket(USER)}`)).headers["cross-origin-opener-policy"], "same-origin", "the step after a sign-in link");
  });

  test("add a passkey from the device, then sign in with it", async () => {
    const cookie = await signInWithLink();
    const a = await FakeAuthenticator.make();
    const options = JSON.parse((await web("/api/passkeys/options", { cookie, body: {} })).body);
    assert.equal(options.rp.id, "hewn.example.com");
    assert.equal(options.authenticatorSelection.userVerification, "required");
    const response = await a.create(options, "https://hewn.example.com");
    const added = await web("/api/passkeys", { cookie, body: { challenge: options.challenge, response, name: "Test phone" } });
    assert.equal(added.status, 200, added.body);
    assert.equal((await web("/api/passkeys", { cookie, body: { challenge: options.challenge, response, name: "again" } })).status, 401, "a challenge works once");
    const list = JSON.parse((await web("/api/passkeys", { cookie })).body);
    assert.deepEqual(list.map((p: { name: string; works: boolean }) => [p.name, p.works]), [["Test phone", true]]);

    // Signed out: now the page offers the passkey.
    const page = await web("/");
    assert.match(page.body, /id="passkey"/);
    assert.match(page.body, /<script type="module" src="\/passkey.js"><\/script>/);
    assert.equal((await web("/passkey.js")).status, 200, "the sign-in script is public");

    const o = JSON.parse((await web("/passkey/options", { body: {} })).body);
    const signin = await web("/passkey/signin", { body: { challenge: o.challenge, response: await a.get(o.challenge, "hewn.example.com", "https://hewn.example.com") } });
    assert.equal(signin.status, 200, signin.body);
    const fresh = session(cookieOf(signin)!);
    assert.equal((await web("/api/remote", { cookie: fresh })).status, 200);

    // A sign-in made on another origin, and one from another site's page, are refused.
    const o2 = JSON.parse((await web("/passkey/options", { body: {} })).body);
    const phished = await web("/passkey/signin", { body: { challenge: o2.challenge, response: await a.get(o2.challenge, "hewn.example.com", "https://hewn-example.com") } });
    assert.equal(phished.status, 401);
    assert.equal((await web("/passkey/options", { body: {}, origin: "https://evil.example" })).status, 403);
    assert.ok(t.platform.registry.authorityEvents().some((e: any) => e.action === "passkey_added"), "on Activity");
  });

  test("capability UIs under /apps/<id>/ on the public host, sandboxed, framed only by the public web client", async () => {
    const cookie = await signInWithLink();
    const open = JSON.parse((await web("/api/capabilities/ui-counter/open", { cookie, body: {} })).body);
    assert.match(open.url, /^https:\/\/hewn\.example\.com\/apps\/ui-counter\/auth\?ticket=/);
    const ui = await http(pub, `/apps/ui-counter/~${t.platform.uiKey("ui-counter")}/`, { host: "hewn.example.com" });
    assert.equal(ui.status, 200);
    const csp = String(ui.headers["content-security-policy"]);
    assert.match(csp, /^sandbox allow-scripts /);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.match(csp, /frame-ancestors https:\/\/hewn\.example\.com;/);
    assert.match(csp, /connect-src https:\/\/hewn\.example\.com\/apps\/ui-counter\/;/);
    const auth = await http(pub, new URL(open.url).pathname + new URL(open.url).search, { host: "hewn.example.com" });
    assert.match(auth.body, /#hewn_session=/);
    assert.equal((await http(pub, `/apps/ui-counter/~${t.platform.uiKey("ui-counter")}/`, { host: "ui-counter.hewn.example.com" })).status, 404, "no subdomains");
    assert.equal((await http(pub, "/apps/ui-counter/", { host: "hewn.example.com" })).status, 404, "not without the UI key");
    // The frame a tool's own widget is drawn in: one page with no data, framed only by the public web client too.
    const frame = await http(pub, "/widget-frame", { host: "hewn.example.com" });
    assert.equal(frame.status, 200);
    assert.match(String(frame.headers["content-security-policy"]), /^sandbox allow-scripts; default-src 'none'; script-src https:\/\/hewn\.example\.com\/_platform\/widget-frame\.js https:\/\/hewn\.example\.com\/_platform\/widget-own\.js; .*frame-ancestors https:\/\/hewn\.example\.com;/);
    assert.match(String((await web("/", { cookie })).headers["content-security-policy"]), /frame-src https:\/\/hewn\.example\.com\/apps\/ https:\/\/hewn\.example\.com\/tools\/ https:\/\/hewn\.example\.com\/try\/ https:\/\/hewn\.example\.com\/widget-frame;/);
  });

  test("other hosts on the public listener: MCP and OAuth only; admin never", async () => {
    assert.equal((await http(pub, "/", { host: "abc.trycloudflare.com" })).status, 404);
    assert.equal((await http(pub, "/.well-known/oauth-authorization-server", { host: "abc.trycloudflare.com" })).status, 200);
    const mcp = await http(pub, "/mcp", { body: {} });
    assert.equal(mcp.status, 401);
    assert.match(String(mcp.headers["www-authenticate"]), /https:\/\/hewn\.example\.com\//);
    assert.equal((await http(pub, "/_admin/status")).status, 404);
  });

  test("passkeys are added on the public URL only; locally the sign-in stays hewn open", async () => {
    const local = `hewn.localhost:${port(server)}`;
    const r = await http(server, `/auth?ticket=${t.platform.createWebTicket(USER)}`, { host: local });
    const c = [r.headers["set-cookie"]].flat().find((x) => x?.startsWith("hewn_web="))!;
    assert.doesNotMatch(c, /Secure/);
    assert.match(r.body, /url=\/"/);
    const add = await http(server, "/api/passkeys/options", { host: local, cookie: c.split(";")[0], body: {} });
    assert.equal(add.status, 400);
    assert.match(JSON.parse(add.body).message, /public address/);
    assert.equal((await http(server, "/passkey/options", { host: local, body: {} })).status, 404);
  });

  test("a new public URL: passkeys for the old host stop working, and the CLI says so", async () => {
    const r = t.platform.setPublicUrl(USER, "https://hewn.example.org");
    assert.equal(r.passkeysElsewhere, 1);
    assert.deepEqual(t.platform.passkeys(USER).map((p) => [p.host, p.works]), [["hewn.example.com", false]]);
    assert.equal((await http(pub, "/", { host: "hewn.example.com" })).status, 404, "the old host is gone");
    assert.doesNotMatch((await http(pub, "/", { host: "hewn.example.org" })).body, /id="passkey"/);
  });
});
