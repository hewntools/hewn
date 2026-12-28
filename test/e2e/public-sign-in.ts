// SPDX-License-Identifier: AGPL-3.0-or-later
// The public address in a real browser, with the browser's own cookie rules (#166): the session cookie is
// SameSite=Strict, so a load another site started comes without it. A link from another site opens Hewn signed
// in, at Home; a passkey sign-in on such a page goes on to it; a browser that holds the cookie back on every load is
// told so instead of going round; and a page that opened Hewn keeps no handle on it. Run by first-run.e2e.ts
// (Chromium); the steps take any browser.
//
// https://hewn.example.com is this Hewn's public listener as a reverse proxy forwards it,
// https://elsewhere.example.net another site with a link to it, and https://blog.example.com one under the same domain. Their requests go through the browser's routing,
// after the browser has chosen which cookies go with them.
import { request } from "node:http";
import { FakeAuthenticator } from "../fake-authenticator.ts";

const PUBLIC = "https://hewn.example.com";
const ELSEWHERE = "https://elsewhere.example.net";
/** Another name under Hewn's domain: the same site, which SameSite lets the cookie come from. */
const SIBLING = "https://blog.example.com";

type Step = (name: string, fn: () => Promise<void>) => Promise<void>;
type Sv = { admin: (cmd: string, args: unknown) => Promise<any> };

/** A request to the public listener as the reverse proxy forwards it. */
function forward(publicPort: number, url: URL, method: string, headers: Record<string, string>, body?: Buffer | null) {
  return new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
    // A connection each (the listener may close one after its answer).
    const r = request({ host: "127.0.0.1", port: publicPort, path: `${url.pathname}${url.search}`, method, headers: { ...headers, host: url.host }, agent: false }, (m) => {
      // A connection closed mid-answer (or the timeout below) fails the answer, not the request.
      m.on("error", reject);
      const chunks: Buffer[] = [];
      m.on("data", (c: Buffer) => chunks.push(c));
      m.on("end", () => resolve({ status: m.statusCode!, headers: Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, [v ?? ""].flat().join("\n")])), body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    // An answer that never comes fails the forward instead of holding the page's request.
    r.setTimeout(30_000, () => r.destroy(new Error("no answer in 30 s")));
    r.end(body ?? undefined);
  });
}

/**
 * `visitor`: the address the reverse proxy reports for this browser (X-Forwarded-For), which the public listener's
 * rate limits count by: another run of the steps, as another visitor, has limits of its own.
 */
