// SPDX-License-Identifier: AGPL-3.0-or-later
// The public address in a real browser, with the browser's own cookie rules (#166): the session cookie is
// SameSite=Strict, so a load another site started comes without it. A link from another site opens Hewn signed
// in, at Home; a passkey sign-in on such a page goes on to it; a browser that holds the cookie back on every load is
// told so instead of going round; and a page that opened Hewn keeps no handle on it. Run by first-run.e2e.ts
// (Chromium); the steps take any browser.
//
// https://hewn.example.com is this Hewn's public listener as a reverse proxy forwards it, and
// https://elsewhere.example.net another site with a link to it. Their requests go through the browser's routing,
// after the browser has chosen which cookies go with them.
import { request } from "node:http";
import { FakeAuthenticator } from "../fake-authenticator.ts";

const PUBLIC = "https://hewn.example.com";
const ELSEWHERE = "https://elsewhere.example.net";

type Step = (name: string, fn: () => Promise<void>) => Promise<void>;
type Sv = { admin: (cmd: string, args: unknown) => Promise<any> };

/** A request to the public listener as the reverse proxy forwards it. */
function forward(publicPort: number, url: URL, method: string, headers: Record<string, string>, body?: Buffer | null) {
  return new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
    // A connection each (the listener may close one after its answer).
    const r = request({ host: "127.0.0.1", port: publicPort, path: `${url.pathname}${url.search}`, method, headers: { ...headers, host: url.host }, agent: false }, (m) => {
      const chunks: Buffer[] = [];
      m.on("data", (c: Buffer) => chunks.push(c));
      m.on("end", () => resolve({ status: m.statusCode!, headers: Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, [v ?? ""].flat().join("\n")])), body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    r.end(body ?? undefined);
  });
}

