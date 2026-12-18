// SPDX-License-Identifier: AGPL-3.0-or-later
// The web client's loader (kit.js `loaderAfter` and `buttonWaits`, hewn #373): it shows only once a wait has lasted
// 300 ms, it is the design system's part as its card draws it, and what a screen reader hears goes into a status
// after the status is in the page. A minimal DOM stands in for the browser; the browser test (first-run.e2e.ts)
// sees the three places drawn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

class FakeNode {
  parentNode: FakeElement | null = null;
  get isConnected(): boolean {
    for (let n: FakeNode | null = this; n; n = n.parentNode) if (n === body) return true;
    return false;
  }
  get textContent(): string {
    return "";
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
}
class FakeText extends FakeNode {
  readonly data: string;
  constructor(data: string) {
    super();
    this.data = data;
  }
  override get textContent() {
    return this.data;
  }
}
class FakeElement extends FakeNode {
  childNodes: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly props = new Map<string, string>();
  readonly style = { setProperty: (k: string, v: string) => void this.props.set(k, v) };
  className = "";
  disabled = false;
  readonly tagName: string;
  constructor(tagName: string) {
    super();
    this.tagName = tagName;
  }
  get children() {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
  }
  appendChild<T extends FakeNode>(n: T): T {
    n.remove();
    n.parentNode = this;
    this.childNodes.push(n);
    return n;
  }
  removeChild(n: FakeNode) {
    this.childNodes = this.childNodes.filter((x) => x !== n);
    n.parentNode = null;
  }
  append(...nodes: (FakeNode | string)[]) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? new FakeText(n) : n);
  }
  replaceChildren(...nodes: (FakeNode | string)[]) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...nodes);
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  addEventListener() {}
  override get textContent() {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  override set textContent(s: string) {
    this.replaceChildren(...(s ? [s] : []));
  }
  /** A tag, `.class` or `#id`, or several with commas: all the helpers ask. */
  matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const s = one.trim();
      if (s.startsWith(".")) return this.className.split(/\s+/).includes(s.slice(1));
      if (s.startsWith("#")) return this.attrs.get("id") === s.slice(1);
      return this.tagName.toLowerCase() === s;
    });
  }
  closest(selector: string): FakeElement | null {
    for (let n: FakeElement | null = this; n; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
  /** `:scope > x`: a child. */
  querySelector(selector: string): FakeElement | null {
    const child = /^:scope > (.+)$/.exec(selector);
    assert.ok(child, `a selector this DOM doesn't know: ${selector}`);
    return this.children.find((c) => c.matches(child[1])) ?? null;
  }
}

const body = new FakeElement("BODY");
/** The next frame's callbacks, run by frame(). */
let frames: (() => void)[] = [];
const frame = () => frames.splice(0).forEach((fn) => fn());
Object.assign(globalThis, {
  Node: FakeNode,
  Element: FakeElement,
  document: { body, createElement: (tag: string) => new FakeElement(tag.toUpperCase()), createElementNS: (_: string, tag: string) => new FakeElement(tag), createTextNode: (s: string) => new FakeText(s), addEventListener() {} },
  window: { addEventListener() {} },
  requestAnimationFrame: (fn: () => void) => frames.push(fn),
});
const kit = (await import(join(import.meta.dirname, "../packages/host-workerd/web/kit.js"))) as {
  LOADER_AFTER_MS: number;
  loaderAfter: (place: (el: FakeElement) => FakeElement | false | void, o?: { size?: number; since?: number }) => () => void;
  buttonWaits: (btn: FakeElement, words?: string) => (itself?: boolean) => void;
};

const html = (n: FakeNode): string => {
  if (n instanceof FakeText) return n.data;
  const el = n as FakeElement;
  const tag = el.tagName.toLowerCase();
  const attrs = [el.className && ` class="${el.className}"`, ...[...el.attrs].map(([k, v]) => ` ${k}="${v}"`)].filter(Boolean).join("");
  return `<${tag}${attrs}>${el.childNodes.map(html).join("")}</${tag}>`;
};
const el = (tag: string, cls = "", ...children: (FakeNode | string)[]) => {
  const e = new FakeElement(tag.toUpperCase());
  e.className = cls;
  e.append(...children);
  return e;
};
/** A sheet in the page with a button in it. */
const sheetWith = (...children: (FakeNode | string)[]) => {
  const btn = el("button", "primary", ...children);
  const sheet = body.appendChild(el("dialog", "dialog", el("div", "actions", btn)));
  return { btn, sheet };
};
/** The design system's card of the loader: the first loader that stands alone, and the first in a button. */
const CARD = readFileSync(join(import.meta.dirname, "../design/hewn/cards/components/loader/loader.card.html"), "utf8");
const cardRects = (markup: string) => [...markup.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)" rx="([^"]+)">/g)].map((m) => m.slice(1).map(Number));
const rectsOf = (loader: FakeElement) => loader.children[0].children.map((r) => ["x", "y", "width", "height", "rx"].map((k) => Number(r.attrs.get(k))));

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => {
  mock.timers.reset();
  body.replaceChildren();
  frames = [];
});

