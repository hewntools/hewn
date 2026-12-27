// SPDX-License-Identifier: AGPL-3.0-or-later
// Real-browser checks on the design system's specimen cards (design/hewn/cards): what the cascade decides. The drift
// test (test/design-system.test.ts) reads class names and raw values only, so it can't see one rule beat another, a
// state under reduced motion, or where a part lands. Part of `npm run e2e`, before the first run:
//
//   PLAYWRIGHT_NODE_MODULES=/path/to/node_modules/ node test/e2e/design-cards.e2e.ts
// A card is a static page, so no host runs. A Chromium-based browser must be installed (see `hewn doctor`, Visual
// check). In CI's E2E parts (E2E_PART, as test/e2e/first-run.e2e.ts reads it), only part 1 runs them.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findBrowser } from "@hewntools/cli/visual.ts";

const part = /^(\d+)\/\d+$/.exec(process.env.E2E_PART ?? "");
if (part && part[1] !== "1") {
  console.log(`- The design system's cards run in part 1 of the E2E, not part ${part[1]}.`);
  process.exit(0);
}

const CARDS = resolve(import.meta.dirname, "../../design/hewn/cards/components");
const pw = createRequire(process.env.PLAYWRIGHT_NODE_MODULES ?? import.meta.url)("playwright-core");
// --allow-file-access-from-files: the loader's fallback check takes a rule out of a linked stylesheet, which a page
// opened from a file may not read otherwise.
const browser = await pw.chromium.launch({ executablePath: findBrowser(), args: ["--allow-file-access-from-files"] });
let failed = 0;

