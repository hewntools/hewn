// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { handleUi } from "@hewntools/host-workerd/surface/ui.ts";

/** An object from the shim's realm, as plain data here. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const SHIM = readFileSync(resolve(import.meta.dirname, "../packages/ui/src/session.js"), "utf8");

/**
 * Just enough of a browser frame for the shim: listeners, location, history, window.name,
 * Navigation API; `embedded`: in the web client; `own`: a data-theme the page has itself; `path`: where the page is.
 */
function frame(hash: string, { embedded = false, own = "", name = "", platform = "MacIntel", fetch = async (_u: unknown, _i?: any) => new Response(), path = "/apps/reading-log/~k3y/" } = {}) {
  class Element {
    href = "";
    target = "";
    rel = "";
    closest() {
      return this;
    }
  }
  class HTMLFormElement extends Element {}
  const listeners: Record<string, ((e: any) => void)[]> = {};
  const nav: ((e: any) => void)[] = [];
  const url = new URL(`http://hewn.localhost:7717${path}${hash}`);
  let address = url.pathname + url.hash;
  const win: any = {
    name,
    location: { href: url.href, origin: url.origin, pathname: url.pathname, search: "", hash: url.hash },
    history: { replaceState: (_s: unknown, _t: string, to: string) => (address = to) },
    fetch,
    addEventListener: (t: string, fn: (e: any) => void) => (listeners[t] ??= []).push(fn),
    removeEventListener: (t: string, fn: (e: any) => void) => (listeners[t] = (listeners[t] ?? []).filter((f) => f !== fn)),
    setTimeout,
    clearTimeout,
    navigation: { addEventListener: (_t: string, fn: (e: any) => void) => nav.push(fn) },
    document: { documentElement: { dataset: (own ? { theme: own } : {}) as Record<string, string>, style: { colorScheme: "" } }, querySelector: () => null, head: {}, title: "" },
    MutationObserver: class {
      observe() {}
    },
    Element,
    HTMLFormElement,
    URL,
    Headers,
    Request,
    Intl,
    navigator: { platform },
  };
  win.window = win;
  win.top = win.self = win;
  const posted: any[] = [];
  if (embedded) (win.top = {}), (win.parent = { postMessage: (m: unknown) => posted.push(m) });
  runInNewContext(SHIM, win);
  return {
    win,
    posted,
    address: () => address,
    theme: () => win.document.documentElement.dataset.theme,
    colorScheme: () => win.document.documentElement.style.colorScheme,
    message: (data: unknown, source = win.parent) => (listeners.message ?? []).forEach((fn) => fn({ source, data })),
    /** An event of `type` on the window, to every listener there now. */
    fire: (type: string, e: unknown) => [...(listeners[type] ?? [])].forEach((fn) => fn(e)),
    click: (href: string) => {
      const a = Object.assign(new Element(), { href: new URL(href, url).href });
      for (const fn of listeners.click ?? []) fn({ target: a });
      return a;
    },
    navigate: (to: string) => nav.forEach((fn) => fn({ destination: { url: new URL(to, url).href } })),
  };
}

describe("UI session shim: the token stays in the frame", () => {
  test("links to other sites open in a new tab without an opener; own links stay", () => {
    const f = frame("#hewn_session=tok123");
    assert.match(f.win.name, /tok123$/);
    const out = f.click("https://books.example/isbn/1");
    assert.equal(out.target, "_blank");
    assert.equal(out.rel, "noopener noreferrer");
    const own = f.click("/apps/reading-log/~k3y/book/1");
    assert.equal(own.target, "");
  });

  test("a navigation to another site drops the token first; a reload keeps it", () => {
    const f = frame("#hewn_session=tok123");
    f.navigate("/apps/reading-log/~k3y/");
    assert.match(f.win.name, /tok123$/);
    f.navigate("https://evil.example/");
    assert.equal(f.win.name, "");
  });
});