describe("a wait that shows nothing: the loader after 300 ms", () => {
  test("the rule is 300 ms", () => assert.equal(kit.LOADER_AFTER_MS, 300));

  test("nothing before 300 ms; then the loader where the place puts it, at the size asked for", () => {
    const placed: FakeElement[] = [];
    kit.loaderAfter((l) => void placed.push(body.appendChild(l)), { size: 80 });
    mock.timers.tick(299);
    assert.equal(placed.length, 0, "nothing at 299 ms");
    mock.timers.tick(1);
    assert.equal(placed.length, 1, "the loader at 300 ms");
    assert.equal(placed[0].className, "loader");
    assert.equal(placed[0].props.get("--size"), "80px");
    assert.ok(placed[0].isConnected);
  });

  test("a wait that ends sooner never shows it", () => {
    let placed = 0;
    const end = kit.loaderAfter(() => void placed++);
    mock.timers.tick(250);
    end();
    mock.timers.tick(1000);
    assert.equal(placed, 0);
  });

  test("the wait is counted from when it began, when the place says when that was", () => {
    let placed = 0;
    kit.loaderAfter(() => void placed++, { since: performance.now() - 250 });
    mock.timers.tick(30);
    assert.equal(placed, 0, "280 ms into the wait");
    mock.timers.tick(30);
    assert.equal(placed, 1, "310 ms into the wait");
    // A wait already longer than that when it's asked for: the loader at once (the next turn).
    kit.loaderAfter(() => void placed++, { since: performance.now() - 2000 });
    mock.timers.tick(0);
    assert.equal(placed, 2);
  });

  test("it is the design system's part: the card's markup, the H's thirteen pixels in the pen's order, its own size when none is asked for", () => {
    let loader!: FakeElement;
    kit.loaderAfter((l) => void (loader = body.appendChild(l)));
    mock.timers.tick(300);
    const card = /<span class="loader" role="status" aria-label="Loading">(.*?)<\/span><\/span>/.exec(CARD);
    assert.ok(card, "the card's loader that stands alone, at its own size");
    assert.equal(loader.attrs.get("role"), "status");
    assert.equal(loader.attrs.get("aria-label"), "Loading");
    assert.equal(loader.props.has("--size"), false, "its own size: the part's 44 px");
    const [svg, word] = loader.children;
    assert.equal(svg.tagName, "svg");
    assert.equal(svg.attrs.get("viewBox"), "-0.2 -0.2 5.2 5.2");
    assert.equal(svg.attrs.get("aria-hidden"), "true");
    assert.equal(word.className, "loader-word");
    assert.equal(loader.children.length, 2);
    assert.deepEqual(rectsOf(loader), cardRects(card[1]));
    assert.equal(rectsOf(loader).length, 13);
  });

  test("its word goes in a frame after the status is in the page, not with it; an ended wait says nothing", () => {
    let loader!: FakeElement;
    const end = kit.loaderAfter((l) => void (loader = body.appendChild(l)));
    mock.timers.tick(300);
    assert.equal(loader.textContent, "", "the status arrives empty");
    frame();
    assert.equal(loader.children[1].textContent, "Loading…");
    end();
    assert.equal(loader.isConnected, false, "the loader goes when the wait ends");

    let second!: FakeElement;
    const endSecond = kit.loaderAfter((l) => void (second = body.appendChild(l)));
    mock.timers.tick(300);
    endSecond();
    frame();
    assert.equal(second.textContent, "", "ended before its frame");
  });

  test("what the place returns is what goes when the wait ends: a wrapper it made; false is a wait that is over", () => {
    const wrapper = el("div", "wait-center");
    const end = kit.loaderAfter((l) => (wrapper.append(l), body.appendChild(wrapper)));
    mock.timers.tick(300);
    assert.ok(wrapper.isConnected);
    end();
    assert.equal(wrapper.isConnected, false);

    // The page was drawn meanwhile: the place puts nothing in, and nothing is said.
    let made!: FakeElement;
    kit.loaderAfter((l) => ((made = l), false));
    mock.timers.tick(300);
    frame();
    assert.equal(made.isConnected, false);
    assert.equal(made.textContent, "");
  });
});

