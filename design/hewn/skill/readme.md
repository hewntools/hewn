# Hewn design system — "Signal"

Product name **Hewn** (was **Jig**, codename Workshop). Repo: **hewntools/hewn** (main). Design passes: `design/hewn/handoff-v2/` (pass 2) and `design/hewn/handoff-v3/` (pass 3).

Hewn is a personal capability platform that runs on the owner's own machine. A *capability* is a small, durable piece of software (Running Log, Reading List, Habits, Weekly Review). It has typed operations, private data and an optional UI. AI agents (Claude Code, Codex) call capabilities over MCP, and the owner uses them through the web client. New capabilities come from plain-language requests: intake chat → spec → builder → validation → owner authorization.

Source: GitHub `hewntools/hewn` (main). See `design/hewn/DESIGN-SYSTEM.md`, `packages/ui/src/ui.css` (the stylesheet), `packages/host-workerd/web/app/` and `web/app.css` (web client), `packages/host-workerd/web/logos/`.

**Jobs.** Hewn has two: **Builds tools** (talks the request through and builds it; one agent, one model and effort) and **Thinks inside tools** (a model provider's API, with your key).

**Direction:** dark smoked glass, a lime signal accent, pixel glyphs, and a mono typeface for machine output. It should feel like a phone home screen for your own software: calm by default, alive only when something is being made.

## Hard constraints (from the brief)
- One stylesheet, `packages/ui/src/ui.css`, is served at `/_platform/ui.css` to the web client and to every capability UI. Plain CSS, no build step, no external fonts or CDNs.
- **Class names are an API.** All v1 classes still work (see mapping below).
- Light and dark via `prefers-color-scheme`. `data-theme="dark|light"` forces either on any subtree.
- WCAG AA, visible focus, keyboard-usable. Layouts must survive long AI-generated names and empty data.

## Content fundamentals
- **Say less.** One line beats a paragraph. No onboarding prose, no "Welcome to…". The owner hates bloated AI interfaces.
- Sentence case everywhere. Buttons are verbs: *Authorize*, *Build it*, *Try again*, *Not now*.
- Address the owner as "you". The platform doesn't speak as "I" or "we". Intake is the only conversational surface.
- Machine names stay literal and in mono: `record_run@1`, `running-log`. Human names in sans: Running Log.
- Status is a word, not a sentence: *needs you*, *failed*, *live*, *v3*.
- No emoji. No exclamation marks.

## Visual foundations
- **Colour.** Ink background (`--bg` oklch 0.17, cool). Surfaces are translucent white over it (glass), with three text levels. A single accent, lime `--accent`, used as a **fill** (primary button, live dot, progress). Accent-coloured text uses `--accent-ink`, which darkens in light mode. Status: ok/warn/danger/info, each with a `-soft` fill. Charts: `--c1…--c8`, ordered for stacking, with lime first.
- **Type.** System sans (SF Pro on Mac), weights 450/550/650, tight tracking (−0.02em) at 24px and above. Mono (`ui-monospace`/SF Mono) for op names, IDs, logs, table headers, stat labels and eyebrows: 11px caps at +0.06em. Scale: 11/12/13/15/18/24/32/44.
- **Space.** 4px base, s1–s8 (4…64). Pages max out at 960px. The drawer grid uses 72px tiles.
- **Shape.** Pixels (dots, glyph cells, progress blocks) get 1–2px corners and are always square, never round. UI corners are soft: inputs and buttons 8, cards 18, dialogs 24, app icons 28% of their size.
- **Glass.** `.card`, `.glass` and app icons use `backdrop-filter: blur(24px) saturate(1.4)` over translucent surfaces with a 1px light edge. Overlays (menu, dialog, toast) use stronger glass (`--surface-overlay`, `--blur-strong`) with `--shadow-lg`. Every glass surface has a 1px top highlight (`--hl`). Glass needs something behind it, so full screens sit on a `.wallpaper`: 3–5 huge, heavily blurred squares tinted with the owner's capability hues. Not a gradient: soft pixels.
- **Glow.** Dark mode only, and only on *live* things: the live dot, the live progress block, the active step.
- **Backgrounds.** Ink plus `.wallpaper` (soft pixels). No linear or radial gradients. The **ASCII field** (`.ascii-field`) is Hewn's mark: the H's thirteen chrome pixels run together into one pixel and part again in a 26 s loop, drawn as braille dots by `packages/ui/src/ascii.js` (`hewnAscii`). On a dark page it takes the chrome's own colours; on a light page it is `--accent-ink`. It sits at 80% opacity and appears only on moment screens: first run/login, intake (new capability) and the live build. Never behind tables, forms or logs. With reduced motion it rests on the logo seen square on.
- **Motion means work.** Only something in progress pulses.
- **Motion.** 160ms `cubic-bezier(.2,.7,.2,1)` for hover and focus; buttons scale to 0.98 when pressed. Live things pulse in opacity. No bounces, no slide-ins.
- **Hover/press.** Hover raises a surface one step (`surface-2` → `surface-3`). Primary buttons brighten 6%. Links go from accent-ink to text.
- **Focus.** A 2px `--accent-ink` outline at a 2px offset. Inputs get an accent border plus a 3px soft ring.

## Iconography
- **App icons:** a 5×5 pixel glyph (`viewBox="0 0 5 5"`, whole-unit `<rect>`s, `fill="currentColor"`, `shape-rendering="crispEdges"`) on `.app-icon` with `style="--hue:N"`. The tile and glyph colours derive from `--hue` plus mode tokens, so builders choose only a hue. Fallback: a 2-letter mono monogram on the same tile. Examples are in `design/hewn/glyphs/examples/`.
- **Builder rules:** 7–17 lit cells, one idea per glyph, readable at 28px, no anti-aliasing, no colour inside the SVG.
- **No UI icon set.** Where an icon is needed, Hewn's own 5×5 glyphs on grey tiles (`design/hewn/glyphs/hewn/`, drawn from `packages/host-workerd/web/app/glyphs.js`). Otherwise words and pixel dots. Unicode is allowed sparingly (‹ ↗ ⌕).
- **Colour is for tools.** Hewn's own actions and pages, and agents or providers with black-and-white logos, use grey tiles (saturation 0). A tool can be set to 0 too (a black-and-white brand).
- **Saturation** (`--s` on `.app-icon`, 0–1.5, default 1): tile and glyph chroma scale with it; below 0.25 the glyph mixes to `--text`, so 0 is ink on grey. Set in `capability.json` as `saturation` (ABI 2.4), 0–150. Also drives `.wallpaper i` and `.app-icon.building`.
- Glyphs render as separate pixels (`svg.glyph`, `viewBox="-0.2 -0.2 5.2 5.2"`, 0.8 cells): ~60% of the tile, square pixels under 56px.
- **Logos** for agents and providers: `.icon-mask.logo` on a grey tile, from `packages/host-workerd/web/logos/` (third-party marks, used nominatively; see `SOURCES.md` there). Monogram when there's none.
- **Brand mark:** the flagged H (`##..#/.#..#/.####/.#..#/.#..#`), dark pixels on a lime tile with a 28% radius: `packages/host-workerd/web/hewn-mark.svg`, plus `hewn-glyph.svg` (currentColor). Lock-up: mark + "Hewn" in sans 650, tight tracking. In dark mode the tile carries `--glow`.
- The ASCII field is the same H, in chrome.

## v1 → v2 class mapping
All v1 names are kept. Changes:
- `a`, `.pill.accent` and `button.link` now use `--accent-ink`. Capability UIs that used `color: var(--accent)` for text should switch to `--accent-ink`.
- From `app.css` into `ui.css`: `.menu`/`.menu-item`, `.dialog` (now also bare `<dialog>`), `.thread`. `.msg.user`/`.msg.intake` → `.bubble.me`/`.bubble.them`. `pre.logs` → `.log`. `.badge` → `.app-icon .badge`.
- New: `.display`, `.eyebrow`, `.faint`, `.glass`, `.card.flat`, `.notice.info`, `.pill.info`, `.pill.with-dot`, `.dot(.live|.ok|.warn|.danger)`, `button.ghost|.sm|.lg|.icon-only|.danger.solid`, `.field .hint`, `label.check`, `.actions`, `.toast(-region)`, `.empty`, `.skeleton`, `.app-icon(.sm|.md|.lg|.add)`, `.steps > .step(.done|.live|.fail|.todo)`, `.blocks > i(.on|.live)`, `.ascii-field`, `.chart .line`, `.wallpaper`, `.glass-bar`, `.list`, `.chip`, `input.switch`, `.stepper`, `.setting`, `.app-icon.building` (+ glyph fill progress), `.app-icon.brand`, `.cap-ref`, `.app-icon .more`, `.palette-btn`/`dialog.palette`, `.bubble.typing` (three dots), `.bubble.md`, `.icon-mask.logo`, `.range-mark`. `[hidden]` wins over a component's display.
- Tokens added: `--surface-solid`, `--surface-3`, `--border-strong`, `--text-3`, `--accent-ink`, `--info(-soft)`, `--bg-2`, `--fs-2xs`, `--fs-3xl`, `--s8`, `--radius-xs/xl/pill`, `--blur`, `--ease`, `--dur`, `--shadow-lg`, `--glow`, `--scrim`, `--log-bg/text`.
- Since then, `.palette-btn`/`dialog.palette`, the typing dots of `.bubble.typing` and `.icon-mask.logo` have moved to the web client's `app.css`. `ui.css` keeps a pulsing `.bubble.typing`.

## Index
- `packages/ui/src/ui.css`: the shippable stylesheet (tokens + components)
- `packages/ui/src/chart.js`: `barChart` (v1 API), `lineChart` and `barAxis`
- `packages/ui/src/ascii.js`: the ASCII field (`hewnAscii`)
- `packages/host-workerd/web/app.css`: the web client's layout, on top of ui.css
- `packages/host-workerd/web/logos/`: agent and provider marks + `SOURCES.md`
- `packages/host-workerd/web/`: hewn-mark.svg, hewn-glyph.svg
- `design/hewn/DESIGN-SYSTEM.md`: the system, with what was added in each design pass
- `design/hewn/cards/guidelines/*.card.html`: foundation specimens
- `design/hewn/cards/components/*/`: CSS-class component specimens
- `design/hewn/glyphs/examples/`: example tool glyphs; `design/hewn/glyphs/hewn/`: Hewn's own 18 glyphs
- `design/hewn/handoff-v3/reference/ui_kits/web/`: reference markup for AppIcon (pixel-glyph tile), CapRef (icon + tool name), TopBar, HomeBoard

## Patterns
- **Capability references** always render as icon + name (`.cap-ref`), never bare text.
- **Building** capabilities are not openable: the tile desaturates; the glyph lights up pixel by pixel; the label reads the milestone (*Writing code*, *Testing 4/6*). No percentage, no progress bars: milestones only. A tap opens the build screen.
- **Change is a core action**: Info leads with a "Change it" composer; opened capabilities show a Change… button in their bar; no-UI capabilities show a quiet "Just forms for now · Get a custom screen for it ›" at the foot of the Run view.

- **Command palette** (⌘K, "/"): `.palette-btn` in the top bar; `dialog.palette` searches tools (Open; Change… and Info when you type), connections, actions (Do) and places (Go to). Actions and places carry Hewn's own glyphs on 24px grey tiles.
- **Sample data only in screenshots.** Screenshots never show a real person's data.
