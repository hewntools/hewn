// SPDX-License-Identifier: AGPL-3.0-or-later
// Hewn's own pixel glyphs: the Inbox's bell, and the palette's actions and places (Agents › Add… uses
// them too). Only the kit is imported, so the modules that share these never depend on load order.
import { h, pixelGlyph, rowCells } from "../kit.js";

export { BELL, btnGlyph, glyphTile, PALETTE_GLYPHS };

const BELL = ["..#..", ".###.", ".###.", "#####", "..#.."];

/** 5×5 glyphs for the palette's actions and places (Hewn's pixel style, no UI icon set). */
const PALETTE_GLYPHS = {
  plus: ["..#..", "..#..", "#####", "..#..", "..#.."],
  widget: ["##.##", "##.##", ".....", "##.##", "##.##"],
  // A pencil drawing a stroke: the pencil, and to the right of its tip the line it has just drawn.
  edit: ["...##", "..###", ".###.", "##...", "#.###"],
  agent: [".###.", ".###.", ".....", "#####", "#####"],
  link: ["##...", "#.#..", ".###.", "..#.#", "...##"],
  hammer: ["#####", "#####", "..#..", "..#..", "..#.."],
  ask: ["#####", "#...#", "#####", ".#...", "#...."],
  backup: ["..#..", "..#..", "#.#.#", ".###.", "#####"],
  appearance: [".###.", "###.#", "###.#", "###.#", ".###."],
  keys: ["#####", "#.#.#", "#####", "#...#", "#####"],
  home: ["..#..", ".###.", "#####", "##.##", "##.##"],
  bell: BELL,
  activity: ["#.###", ".....", "#.###", ".....", "#.###"],
  key: [".###.", ".#.#.", ".###.", "..#..", "..##."],
  settings: ["#.#.#", ".###.", "##.##", ".###.", "#.#.#"],
  chip: ["#####", "#...#", "#.#.#", "#...#", "#####"],
  play: [".#...", ".##..", ".###.", ".##..", ".#..."],
  read: ["#####", ".....", "####.", ".....", "###.."],
  // The docs: an open book (the Docs button's menu, the palette's Documentation). The ? is the Docs button by the Inbox.
  book: ["##.##", "#.#.#", "#.#.#", "#.#.#", "#####"],
  question: [".###.", "#...#", "..##.", ".....", "..#.."],
  // A down chevron, its point dropping into a tray with sides (not backup's arrow onto a bar): on every Install button,
  // and the palette's install action.
  install: ["#.#.#", ".###.", "..#..", "#...#", "#####"],
  // Two short carets, apart (#675, the maintainer's pick): on every Source code link.
  code: [".....", ".#.#.", "#...#", ".#.#.", "....."],
};
/** One of these glyphs inside a button, before its words ("Install"). */
const btnGlyph = (name) => {
  const g = pixelGlyph(rowCells(PALETTE_GLYPHS[name]));
  g.classList.add("btn-glyph");
  return g;
};
/** A small tile with a pixel glyph, for Hewn's own actions and places: ink on grey (saturation 0), like Home's New; colour is for tools. */
const glyphTile = (rows, size) => h("span", { class: "app-icon", style: { "--size": `${size}px`, "--s": 0 }, "aria-hidden": "true" }, pixelGlyph(rowCells(rows)));
