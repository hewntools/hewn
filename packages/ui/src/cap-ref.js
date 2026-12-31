// SPDX-License-Identifier: Apache-2.0
// A tool named with its glyph, in a tool's own screen, drawn as Hewn's web client draws one (capRef in web/kit.js): the
// tool's 5×5 glyph on its tile, then its name, in ui.css's .cap-ref. A screen can't read another tool's icon, so it
// passes the glyph it was made with (an Official tool's test holds that to the tool's icon.svg and hue).
//
//   <script src="/_platform/cap-ref.js"></script>
//   el.append("Install the ", window.hewnCapRef("GitHub", { glyph: "#...#/#####/#####/.###./##.#.", hue: 215, saturation: 0 }), " connection");
//
// window.hewnCapRef(name, { glyph, hue, saturation = 1, size = 20 }) → <span class="cap-ref">
//   glyph: five rows of five, # lit, joined by "/". Without one, the tile has the name's first letter.
(() => {
  "use strict";
  const SVG = "http://www.w3.org/2000/svg";
  const glyphOf = (rows) => {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "-0.2 -0.2 5.2 5.2");
    svg.setAttribute("class", "glyph");
    rows.split("/").forEach((line, y) =>
      [...line].forEach((c, x) => {
        if (c !== "#") return;
        const r = document.createElementNS(SVG, "rect");
        for (const [k, v] of Object.entries({ x, y, width: 0.8, height: 0.8, rx: 0.08 })) r.setAttribute(k, String(v));
        svg.append(r);
      }),
    );
    return svg;
  };
  window.hewnCapRef = (name, { glyph, hue = 250, saturation = 1, size = 20 } = {}) => {
    const tile = document.createElement("span");
    tile.className = "app-icon";
    tile.setAttribute("aria-hidden", "true");
    tile.style.setProperty("--size", `${size}px`);
    tile.style.setProperty("--hue", String(hue));
    tile.style.setProperty("--s", String(saturation));
    if (glyph) tile.append(glyphOf(glyph));
    else tile.append(Object.assign(document.createElement("span"), { textContent: (name.trim()[0] ?? "?").toUpperCase() }));
    const words = Object.assign(document.createElement("span"), { textContent: name });
    const ref = document.createElement("span");
    ref.className = "cap-ref";
    ref.append(tile, words);
    return ref;
  };
})();
