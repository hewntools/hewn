// SPDX-License-Identifier: AGPL-3.0-or-later
// Renders the docs' diagrams (docs/images/diagrams/<name>.html on diagrams.css there) as the PNGs next to them, for
// GitHub and the .md twins: light, at the docs' 680px, 2×, on ui.css. docs.hewn.tools shows the HTML in their place.
// A by-hand tool: run it when a diagram changes and commit the PNGs with it.
//
//   npm run diagrams [name…]                  the PNGs, next to the HTML
//   npm run diagrams -- --look <dir> [name…]  for a look: light, dark and a 390px phone each, into <dir>
//
// Needs a Chromium-based browser, found as the visual check finds one (packages/cli/src/visual.ts).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findBrowser, launchBrowser } from "../packages/cli/src/visual.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "docs", "images", "diagrams");
const uiCss = join(root, "packages", "ui", "src", "ui.css");

function fail(message: string): never {
  console.error(`✖ ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const lookAt = args.indexOf("--look");
const lookDir = lookAt >= 0 ? args.splice(lookAt, 2)[1] : null;
if (lookAt >= 0 && !lookDir) fail("--look needs a directory");
const all = readdirSync(src).filter((f) => f.endsWith(".html")).map((f) => f.slice(0, -5)).sort();
const names = args.length ? args : all;
for (const n of names) if (!all.includes(n)) fail(`no docs/images/diagrams/${n}.html (there are: ${all.join(", ")})`);
const browserBin = findBrowser() ?? fail("no Chromium-based browser found (Chrome, Edge, Brave or Chromium)");
const out = lookDir ?? src;
mkdirSync(out, { recursive: true });

// The page a diagram is drawn on, as in a docs article: a figure in the 680px column. The diagram's CSS is served
// from this folder, so its relative url()s resolve as they do on the site.
const page = (name: string, width: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="/ui.css"><link rel="stylesheet" href="/d/diagrams.css">
<style>body { margin: 0; padding: 24px; width: ${width + 48}px; } figure { margin: 0; }</style></head>
<body><figure><div class="dg">${readFileSync(join(src, `${name}.html`), "utf8")}</div></figure></body></html>`;

const TYPES: Record<string, string> = { ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const m = /^\/diagram\/([a-z0-9-]+)\/(\d+)$/.exec(url.pathname);
  if (m && all.includes(m[1])) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(m[1], Number(m[2])));
  if (url.pathname === "/ui.css") return void res.writeHead(200, { "content-type": "text/css" }).end(readFileSync(uiCss));
  // ui.css's fonts sit next to it; the diagrams' own files under /d/.
  const [base, rel] = url.pathname.startsWith("/d/") ? [src, url.pathname.slice(3)] : [dirname(uiCss), url.pathname.slice(1)];
  const file = normalize(join(base, decodeURIComponent(rel)));
  if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const shots = lookDir
  ? [{ suffix: "-light", scheme: "light", width: 680 }, { suffix: "-dark", scheme: "dark", width: 680 }, { suffix: "-phone", scheme: "light", width: 342 }] as const
  : [{ suffix: "", scheme: "light", width: 680 }] as const;
const browser = await launchBrowser(browserBin);
try {
  for (const name of names) {
    for (const s of shots) {
      const tab = await browser.page({ name: s.suffix || "docs", width: s.width + 48, height: 100, mobile: false, scale: 2 });
      await tab.scheme(s.scheme);
      await tab.goto(`${origin}/diagram/${name}/${s.width}`, 300);
      await tab.eval("document.fonts.ready.then(() => true)");
      if (tab.errors.length) fail(`${name}: ${tab.errors.join("; ")}`);
      const png = await tab.wholePage();
      const path = join(out, `${name}${s.suffix}.png`);
      writeFileSync(path, png);
      console.log(`✔ ${path} (${(png.length / 1024).toFixed(0)} kB)`);
      await tab.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
