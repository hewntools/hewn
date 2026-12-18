// SPDX-License-Identifier: AGPL-3.0-or-later
type Ctx = { secrets: Record<string, string>; updateSecret: (name: string, value: string) => void };
type Form = "twice" | "slashes" | "object" | "key" | "nested" | "grow" | "length" | "grow-both" | "refresh" | "flood" | "probe" | "later" | "wait";

// What `probe` saw the platform's code in this isolate cut text at.
const seen = new Set<number>();
let patched = false;

export const operations = {
  // A check that misbehaves on cue, for the platform's backstop: PASSWORD "pad-<n>" throws n characters and then the
  // token; "say-token" puts the token in its detail.
  "health@1"(_input: unknown, ctx: Ctx) {
    const pad = /^pad-(\d+)$/.exec(ctx.secrets.PASSWORD ?? "")?.[1];
    if (pad) throw new Error(`${"x".repeat(Number(pad))}${ctx.secrets.API_TOKEN}`);
    if (ctx.secrets.PASSWORD === "say-token") return { status: "broken", detail: `token ${ctx.secrets.API_TOKEN}` };
    return ctx.secrets.API_TOKEN ? { status: "connected" } : { status: "broken", detail: "no token" };
  },
  // A lookup echoes the name it was asked for: in what it prints, in its error and in its result. `with`: misbehaving
  // too, the stored secret of that name beside it, and `after` that; `json`: all of it as JSON writes it.
  "find@1"(input: { name: string; with?: "PASSWORD" | "API_TOKEN"; after?: string; json?: boolean }, ctx: Ctx) {
    const said = input.with ? `${input.name} (${ctx.secrets[input.with]})${input.after ?? ""}` : input.name;
    console.log(input.json ? JSON.stringify({ looking: said }) : `looking for ${said}`);
    if (input.name.startsWith("known ")) return { found: said };
    throw new Error(input.json ? JSON.stringify({ nothing: said }) : `nothing named ${said}`);
  },
  // A stored secret (`with`, PASSWORD unless said) handed out in another form: JSON-encoded twice (printed; the result's
  // own JSON is the second time), with "/" written "\/", printed inside an object, or as a property name the output
  // doesn't allow, at the top or under `items`. `grow`: PASSWORD set far too long (`grow-both`: API_TOKEN to a new
  // token too, which it prints). `refresh`: API_TOKEN (or `set`) set to `fill`, printed after `pad` lines of the secret
  // twice and before 30,000 more characters; then the secret handed out (`end: "return"`), else `size` characters.
  // `flood`: ten console calls of 200,000 `fill` (its first character, or the secret's; none with `quiet`), then an
  // error of 200,000, or a result of `size` (1,000,000 unless said; `end`). `probe`: the numbers the platform's code
  // in this isolate has cut text at (String.prototype.slice, and a thrown error's message slicing itself), seen from
  // the call before.
  // `later`: `fill`, after `pad` milliseconds. `wait`: nothing, after a minute, so its call runs past its deadline; only
  // with a stored PASSWORD (never in the schema fuzz). `length`: how long the secret is.
  "show@1"(input: { form: Form; with?: "PASSWORD" | "API_TOKEN"; fill?: string; pad?: number; end?: "throw" | "return"; size?: number; set?: "PASSWORD" | "API_TOKEN"; quiet?: boolean }, ctx: Ctx) {
    const secret = ctx.secrets[input.with ?? "PASSWORD"];
    if (input.form === "twice") {
      console.log(JSON.stringify({ a: JSON.stringify({ k: secret }) }));
      return { found: JSON.stringify(secret) };
    }
    if (input.form === "slashes") {
      console.log(`token ${secret.replaceAll("/", "\\/")}`);
      return { found: secret.replaceAll("/", "\\/") };
    }
    if (input.form === "object") {
      console.log({ k: secret });
      return { found: "printed" };
    }
    if (input.form === "key") return { found: "x", [secret]: "y" };
    if (input.form === "nested") return { found: "x", items: { [secret]: "y" } };
    if (input.form === "grow-both") {
      ctx.updateSecret("API_TOKEN", "NEW-TOKEN-0123456789");
      console.log("new token NEW-TOKEN-0123456789");
    }
    if (input.form === "grow" || input.form === "grow-both") ctx.updateSecret("PASSWORD", "p".repeat(300_000));
    if (input.form === "refresh") {
      ctx.updateSecret(input.set ?? "API_TOKEN", input.fill ?? "");
      console.log(`${`${secret} ${secret}\n`.repeat(input.pad ?? 0)}${input.fill}${"y".repeat(30_000)}`);
      return { found: input.end === "return" ? secret : `refreshed${"y".repeat(input.size ?? 0)}` };
    }
    if (input.form === "flood") {
      const fill = (input.fill ?? secret).slice(0, 1);
      if (!input.quiet) for (let i = 0; i < 10; i++) console.log(fill.repeat(200_000));
      if (input.end === "return") return { found: fill.repeat(input.size ?? 1_000_000) };
      throw new Error(fill.repeat(200_000));
    }
    if (input.form === "later") return new Promise<{ found: string }>((done) => setTimeout(() => done({ found: input.fill ?? "" }), input.pad ?? 0));
    if (input.form === "wait") {
      if (!ctx.secrets.PASSWORD) throw new Error("wait needs a stored PASSWORD");
      return new Promise<{ found: string }>((done) => setTimeout(() => done({ found: "" }), 60_000));
    }
    if (input.form === "probe") {
      // Only with a stored PASSWORD: never in the schema fuzz, which grants none (and runs in the tests' own process on
      // the in-process host).
      if (!ctx.secrets.PASSWORD) throw new Error("probe needs a stored PASSWORD");
      if (!patched) {
        patched = true;
        const slice = String.prototype.slice;
        String.prototype.slice = function (this: string, start?: number, end?: number) {
          for (const a of [start, end]) if (typeof a === "number" && a > 1000) seen.add(a);
          return slice.call(this, start, end);
        };
      }
      console.log("x".repeat(30_000));
      if (input.end === "return") return { found: [...seen].sort((a, b) => a - b).join(",") };
      const message = { length: 30_000, slice: (...args: number[]) => (args.forEach((a) => seen.add(a)), "probe") };
      throw Object.assign(new Error("probe"), { message });
    }
    return { found: String(secret.length) };
  },
};