export async function publicSignInSteps({ browser, step, sv, publicPort, visitor = "192.0.2.10" }: { browser: any; step: Step; sv: Sv; publicPort: number; visitor?: string }) {
  const send = (url: URL, method: string, headers: Record<string, string>, body?: Buffer | null) => forward(publicPort, url, method, { ...headers, "x-forwarded-for": visitor }, body);
  await sv.admin("call", { method: "setPublicUrl", args: [PUBLIC] });
  const passkey = await FakeAuthenticator.make();
  /** Signed in by a link from the server, as Node: the session cookie. */
  const session = async () => {
    const { ticket } = await sv.admin("web-ticket", {});
    const r = await send(new URL(`${PUBLIC}/auth?ticket=${ticket}`), "GET", {});
    return /__Host-hewn_web=[^;]+/.exec(r.headers["set-cookie"] ?? "")![0];
  };
  const api = (cookie: string, path: string, body: unknown) =>
    send(new URL(`${PUBLIC}${path}`), "POST", { cookie, origin: PUBLIC, "x-hewn-ui": "1", "content-type": "application/json" }, Buffer.from(JSON.stringify(body))).then((r) => JSON.parse(r.body.toString()));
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
    /** Forwards that failed: named in a step's failure, as what the page waited on. */
    const forwardsFailed: string[] = [];
    await ctx.route(`${PUBLIC}/**`, async (route: any) => {
      const r = route.request();
      const { "accept-encoding": _encoding, ...headers } = await r.allHeaders();
      // A stream that stays open would hold the route forever: no page here needs one.
      if (headers.accept === "text/event-stream") return route.abort();
      if (r.resourceType() === "document") {
        if (holdBack) delete headers.cookie;
        // Chromium adds Fetch Metadata after its routing has seen the request (Firefox before): for a load the sibling
        // site started, the headers it sends there.
        if (!headers["sec-fetch-site"] && headers.referer?.startsWith(`${SIBLING}/`)) Object.assign(headers, { "sec-fetch-site": "same-site", "sec-fetch-dest": "document" });
        // The mark's value and a ticket differ each time; "with": the session cookie came along.
        loads.push(`${r.url().slice(PUBLIC.length).replace(/signed-in=[^&#]*/, "signed-in").replace(/ticket=[^&#]*/, "ticket")} ${/__Host-hewn_web=/.test(headers.cookie ?? "") ? "with" : "without"}`);
      }
      // A forward the listener refused (it never saw the request) is tried once more; any other failure fails the
      // request in the page, as a request the listener may have handled isn't sent twice (a sign-in ticket is good once).
      // A route left neither fulfilled nor aborted would hold that request forever, and the page with it.
      const forwardOnce = () => send(new URL(r.url()), r.method(), headers, r.postDataBuffer());
      const res = await forwardOnce()
        .catch((e: NodeJS.ErrnoException) => (e.code === "ECONNREFUSED" ? forwardOnce() : Promise.reject(e)))
        .catch((e: Error) => (forwardsFailed.push(`${r.method()} ${r.url().slice(PUBLIC.length)}: ${e.message}`), null));
      if (!res) return route.abort("connectionreset");
      for (const h of ["transfer-encoding", "connection", "keep-alive", ...(dropCookies ? ["set-cookie"] : [])]) delete res.headers[h];
      await route.fulfill(res);
    });
    for (const site of [ELSEWHERE, SIBLING]) {
      await ctx.route(`${site}/**`, (route: any) => {
        const to = new URL(route.request().url()).searchParams.get("to")!;
        // A link, and a button that opens Hewn in a window of its own and keeps the handle (`w`).
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><a id="out" href="${to}">To Hewn</a><button id="pop" onclick='window.w = window.open(${JSON.stringify(to)})'>Open Hewn</button>` });
      });
    }
    // Home here is Home, whatever is installed: a Hewn with only Get started opens it from Home once a visit, and each
    // window here is a visit of its own. Not where the steps look.
    await ctx.addInitScript(() => {
      try {
        if (location.hostname === "hewn.example.com") sessionStorage.setItem("hewn.getStarted.opened", "1");
      } catch {
        // No site storage (noStorage below): Home goes on without it.
      }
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
    /** Open `to` from a link on another site (`from`). */
    const follow = async (to: string, from = ELSEWHERE) => {
      await page.goto(`${from}/?to=${encodeURIComponent(to)}`);
      await page.locator("#out").click();
    };
    const settle = async (n: number) => {
      for (let i = 0; i < 50 && loads.length < n; i++) await page.waitForTimeout(100);
      await page.waitForTimeout(500);
    };
    return { ctx, page, loads, follow, settle, forwardsFailed };
  };
  const expectLoads = (loads: string[], want: string[]) => {
    if (loads.join(", ") !== want.join(", ")) throw new Error(`loads: ${loads.join(", ")}; expected ${want.join(", ")}`);
  };
  /** The web client open at Home (its tools), the mark the signed-out page added gone from the address. */
  const atHome = (page: any) =>
    page.waitForFunction((home: string) => location.href === home && !document.getElementById("signed-out") && !!document.querySelector("#app > main.home, #app > .moment"), `${PUBLIC}/`).catch(async (e: Error) => {
      // What the page says too: a page Home failed to draw shows why (an error box, Try again), which names the cause.
      const at = await page
        .evaluate(() => `${location.href} ${[...document.querySelectorAll("#app > *")].map((x) => `${x.tagName}.${x.className}`).join(" ")} saying "${(document.querySelector("#app main")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300)}"`)
        .catch((x: Error) => `(the page can't be read: ${x.message.split("\n")[0]})`);
      throw new Error(`not at Home: ${at} (${e.message.split("\n")[0]})`);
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
        // Signed in already: no note to go to Agents after the next sign-in link (that one offers a passkey as usual).
        if ((await ctx.cookies()).some((c: { name: string }) => c.name === "__Host-hewn_next")) throw new Error("set to go to Agents after a sign-in");
        // From a site under the same domain the cookie comes along, and Hewn answers the load as signed out all the same.
        loads.length = 0;
        await follow(`${PUBLIC}/#/run/a-tool?op=delete`, SIBLING);
        await atHome(page);
        await settle(2);
        expectLoads(loads, ["/ with", "/?signed-in with"]);
        // A link that carries the mark itself: the page stops and says so, with Hewn's own address in the bar, not the
        // link's, so a reload opens Home.
        loads.length = 0;
        await follow(`${PUBLIC}/?signed-in#/run/a-tool?op=delete`);
        await page.getByText("Reload to open Hewn, and if this comes back, allow cookies for this site.").waitFor();
        await settle(1);
        expectLoads(loads, ["/?signed-in without"]);
        if (page.url() !== `${PUBLIC}/`) throw new Error(`at ${page.url()}`);
        await page.reload();
        await atHome(page);
      } finally {
        await ctx.close();
      }
    });

    await step("a sign-in link from another site, or from one under the same domain, lands as it does from the address bar (#166)", async () => {
      for (const from of [ELSEWHERE, SIBLING]) {
        const { ctx, page, loads, follow, settle } = await onPublic();
        try {
          const { ticket } = await sv.admin("web-ticket", {});
          await follow(`${PUBLIC}/auth?ticket=${ticket}`, from);
          await page.waitForURL(`${PUBLIC}/#/passkey`);
          await settle(2);
          // The step after it is the page's own load.
          expectLoads(loads, ["/auth?ticket without", "/ with"]);
        } finally {
          await ctx.close();
        }
      }
    });

    await step("a passkey sign-in on a page another site opened goes on to that page with a load of its own, not a reload, from /?#… and an address with the mark already too, keeping the rest of its query; an agent's approval to Agents; from an address that isn't a page, Home (#166, #114)", async () => {
      for (const [to, load, at] of [
        ["/#/activity", "/", "/#/activity"],
        ["/?#/activity", "/?", "/#/activity"],
        ["/?signed-in#/activity", "/?signed-in", "/#/activity"],
        ["/?keep=1#/activity", "/?keep=1", "/?keep=1#/activity"],
      ]) {
        const { ctx, page, loads, follow, settle } = await onPublic();
        try {
          await follow(`${PUBLIC}${to}`);
          await page.getByRole("button", { name: "Sign in with a passkey" }).click();
          await page.getByRole("heading", { name: "Activity" }).waitFor();
          await settle(2);
          expectLoads(loads, [`${load} without`, `${load === "/?keep=1" ? "/?keep=1&" : "/?"}signed-in with`]);
          if (page.url() !== `${PUBLIC}${at}`) throw new Error(`at ${page.url()}`);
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
          await held.page.getByText("Reload to open Hewn, and if this comes back, allow cookies for this site.").waitFor();
          await held.settle(3);
          expectLoads(held.loads, ["/ without", "/?signed-in without"]);
          if (held.page.url() !== `${PUBLIC}/`) throw new Error(`at ${held.page.url()}`);
          // Again from there: a sign-in is a click, so it goes on again, and is told again; the button works.
          held.loads.length = 0;
          await button.click();
          await held.settle(1);
          await held.page.getByText("Reload to open Hewn, and if this comes back, allow cookies for this site.").waitFor();
          expectLoads(held.loads, ["/?signed-in without"]);
          if (!(await button.isEnabled())) throw new Error("the button stayed off");
          // Signed in now, a link from another site: Home once, then told.
          held.loads.length = 0;
          await held.follow(`${PUBLIC}/#/activity`);
          await held.page.getByText("Reload to open Hewn, and if this comes back, allow cookies for this site.").waitFor();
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
        await none.page.getByText("this browser didn't keep the Hewn cookie").waitFor();
        expectLoads(none.loads, ["/ without"]);
      } finally {
        await none.ctx.close();
      }
    });

    await step("a page that opens Hewn in a window of its own keeps no handle on it, so it can't move Hewn to an address of its choosing (#166)", async () => {
      const { ctx, page, forwardsFailed } = await onPublic();
      try {
        const { ticket } = await sv.admin("web-ticket", {});
        await page.goto(`${PUBLIC}/auth?ticket=${ticket}`);
        await page.waitForURL(`${PUBLIC}/#/passkey`);
        await page.goto(`${ELSEWHERE}/?to=${encodeURIComponent(`${PUBLIC}/#/activity`)}`);
        // Hewn's answers in the window it opens that weren't a plain yes: a red here names what Home stopped on.
        // And those still waiting for an answer: a page that never draws waits on one.
        const off: string[] = [];
        const waiting = new Set<any>();
        const name = (r: any) => `${r.method()} ${r.url().slice(PUBLIC.length)}`;
        ctx.on("request", (r: any) => r.url().startsWith(PUBLIC) && waiting.add(r));
        ctx.on("requestfinished", (r: any) => waiting.delete(r));
        ctx.on("response", (r: any) => r.url().startsWith(PUBLIC) && r.status() >= 400 && off.push(`${r.status()} ${name(r.request())}`));
        ctx.on("requestfailed", (r: any) => (waiting.delete(r), r.url().startsWith(PUBLIC) && off.push(`failed ${name(r)}: ${r.failure()?.errorText}`)));
        const [hewn] = await Promise.all([ctx.waitForEvent("page"), page.locator("#pop").click()]);
        await atHome(hewn).catch((e: Error) => {
          const still = [...waiting].map(name);
          throw new Error(`${e.message}; answers not a yes: ${off.join(", ") || "none"}; still waiting: ${still.join(", ") || "none"}; forwards failed: ${forwardsFailed.join(", ") || "none"}`);
        });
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
