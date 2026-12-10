# Hewn design system — "Signal"

The design system is [`design/hewn/DESIGN-SYSTEM.md`](../DESIGN-SYSTEM.md): direction, hard constraints, content rules, visual foundations, iconography, class mapping, index and patterns. Read it whole; this page only adds what the skill needs on top.

- **ui.css is the truth.** Lift exact values from `packages/ui/src/ui.css`. Where the doc or a card disagrees with it, ui.css wins.
- **The cards** (`design/hewn/cards/`) show each topic dark and light side by side. Copy their markup and classes; never copy a card's own inline `<style>` into production code.
- **Earlier design passes**, for the reasons behind a screen: `design/hewn/handoff-v2/` (pass 2) and `design/hewn/handoff-v3/` (pass 3).
