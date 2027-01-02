// SPDX-License-Identifier: AGPL-3.0-or-later
// The top bar (#1013): Back further from the Hewn mark, with an app's glyph and name in the middle of its height; an app
// page's title in the middle of the bar, its glyph opening Set icon…; ⌘K on a Mac and Ctrl+K elsewhere; and a tap on
// Home's empty space that ends Edit Home, where a drag that ends there doesn't.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { findBrowser, launchBrowser, type Browser, type Page } from "@hewntools/cli/visual.ts";
import { FIXTURES, installFrom, serve, setup } from "./helpers.ts";

const browser = findBrowser();

describe("the top bar, in a browser", { skip: !browser && "no Chromium-based browser on this machine" }, () => {
  let t: ReturnType<typeof setup>;
  let server: Awaited<ReturnType<typeof serve>>;
  let b: Browser;
  let web = "";
  before(async () => {
    t = setup();
    server = await serve(t.platform, t.home);
    web = `http://hewn.localhost:${(server.address() as AddressInfo).port}`;
    await installFrom(t.platform, join(FIXTURES, "ui-counter"));
    b = await launchBrowser(browser!);
  });
  after(async () => {
    await b?.close();
    server?.close();
  });

  /** A signed-in tab at this size, on Home. */
  const tab = async (width: number, height = 800, mobile = false) => {
    const page = await b.page({ name: `w${width}`, width, height, mobile, scale: 1 });
    await page.goto(`${web}/auth?ticket=${t.platform.createWebTicket(USER)}`, 1000);
    await page.goto(`${web}/#/`, 1500);
    return page;
  };
  const until = async (page: Page, expr: string, what: string, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page.eval<boolean>(expr)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`waited ${ms / 1000} s for ${what}`);
  };
  /** Goes to `to` from `from` in the page, as a link does, so the trail has `from` before it (Back goes there). */
  const via = async (page: Page, from: string, to: string, ready: string) => {
    await page.eval(`location.hash = ${JSON.stringify(from)}`);
    await new Promise((r) => setTimeout(r, 800));
    await page.eval(`location.hash = ${JSON.stringify(to)}`);
    await until(page, `!!document.querySelector(${JSON.stringify(ready)})`, ready);
    await new Promise((r) => setTimeout(r, 500));
  };
  type Box = { left: number; right: number; top: number; bottom: number };
  const box = (page: Page, sel: string) => page.eval<Box | null>(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null; })()`);
  const mid = (r: Box) => (r.top + r.bottom) / 2;
  const centre = (r: Box) => (r.left + r.right) / 2;
  /** Whether the app's name in the title is shown whole (not ended in …): a part of a pixel short is whole (both are rounded). */
  const nameWhole = (page: Page) => page.eval<boolean>(`(() => { const s = document.querySelector(".app-title > .app-name"); return !!s && s.scrollWidth <= s.clientWidth + 1; })()`);

  test("Back stands 16 px from the Hewn mark, and an app's glyph and name in it sit in the middle of its height", async () => {
    const page = await tab(1280);
    try {
      await via(page, "#/c/ui-counter", "#/c/ui-counter/versions", ".home-mark + .glass-bar a .cap-ref");
      const [mark, bar, a, icon, name] = await Promise.all([".home-mark", ".home-mark + .glass-bar", ".home-mark + .glass-bar a", ".home-mark + .glass-bar a .cap-ref > .app-icon", ".home-mark + .glass-bar a .cap-ref > span:last-child"].map((s) => box(page, s)));
      assert.equal(Math.round(bar!.left - mark!.right), 16);
      assert.ok(Math.abs(mid(icon!) - mid(a!)) <= 0.5, `the glyph's middle is ${mid(icon!)}, the button's ${mid(a!)}`);
      assert.ok(Math.abs(mid(name!) - mid(a!)) <= 0.5, `the name's middle is ${mid(name!)}, the button's ${mid(a!)}`);
    } finally {
      await page.close();
    }
  });

  test("an app page's glyph, name and version are in the middle of the bar on a wide window, a narrow one and a phone, wherever the whole name fits there", async () => {
    for (const [width, mobile] of [[1280, false], [900, false], [390, true]] as const) {
      const page = await tab(width, 800, mobile);
      try {
        await via(page, "#/", "#/app/ui-counter", ".app-title");
        const title = (await box(page, ".app-title"))!;
        assert.ok(Math.abs(centre(title) - width / 2) <= 1, `at ${width} px the title's middle is ${centre(title)}`);
        assert.ok(await nameWhole(page), `at ${width} px the name is cut`);
        assert.ok(await page.eval<boolean>(`!document.querySelector(".app-title .pill.ver").hidden`), "the version is shown");
        // A page titled as the app is has no subtitle, and nothing in the title is an empty box that keeps a gap.
        await page.eval(`document.querySelector(".app-subtitle").textContent = ""`);
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(await page.eval<number>(`[...document.querySelector(".app-title").children].filter((el) => el.getClientRects().length && !el.getBoundingClientRect().width).length`), 0, "an empty part of the title keeps a gap");
        assert.ok(Math.abs(centre((await box(page, ".app-title"))!) - width / 2) <= 1, `at ${width} px, without a subtitle, the title isn't in the middle`);
      } finally {
        await page.close();
      }
    }
  });

  test("where the whole name doesn't fit in the middle (Back beside the mark, a window 700 px wide), the title moves off the middle only as far as the name needs, over neither side, and is cut only where the bar has no more room", async () => {
    const page = await tab(700);
    try {
      await via(page, "#/c/ui-counter", "#/app/ui-counter", ".app-title");
      const [left, title, right] = await Promise.all([".topbar-left", ".app-title", ".topbar-right"].map((s) => box(page, s)));
      assert.ok(title!.left >= left!.right && title!.right <= right!.left, `the title (${title!.left}–${title!.right}) runs over a side (${left!.right}, ${right!.left})`);
      assert.ok(Math.abs(centre(title!) - 350) > 1, "the title is in the middle, where the name has no room");
      // How much room the name has here depends on the font (a Mac's is narrower than Linux's). Whole, the title stands
      // beside the wider side (the actions) and no further from the middle; cut, it has all the room between the sides.
      if (await nameWhole(page)) assert.ok(Math.abs(title!.right + 16 - right!.left) <= 1, "the title stands off the middle further than the name needs");
      else assert.ok(Math.abs(title!.right - title!.left - (right!.left - left!.right - 32)) <= 2, `the name is cut while the bar has room: the title is ${title!.right - title!.left} px of ${right!.left - left!.right - 32}`);
      // A wide window has room for it in the middle.
      await page.close();
      const wide = await tab(1280);
      try {
        await via(wide, "#/c/ui-counter", "#/app/ui-counter", ".app-title");
        assert.ok(Math.abs(centre((await box(wide, ".app-title"))!) - 640) <= 1, "with Back, a wide window's title isn't in the middle");
      } finally {
        await wide.close();
      }
    } finally {
      await page.close().catch(() => {});
    }
  });

  test("the glyph in an app page's title opens Set icon…, the dialog the app's menu opens", async () => {
    const page = await tab(1280);
    try {
      await via(page, "#/", "#/app/ui-counter", ".app-title-icon");
      assert.equal(await page.eval<string>(`document.querySelector(".app-title-icon").getAttribute("aria-label")`), "Set icon…");
      await page.eval(`document.querySelector(".app-title-icon").click()`);
      await until(page, `!!document.querySelector("dialog[open] .icon-head")`, "Set icon…");
      assert.match(await page.eval<string>(`document.querySelector("dialog[open] .icon-head").textContent`), /Icon for UI Counter/);
    } finally {
      await page.close();
    }
  });

  test("the Rename box in an app page's title stays inside it, beside the version, on a wide window and a phone", async () => {
    for (const [width, mobile] of [[1280, false], [390, true]] as const) {
      const page = await tab(width, 800, mobile);
      try {
        await via(page, "#/", "#/app/ui-counter", ".app-title");
        // ••• › Manage › Rename, as the owner opens it.
        const item = (text: string) => page.eval(`[...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
        await page.eval(`document.querySelector(".tool-actions [aria-label=More]").click()`);
        await until(page, `[...document.querySelectorAll("[role=menuitem]")].some((b) => b.textContent.trim() === "Manage")`, "the menu");
        await item("Manage");
        await until(page, `[...document.querySelectorAll("[role=menuitem]")].some((b) => b.textContent.trim() === "Rename")`, "Manage");
        await item("Rename");
        await until(page, `!!document.querySelector(".app-title > input.rename")`, "the Rename box");
        await new Promise((r) => setTimeout(r, 400));
        const [bar, title, input, pill, right] = await Promise.all([".topbar", ".app-title", ".app-title > input.rename", ".app-title .pill.ver", ".topbar-right"].map((sel) => box(page, sel)));
        assert.ok(input!.right <= pill!.left, `at ${width} px the Rename box (to ${input!.right}) runs under the version (from ${pill!.left})`);
        assert.ok(pill!.right <= title!.right + 0.5 && pill!.right > pill!.left, `at ${width} px the version is pushed out of the title`);
        assert.ok(title!.right <= right!.left && title!.left >= bar!.left, `at ${width} px the title runs over the bar's actions`);
        // With room to spare (a wide window), nothing in the title is cut: the subtitle stays whole beside the box.
        if (!mobile) assert.ok(await page.eval<boolean>(`(() => { const s = document.querySelector(".app-subtitle"); return !!s.textContent && s.scrollWidth <= s.clientWidth + 1; })()`), "the subtitle is cut beside the Rename box");
      } finally {
        await page.close();
      }
    }
  });

  test("⌘K opens search on a Mac and Ctrl+K doesn't, in a text box too; elsewhere Ctrl+K opens it", async () => {
    const page = await tab(1280);
    try {
      const platform = (p: string) => page.eval(`Object.defineProperty(navigator, "platform", { get: () => ${JSON.stringify(p)}, configurable: true })`);
      // In a text box on one of Hewn's own pages: whether the page took the key, and whether search opened.
      const press = async (keys: Record<string, boolean>) => {
        const took = await page.eval<boolean>(`(() => {
          const box = document.getElementById("k-box") ?? document.body.appendChild(Object.assign(document.createElement("input"), { id: "k-box" }));
          box.focus();
          const e = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true, ...${JSON.stringify(keys)} });
          box.dispatchEvent(e);
          return e.defaultPrevented;
        })()`);
        // Search reads its items before it opens: wait for it where it should open, a while where it shouldn't.
        const open = `!!document.querySelector("dialog.palette[open]")`;
        if (took) await until(page, open, "search to open").catch(() => {});
        else await new Promise((r) => setTimeout(r, 600));
        const opened = await page.eval<boolean>(open);
        await page.eval(`document.querySelector("dialog.palette[open]")?.close()`);
        await new Promise((r) => setTimeout(r, 200));
        return { took, opened };
      };
      await platform("MacIntel");
      assert.deepEqual(await press({ ctrlKey: true }), { took: false, opened: false }, "Ctrl+K on a Mac");
      assert.deepEqual(await press({ metaKey: true }), { took: true, opened: true }, "⌘K on a Mac");
      await platform("Linux x86_64");
      assert.deepEqual(await press({ ctrlKey: true }), { took: true, opened: true }, "Ctrl+K off a Mac");
      assert.deepEqual(await press({ metaKey: true }), { took: false, opened: false }, "the Windows key with K");
    } finally {
      await page.close();
    }
  });

  describe("Edit Home and Home's empty space", () => {
    /**
     * A press and a let-go, as a pointer's (`pointerType` mouse or touch). "empty" is a point on Home's empty space as
     * the page has it (what the window shows there is Home itself, not a tile); any other is a selector. The click lands
     * where the press and the let-go meet, as a browser's does: `up` names that.
     */
    const press = (page: Page, down: string, up: string, [dx, dy] = [0, 0], pointerType = "mouse") =>
      page.eval(`(() => {
        const empty = () => {
          const home = document.querySelector("main.home").getBoundingClientRect();
          for (let y = home.bottom - 4; y > home.top; y -= 7) for (let x = home.left + 4; x < home.right; x += 7) {
            const el = document.elementFromPoint(x, y);
            if (el && (el.matches("main.home, .home-inner, .home-grid"))) return [el, x, y];
          }
          throw new Error("Home has no empty space on screen");
        };
        const at = (sel) => { if (sel === "empty") return empty(); const el = document.querySelector(sel); const r = el.getBoundingClientRect(); return [el, r.left + r.width / 2, r.top + r.height / 2]; };
        const [d, x, y] = at(${JSON.stringify(down)});
        const [u] = ${JSON.stringify(up)} === ${JSON.stringify(down)} ? [d] : at(${JSON.stringify(up)});
        d.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, composed: true, isPrimary: true, pointerType: ${JSON.stringify(pointerType)}, clientX: x, clientY: y }));
        u.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX: x + ${dx}, clientY: y + ${dy} }));
      })()`);
    const editing = (page: Page) => page.eval<boolean>(`!!document.querySelector(".edit-bar") && !!document.querySelector(".home .editing")`);
    const enter = async (page: Page) => {
      await page.eval(`document.querySelector(".home-edit").click()`);
      await until(page, `!!document.querySelector(".edit-bar")`, "Edit Home");
    };

    test("a tap or a click on Home's empty space ends Edit Home, as Done does; one on a tile doesn't", async () => {
      const page = await tab(1280);
      try {
        await enter(page);
        await press(page, ".tile", ".tile");
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(await editing(page), "a tap on a tile ended Edit Home");
        await press(page, "empty", "empty");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end");
        // Home is drawn again as Done leaves it: its way into Edit Home is back.
        await until(page, `!!document.querySelector(".home-edit:not([hidden])")`, "the Edit Home button");
        // Between the tiles, on the grid's own space, too.
        await enter(page);
        await press(page, ".home-grid", ".home-grid");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end from the grid's space");
        // Saved, as Done saves: A–Z picked in Edit Home is Home's order after a reload. A finger's tap ends it too.
        await enter(page);
        await page.eval(`[...document.querySelectorAll(".edit-bar button")].find((b) => b.textContent === "A–Z").click()`);
        await press(page, "empty", "empty", [0, 0], "touch");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end with a tap");
        await page.goto(`${web}/#/`, 1500);
        assert.ok(await page.eval<boolean>(`!!document.querySelector(".home-grid.az")`), "A–Z wasn't saved");
      } finally {
        await page.close();
      }
    });

    test("a drag that ends on Home's empty space doesn't end Edit Home: one begun on a tile, one begun on the empty space that moved, one that shuts the row of spacings", async () => {
      const page = await tab(1280);
      try {
        await enter(page);
        // Begun on a tile, let go on the empty space (the click lands on what holds both).
        await press(page, ".tile", "main.home");
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(await editing(page), "a drag from a tile to the empty space ended Edit Home");
        // Begun on the empty space and moved before it let go.
        await press(page, "empty", "empty", [60, 0]);
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(await editing(page), "a drag across the empty space ended Edit Home");
        // A press that shuts an open row (Spacing's) shuts only it.
        await page.eval(`document.querySelector(".spacing-btn").click()`);
        await until(page, `!!document.querySelector(".spacing-pop")`, "Spacing's row");
        await press(page, "empty", "empty");
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(await editing(page), "the press that shut Spacing's row ended Edit Home");
        assert.equal(await page.eval<boolean>(`!!document.querySelector(".spacing-pop")`), false);
      } finally {
        await page.close();
      }
    });

    test("a tap on Home's empty space that ends a folder's name box keeps the name and doesn't end Edit Home; the next tap does", async () => {
      const layout = t.platform.homeLayout(USER);
      t.platform.setHomeLayout(USER, [{ type: "folder", key: "f1", name: "Counters", ids: ["ui-counter"] }]);
      const page = await tab(390, 844, true);
      try {
        await enter(page);
        await page.eval(`document.querySelector("[data-folder=f1]").rename()`);
        await until(page, `!!document.querySelector("main.home input.rename")`, "the folder's name box");
        await page.eval(`document.querySelector("main.home input.rename").value = "Tallies"`);
        // The tap beside the box. Made-up events don't move the focus: the box lets it go here, after the tap, and its name is kept.
        await press(page, "empty", "empty", [0, 0], "touch");
        await page.eval(`document.activeElement?.blur()`);
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(await editing(page), "the tap that ended the folder's name box ended Edit Home");
        assert.equal(await page.eval<string>(`document.querySelector("[data-folder=f1] .tile-label").textContent`), "Tallies");
        await press(page, "empty", "empty", [0, 0], "touch");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end with the next tap");
        // The saved layout has the new name too, not only the tile on the page.
        const named = () => { const f = t.platform.homeLayout(USER).find((e) => e.type === "folder" && e.key === "f1"); return f?.type === "folder" ? f.name : undefined; };
        for (const end = Date.now() + 5000; named() !== "Tallies" && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
        assert.equal(named(), "Tallies", "the folder's name saved");
      } finally {
        await page.close();
        t.platform.setHomeLayout(USER, layout);
      }
    });

    test("a double tap on Home's empty space ends Edit Home with one save", async () => {
      const page = await tab(1280);
      try {
        await enter(page);
        await page.eval(`(() => { window.layoutSaves = 0; const f = window.fetch; window.fetch = (u, o) => (String(u).includes("/home/layout") && o?.method === "PUT" && window.layoutSaves++, f(u, o)); })()`);
        await press(page, "empty", "empty");
        await press(page, "empty", "empty");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end");
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(await page.eval<number>(`window.layoutSaves`), 1);
      } finally {
        await page.close();
      }
    });

    test("with the drawer of hidden apps open, the first tap on the empty space closes it and Edit Home stays; the next ends it, as Esc does", async () => {
      const page = await tab(1280);
      try {
        await enter(page);
        await page.eval(`document.querySelector(".hidden-btn").click()`);
        await until(page, `!document.querySelector(".hidden-drawer").hidden`, "the drawer");
        await press(page, "empty", "empty");
        await new Promise((r) => setTimeout(r, 500));
        assert.equal(await page.eval<boolean>(`document.querySelector(".hidden-drawer").hidden`), true, "the drawer is still open");
        assert.ok(await editing(page), "the tap that closed the drawer ended Edit Home");
        await press(page, "empty", "empty");
        await until(page, `!document.querySelector(".edit-bar")`, "Edit Home to end");
      } finally {
        await page.close();
      }
    });
  });
});