async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String((e as Error).message).split("\n").join("\n     ")}`);
  }
}

type Motion = "no-preference" | "reduce";
/**
 * A card in a page of its own, 700 px wide unless `width` says otherwise. `css` goes after the card's own
 * stylesheets, as the web client's does. `hover: false` is a touch screen: the browser then answers `(hover: none)`,
 * whatever the pointer does.
 */
async function open(card: string, { motion = "no-preference" as Motion, css = "", width = 700, hover = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: motion, hasTouch: !hover });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(resolve(CARDS, card)).href);
  if (css) await page.addStyleTag({ content: css });
  return { page, close: () => ctx.close() };
}
/** What the browser computed for the first element a selector finds. */
const computed = (page: any, selector: string, props: string[]): Promise<Record<string, string>> =>
  page.locator(selector).first().evaluate((el: Element, names: string[]) => {
    const cs = getComputedStyle(el);
    return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n)]));
  }, props);
const box = async (locator: any): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> =>
  locator.evaluate((el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });
const near = (got: number, want: number, what: string, slack = 0.6) => assert.ok(Math.abs(got - want) <= slack, `${what}: ${got}, wanted ${want}`);

try {
  // ---- Edit Home: a tile on its way. The lift has to beat Edit Home's wiggle, which animates the same property, and
  // the web client's own rule for a tile (`.home-grid .tile { position: relative }`, in the same layer, loaded later).
  const CLIENT = "@layer hewn { .home-grid .tile { position: relative; } }";
  for (const motion of ["no-preference", "reduce"] as const) {
    await check(`Edit Home, motion ${motion}: a lifted tile keeps its lift, stays fixed and takes no outline`, async () => {
      const { page, close } = await open("home/edit-home.card.html", { motion, css: CLIENT });
      try {
        const lifted = await computed(page, ".home-grid.editing > .tile-lifted", ["animation-name", "position", "outline-style", "transform", "pointer-events"]);
        assert.equal(lifted["animation-name"], "none");
        assert.equal(lifted.position, "fixed");
        assert.equal(lifted["outline-style"], "none");
        assert.notEqual(lifted.transform, "none", "the lift's own transform");
        assert.equal(lifted["pointer-events"], "none");
        const gap = await computed(page, ".home-grid.editing > .tile-gap", ["animation-name", "outline-style"]);
        assert.deepEqual(gap, { "animation-name": "none", "outline-style": "none" });
        // The tiles beside it are Edit Home's as ever: they wiggle, or under reduced motion they are outlined. The
        // card's are stills, so one takes the web client's class here.
        await page.locator(".home-grid.editing > :not(.tile-lifted):not(.tile-gap)").first().evaluate((el: Element) => el.classList.add("tile"));
        const other = await computed(page, ".home-grid.editing > .tile:not(.tile-lifted)", ["animation-name", "outline-style"]);
        await page.waitForTimeout(100);
        const running = await page.locator(".home-grid.editing > .tile:not(.tile-lifted)").first().evaluate((el: Element) => el.getAnimations().filter((x) => x.playState === "running").length);
        if (motion === "reduce") assert.deepEqual({ outline: other["outline-style"], running }, { outline: "dashed", running: 0 });
        else assert.deepEqual({ ...other, running }, { "animation-name": "ws-wiggle", "outline-style": "none", running: 1 });
      } finally {
        await close();
      }
    });
  }

  // On a tool the web client's layout file places the × (the part's own place in ui.css is what a tool's own .edit-x
  // keeps); the card places its sample the same way, and the web client's first run checks the same two numbers on a
  // real Home. A widget's × is the part's own.
  await check("Edit Home: a tool's × is on the corner of its icon, a widget's on the corner of its tile", async () => {
    const { page, close } = await open("home/edit-home.card.html");
    try {
      const [x, icon] = [await box(page.locator(".ds-tool > .edit-x")), await box(page.locator(".ds-tool > .app-icon"))];
      near(x.width, 24, "the × is 24 px wide");
      near(icon.width, 60, "the icon is 60 px wide");
      near(icon.left - x.left, 8, "a tool's × starts left of its icon");
      near(icon.top - x.top, 6, "a tool's × starts above its icon");
      const widget = page.locator(".tile-widget").first();
      const [wx, tile] = [await box(widget.locator(".edit-x")), await box(widget)];
      near(tile.left - wx.left, 8, "a widget's × stands out from its tile's left edge");
      near(tile.top - wx.top, 8, "a widget's × stands out from its tile's top edge");
    } finally {
      await close();
    }
  });

  await check("A row that doesn't fit: .scroll-bar under it is the one bar, 14 px tall with a 4 px thumb in its middle", async () => {
    const { page, close } = await open("home/edit-home.card.html");
    try {
      const bar = page.locator(".scroll-bar");
      assert.equal(await bar.count(), 1, "the card shows one bar");
      const row = await bar.evaluate((el: Element) => {
        const r = el.previousElementSibling as HTMLElement;
        return { all: r.scrollWidth, seen: r.clientWidth, own: getComputedStyle(r).scrollbarWidth, strip: r.matches(".size-strip") };
      });
      assert.ok(row.strip && row.all > row.seen + 1, `the row before the bar overflows: ${row.seen} of ${row.all} px`);
      assert.equal(row.own, "none", "the row puts the browser's own bar away");
      // A row with no bar after it keeps the browser's own.
      const others = await page.locator(".size-strip").evaluateAll((els: Element[]) => els.filter((el) => !el.nextElementSibling?.matches(".scroll-bar")).map((el) => getComputedStyle(el).scrollbarWidth));
      assert.deepEqual(others, ["auto"], "the strip that fits keeps the browser's own bar");
      const [b, thumb] = [await box(bar), await box(bar.locator("> i"))];
      near(b.height, 14, "the bar is 14 px tall");
      near(thumb.height, 4, "its thumb is 4 px tall");
      near(thumb.top - b.top, 5, "the thumb is in the bar's middle");
      near(thumb.left, b.left, "the row is at its start, and so is the thumb");
      // The thumb's width on the card is the sample's own figure, written in its markup: the web client sets it
      // (widgets.js, scrollBar()), and first-run.e2e.ts checks there that the thumb's share is the row's share in view.
      const paint = await bar.evaluate((el: Element) => {
        // Beside the bar, so under the same theme as the bar.
        const probe = el.parentElement!.appendChild(document.createElement("i"));
        probe.style.cssText = "background: var(--surface-3); color: var(--text-3)";
        const want = getComputedStyle(probe);
        const got = { track: getComputedStyle(el, "::before").backgroundColor, thumb: getComputedStyle(el.querySelector("i")!).backgroundColor, wantTrack: want.backgroundColor, wantThumb: want.color };
        probe.remove();
        return got;
      });
      assert.equal(paint.track, paint.wantTrack, "the track is --surface-3");
      assert.equal(paint.thumb, paint.wantThumb, "the thumb is --text-3");
    } finally {
      await close();
    }
  });

  await check("The grip dragged: .resize-outline starts at the widget's top left corner, dashed in the accent's ink, and takes no taps", async () => {
    const { page, close } = await open("home/edit-home.card.html");
    try {
      const outline = page.locator(".tile-widget > .resize-outline");
      assert.equal(await outline.count(), 1, "the card shows one outline");
      const [o, tile] = [await box(outline), await box(outline.locator(".."))];
      near(o.left, tile.left, "the outline starts at the tile's left edge");
      near(o.top, tile.top, "the outline starts at the tile's top edge");
      near(o.width, 338, "the outline is as wide as the size it snaps to, border and all");
      near(o.height, 158, "and as tall");
      const look = await outline.evaluate((el: Element) => {
        const probe = el.parentElement!.appendChild(document.createElement("i"));
        probe.style.cssText = "color: var(--accent-ink)";
        const ink = getComputedStyle(probe).color;
        probe.remove();
        const cs = getComputedStyle(el);
        return { style: cs.borderTopStyle, width: cs.borderTopWidth, ink: cs.borderTopColor === ink, taps: cs.pointerEvents, radius: cs.borderTopLeftRadius === getComputedStyle(el.parentElement!.querySelector(".jw-own, .jw")!).borderTopLeftRadius };
      });
      assert.deepEqual(look, { style: "dashed", width: "2px", ink: true, taps: "none", radius: true });
    } finally {
      await close();
    }
  });

  await check("Adding a widget: a size's button lies over its preview, which is inert, and a press shows on the preview", async () => {
    const { page, close } = await open("home/edit-home.card.html");
    try {
      const picks = page.locator(".size-strip > .size-pick");
      const n = await picks.count();
      assert.ok(n >= 2, `${n} sizes in the strip`);
      for (let i = 0; i < n; i++) {
        const pick = picks.nth(i);
        await pick.scrollIntoViewIfNeeded();
        const hit = await pick.evaluate((el: Element) => {
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { button: at === el.querySelector(":scope > button"), inert: el.querySelector(":scope > .size-preview")?.hasAttribute("inert"), inButton: el.querySelectorAll("button iframe, button div").length };
        });
        assert.deepEqual(hit, { button: true, inert: true, inButton: 0 }, `size ${i + 1}`);
      }
      const first = picks.first();
      const preview = first.locator(":scope > .size-preview");
      const rest = await box(preview);
      const b = await box(first);
      await page.mouse.move(b.left + b.width / 2, b.top + b.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      const pressed = await box(preview);
      await page.mouse.up();
      assert.ok(pressed.width < rest.width, `the preview shrinks under a press: ${pressed.width} against ${rest.width}`);
      near(pressed.left + pressed.width / 2, rest.left + rest.width / 2, "it shrinks about its middle");
    } finally {
      await close();
    }
  });

  await check("A widget's button: a label too long for it ends in an ellipsis inside it, at small and medium; a short one is centred", async () => {
    const { page, close } = await open("widgets/widgets.card.html");
    try {
      // The card's medium widget with two buttons, its first label long; and a small one with that button alone.
      const cut = await page.evaluate(() => {
        const medium = document.querySelector(".ds-w.m > .jw-has-buttons:not(.jw-t-text)")!.parentElement!;
        medium.querySelector(".jw-button")!.textContent = "Done: Stretch for ten mi";
        const small = medium.cloneNode(true) as HTMLElement;
        small.className = "ds-w s";
        small.firstElementChild!.classList.replace("jw-medium", "jw-small");
        small.querySelectorAll(".jw-button")[1].remove();
        medium.after(small);
        return [medium, small].map((w) => [...w.querySelectorAll<HTMLElement>(".jw-button")].map((b) => {
          const r = b.getBoundingClientRect();
          const words = document.createRange();
          words.selectNodeContents(b);
          const t = words.getBoundingClientRect();
          const cs = getComputedStyle(b);
          return { label: b.textContent, starts: Math.round(t.left - r.left), widerBy: Math.round(t.width - b.clientWidth), centredBy: Math.round(t.left + t.width / 2 - (r.left + r.width / 2)), ellipsis: cs.textOverflow === "ellipsis" && cs.display === "block", height: Math.round(r.height) };
        }));
      });
      const [[longM, shortM], [longS]] = cut;
      for (const b of [longM, longS]) {
        // The label starts at the button's padding (it isn't centred out past both sides), runs past the button, and
        // the browser draws an ellipsis where it's cut (text-overflow applies to a block, not to a flex item).
        if (b.starts < 1 || b.widerBy <= 0 || !b.ellipsis || b.height !== 26) throw new Error(`a long label: ${JSON.stringify(cut)}`);
      }
      if (Math.abs(shortM.centredBy) > 1 || shortM.widerBy > 0 || shortM.height !== 26) throw new Error(`a short label: ${JSON.stringify(cut)}`);
    } finally {
      await close();
    }
  });

  // ---- A tool named inline (capRef: icon + name) in each place it's used. It hung low more than once: the box was
  // placed by vertical-align: middle, half an x-height above the baseline, under the text's middle.
  for (const theme of ["light", "dark"] as const) {
    await check(`A tool named inline, ${theme}: its icon is centred on its name, and its name sits on the line with the words around it`, async () => {
      const { page, close } = await open("drawer/drawer.card.html", { width: 760 });
      try {
        const got = await page.evaluate((theme: string) => {
          const ref = document.querySelector(".drawer-head .cap-ref")!.outerHTML;
          const places: Record<string, string> = {
            notice: `<div class="notice warn install-first"><span class="grow">Depends on <span class="cap-ref-with"><a href="#">${ref} connection</a>,</span> install it first.</span></div>`,
            "notice, a note's": `<div class="notice info new-tool-note"><span class="grow">It needed ${ref} built from New app first.</span></div>`,
            paragraph: `<p>A sentence that names ${ref} in its middle, as a sheet does.</p>`,
            "small line": `<p class="small">Fixes ${ref} in a small line.</p>`,
            "list row": `<ul class="list"><li><div class="grow"><span>Used by ${ref} today</span></div></li></ul>`,
            "header line": `<h2 class="title-ref">Change ${ref}</h2>`,
            "row of parts": `<div class="row tight wrap"><span class="mono">list_issues</span>on ${ref}</div>`,
          };
          document.body.innerHTML = "";
          document.body.dataset.theme = theme;
          const middle = (r: DOMRect) => r.top + r.height / 2;
          const text = (node: Node, from = 0, to?: number) => {
            const range = document.createRange();
            range.setStart(node, from);
            range.setEnd(node, to ?? node.textContent!.length);
            return range.getBoundingClientRect();
          };
          return Object.entries(places).map(([at, html]) => {
            const holder = document.createElement("div");
            holder.innerHTML = html;
            document.body.append(holder);
            const c = holder.querySelector(".cap-ref")!;
            const name = text(c.querySelector(":scope > span:last-child")!.firstChild!);
            const icon = c.querySelector(".app-icon")!.getBoundingClientRect();
            // The last word before it, in the same parent: in a sentence, the name's line is that word's.
            const before = c.previousSibling?.nodeType === Node.TEXT_NODE ? c.previousSibling : null;
            const word = before && /\S/.test(before.textContent!) && !c.parentElement!.matches(".title-ref, .row") ? text(before, before.textContent!.trimEnd().length - 2, before.textContent!.trimEnd().length) : null;
            return { at, iconOffName: middle(icon) - middle(name), nameOffWords: word ? name.bottom - word.bottom : 0 };
          });
        }, theme);
        const off = got.filter((g: any) => Math.abs(g.iconOffName) > 1 || Math.abs(g.nameOffWords) > 0.5);
        assert.equal(got.length, 7);
        assert.deepEqual(off, [], "within 1 px of its name's middle, and on the words' line");
        // A long name in a notice, in a phone's width: it wraps like the words around it, inside the notice, its icon on
        // the line with its first word.
        const long = await page.evaluate(() => {
          document.body.innerHTML = "";
          document.body.style.width = "390px";
          const ref = '<span class="cap-ref"><span class="app-icon" style="--size:20px;--hue:25" aria-hidden="true"></span><span>Household Finances and the Whole Family\'s Budget Planner</span></span>';
          const note = document.createElement("div");
          note.className = "notice info new-tool-note";
          note.innerHTML = `<span class="grow">It needed ${ref} built from New app first.</span>`;
          document.body.append(note);
          const icon = note.querySelector(".cap-ref .app-icon")!.getBoundingClientRect();
          const name = document.createRange();
          name.selectNodeContents(note.querySelector(".cap-ref > span:last-child")!);
          const lines = [...name.getClientRects()];
          const right = note.getBoundingClientRect().right;
          return { inside: lines.every((r) => r.right <= right) && icon.right <= right, lines: lines.length, withFirstWord: Math.abs((icon.top + icon.bottom) / 2 - (lines[0].top + lines[0].bottom) / 2) <= 1 };
        });
        assert.ok(long.inside, "a long name stays inside its notice");
        assert.ok(long.lines > 1, "it wraps");
        assert.ok(long.withFirstWord, "its icon on the line with its first word");
      } finally {
        await close();
      }
    });
  }

  await check("A loading widget fades the tool's icon in its middle, never the corner's", async () => {
    const { page, close } = await open("home/home-sizes.card.html");
    try {
      // The card's loading tile has no corner icon. A tile that is redrawn keeps one, so give it the card's own.
      await page.evaluate(() => document.querySelector(".jw-own.loading")!.append(document.querySelector(".jw-own > .jw-mark")!.cloneNode(true)));
      const corner = await computed(page, ".jw-own.loading > .jw-mark", ["width", "opacity", "filter"]);
      assert.deepEqual(corner, { width: "20px", opacity: "1", filter: "none" });
      const middle = await computed(page, ".jw-own.loading > .app-icon:not(.jw-mark)", ["width", "opacity"]);
      assert.deepEqual(middle, { width: "32px", opacity: "0.5" });
    } finally {
      await close();
    }
  });

  // ---- The Inbox's panel is glass over any page: every quiet line in it takes the main text's colour.
  await check("The Inbox's panel: its quiet lines are in the main text's colour, smaller than a title; over a tool's screen its ground is opaque", async () => {
    const { page, close } = await open("inbox/inbox.card.html");
    try {
      // The card holds the panel twice, one under each theme: each pass reads its own.
      const titles: string[] = [];
      for (const scheme of ["light", "dark"] as const) {
        const side = `[data-theme="${scheme}"]`;
        const title = await computed(page, `${side} .inbox-panel .inbox-row .title`, ["color", "font-size", "font-weight"]);
        const quiet: { cls: string; color: string; size: number }[] = await page.locator(`${side} .inbox-panel`).first().evaluate((panel: Element) =>
          [...panel.querySelectorAll(".muted, .faint, .eyebrow")].map((el) => ({ cls: el.className, color: getComputedStyle(el).color, size: parseFloat(getComputedStyle(el).fontSize) })));
        assert.ok(quiet.some((q) => /\bmuted\b/.test(q.cls)) && quiet.some((q) => /\beyebrow\b/.test(q.cls)), `${scheme}: the card's panel has a row's detail line and a heading`);
        for (const q of quiet) assert.equal(q.color, title.color, `${scheme}: .${q.cls.split(" ").join(".")} is in the title's colour`);
        const detail = quiet.find((q) => /\bmuted\b/.test(q.cls))!;
        assert.ok(detail.size < parseFloat(title["font-size"]) && Number(title["font-weight"]) >= 600, `${scheme}: the detail is smaller than its title, which is bold`);
        // Outside the panel, under the same theme, a quiet line keeps its own colour and the main text is the title's.
        const outside = await page.locator(side).first().evaluate((el: Element) => {
          const probe = (cls: string) => {
            const span = el.appendChild(Object.assign(document.createElement("span"), { className: cls, textContent: "x" }));
            const color = getComputedStyle(span).color;
            span.remove();
            return color;
          };
          const dot = el.appendChild(Object.assign(document.createElement("span"), { className: "dot" }));
          const dotOutside = getComputedStyle(dot).backgroundColor;
          dot.remove();
          return { muted: probe("muted"), faint: probe("faint"), text: getComputedStyle(el).color, dot: dotOutside };
        });
        // A status dot is not text: inside the panel it keeps the colour it has outside.
        const dotInside = (await computed(page, `${side} .inbox-panel .inbox-row > .dot:not(.ok, .warn, .danger, .live)`, ["background-color"]))["background-color"];
        assert.equal(dotInside, outside.dot, `${scheme}: a plain status dot in the panel keeps its colour`);
        assert.notEqual(dotInside, title.color, `${scheme}: a plain status dot is not in the main text colour`);
        assert.equal(outside.text, title.color, `${scheme}: the title is in the theme's main text colour`);
        assert.notEqual(outside.muted, title.color, `${scheme}: a quiet line outside the panel keeps its own colour`);
        assert.notEqual(outside.faint, title.color, `${scheme}: a faint line outside the panel keeps its own colour`);
        // Over a tool's screen (a box with an .app-frame before the panel) the panel's ground is opaque; over Hewn's own
        // page it is glass.
        const grounds = await page.locator(side).first().evaluate((el: Element) => {
          const probe = el.appendChild(document.createElement("span"));
          probe.style.cssText = "background: var(--surface-solid)";
          const solid = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const [glassEl, opaqueEl] = [...el.querySelectorAll(".inbox-panel")];
          const [glass, opaque] = [glassEl, opaqueEl].map((p) => p && getComputedStyle(p));
          return { solid, glass: { color: glass.backgroundColor, blur: glass.backdropFilter }, opaque: opaque && { color: opaque.backgroundColor, blur: opaque.backdropFilter, overFrame: !!opaqueEl.previousElementSibling?.querySelector(".app-frame") } };
        });
        assert.ok(grounds.opaque, `${scheme}: the card shows the panel over a tool's screen`);
        assert.deepEqual(grounds.opaque, { color: grounds.solid, blur: "none", overFrame: true }, `${scheme}: over a tool's screen the panel's ground is the solid surface, with no blur`);
        assert.ok(grounds.glass.blur !== "none" && grounds.glass.color !== grounds.solid, `${scheme}: over Hewn's own page the panel is glass`);
        titles.push(title.color);
      }
      assert.notEqual(titles[0], titles[1], "the two passes read two themes");
    } finally {
      await close();
    }
  });

  // ---- The tooltip. The card's last row holds the two controls as they are, with nothing held open.
  await check("A tooltip is its control's description, and nothing shows until it is asked for", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html");
    try {
      const tips = await page.locator(".tip").evaluateAll((els: Element[]) =>
        els.map((t) => {
          const control = t.previousElementSibling!;
          return { role: t.getAttribute("role"), named: control.getAttribute("aria-describedby") === t.id && t.id !== "", title: control.hasAttribute("title"), held: control.classList.contains("ds-show"), visibility: getComputedStyle(t).visibility };
        }),
      );
      assert.ok(tips.length >= 4, `${tips.length} tooltips on the card`);
      for (const t of tips) assert.deepEqual({ role: t.role, named: t.named, title: t.title, visibility: t.visibility }, { role: "tooltip", named: true, title: false, visibility: t.held ? "visible" : "hidden" });
      const look = await computed(page, ".ds-show + .tip", ["background-color", "border-top-width", "backdrop-filter", "font-size"]);
      const overlay = await page.locator(".ds-show + .tip").first().evaluate((t: Element) => {
        const probe = document.createElement("i");
        probe.style.background = "var(--surface-overlay)";
        t.parentElement!.append(probe);
        const c = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return c;
      });
      assert.equal(look["background-color"], overlay, "the menus' glass");
      assert.equal(look["border-top-width"], "1px");
      assert.notEqual(look["backdrop-filter"], "none");
      assert.equal(look["font-size"], "12px");
    } finally {
      await close();
    }
  });

  await check("The way in: its tooltip shows under the pointer after a wait, over the button, inside the window's corner, and stays under the pointer", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html");
    try {
      const button = page.locator(".home-edit:not(.ds-show)");
      const tip = page.locator(".home-edit:not(.ds-show) + .tip");
      // No clock is read here: the wait is the rule's own delay, and the test waits for what the rule then shows.
      const handle = await tip.elementHandle();
      const shown = (want: boolean) => page.waitForFunction(([t, w]: [Element, boolean]) => (getComputedStyle(t).visibility === "visible" && getComputedStyle(t).opacity === "1") === w, [handle, want] as const, { timeout: 5000 });
      await button.scrollIntoViewIfNeeded();
      assert.equal(await tip.evaluate((t: Element) => getComputedStyle(t).visibility), "hidden");
      await button.hover();
      assert.equal(await tip.evaluate((t: Element) => getComputedStyle(t).transitionDelay), "0.4s", "a wait under the pointer");
      await shown(true);
      const [b, t, screen] = [await box(button), await box(tip), await box(page.locator(".ds-screen").filter({ has: button }))];
      near(t.right, b.right, "it ends at the button's right edge");
      near(b.top - t.bottom, 6, "6 px over the button");
      assert.ok(t.left >= screen.left && t.right <= screen.right && t.top >= screen.top, "inside the window");
      // In the 6 px between them the pointer is still on the tooltip, so it stays; and on the tooltip itself.
      await page.mouse.move(b.left + b.width / 2, (t.bottom + b.top) / 2);
      assert.equal(await tip.evaluate((el: Element) => el.matches(":hover")), true, "the gap belongs to the tooltip");
      await page.mouse.move(t.left + t.width / 2, t.top + t.height / 2);
      assert.equal(await tip.evaluate((el: Element) => el.matches(":hover")), true);
      await shown(true);
      await page.mouse.move(t.left - 120, t.top - 80);
      await shown(false);
    } finally {
      await close();
    }
  });

  await check("The way in, in a window 640 px wide or narrower: its tooltip moves with the button, and the gap between them is still the tooltip's", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html", { width: 600 });
    try {
      const button = page.locator(".home-edit:not(.ds-show)");
      const tip = page.locator(".home-edit:not(.ds-show) + .tip");
      const handle = await tip.elementHandle();
      await button.scrollIntoViewIfNeeded();
      const screen = await box(page.locator(".ds-screen").filter({ has: button }));
      const atRest = await box(button);
      // The narrow window's corner: --s3 (12 px) from the right and the bottom, where a wide one has --s4 (16 px).
      near(screen.right - atRest.right, 12, "the button is 12 px from the window's right edge", 1.6);
      await button.hover();
      await page.waitForFunction((t: Element) => getComputedStyle(t).visibility === "visible" && getComputedStyle(t).opacity === "1", handle, { timeout: 5000 });
      const [b, t] = [await box(button), await box(tip)];
      near(t.right, b.right, "it ends at the button's right edge");
      near(b.top - t.bottom, 6, "6 px over the button");
      await page.mouse.move(b.left + b.width / 2, (t.bottom + b.top) / 2);
      assert.equal(await tip.evaluate((el: Element) => el.matches(":hover")), true, "the gap belongs to the tooltip");
    } finally {
      await close();
    }
  });

  await check("Where nothing hovers (a touch screen): the pointer shows no tooltip, the keyboard's focus still does", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html", { hover: false });
    try {
      assert.equal(await page.evaluate(() => matchMedia("(hover: none)").matches), true, "the page is one where nothing hovers");
      const mark = page.locator(".tile-mark:not(.ds-show)");
      const tip = page.locator(".tile-mark:not(.ds-show) + .tip");
      await mark.scrollIntoViewIfNeeded();
      // A touch screen keeps :hover on the last thing tapped. The pointer is put there to say the same.
      await mark.hover();
      assert.equal(await mark.evaluate((m: Element) => m.matches(":hover")), true, "the mark is :hover");
      // No rule shows the tooltip now, so nothing is on its way: what is computed at once is what stays.
      const still = await tip.evaluate((t: Element) => { const cs = getComputedStyle(t); return [cs.visibility, cs.opacity, cs.transitionDelay].join(" "); });
      assert.ok(still.startsWith("hidden 0 ") && !still.includes("0.4s"), `hidden, and no wait started: ${still}`);
      await page.mouse.move(2, 2);
      let reached = false;
      for (let i = 0; i < 80 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await mark.evaluate((m: Element) => document.activeElement === m);
      }
      assert.ok(reached, "Tab reaches the mark");
      const handle = await tip.elementHandle();
      await page.waitForFunction((t: Element) => getComputedStyle(t).visibility === "visible" && getComputedStyle(t).opacity === "1", handle, { timeout: 5000 });
    } finally {
      await close();
    }
  });

  await check("The mark: its tooltip shows at once on keyboard focus, under the mark, from its left edge", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html");
    try {
      const mark = page.locator(".tile-mark:not(.ds-show)");
      const tip = page.locator(".tile-mark:not(.ds-show) + .tip");
      await mark.scrollIntoViewIfNeeded();
      // The Tab key brings the focus, so the browser shows it as the keyboard's.
      let reached = false;
      for (let i = 0; i < 80 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await mark.evaluate((m: Element) => document.activeElement === m);
      }
      assert.ok(reached, "the mark takes the keyboard's focus");
      assert.equal(await mark.evaluate((m: Element) => m.matches(":focus-visible")), true);
      assert.equal(await tip.evaluate((t: Element) => getComputedStyle(t).transitionDelay), "0s", "no wait on keyboard focus");
      const handle = await tip.elementHandle();
      const shown = (want: boolean) => page.waitForFunction(([t, w]: [Element, boolean]) => (getComputedStyle(t).visibility === "visible" && getComputedStyle(t).opacity === "1") === w, [handle, want] as const, { timeout: 5000 });
      await shown(true);
      const [m, t] = [await box(mark), await box(tip)];
      near(t.left, m.left, "it starts at the mark's left edge");
      near(t.top - m.bottom, 6, "6 px under the mark");
      await page.keyboard.press("Tab");
      await shown(false);
    } finally {
      await close();
    }
  });

  await check("A tooltip that ends at its tile's edge stays inside the window", async () => {
    const { page, close } = await open("tooltip/tooltip.card.html");
    try {
      const tip = page.locator(".tip.end");
      const [t, tile, screen] = [await box(tip), await box(page.locator(".ds-box").filter({ has: tip })), await box(page.locator(".ds-screen").filter({ has: tip }))];
      near(tile.right - t.right, 4, "it ends 4 px inside the tile's right edge");
      assert.ok(t.left >= screen.left && t.right <= screen.right, "inside the window");
    } finally {
      await close();
    }
  });
  // ---- The loader. Per theme the card has three rows: the three sizes, the loader in a button, and a still row,
  // which is the card's own copy of what reduced motion shows.
  const THEMES = ["dark", "light"] as const;
  const [SIZES, BUTTONS, STILL] = [0, 1, 2];
  const loaders = (page: any, theme: string, row: number): Promise<any[]> =>
    page
      .locator(`[data-theme="${theme}"] .ds-row`)
      .nth(row)
      .locator(".loader")
      .evaluateAll((els: Element[]) =>
        els.map((l) => {
          const svg = l.querySelector("svg")!;
          const word = l.querySelector(".loader-word");
          const button = l.closest("button");
          const size = (el: Element) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
          const rects = [...l.querySelectorAll("rect")];
          const seventh = getComputedStyle(rects[6]!);
          return {
            box: size(l),
            svg: size(svg),
            color: getComputedStyle(l).color,
            filter: getComputedStyle(svg).filter,
            animation: seventh.animationName,
            opacity: seventh.opacity,
            pixels: rects.length,
            inPlace: rects.every((r) => getComputedStyle(r).transform === "none"),
            role: l.getAttribute("role"),
            label: l.getAttribute("aria-label"),
            hidden: l.getAttribute("aria-hidden"),
            word: word && { text: word.textContent, hidden: word.getAttribute("aria-hidden"), position: getComputedStyle(word).position, size: size(word), marginTop: getComputedStyle(word).marginTop, color: getComputedStyle(word).color },
            button: button && { color: getComputedStyle(button).color, busy: button.getAttribute("aria-busy") },
          };
        }),
      );
  const token = (page: any, theme: string, name: string): Promise<string> =>
    page.locator(`[data-theme="${theme}"]`).first().evaluate((el: Element, n: string) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${n})`;
      el.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    }, name);

  for (const theme of THEMES) {
    await check(`The loader as it moves, ${theme}: its sizes, colour, glow, and what a screen reader gets`, async () => {
      const { page, close } = await open("loader/loader.card.html");
      try {
        const [s16, s44, s80] = await loaders(page, theme, SIZES);
        // The word is in each one and takes no room while the H moves: the box is the H's.
        assert.deepEqual([s16.box, s44.box, s80.box, s16.svg, s44.svg, s80.svg], [[16, 16], [44, 44], [80, 80], [16, 16], [44, 44], [80, 80]]);
        assert.equal(s44.color, await token(page, theme, "--accent-ink"));
        for (const l of [s16, s44, s80]) {
          assert.deepEqual({ pixels: l.pixels, role: l.role, label: l.label, animation: l.animation }, { pixels: 13, role: "status", label: "Loading", animation: "ws-loader-all, ws-loader-light, ws-loader-run" });
          assert.deepEqual({ text: l.word.text, hidden: l.word.hidden, position: l.word.position }, { text: "Loading…", hidden: null, position: "absolute" });
          assert.ok(l.word.size[0] <= 1 && l.word.size[1] <= 1, "the word is out of sight");
        }
        // The glow is dark mode's, a tenth of the size; in light mode the filter falls away whole.
        if (theme === "dark") assert.match(s80.filter, /^drop-shadow\(.* 0px 0px 8px\)$/);
        else assert.deepEqual([s16.filter, s44.filter, s80.filter], ["none", "none", "none"]);
        const inButtons = await loaders(page, theme, BUTTONS);
        assert.ok(inButtons.length >= 1);
        for (const l of inButtons) assert.deepEqual({ svg: l.svg, color: l.color, filter: l.filter, hidden: l.hidden, role: l.role, label: l.label, word: l.word, busy: l.button.busy }, { svg: [16, 16], color: l.button.color, filter: "none", hidden: "true", role: null, label: null, word: null, busy: "true" });
      } finally {
        await close();
      }
    });
  }

  await check("The loader where animations can't be added together: only the run, the H at full strength", async () => {
    const { page, close } = await open("loader/loader.card.html");
    try {
      // What a browser without animation-composition sees: the @supports block is not there.
      const dropped = await page.evaluate(() => {
        let n = 0;
        const walk = (list: CSSRuleList, remove: (i: number) => void) => {
          for (let i = list.length - 1; i >= 0; i--) {
            const r = list[i] as CSSRule & { cssRules?: CSSRuleList; deleteRule?: (i: number) => void };
            if (r instanceof CSSSupportsRule && r.conditionText.includes("animation-composition")) { remove(i); n++; }
            else if (r.cssRules && r.deleteRule) walk(r.cssRules, (j) => r.deleteRule!(j));
          }
        };
        for (const sheet of document.styleSheets) walk(sheet.cssRules, (i) => sheet.deleteRule(i));
        return n;
      });
      assert.equal(dropped, 1, "one @supports block for animation-composition");
      await page.waitForTimeout(100);
      await page.evaluate(() => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 300; }));
      const [, s44] = await loaders(page, "dark", SIZES);
      assert.deepEqual({ animation: s44.animation, opacity: s44.opacity }, { animation: "ws-loader-run", opacity: "1" });
    } finally {
      await close();
    }
  });

  for (const theme of THEMES) {
    await check(`The loader with motion reduced, ${theme}: the whole H, still, the word under it from 44 px up; the card's still row shows the same`, async () => {
      const moving = await open("loader/loader.card.html");
      const reduced = await open("loader/loader.card.html", { motion: "reduce" });
      try {
        await reduced.page.waitForTimeout(200);
        const [s16, s44, s80] = await loaders(reduced.page, theme, SIZES);
        for (const l of [s16, s44, s80]) assert.deepEqual({ animation: l.animation, opacity: l.opacity, inPlace: l.inPlace, position: l.word.position }, { animation: "none", opacity: "1", inPlace: true, position: "static" });
        // Under 44 px the word takes nothing, so a small loader keeps its own box.
        assert.deepEqual({ box: s16.box, word: s16.word.size, marginTop: s16.word.marginTop }, { box: [16, 16], word: [0, 0], marginTop: "0px" });
        const ink = await token(reduced.page, theme, "--text-2");
        for (const [n, l] of [[44, s44], [80, s80]] as const) {
          assert.deepEqual({ marginTop: l.word.marginTop, color: l.word.color }, { marginTop: "8px", color: ink });
          assert.ok(l.word.size[1] > 10 && l.box[1] >= n + 8 + l.word.size[1], `${n} px: the word shows 8 px under the H`);
        }
        assert.equal(await reduced.page.evaluate(() => document.getAnimations().length), 0, "nothing runs on the page");
        // The still row copies the part's reduced-motion rules into the card: the two must show the same.
        const still = await loaders(moving.page, theme, STILL);
        const same = (l: any) => ({ box: l.box, svg: l.svg, animation: l.animation, opacity: l.opacity, inPlace: l.inPlace, word: l.word });
        assert.deepEqual(still.map(same), [s16, s44, s80].map(same));
      } finally {
        await moving.close();
        await reduced.close();
      }
    });
  }
} finally {
  await browser.close();
}
if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log("The design system's cards hold.");
