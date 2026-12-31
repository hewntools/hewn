// SPDX-License-Identifier: Apache-2.0
// Injected by the platform into every capability UI page (served at /_platform/session.js).
// A UI lives at <hewn>/apps/<id>/~<key>/ in a sandbox with an opaque origin of its own (no cookies, no
// storage), so it authenticates with a session token instead. The token arrives in the URL
// fragment (never sent to servers or logs), is kept for the tab in window.name (it survives a
// reload; browsers clear it when the tab goes to another site), and is attached to the UI's own
// API requests. Existing `fetch("/api/invoke")` code just works: the shim sends it to this UI's
// API (<hewn>/apps/<id>/~<key>/api/invoke).
(() => {
  // /apps/<id>/~<key>/ (a held build's Try it: /try/<build>/~<key>/): the key is part of the base. A page loaded under
  // the old /tools/<id>/~<key>/ stays there: Hewn serves it through 0.5.x. REMOVED IN 0.6.0 (site.ts OLD_UI_PREFIX):
  // APP becomes "apps".
  const APP = "(?:apps|tools)";
  const base = new RegExp(`^/(?:${APP}/[a-z0-9][a-z0-9-]*|try/b-[a-z0-9]+)/(?:~[A-Za-z0-9_-]+/)?`).exec(location.pathname)?.[0] ?? "/";
  const NAME = `hewn_session:${base}:`;
  let memory = null;
  // The web client's light or dark (Settings › General), when it isn't the system's: a sandboxed
  // frame doesn't see it, so it comes with the session (and by message, below) and goes on <html>
  // before any style loads: data-theme for ui.css, and color-scheme, over any the page's CSS
  // declares, for its own light-dark(). Unset: the browser's prefers-color-scheme. Only what this
  // put there comes off again; a data-theme the page has of its own (a deliberately dark tool)
  // stays, and isn't replaced.
  let mine = null;
  const setTheme = (t) => {
    const root = document.documentElement;
    if (root.dataset.theme === mine) delete root.dataset.theme;
    if (root.style.colorScheme === mine) root.style.colorScheme = "";
    mine = null;
    if ((t === "light" || t === "dark") && root.dataset.theme === undefined) root.dataset.theme = root.style.colorScheme = mine = t;
  };
  // The owner's way of writing dates and time zone (Settings › General), for a page to write dates as Home does:
  // hewn.locale and hewn.timeZone. They come with the session and are kept beside it in window.name, for a
  // reload. One that doesn't parse is left out: the page then has the browser's own.
  let local = {};
  const known = (locale, timeZone) => {
    const out = {};
    try {
      if (locale) out.locale = Intl.getCanonicalLocales(locale)[0];
    } catch {}
    try {
      if (timeZone) out.timeZone = new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
    } catch {}
    return out;
  };
  const keep = (token) => (window.name = NAME + (local.locale || local.timeZone ? [token, local.locale ?? "", local.timeZone ?? ""].join("\n") : token));
  const m = /(?:^#|&)hewn_session=([^&]+)/.exec(location.hash);
  if (m) {
    memory = decodeURIComponent(m[1]);
    const arg = (k) => { const v = new RegExp(`&${k}=([^&]+)`).exec(location.hash)?.[1]; return v && decodeURIComponent(v); };
    local = known(arg("locale"), arg("zone"));
    keep(memory);
    setTheme(/&theme=(light|dark)(?:&|$)/.exec(location.hash)?.[1]);
    // A widget's tap opens the UI at a section (`ui#today`): the page sees that as its fragment.
    const section = /&section=([A-Za-z0-9_-]{1,40})(?:&|$)/.exec(location.hash)?.[1];
    history.replaceState(null, "", location.pathname + location.search + (section ? `#${section}` : ""));
  } else if (window.name.startsWith(NAME)) {
    const [token, locale, timeZone] = window.name.slice(NAME.length).split("\n");
    memory = token;
    local = known(locale, timeZone);
  }

  // window.name outlives the page within this frame: a page on another site loaded here could
  // read the token. Links and forms to other sites open in a new tab (which starts with no name);
  // where the browser says where a navigation goes, the token is dropped before leaving.
  const elsewhere = (href) => {
    try {
      return new URL(href, location.href).origin !== location.origin;
    } catch {
      return false;
    }
  };
  // A link to Hewn's own pages (the web client: a tool's Info, Activity…) from a UI in the web client: the web client
  // opens it, in its tab or a new one as the link asks. From this frame it would be a navigation from another site
  // (the frame's origin is opaque), which the browser sends without the owner's session cookie: a sign-in page.
  const hewnOrigin = new URL(location.href).origin;
  const embedded = window.top !== window.self;
  const hewnPage = (href) => {
    try {
      const u = new URL(href, location.href);
      return u.origin === hewnOrigin && !u.pathname.startsWith(base) ? u : null;
    } catch {
      return null;
    }
  };
  addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href], area[href]") : null;
    const page = a && embedded && !e.defaultPrevented && hewnPage(a.href);
    if (page) {
      e.preventDefault();
      const newTab = a.target === "_blank" || e.metaKey || e.ctrlKey || e.shiftKey;
      window.parent.postMessage({ hewn: 1, type: "open", url: page.href, newTab }, "*");
    } else if (a && elsewhere(a.href)) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  }, true);
  addEventListener("submit", (e) => {
    const form = e.target;
    if (form instanceof HTMLFormElement && elsewhere(form.action)) form.target = "_blank";
  }, true);
  window.navigation?.addEventListener("navigate", (e) => {
    if (elsewhere(e.destination.url) && window.name.startsWith(NAME)) window.name = "";
  });

  // The UI's API: absolute (/api/…) and relative (api/…) paths both go to <base>api/….
  const apiUrl = (url) => {
    if (url.origin !== location.origin) return undefined;
    if (url.pathname.startsWith(base + "api/")) return url;
    if (url.pathname.startsWith("/api/")) return new URL(base + url.pathname.slice(1) + url.search, location.href);
    return undefined;
  };
  const nativeFetch = window.fetch.bind(window);
  // Embedded: a failed operation is worth a word to the web client, which offers to have it fixed
  // (it reads what failed from Hewn itself; nothing about the call crosses here).
  const failed = (res, api) => {
    if (!res.ok && window.top !== window.self && api.pathname.endsWith("/api/invoke")) window.parent.postMessage({ hewn: 1, type: "failed" }, "*");
    return res;
  };
  // A session lasts minutes. In the web client, a call that finds it has run out asks the web client for a new way in
  // (a ticket: the web client has the owner's session, this page never does), exchanges it, and goes again once: no
  // reload. While the tab is hidden that waits until it's shown. Opened on its own, or as a preview (Try it), the 401
  // stands. One renewal at a time; calls that ran out meanwhile wait for it.
  const renewable = window.top !== window.self && new RegExp(`^/${APP}/`).test(base);
  let renewing = null;
  const shown = () => new Promise((resolve) => {
    if (!document.hidden) return resolve();
    const on = () => !document.hidden && (document.removeEventListener("visibilitychange", on), resolve());
    document.addEventListener("visibilitychange", on);
  });
  const askTicket = () => new Promise((resolve) => {
    const done = (ticket) => (removeEventListener("message", on), clearTimeout(timer), resolve(ticket));
    const on = (e) => e.source === window.parent && e.data?.hewn === 1 && e.data.type === "session" && done(typeof e.data.ticket === "string" ? e.data.ticket : null);
    const timer = setTimeout(() => done(null), 10_000);
    addEventListener("message", on);
    window.parent.postMessage({ hewn: 1, type: "session" }, "*");
  });
  const renew = () =>
    (renewing ??= (async () => {
      await shown();
      const ticket = await askTicket();
      if (!ticket) return false;
      const res = await nativeFetch(base + "api/session", { method: "POST", headers: { "content-type": "application/json", "x-hewn-ui": "1" }, body: JSON.stringify({ ticket }) });
      const session = res.ok ? (await res.json()).session : null;
      if (typeof session !== "string") return false;
      memory = session;
      keep(session);
      return true;
    })()
      .catch(() => false)
      .finally(() => (renewing = null)));
  /** A call to the UI's API with the session; once more with a new one if it ran out (one renewed meanwhile, at once). */
  const call = async (api, init, headers) => {
    const send = (token) => {
      const h = new Headers(headers);
      h.set("authorization", `Hewn ${token}`);
      h.set("x-hewn-ui", "1");
      return nativeFetch(api, { ...init, headers: h });
    };
    const sent = memory;
    const res = await send(sent);
    if (res.status !== 401 || !renewable) return res;
    if (memory !== sent) return send(memory);
    return (await renew()) ? send(memory) : res;
  };
  window.fetch = (input, init = {}) => {
    const api = apiUrl(new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url, location.href));
    if (api && memory) {
      const headers = init.headers ?? (input instanceof Request ? input.headers : undefined);
      if (!(input instanceof Request)) return call(api, init, headers).then((res) => failed(res, api));
      const r = new Request(input, init);
      return (r.method === "GET" || r.method === "HEAD" ? Promise.resolve(undefined) : r.arrayBuffer()).then((body) => call(api, { method: r.method, body, signal: r.signal }, headers)).then((res) => failed(res, api));
    }
    return nativeFetch(input, init);
  };

  // Embedded in the Hewn web client: tell it the page's title, theme colour and scroll position
  // (for its bar, and to come back to the same place), and accept a scroll position to restore and
  // the owner's light or dark. Nothing else crosses: the frame is sandboxed, on an opaque origin.
  if (window.top !== window.self) {
    const post = (msg) => window.parent.postMessage({ hewn: 1, ...msg }, "*");
    const meta = () => post({ type: "meta", title: document.title.slice(0, 80), themeColor: document.querySelector('meta[name="theme-color"]')?.content?.slice(0, 40) ?? null });
    let pending = 0;
    addEventListener("scroll", () => {
      clearTimeout(pending);
      pending = setTimeout(() => post({ type: "scroll", y: Math.round(scrollY) }), 150);
    }, { passive: true });
    // ⌘K (Ctrl+K off a Mac, where Ctrl+K in a text box is an edit key) opens Hewn's command palette here too, as on
    // Hewn's own pages, unless the page took the key itself, in a listener on the document or one of its elements (those
    // run before this one, on the window): only that this one combination was pressed crosses, never what was typed.
    const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
    addEventListener("keydown", (e) => {
      if ((mac ? e.metaKey : e.ctrlKey) && !e.altKey && e.key?.toLowerCase() === "k" && !e.defaultPrevented) (e.preventDefault(), e.repeat || post({ type: "palette" }));
    });
    addEventListener("message", (e) => {
      if (e.source !== window.parent || e.data?.hewn !== 1) return;
      if (e.data.type === "theme") return setTheme(e.data.theme);
      if (e.data.type !== "restore-scroll") return;
      const y = Number(e.data.y) || 0;
      // Content may still be rendering from API calls: try a few times.
      [0, 200, 600, 1200].forEach((ms) => setTimeout(() => scrollY < y && scrollTo(0, y), ms));
    });
    addEventListener("load", () => (meta(), post({ type: "ready" })));
    new MutationObserver(meta).observe(document.querySelector("title") ?? document.head, { childList: true, subtree: true, characterData: true });
  }

  /**
   * Ask Hewn to open one of its own sheets over this screen (since Hewn 0.5.0; Get started as shipped with Hewn only):
   * "agent" (connect an agent), "modelKey" (a model provider's key), "publicAddress", "passkey", "usage-counts",
   * "install" and "open" with `{ app }` (one of the Official Apps, installed in place with its install sheet's defaults,
   * or opened), or "change" with `{ app, text }` (one of them opened with `text` in its Change box, unsent; no text: the box opens empty). Called from
   * a click. Resolves "done" or "not-now"; never a value (no address or key). Hewn refuses it for any other tool, and while one
   * of its sheets is open: "refused".
   */
  const asks = new Map();
  let asked = 0;
  const ask = (sheet, { app, text } = {}) =>
    new Promise((resolve) => {
      if (window.top === window.self) return resolve("refused");
      const id = ++asked;
      asks.set(id, resolve);
      window.parent.postMessage({ hewn: 1, type: "ask", sheet: String(sheet), id, ...(app === undefined ? {} : { app: String(app) }), ...(text === undefined ? {} : { text: String(text) }) }, "*");
    });
  /**
   * Ask Hewn to open this app's own Change box with `text` in it (since Hewn 0.5.0; Official Apps as shipped only, and
   * not page API yet). Called from a click. The words are only put in the box: nothing is sent, and only the owner's
   * Send sends them. At most 500 characters. Resolves "done", or "refused" for any other app, a page outside the web
   * client, or words that are empty or too long.
   */
  const change = (text) =>
    new Promise((resolve) => {
      if (window.top === window.self || typeof text !== "string" || !text.trim() || text.length > 500) return resolve("refused");
      const id = ++asked;
      asks.set(id, resolve);
      window.parent.postMessage({ hewn: 1, type: "change", id, text }, "*");
    });
  /** Whether hewn.change would open here (an Official App as shipped, in the web client): true or false, opening nothing. */
  const canChange = () =>
    new Promise((resolve) => {
      if (window.top === window.self) return resolve(false);
      const id = ++asked;
      asks.set(id, (r) => resolve(r === "done"));
      window.parent.postMessage({ hewn: 1, type: "change", id, probe: true }, "*");
    });
  if (window.top !== window.self)
    addEventListener("message", (e) => {
      if (e.source !== window.parent || e.data?.hewn !== 1 || e.data.type !== "answer") return;
      const resolve = asks.get(e.data.id);
      if (!resolve) return;
      asks.delete(e.data.id);
      resolve(["done", "not-now"].includes(e.data.result) ? e.data.result : "refused");
    });

  /**
   * How far Hewn is set up (since Hewn 0.5.0; Get started as shipped with Hewn only): each step true (done) or false,
   * never a value. Besides the steps: `builderSignIn` (what's left of the builder is its sign-in in a terminal),
   * `docker` (that terminal's command goes through Docker) and `usageAsked` (the usage counts' question was asked, here
   * or in the Inbox), `connected`: the kinds of agent connected ("claude-code", "claude", "other"…), never a name, and
   * `apps`: each Official App installed or on its way, by its id on the shelf ({ habits: "installed" }), and `names`:
   * those apps' names and glyphs as Official Apps shows them, the same on every Hewn ({ habits: { name, glyph, hue, s } }).
   * "refused" for any other tool, and outside the web client.
   */
  const SETUP_STEPS = ["background", "builder", "builderSignIn", "modelKey", "agents", "publicAddress", "passkey", "backupFolder", "usageCounts", "docker", "mac", "usageAsked", "hosted"];
  // Where the secrets key is kept: a kind of place, one of these, never a value.
  const KEY_PLACES = ["keychain", "libsecret", "file", "given"];
  const setups = new Map();
  let setupAsked = 0;
  // `{ poll: true }`: only `apps`, as the page's own look again while an app installs.
  const setup = ({ poll = false } = {}) =>
    new Promise((resolve) => {
      if (window.top === window.self) return resolve("refused");
      const id = ++setupAsked;
      setups.set(id, resolve);
      window.parent.postMessage({ hewn: 1, type: "setup", id, ...(poll === true ? { poll: true } : {}) }, "*");
    });
  if (window.top !== window.self)
    addEventListener("message", (e) => {
      if (e.source !== window.parent || e.data?.hewn !== 1 || e.data.type !== "setup") return;
      const resolve = setups.get(e.data.id);
      if (!resolve) return;
      setups.delete(e.data.id);
      const r = e.data.result;
      resolve(
        r && typeof r === "object"
          ? {
              ...Object.fromEntries(SETUP_STEPS.filter((k) => typeof r[k] === "boolean").map((k) => [k, r[k]])),
              ...(KEY_PLACES.includes(r.secretsKey) ? { secretsKey: r.secretsKey } : {}),
              // A kind is an id of Hewn's agent catalog: short, lowercase, never a name.
              ...(Array.isArray(r.connected) ? { connected: r.connected.filter((k) => typeof k === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(k)).slice(0, 32) } : {}),
              ...(r.apps && typeof r.apps === "object" && !Array.isArray(r.apps)
                ? { apps: Object.fromEntries(Object.entries(r.apps).filter(([k, v]) => /^[a-z][a-z0-9-]{0,63}$/.test(k) && ["installed", "installing"].includes(v)).slice(0, 64)) }
                : {}),
              // A shelf name, plain text; a glyph as five rows of five; a hue and a saturation as Home colours a tile.
              ...(r.names && typeof r.names === "object" && !Array.isArray(r.names)
                ? {
                    names: Object.fromEntries(
                      Object.entries(r.names)
                        .filter(([k, v]) => /^[a-z][a-z0-9-]{0,63}$/.test(k) && v && typeof v.name === "string" && /^[^\p{Cc}\p{Cf}]{1,64}$/u.test(v.name) && /\S/.test(v.name))
                        .slice(0, 64)
                        .map(([k, v]) => [
                          k,
                          {
                            name: v.name,
                            ...(typeof v.glyph === "string" && /^[.#]{5}(\/[.#]{5}){4}$/.test(v.glyph) ? { glyph: v.glyph } : {}),
                            ...(Number.isInteger(v.hue) && v.hue >= 0 && v.hue < 360 ? { hue: v.hue } : {}),
                            ...(typeof v.s === "number" && v.s >= 0 && v.s <= 2 ? { s: v.s } : {}),
                          },
                        ]),
                    ),
                  }
                : {}),
            }
          : "refused",
      );
    });

  /**
   * Ask Hewn to change some of its own settings (since Hewn 0.5.0; Get started as shipped with Hewn only). Called from a
   * click: `hewn.allow({ area: "agents", set: { approvalMode, codeReading, secondLook } })`. Hewn shows its own confirm
   * listing each change, and the owner allows it there or not. Resolves "done" or "not-now"; never a value. Anything
   * Hewn doesn't know, or any other tool: "refused". Hewn records the ask first (only Get started as shipped may make
   * one), and the web client is handed only the record's id: what Allow sets is what Hewn recorded.
   */
  const allows = new Map();
  let allowAsked = 0;
  const allow = (change) =>
    new Promise((resolve) => {
      if (window.top === window.self) return resolve("refused");
      const id = ++allowAsked;
      allows.set(id, resolve);
      // Told at once, on the click: the ask itself follows once it's recorded, which takes a round trip.
      window.parent.postMessage({ hewn: 1, type: "allow-start", id }, "*");
      let plain;
      try {
        plain = JSON.parse(JSON.stringify(change ?? null));
      } catch {
        plain = null;
      }
      fetch("/api/allow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ change: plain }) })
        .then(async (r) => (r.ok ? (await r.json()).ask : null))
        .catch(() => null)
        .then((ask) => {
          if (typeof ask !== "string") return allows.delete(id), resolve("refused");
          window.parent.postMessage({ hewn: 1, type: "allow", ask, id }, "*");
        });
    });
  if (window.top !== window.self)
    addEventListener("message", (e) => {
      if (e.source !== window.parent || e.data?.hewn !== 1 || e.data.type !== "allowed") return;
      const resolve = allows.get(e.data.id);
      if (!resolve) return;
      allows.delete(e.data.id);
      resolve(["done", "not-now"].includes(e.data.result) ? e.data.result : "refused");
    });

  /** Convenience for capability UIs: hewn.call("op", input) → { result } | { error, message }. */
  window.hewn = {
    ask,
    change,
    canChange,
    setup,
    allow,
    call: (operation, input = {}) =>
      fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation, input }) }).then((r) => r.json()),
    manifest: () => fetch("/api/manifest").then((r) => r.json()),
    /** The owner's way of writing dates ("en-SE"), and time zone ("Europe/Stockholm"); undefined is the browser's own. */
    locale: local.locale,
    timeZone: local.timeZone,
    embedded: window.top !== window.self,
  };
})();