/** The fragment /auth sends the page to, for the web client's way in with this query after the ticket. */
async function fromAuth(query = "") {
  const platform = { redeemUiTicket: () => "tok", uiKey: () => "k3y", timezone: () => "Europe/Stockholm", locale: () => "en-SE", registry: { getKv: () => undefined, setKv: () => {} } } as any;
  const site = { web: "http://hewn.localhost:7717", ui: (id: string) => `http://hewn.localhost:7717/apps/${id}` } as any;
  const r = await handleUi(platform, {} as any, site, "reading-log", "/auth", new Request(`http://hewn.localhost:7717/apps/reading-log/auth?ticket=t1&${query}`));
  const to = new URL(/url=([^"]+)"/.exec(await r.text())![1]);
  assert.equal(to.pathname, "/apps/reading-log/~k3y/");
  return to.hash;
}

describe("UI session shim: the owner's light or dark", () => {
  test("from /auth onto <html>: data-theme for ui.css, color-scheme for light-dark(); none, or not light or dark: the browser's", async () => {
    const f = frame(await fromAuth("theme=light"));
    assert.equal(f.theme(), "light");
    assert.equal(f.colorScheme(), "light");
    assert.equal(frame(await fromAuth("section=today&theme=dark")).theme(), "dark");
    for (const hash of [await fromAuth(), await fromAuth("theme=sepia"), "#hewn_session=tok&theme=sepia", "#theme=dark"]) {
      const g = frame(hash);
      assert.equal(g.theme(), undefined, hash);
      assert.equal(g.colorScheme(), "", hash);
    }
  });

  test("the address keeps the section, never the theme", async () => {
    assert.equal(frame(await fromAuth("section=today&theme=dark")).address(), "/apps/reading-log/~k3y/#today");
    assert.equal(frame(await fromAuth("theme=light")).address(), "/apps/reading-log/~k3y/");
  });

  test("in the web client, a change comes by message from it alone; system goes back to the browser's", async () => {
    const f = frame(await fromAuth("theme=dark"), { embedded: true });
    f.message({ hewn: 1, type: "theme", theme: "light" });
    assert.equal(f.theme(), "light");
    assert.equal(f.colorScheme(), "light");
    f.message({ hewn: 1, type: "theme", theme: "dark" }, {});
    assert.equal(f.theme(), "light", "another window's message is ignored");
    f.message({ hewn: 1, type: "theme", theme: "system" });
    assert.equal(f.theme(), undefined);
    assert.equal(f.colorScheme(), "");
  });

  test("a data-theme the page has of its own stays: System doesn't take it off, Light or Dark doesn't replace it", async () => {
    // In its markup, before the shim runs.
    const f = frame(await fromAuth("theme=light"), { embedded: true, own: "dark" });
    assert.equal(f.theme(), "dark");
    assert.equal(f.colorScheme(), "");
    f.message({ hewn: 1, type: "theme", theme: "system" });
    assert.equal(f.theme(), "dark");
    // From its own script, after (every "ready" brings the web client's again).
    const g = frame(await fromAuth(), { embedded: true });
    g.win.document.documentElement.dataset.theme = "dark";
    g.message({ hewn: 1, type: "theme", theme: "system" });
    assert.equal(g.theme(), "dark");
    g.message({ hewn: 1, type: "theme", theme: "light" });
    assert.equal(g.theme(), "dark");
    // Over the web client's: its color-scheme goes with it.
    const h = frame(await fromAuth("theme=light"), { embedded: true });
    h.win.document.documentElement.dataset.theme = "dark";
    h.message({ hewn: 1, type: "theme", theme: "light" });
    assert.equal(h.theme(), "dark");
    assert.equal(h.colorScheme(), "");
  });

  test("hewn.setup (Get started): only yes or no for the steps it knows, from the web client alone; refused outside it", async () => {
    assert.equal(await frame("").win.hewn.setup(), "refused");
    const f = frame("", { embedded: true });
    const asked = f.win.hewn.setup();
    const { id } = f.posted.at(-1);
    assert.deepEqual(plain(f.posted.at(-1)), { hewn: 1, type: "setup", id });
    // Another window's answer is ignored; values and unknown steps are dropped.
    f.message({ hewn: 1, type: "setup", id, result: { builder: true } }, {});
    f.message({ hewn: 1, type: "setup", id, result: { builder: true, modelKey: true, agents: false, publicAddress: "https://x.example", backupFolder: "/Users/me", secret: true, hosted: true } });
    assert.deepEqual(plain(await asked), { builder: true, modelKey: true, agents: false, hosted: true }, "a hosted Hewn says so (#491), yes or no as the rest");
    const refused = f.win.hewn.setup();
    f.message({ hewn: 1, type: "setup", id: f.posted.at(-1).id, result: "refused" });
    assert.equal(await refused, "refused");
  });

  test("hewn.change: words for this app's own Change box, at most 500 characters, done or refused from the web client; canChange only asks; refused outside it", async () => {
    assert.equal(await frame("").win.hewn.change("Suggest lines."), "refused");
    assert.equal(await frame("").win.hewn.canChange(), false);
    const f = frame("", { embedded: true });
    const asked = f.win.hewn.change("Suggest lines.");
    const { id } = f.posted.at(-1);
    assert.deepEqual(plain(f.posted.at(-1)), { hewn: 1, type: "change", id, text: "Suggest lines." });
    f.message({ hewn: 1, type: "answer", id, result: "done" });
    assert.equal(await asked, "done");
    // Empty or too long: refused here, never asked.
    const before = f.posted.length;
    assert.equal(await f.win.hewn.change("  "), "refused");
    assert.equal(await f.win.hewn.change("x".repeat(501)), "refused");
    assert.equal(f.posted.length, before);
    const can = f.win.hewn.canChange();
    assert.deepEqual(plain(f.posted.at(-1)), { hewn: 1, type: "change", id: f.posted.at(-1).id, probe: true });
    f.message({ hewn: 1, type: "answer", id: f.posted.at(-1).id, result: "refused" });
    assert.equal(await can, false);
  });

  test("⌘K (Ctrl+K off a Mac) in a page in the web client: only that the key was pressed goes to it; a page that keeps the key keeps it (#981)", () => {
    const key = (f: ReturnType<typeof frame>, o: object) => {
      const e = { key: "k", metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, prevented: false, preventDefault() { this.prevented = true; }, ...o };
      f.fire("keydown", e);
      return e;
    };
    const f = frame("", { embedded: true });
    const sent = () => f.posted.filter((m) => m.type === "palette").map(plain);
    assert.ok(key(f, { metaKey: true }).prevented);
    assert.deepEqual(sent(), [{ hewn: 1, type: "palette" }]);
    assert.ok(key(f, { metaKey: true, key: "K" }).prevented);
    assert.equal(sent().length, 2);
    // Held down: the repeats are the page's no more, and ask for no second palette.
    assert.ok(key(f, { metaKey: true, repeat: true }).prevented);
    assert.equal(sent().length, 2);
    // Any other key, ⌥ with it, a key the page took itself, or Ctrl+K on a Mac (an edit key in a text box): nothing.
    for (const o of [{ key: "k" }, { metaKey: true, key: "j" }, { metaKey: true, altKey: true }, { metaKey: true, defaultPrevented: true }, { ctrlKey: true }]) assert.equal(key(f, o).prevented, false, JSON.stringify(o));
    assert.equal(sent().length, 2);
    // Off a Mac: Ctrl+K, not ⌘.
    const linux = frame("", { embedded: true, platform: "Linux x86_64" });
    assert.ok(key(linux, { ctrlKey: true }).prevented);
    assert.equal(key(linux, { metaKey: true }).prevented, false);
    assert.equal(linux.posted.filter((m) => m.type === "palette").length, 1);
    // Outside the web client: no listener.
    assert.equal(key(frame(""), { metaKey: true }).prevented, false);
  });

  test("hewn.setup: the kinds of agent connected and the Official Apps installed or on their way, as catalog and shelf ids, never a name or another value", async () => {
    const f = frame("", { embedded: true });
    const asked = f.win.hewn.setup();
    const { id } = f.posted.at(-1);
    f.message({
      hewn: 1,
      type: "setup",
      id,
      result: { agents: true, connected: ["claude-code", "Claude Code (hewn)", 7, "other"], apps: { habits: "installed", "plant-log": "installing", "reading-list": "/Users/me", "Bad Id": "installed" } },
    });
    assert.deepEqual(plain(await asked), { agents: true, connected: ["claude-code", "other"], apps: { habits: "installed", "plant-log": "installing" } });
    // Looking again while an app installs: the ask says so, and the answer is read as any other.
    const again = f.win.hewn.setup({ poll: true });
    assert.deepEqual(plain(f.posted.at(-1)), { hewn: 1, type: "setup", id: f.posted.at(-1).id, poll: true });
    f.message({ hewn: 1, type: "setup", id: f.posted.at(-1).id, result: { apps: { habits: "installed" } } });
    assert.deepEqual(plain(await again), { apps: { habits: "installed" } });
  });

  test("hewn.setup: the Official Apps' names and glyphs as the shelf shows them, anything else left out (follow-up to #839)", async () => {
    const f = frame("", { embedded: true });
    const asked = f.win.hewn.setup();
    const names = {
      habits: { name: "Habits", glyph: "..#../.###./#####/.###./..#..", hue: 130, s: 1, path: "/Users/me" },
      "plant-log": { name: "Plant Log", glyph: "<svg>", hue: 400, s: 9 },
      "reading-list": { name: "" },
      "Bad Id": { name: "X" },
      "idea-tracker": { name: "Idea\u0000Tracker" },
      "garmin-trends": { name: "Garmin\u202eTrends" },
      notes: { name: "   " },
    };
    f.message({ hewn: 1, type: "setup", id: f.posted.at(-1).id, result: { names } });
    assert.deepEqual(plain(await asked), { names: { habits: { name: "Habits", glyph: "..#../.###./#####/.###./..#..", hue: 130, s: 1 }, "plant-log": { name: "Plant Log" } } });
  });

  test("hewn.ask (Get started): done or not-now from the web client, anything else refused; refused outside it", async () => {
    assert.equal(await frame("").win.hewn.ask("modelKey"), "refused");
    const f = frame("", { embedded: true });
    const asked = f.win.hewn.ask("modelKey");
    const { id } = f.posted.at(-1);
    assert.deepEqual(plain(f.posted.at(-1)), { hewn: 1, type: "ask", sheet: "modelKey", id });
    f.message({ hewn: 1, type: "answer", id, result: "done" });
    assert.equal(await asked, "done");
    const odd = f.win.hewn.ask("passkey");
    f.message({ hewn: 1, type: "answer", id: f.posted.at(-1).id, result: "Track my beans" });
    assert.equal(await odd, "refused");
    // An app and its words (#839): passed on as text, nothing else.
    void f.win.hewn.ask("change", { app: "habits", text: "Add a weekly chart", extra: "kept out" });
    const last = f.posted.at(-1);
    assert.deepEqual(plain(last), { hewn: 1, type: "ask", sheet: "change", id: last.id, app: "habits", text: "Add a weekly chart" });
  });

  test("hewn.allow (Get started): has Hewn record the ask as plain data, hands the web client only its id, hears done or not-now, anything else refused; refused outside it", async () => {
    const change = { area: "agents", set: { approvalMode: "live", codeReading: "asked" } };
    assert.equal(await frame("").win.hewn.allow(change), "refused");
    const sent: [string, any][] = [];
    const f = frame("#hewn_session=s1", { embedded: true, fetch: async (u: unknown, i?: any) => (sent.push([String(u instanceof Request ? u.url : u), JSON.parse(i?.body ?? "null")]), Response.json({ ask: "A1" })) });
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const asked = f.win.hewn.allow(change);
    await settle();
    assert.equal(sent.length, 1);
    assert.match(sent[0][0], /\/apps\/reading-log\/~k3y\/api\/allow$/);
    assert.deepEqual(plain(sent[0][1]), { change });
    const { id } = f.posted.at(-1);
    // The web client hears the click's start at once, then the record's id, not the change.
    assert.deepEqual(plain(f.posted.filter((m: any) => m.id === id)), [{ hewn: 1, type: "allow-start", id }, { hewn: 1, type: "allow", ask: "A1", id }]);
    // An answer from another window, or of another kind, isn't this one's.
    f.message({ hewn: 1, type: "allowed", id, result: "done" }, {});
    f.message({ hewn: 1, type: "answer", id, result: "done" });
    f.message({ hewn: 1, type: "allowed", id, result: "not-now" });
    assert.equal(await asked, "not-now");
    // Something that isn't data (a function) goes as nothing.
    const odd = f.win.hewn.allow({ area: "agents", set: { approvalMode: () => "live" } });
    await settle();
    assert.deepEqual(plain(sent.at(-1)![1]), { change: { area: "agents", set: {} } });
    f.message({ hewn: 1, type: "allowed", id: f.posted.at(-1).id, result: { approvalMode: "live" } });
    assert.equal(await odd, "refused");
    // Not recorded (Hewn refused it: another tool, a changed copy, an ask it doesn't know): refused, and the web client hears nothing.
    const g = frame("#hewn_session=s1", { embedded: true, fetch: async () => new Response("{}", { status: 403 }) });
    assert.equal(await g.win.hewn.allow(change), "refused");
    assert.equal(g.posted.filter((m: any) => m.type === "allow").length, 0);
  });
});

describe("UI session shim: the owner's dates (#749)", () => {
  test("from /auth: hewn.locale and hewn.timeZone are the ones in Settings, and the address keeps neither", async () => {
    const f = frame(await fromAuth("section=today"));
    assert.equal(f.win.hewn.locale, "en-SE");
    assert.equal(f.win.hewn.timeZone, "Europe/Stockholm");
    assert.equal(f.address(), "/apps/reading-log/~k3y/#today");
  });

  test("a reload keeps them with the token", async () => {
    const first = frame(await fromAuth());
    const again = frame("", { name: first.win.name });
    assert.equal(again.win.hewn.locale, "en-SE");
    assert.equal(again.win.hewn.timeZone, "Europe/Stockholm");
    assert.match(again.win.name, /^hewn_session:\/apps\/reading-log\/~k3y\/:tok\n/);
  });

  test("one that doesn't parse is left out, and the page has the browser's own", () => {
    const f = frame(`#hewn_session=tok&locale=${encodeURIComponent("not a locale!")}&zone=Mars%2FOlympus`);
    assert.equal(f.win.hewn.locale, undefined);
    assert.equal(f.win.hewn.timeZone, undefined);
    assert.equal(frame("#hewn_session=tok").win.hewn.locale, undefined);
  });

  test("a renewal keeps them beside the new token", async () => {
    let calls = 0;
    const fetch = async (u: unknown) => {
      if (String(u instanceof Request ? u.url : u).endsWith("/api/session")) return Response.json({ session: "tok2" });
      return new Response("{}", { status: calls++ ? 200 : 401 });
    };
    const f = frame(await fromAuth(), { embedded: true, fetch });
    const answer = f.win.fetch("/api/invoke", { method: "POST", body: "{}" });
    await new Promise((r) => setTimeout(r, 10));
    f.message({ hewn: 1, type: "session", ticket: "t2" });
    assert.equal((await answer).status, 200);
    assert.equal(f.win.name, "hewn_session:/apps/reading-log/~k3y/:tok2\nen-SE\nEurope/Stockholm");
    assert.equal(f.win.hewn.locale, "en-SE");
  });
});

describe("UI session shim: where the page is", () => {
  // The old /tools/ address goes in 0.6.0 (site.ts OLD_UI_PREFIX, session.js APP): this test then keeps only /apps/.
  test("under /apps/<id>/, and under the address before 0.5.0 (/tools/<id>/) until 0.6.0: calls go to the page's own API, its session is kept for it, and renewed", async () => {
    for (const base of ["/apps/reading-log/~k3y/", "/tools/reading-log/~k3y/"]) {
      const asked: string[] = [];
      let calls = 0;
      const fetch = async (u: unknown) => {
        const at = new URL(String(u instanceof Request ? u.url : u), "http://hewn.localhost:7717").pathname;
        asked.push(at);
        if (at.endsWith("/api/session")) return Response.json({ session: "tok2" });
        return new Response("{}", { status: calls++ ? 200 : 401 });
      };
      const f = frame("#hewn_session=tok", { embedded: true, fetch, path: base });
      assert.equal(f.win.name.split("\n")[0], `hewn_session:${base}:tok`, base);
      const answer = f.win.fetch("/api/invoke", { method: "POST", body: "{}" });
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(plain(f.posted.filter((m) => m.type === "session")), [{ hewn: 1, type: "session" }], `${base}: it asks the web client for a renewal`);
      f.message({ hewn: 1, type: "session", ticket: "t2" });
      assert.equal((await answer).status, 200, base);
      assert.deepEqual(asked, [`${base}api/invoke`, `${base}api/session`, `${base}api/invoke`], base);
      assert.equal(f.win.name.split("\n")[0], `hewn_session:${base}:tok2`, base);
    }
  });
});
