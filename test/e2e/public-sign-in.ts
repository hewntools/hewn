// SPDX-License-Identifier: AGPL-3.0-or-later
// The public address in a real browser, with the browser's own cookie rules (#166): the session cookie is
// SameSite=Strict, so a load another site started comes without it. A link from another site opens Hewn signed
// in, a passkey sign-in on such a page goes on to it, and a browser that holds the cookie back on every load is
// told so instead of going round. Run by first-run.e2e.ts (Chromium); the steps take any browser.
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
   * the browser keeps none.
   */
  const onPublic = async ({ holdBack = false, dropCookies = false } = {}) => {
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
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><a id="out" href="${to}">To Hewn</a>` });
    });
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

  try {
    await step("signed in, a link from another site opens Hewn at the page it links to (#166)", async () => {
      const { ctx, page, loads, follow, settle } = await onPublic();
      try {
        const { ticket } = await sv.admin("web-ticket", {});
        await page.goto(`${PUBLIC}/auth?ticket=${ticket}`);
        await page.waitForURL(`${PUBLIC}/#/passkey`);
        loads.length = 0;
        await follow(`${PUBLIC}/#/activity`);
        await page.getByRole("heading", { name: "Activity" }).waitFor();
        await settle(2);
        // The browser held the cookie back on the link's load; the signed-out page asked, and opened the page again itself.
        expectLoads(loads, ["/ without", "/? with"]);
        if (page.url() !== `${PUBLIC}/#/activity`) throw new Error(`at ${page.url()}`);
      } finally {
        await ctx.close();
      }
    });

    await step("a passkey sign-in on a page another site opened goes on to that page with a load of its own, not a reload; from an address that isn't a page, Home (#166, #114)", async () => {
      const { ctx, page, loads, follow, settle } = await onPublic();
      try {
        await follow(`${PUBLIC}/#/activity`);
        await page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await page.getByRole("heading", { name: "Activity" }).waitFor();
        await settle(2);
        expectLoads(loads, ["/ without", "/? with"]);
        if (page.url() !== `${PUBLIC}/#/activity`) throw new Error(`at ${page.url()}`);
      } finally {
        await ctx.close();
      }
      const other = await onPublic();
      try {
        await other.follow(`${PUBLIC}/nowhere`);
        await other.page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await other.settle(2);
        expectLoads(other.loads, ["/nowhere without", "/ with"]);
        if (other.page.url() !== `${PUBLIC}/`) throw new Error(`at ${other.page.url()}`);
      } finally {
        await other.ctx.close();
      }
    });

    await step("a browser that holds the cookie back on every load goes on once, then is told so; one that keeps no cookie is told after its sign-in (#166)", async () => {
      const held = await onPublic({ holdBack: true });
      try {
        await held.follow(`${PUBLIC}/#/activity`);
        await held.page.getByRole("button", { name: "Sign in with a passkey" }).click();
        await held.page.getByText("this browser held Hewn's cookie back").waitFor();
        await held.settle(3);
        expectLoads(held.loads, ["/ without", "/? without"]);
      } finally {
        await held.ctx.close();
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
  } finally {
    await sv.admin("call", { method: "setPublicUrl", args: [null] });
  }
}