describe("a button that waits", () => {
  test("disabled and aria-busy at once; its words and no loader before 300 ms", () => {
    const { btn, sheet } = sheetWith("Install");
    kit.buttonWaits(btn, "Installing…");
    assert.equal(btn.disabled, true);
    assert.equal(btn.attrs.get("aria-busy"), "true");
    mock.timers.tick(299);
    assert.equal(html(btn), '<button class="primary" aria-busy="true">Install</button>');
    assert.equal(sheet.querySelector(":scope > .wait-status"), null);
  });

  test("at 300 ms the loader stands before its waiting words, as the card draws it in a button", () => {
    const { btn } = sheetWith("Install");
    kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(300);
    const card = /<button type="button" class="primary" aria-busy="true" disabled><span class="loader" aria-hidden="true">(.*?)<\/span>Installing…<\/button>/.exec(CARD);
    assert.ok(card, "the card's waiting primary button");
    const [loader] = btn.children;
    assert.equal(btn.childNodes.length, 2);
    assert.equal(loader.className, "loader");
    // In a button the loader is hidden from a screen reader, with no role, name or word of its own.
    assert.deepEqual([...loader.attrs], [["aria-hidden", "true"]]);
    assert.equal(loader.children.length, 1);
    assert.deepEqual(rectsOf(loader), cardRects(card[1]));
    assert.equal(btn.textContent, "Installing…");
  });

  test("the waiting words go into a status of the button's sheet that is there before them, and leave it when the wait ends", () => {
    const { btn, sheet } = sheetWith("Install");
    const end = kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(300);
    const status = sheet.querySelector(":scope > .wait-status");
    assert.ok(status, "a status in the sheet");
    assert.equal(status.attrs.get("role"), "status");
    assert.equal(status.textContent, "", "there, and empty");
    frame();
    assert.equal(status.textContent, "Installing…");
    end();
    assert.equal(status.textContent, "");
    // The next wait in the same sheet says its words in the same status.
    kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(300);
    frame();
    assert.equal(sheet.children.filter((c) => c.matches(".wait-status")).length, 1);
    assert.equal(status.textContent, "Installing…");
  });

  test("a button on a page says it in the page's status, which goes with the page", () => {
    const app = body.appendChild(el("div"));
    app.setAttribute("id", "app");
    const btn = el("button", "", "Allow…");
    app.append(el("main", "column", btn));
    kit.buttonWaits(btn, "Saving…");
    mock.timers.tick(300);
    frame();
    assert.equal(app.querySelector(":scope > .wait-status")?.textContent, "Saving…");
    assert.equal(body.querySelector(":scope > .wait-status"), null);
  });

  test("a wait that failed: the button is itself again, with its own words", () => {
    const { btn, sheet } = sheetWith("Install");
    const end = kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(300);
    frame();
    end();
    assert.equal(html(btn), '<button class="primary">Install</button>');
    assert.equal(btn.disabled, false);
    assert.equal(sheet.querySelector(":scope > .wait-status")?.textContent, "");
    // One that failed before 300 ms never showed the loader.
    const sooner = kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(100);
    sooner();
    mock.timers.tick(1000);
    assert.equal(html(btn), '<button class="primary">Install</button>');
    assert.equal(btn.disabled, false);
  });

  test("a wait that ends with something taking the button's place leaves it as it waits, and empties the status", () => {
    const { btn, sheet } = sheetWith("Install");
    const end = kit.buttonWaits(btn, "Installing…");
    mock.timers.tick(300);
    frame();
    end(false);
    assert.equal(btn.disabled, true);
    assert.equal(btn.attrs.get("aria-busy"), "true");
    assert.equal(btn.textContent, "Installing…");
    assert.equal(btn.children[0].className, "loader");
    assert.equal(sheet.querySelector(":scope > .wait-status")?.textContent, "");
    // Ended before 300 ms: no loader comes after.
    const other = sheetWith("Fetch");
    kit.buttonWaits(other.btn, "Fetching…")(false);
    mock.timers.tick(1000);
    assert.equal(other.btn.textContent, "Fetch");
    assert.equal(other.btn.disabled, true);
  });

  test("a button whose own words say it waits keeps them; the loader takes the place of the glyph before them", () => {
    const glyph = el("svg", "glyph btn-glyph");
    const words = el("span", "", "Reading the code…");
    const btn = el("button", "", glyph, words);
    btn.disabled = true;
    body.append(el("div", "", btn));
    const end = kit.buttonWaits(btn);
    mock.timers.tick(300);
    frame();
    assert.deepEqual(btn.children.map((c) => c.className), ["loader", ""]);
    assert.equal(btn.textContent, "Reading the code…");
    assert.equal(body.querySelector(":scope > .wait-status")?.textContent, "Reading the code…");
    end();
    assert.deepEqual(btn.children, [glyph, words]);
    assert.equal(btn.disabled, true, "disabled before the wait, disabled after");
  });

  test("a button that has left the page by 300 ms gets no loader and says nothing", () => {
    const { btn, sheet } = sheetWith("Install");
    kit.buttonWaits(btn, "Installing…");
    sheet.remove();
    mock.timers.tick(300);
    frame();
    assert.equal(btn.textContent, "Install");
    assert.equal(sheet.querySelector(":scope > .wait-status"), null);
  });

  test("a second wait on a button that already waits changes nothing, and neither does what ends it: the first wait's end makes the button itself again", () => {
    // Fetch, and a link dropped on the sheet while it runs: both fail, in the order they began.
    const { btn, sheet } = sheetWith("Fetch");
    const first = kit.buttonWaits(btn, "Fetching…");
    mock.timers.tick(100);
    const second = kit.buttonWaits(btn, "Fetching…");
    mock.timers.tick(300);
    frame();
    assert.equal(btn.textContent, "Fetching…");
    assert.equal(btn.children.filter((c) => c.matches(".loader")).length, 1);
    first();
    second();
    mock.timers.tick(1000);
    assert.equal(html(btn), '<button class="primary">Fetch</button>');
    assert.equal(btn.disabled, false);
    assert.equal(sheet.querySelector(":scope > .wait-status")?.textContent, "");
    // The second ending first leaves the button as its first wait has it.
    const again = kit.buttonWaits(btn, "Fetching…");
    mock.timers.tick(300);
    kit.buttonWaits(btn, "Fetching…")();
    assert.equal(btn.disabled, true);
    assert.equal(btn.getAttribute("aria-busy"), "true");
    assert.equal(btn.textContent, "Fetching…");
    again();
    assert.equal(html(btn), '<button class="primary">Fetch</button>');
  });
});

