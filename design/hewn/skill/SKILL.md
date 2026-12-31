---
name: hewn-design
description: Use this skill to design for Hewn: branded screens, prototypes and production UI. Contains the "Signal" design language — tokens, ui.css components, pixel-glyph app icons and the ASCII field.
license: AGPL-3.0-or-later
user-invocable: true
---

Read `design/hewn/DESIGN-SYSTEM.md` first, then readme.md, then the specimen cards in `design/hewn/cards/` (`guidelines/` for the foundations, `components/` for the CSS-class components).
- The stylesheet is `packages/ui/src/ui.css` (tokens + components, dark and light). The web client's layout sits on top of it in `packages/host-workerd/web/app.css`. The cards load both from the repo, so they show today's look. Open them from the repo root served over HTTP: the charts card loads `chart.js` as a module, which a `file://` page can't.
- Every tool name gets its icon (`.cap-ref`, inline or chip). App icons are 5×5 pixel glyphs on a hue tile (`.app-icon`): examples in `design/hewn/glyphs/examples/`, Hewn's own in `design/hewn/glyphs/hewn/`. Reference markup for AppIcon, CapRef, TopBar and HomeBoard: `design/hewn/handoff-v3/reference/ui_kits/web/`.
- Owner-facing words: "tool", "connection", "Connections"; sentence case, no emoji, no exclamation marks; no intro sentences on pages; no fake progress bars.
For visual artifacts, copy what you need and build static designs. For production code, read the rules here and lift exact values from ui.css.