export async function publicSignInSteps({ browser, step, sv, publicPort }: { browser: any; step: Step; sv: Sv; publicPort: number }) {
  await sv.admin("call", { method: "setPublicUrl", args: [PUBLIC] });
  const passkey = await FakeAuthenticator.make();
  /** Signed in by a link from the server, as Node: the session cookie. */
  const session = async () => {
    const { ticket } = await sv.admin("web-ticket", {});
    const r = await forward(publicPort, new URL(`${PUBLIC}/auth?ticket=${ticket}`), "GET", {});
    return /__Host-hewn_web=[^;]+/.exec(r.headers["set-cookie"] ?? "")![0];
  };
  const api = (cookie: string, path: string, body: unknown) =>
    forward(publicPort, new URL(`${PUBLIC}${path}`), "POST", { cookie, origin: PUBLIC, "x-hewn-ui": "1", "content-type": "application/json" }, Buffer.from(JSON.stringify(body))).then((r) => JSON.parse(r.body.toString()));
  // This device's passkey, added while signed in.
  const cookie = await session();
  const options = await api(cookie, "/api/passkeys/options", {});
  await api(cookie, "/api/passkeys", { challenge: options.challenge, response: await passkey.create(options, PUBLIC), name: "E2E passkey" });

  /**
   * A browser context on the public address. `loads`: each page load Hewn got, and whether the cookie came with it.
   * `holdBack`: the cookie never comes with a page load (a browser that holds it back every time); `dropCookies`:
   * the browser keeps none; `noStorage`: the page's sessionStorage throws, as with site storage turned off.
   */
  const onPublic = async ({ holdBack = false, dropCookies = false, noStorage = false } = {}) => {
    const ctx = await browser.newContext();
    const loads: string[] = [];
    await ctx.route(`${PUBLIC}/**`, async (route: any) => {
      const r = route.request();
      const { "accept-encoding": _encoding, ...headers } = await r.allHeaders();
      // A stream that stays open would hold the route forever: no page here needs one.
      if (headers.accept === "text/event-stream") return route.abort();
      if (r.resourceType() === "document") {
        if (holdBack) delete headers.cookie;
        loads.push(`${r.url().slice(PUBLIC.length)} ${headers.cookie ? "with" : "without"}`);
      }
      const res = await forward(publicPort, new URL(r.url()), r.method(), headers, r.postDataBuffer());
      for (const h of ["transfer-encoding", "connection", "keep-alive", ...(dropCookies ? ["set-cookie"] : [])]) delete res.headers[h];
      await route.fulfill(res);
    });
    await ctx.route(`${ELSEWHERE}/**`, (route: any) => {
      const to = new URL(route.request().url()).searchParams.get("to")!;
      // A link, and a button that opens Hewn in a window of its own and keeps the handle (`w`).
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><a id="out" href="${to}">To Hewn</a><button id="pop" onclick='window.w = window.open(${JSON.stringify(to)})'>Open Hewn</button>` });
    });
    if (noStorage) await ctx.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get: () => { throw new DOMException("The operation is insecure.", "SecurityError"); } }));
    // The device's passkey answers the sign-in.
    await ctx.exposeFunction("e2ePasskey", (challenge: string) => passkey.get(challenge, new URL(PUBLIC).hostname, PUBLIC));
    await ctx.addInitScript(() => {
      const bytes = (s: string) => {
        const t = s.replace(/-/g, "+").replace(/_/g, "/");
        return Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)).buffer;
      };
      const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const get = async ({ publicKey }: { publicKey: { challenge: ArrayBuffer } }) => {
        const r = await (window as any).e2ePasskey(b64(publicKey.challenge));
        return { id: r.id, response: { clientDataJSON: bytes(r.clientDataJSON), authenticatorData: bytes(r.authenticatorData), signature: bytes(r.signature) } };
      };
      Object.defineProperty(navigator, "credentials", { value: { get, create: async () => Promise.reject(new Error("not in this test")) } });
    });
    const page = await ctx.newPage();
    /** Open `to` from a link on another site. */
    const follow = async (to: string) => {
      await page.goto(`${ELSEWHERE}/?to=${encodeURIComponent(to)}`);
      await page.locator("#out").click();
    };
    const settle = async (n: number) => {
      for (let i = 0; i < 50 && loads.length < n; i++) await page.waitForTimeout(100);
      await page.waitForTimeout(500);
    };
    return { ctx, page, loads, follow, settle };
  };
  const expectLoads = (loads: string[], want: string[]) => {
    if (loads.join(", ") !== want.join(", ")) throw new Error(`loads: ${loads.join(", ")}; expected ${want.join(", ")}`);
  };
  /** The web client open at Home (its tools, or the first run's moment screen), the mark the signed-out page added gone from the address. */
  const atHome = (page: any) =>
    page.waitForFunction((home: string) => location.href === home && !document.getElementById("signed-out") && !!document.querySelector("#app > main.home, #app > main.first-run, #app > .moment"), `${PUBLIC}/`).catch(async (e: Error) => {
      throw new Error(`not at Home: ${await page.evaluate(() => `${location.href} ${[...document.querySelectorAll("#app > *")].map((x) => `${x.tagName}.${x.className}`).join(" ")}`)} (${e.message.split("\n")[0]})`);
    });

  try {
    await step("signed in, a link from another site opens Hewn at Home, wherever it points; an agent's approval, at Agents (#166)", async () => {
      const { ctx, page, loads, follow, settle } = await onPublic();
      try {
        const { ticket } = await sv.admin("web-ticket", {});
        await page.goto(`${PUBLIC}/auth?ticket=${ticket}`);
        await page.waitForURL(`${PUBLIC}/#/passkey`);
        // The browser holds the cookie back on the link's load; the signed-out page asks, and opens Home with a load of its own.
        for (const [to, load] of [["/#/run/a-tool?op=delete", "/"], ["/?#/activity", "/?"]]) {
          loads.length = 0;
          await follow(`${PUBLIC}${to}`);
          await atHome(page);
          await settle(2);
          expectLoads(loads, [`${load} without`, "/?signed-in with"]);
        }
        // Where an agent's request waits: it's approved from the Inbox, not with a click on Agents.
        loads.length = 0;
        await follow(`${PUBLIC}/approve?code=ABC-123`);
        await page.getByRole("heading", { name: "Agents" }).waitFor();
        await settle(2);
        expectLoads(loads, ["/approve?code=ABC-123 without", "/?signed-in with"]);
        if (page.url() !== `${PUBLIC}/#/agents`) throw new Error(`at ${page.url()}`);
      } finally {
        await ctx.close();
      }
    });

    await step("a passkey sign-in on a page another site opened goes on to that page with a load of its own, not a reload, from /?#… too; an agent's approval to Agents; from an address that isn't a page, Home (#166, #114)", async () => {
      for (const [to, load] of [["/#/activity", "/"], ["/?#/activity", "/?"]]) {
        const { ctx, page, loads, follow, settle } = await onPublic();
        try {
          await follow(`${PUBLIC}${to}`);
          await page.getByRole("button", { name: "Sign in with a passkey" }).click();
          await page.getByRole("heading", { name: "Activity" }).waitFor();
          await settle(2);
          expectLoads(loads, [`${load} without`, "/?signed-in with"]);
          if (page.url() !== `${PUBLIC}/#/activity`) throw new Error(`at ${page.url()}`);
        } finally {
          await ctx.close();
        }
      }
      for (const [to, at] of [["/approve?code=ABC-123", `${PUBLIC}/#/agents`], ["/nowhere", `${PUBLIC}/`]]) {
        const { ctx, page, loads, follow, settle } = await onPublic();
        try {
          await follow(`${PUBLIC}${to}`);
          await page.getByRole("button", { name: "Sign in with a passkey" }).click();
          await page.waitForURL(at);
          await settle(2);
          expectLoads(loads, [`${to} without`, "/?signed-in with"]);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("a browser that holds the cookie back on every load goes on once, then is told so, with or without site storage, and can try again; one that keeps no cookie is told after its sign-in (#166)", async () => {
      for (const noStorage of [false, true]) {
        const held = await onPublic({ holdBack: true, noStorage });
        try {
          await held.follow(`${PUBLIC}/#/activity`);
          const button = held.page.getByRole("button", { name: "Sign in with a passkey" });
          await button.click();
          await held.page.getByText("this browser held Hewn's cookie back").waitFor();
          await held.settle(3);
          expectLoads(held.loads, ["/ without", "/?signed-in without"]);
          // Again from there: told again, and the button works.
          await button.click();
          await held.page.waitForFunction(() => !(document.getElementById("passkey") as HTMLButtonElement).disabled);
          // Signed in now, a link from another site: Home once, then told.
          held.loads.length = 0;
          await held.follow(`${PUBLIC}/#/activity`);
          await held.page.getByText("this browser held Hewn's cookie back").waitFor();
          await held.settle(3);
          expectLoads(held.loads, ["/ without", "/?signed-in without"]);
        } finally {
          await held.ctx.close();
        }
      }
      const none = await onPublic({ dropCookies: true });
      try {
        await none.follow(`${PUBLIC}/#/activity`);
        await none.page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await none.page.getByText("this browser didn't keep Hewn's cookie").waitFor();
        expectLoads(none.loads, ["/ without"]);
      } finally {
        await none.ctx.close();
      }
    });

    await step("a page that opens Hewn in a window of its own keeps no handle on it, so it can't move Hewn to an address of its choosing (#166)", async () => {
      const { ctx, page } = await onPublic();
      try {
        const { ticket } = await sv.admin("web-ticket", {});
        await page.goto(`${PUBLIC}/auth?ticket=${ticket}`);
        await page.waitForURL(`${PUBLIC}/#/passkey`);
        await page.goto(`${ELSEWHERE}/?to=${encodeURIComponent(`${PUBLIC}/#/activity`)}`);
        const [hewn] = await Promise.all([ctx.waitForEvent("page"), page.locator("#pop").click()]);
        await atHome(hewn);
        if (!(await page.evaluate(() => (window as any).w.closed))) throw new Error("the opener still holds Hewn's window");
        await page.evaluate((to: string) => {
          try {
            (window as any).w.location.href = to;
          } catch {
            // A handle that's gone may refuse instead.
          }
        }, `${PUBLIC}/#/run/a-tool?op=delete`);
        await hewn.waitForTimeout(1000);
        if (hewn.url() !== `${PUBLIC}/`) throw new Error(`the opener moved Hewn to ${hewn.url()}`);
      } finally {
        await ctx.close();
      }
    });
  } finally {
    await sv.admin("call", { method: "setPublicUrl", args: [null] });
  }
}