describe("opening Hewn: the page's first module shows the loader while the others are on their way", () => {
  const WEB = join(import.meta.dirname, "../packages/host-workerd/web");
  const imports = (file: string) => [...readFileSync(join(WEB, file), "utf8").matchAll(/^import\s[^"']*["']([^"']+)["'];/gm)].map((m) => m[1]);

  test("the page names boot.js before app.js, each a module", () => {
    const scripts = [...readFileSync(join(WEB, "index.html"), "utf8").matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    assert.deepEqual(scripts, ["/boot.js", "/app.js"]);
  });

  test("boot.js needs only the toolkit and the owner's light or dark, which needs only the toolkit: none of the pages", () => {
    assert.deepEqual(imports("boot.js").sort(), ["./app/appearance.js", "./kit.js"]);
    assert.deepEqual(imports("app/appearance.js"), ["../kit.js"]);
    assert.deepEqual(imports("kit.js"), []);
  });

  test("it puts the loader in the empty page at 80 px, counted from when the browser went there; a page already drawn gets none; the router starts no loader of its own", () => {
    const boot = readFileSync(join(WEB, "boot.js"), "utf8");
    // What the call does is the browser step's to check; here only that there is one, with the size and the start.
    const calls = boot.match(/loaderAfter\([^;]*;/g) ?? [];
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\bsize:\s*80\b/);
    assert.match(calls[0], /\bsince:\s*0\b/);
    assert.doesNotMatch(readFileSync(join(WEB, "app/router.js"), "utf8").replace(/^\s*\/\/.*$/gm, ""), /loaderAfter/);
  });
});
