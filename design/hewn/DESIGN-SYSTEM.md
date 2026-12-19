# Hewn design system — "Signal"

Hewn is a personal capability platform that runs on the owner's own machine. A *capability* is a small, durable piece of software (Running Log, Reading List, Habits, Weekly Review). It has typed operations, private data and an optional UI. AI agents (Claude Code, Codex) call capabilities over MCP, and the owner uses them through the web client. New capabilities come from plain-language requests: intake chat → spec → builder → validation → owner authorization.

Source: GitHub `hewntools/hewn` (main). See `packages/ui/src/ui.css` (the stylesheet), `packages/host-workerd/web/app/` and `web/app.css` (the web client), `packages/host-workerd/web/logos/`.

**Jobs.** Hewn has two: **Builds tools** (talks the request through and builds it; one agent, one model and effort) and **Thinks inside tools** (a model provider's API, with your key).

**Direction:** dark smoked glass, a leaf-green signal accent, pixel glyphs, and a mono typeface for machine output. It should feel like a phone home screen for your own software: calm by default, alive only when something is being made.

## Hard constraints (from the brief)
- One stylesheet, `packages/ui/src/ui.css`, is served at `/_platform/ui.css` to the web client and to every capability UI. Plain CSS, no build step, no external fonts or CDNs.
- **Class names are an API.** All v1 classes still work (see mapping below).
- Light and dark via `prefers-color-scheme`. `data-theme="dark|light"` forces either on any subtree.
- WCAG AA, visible focus, keyboard-usable. Layouts must survive long AI-generated names and empty data.

## Criteria
What a change to anything built on `ui.css` is judged by. The design system steward judges its own screenshots of the change against them ([`steward/SKILL.md`](steward/SKILL.md)). The hard constraints and content fundamentals above count too. These are the maintainer's standing rulings; only the maintainer changes them.

**Every screen**
- **Long names and empty data.** A long name wraps or ends in an ellipsis inside its own box. It never runs past the screen's edge or under another control. An empty list or section says so in one line (`.empty`, or a muted line), not a blank space.
- **A phone and a desktop, light and dark.** A screen works at 390 px wide as well as at 1280. Nothing runs off the right edge. A choice too wide to sit beside its words goes under them.
- **Placement is the design passes'.** A change doesn't move existing controls or rearrange a page on its own. Something new (an element, a screen pattern, a layout) goes through the steward's fit check first, and the maintainer picks it.
- **One dot and one time per entry.** An opened row's detail sits under the row's own line, from the text's edge. Its sub-items get no dot, a time only when it differs from the row's, and durations in one right-aligned column.
- **Motion means work** (Visual foundations, below): only something in progress pulses.

**Words**
- The web client never names a CLI command. It says where to click ("Settings › Data › Deleted tools"). When something can only be done in a terminal, it prints the exact command, ready to copy.
- A hosted Hewn's pages don't say "your host" or "the host's": there is one host, so it is implied. They say what the owner gets.

**Actions**
- A problem shown to the owner comes with a way to act on it, in the same place: a `file:line` opens the code browser at that line, and "Ask builder to fix" is there.
- Whatever starts a build on an existing tool opens the Change drawer (a drawer mode and a proposal card), never a sheet of its own. The exception is the whole class of quick changes to the manifest alone, with no builder and nothing to describe. A tool's model or tier is one, wherever it's picked: Info's tier menu, its Replace… sheet, Authorize, Settings › Models, the Inbox. Allow on a site the tool tried and Hewn blocked is another. Such a change is started where it's chosen (picking it, or its one confirm), and its new version is waited for there or on its build page (maintainer, 2026-12-14).
- Text Hewn writes only fills the Change drawer's box. The owner sends it. Nothing Hewn wrote is sent, and no build starts, without the owner's press.

**Taste** (raised as findings; a check doesn't fail on these alone)
- **Neutral, untinted page backgrounds.** The page's own background carries no hue: ink in dark, near-white in light. Colour lives in the parts: the wallpaper's soft pixels, icons, data and accents.
- **Big visuals over label:value forms.** Where a value can be shown (a chart, a big number, a picture), show it, rather than a row of labels and values.

**Remit**
- Everything built on `ui.css`, not the UIs of tools that builders make. The design system isn't changed to cover what a builder's UI gets wrong; that is the builder's to fix.

## Content fundamentals
- **Say less.** One line beats a paragraph. No onboarding prose, no "Welcome to…". The owner hates bloated AI interfaces.
- Sentence case everywhere. Buttons are verbs: *Authorize*, *Build it*, *Try again*, *Not now*.
- Address the owner as "you". The platform doesn't speak as "I" or "we". Intake is the only conversational surface.
- Machine names stay literal and in mono: `record_run@1`, `running-log`. Human names in sans: Running Log.
- Status is a word, not a sentence: *needs you*, *failed*, *live*, *v3*.
- No emoji. No exclamation marks.

## Visual foundations
- **Colour.** Ink background (`--bg` oklch 0.17, cool). Surfaces are translucent white over it (glass), with three text levels. A single accent, leaf green `--accent`, used as a **fill** (primary button, live dot, progress). Accent-coloured text uses `--accent-ink`, which darkens in light mode. Status: ok/warn/danger/info, each with a `-soft` fill. Charts: `--c1…--c8`, ordered for stacking, with leaf green first.
- **Type.** System sans (SF Pro on Mac), weights 450/550/650, tight tracking (−0.02em) at 24px and above. Mono (`ui-monospace`/SF Mono) for op names, IDs, logs, table headers, stat labels and eyebrows: 11px caps at +0.06em. Scale: 11/12/13/15/18/24/32/44.
- **Space.** 4px base, s1–s8 (4…64). Pages max out at 960px. The drawer grid uses 72px tiles.
- **Shape.** Pixels (dots, glyph cells, progress blocks) get 1–2px corners and are always square, never round. UI corners are soft: inputs and buttons 8, cards 18, dialogs 24, app icons 28% of their size.
- **Glass.** `.card`, `.glass` and app icons use `backdrop-filter: blur(24px) saturate(1.4)` over translucent surfaces with a 1px light edge. Overlays (menu, dialog, toast) use stronger glass (`--surface-overlay`, `--blur-strong`) with `--shadow-lg`. Every glass surface has a 1px top highlight (`--hl`). Glass needs something behind it, so full screens sit on a `.wallpaper`: 3–5 huge, heavily blurred squares tinted with the owner's capability hues. Not a gradient: soft pixels.
- **Glow.** Dark mode only, and only on *live* things: the live dot, the live progress block, the active step. The mark's faint per-character glow (see Backgrounds) is the one exception: it lives with the mark, on moment screens. The loader's pixels glow as live things do, through `--glow-tint`: a glow's colour for a shape that is not a box, set in dark mode and unset in light, where a declaration that uses it falls away.
- **Backgrounds.** Ink plus `.wallpaper` (soft pixels). No linear or radial gradients. The **ASCII field** (`.ascii-field`) is Hewn's mark: the H's thirteen chrome pixels run together into one pixel and part again in a 26 s loop. `packages/ui/src/ascii.js` draws it live on the GPU, 30 frames a second, as the dots of braille characters, each dot a small square on an even grid. On a dark page it takes the chrome's own colours, with a faint glow behind each character; on a light page it is `--accent-ink`, fainter where the metal is darker. It sits at 80% opacity, 90% on the first run and sign-in. It appears only on moment screens: first run/login, intake (new capability) and the live build. Never behind tables, forms or logs. With reduced motion it rests on the logo seen square on; without WebGL 2 the H stands still. `design/hewn/mark-preview.html` puts its looks side by side.
- **Motion means work.** Only something in progress pulses.
- **Motion.** 160ms `cubic-bezier(.2,.7,.2,1)` for hover and focus; buttons scale to 0.98 when pressed. Live things pulse in opacity. No bounces, no slide-ins. The loader is the one exception, as the maintainer picked it: its pixels run together, turn and part, as the mark's do.
- **Hover/press.** Hover raises a surface one step (`surface-2` → `surface-3`). Primary buttons brighten 6%. Links go from accent-ink to text.
- **Focus.** A 2px `--accent-ink` outline at a 2px offset. Inputs get an accent border plus a 3px soft ring.

## Iconography
- **App icons:** a 5×5 pixel glyph (`viewBox="0 0 5 5"`, whole-unit `<rect>`s, `fill="currentColor"`, `shape-rendering="crispEdges"`) on `.app-icon` with `style="--hue:N"`. The tile and glyph colours derive from `--hue` plus mode tokens, so builders choose only a hue. Fallback: a 2-letter mono monogram on the same tile. Examples are in `design/hewn/glyphs/examples/`.
- **Builder rules:** 7–17 lit cells, one idea per glyph, readable at 28px, no anti-aliasing, no colour inside the SVG.
- **No UI icon set.** Where an icon is needed, Hewn's own 5×5 glyphs on grey tiles (`design/hewn/glyphs/hewn/`, drawn from `packages/host-workerd/web/app/glyphs.js`). Otherwise words and pixel dots. Unicode is allowed sparingly (‹ ↗ ⌕).
- **Colour is for tools.** Hewn's own actions and pages, and agents or providers with black-and-white logos, use grey tiles (saturation 0). A tool can be set to 0 too (a black-and-white brand).
- **Saturation** (`--s` on `.app-icon`, 0–1.5, default 1): tile and glyph chroma scale with it; below 0.25 the glyph mixes to `--text`, so 0 is ink on grey. Set in `capability.json` as `saturation` (ABI 2.4), 0–150. Also drives `.wallpaper i` and `.app-icon.building`.
- Glyphs render as separate pixels (`svg.glyph`, `viewBox="-0.2 -0.2 5.2 5.2"`, 0.8 cells): ~60% of the tile, square pixels under 56px. One glyph is drawn another way: the way into Edit Home's, 19 px on no tile, is `viewBox="0 0 4.75 4.75"` with 0.75 cells, so its pixels are 3 px with 1 px between (see [Edit Home](#edit-home-269-270-272)).
- **Logos** for agents and providers: `.icon-mask.logo` on a grey tile, from `packages/host-workerd/web/logos/` (third-party marks, used nominatively; see `SOURCES.md` there). Monogram when there's none.
- **Brand mark (the flagged H):** a dark 5×5 pixel H with a flag on its left stem (`##..#/.#..#/.####/.#..#/.#..#`) on a leaf-green tile with a 28% radius, light at the top left and deeper at the bottom right (`--accent-grad`): `packages/host-workerd/web/hewn-mark.svg`, plus `hewn-glyph.svg` (currentColor). Lock-up: mark + "Hewn" in sans 650, tight tracking. In dark mode the tile carries `--glow`.
- The ASCII field is the same H, in chrome.

## v1 → v2 class mapping
All v1 names are kept. Changes:
- `a`, `.pill.accent` and `button.link` now use `--accent-ink`. Capability UIs that used `color: var(--accent)` for text should switch to `--accent-ink`.
- From `app.css` into `ui.css`: `.menu`/`.menu-item`, `.dialog` (now also bare `<dialog>`), `.thread`. `.msg.user`/`.msg.intake` → `.bubble.me`/`.bubble.them`. `pre.logs` → `.log`. `.badge` → `.app-icon .badge`.
- New: `.display`, `.eyebrow`, `.faint`, `.glass`, `.card.flat`, `.notice.info`, `.pill.info`, `.pill.with-dot`, `.dot(.live|.ok|.warn|.danger)`, `button.ghost|.sm|.lg|.icon-only|.danger.solid`, `.field .hint`, `label.check`, `.actions`, `.toast(-region)`, `.empty`, `.skeleton`, `.app-icon(.sm|.md|.lg|.add)`, `.steps > .step(.done|.live|.fail|.todo)`, `.blocks > i(.on|.live)`, `.ascii-field`, `.chart .line`, `.wallpaper`, `.glass-bar`, `.list`, `.chip`, `input.switch`, `.stepper`, `.setting`, `.app-icon.building` (+ glyph fill progress), `.app-icon.brand`, `.cap-ref`, `.app-icon .more`, `.palette-btn`/`dialog.palette`, `.bubble.typing` (three dots), `.bubble.md`, `.icon-mask.logo`, `.range-mark`. `[hidden]` wins over a component's display.
- Tokens added: `--surface-solid`, `--surface-3`, `--border-strong`, `--text-3`, `--accent-ink`, `--info(-soft)`, `--bg-2`, `--fs-2xs`, `--fs-3xl`, `--s8`, `--radius-xs/xl/pill`, `--blur`, `--ease`, `--dur`, `--shadow-lg`, `--glow`, `--scrim`, `--log-bg/text`.
- Since then, `.palette-btn`/`dialog.palette` have moved to `parts.css`, and the typing dots of `.bubble.typing` and `.icon-mask.logo` to the web client's `app.css`. `ui.css` keeps a pulsing `.bubble.typing`.

## The web client's own classes (`app.css`)
`packages/host-workerd/web/app.css` is the web client's layout and the parts of its own screens: the top bar, Home's grid, the pages' columns, the sheets, the build and Info pages. It carries about 290 class names; about 225 are its own, and the rest place or adjust a `ui.css` component inside one screen. Its parts another screen can use moved into `parts.css` ([Parts from the web client](#parts-from-the-web-client)). The rules for it:
- **Tokens only**, the rule the file is moving to: no colour, radius or font of its own, every value from a `ui.css` token. Today's exceptions are the drift test's `LAYOUT_DRIFT` list (`test/design-system.test.ts`); a change adds none, and the list only shrinks.
- **Its own parts stay its own.** A part only the web client uses lives here. A part a second product or a tool needs moves into the design system (`parts.css`), named in this doc.
- **It places a `ui.css` component, it doesn't redraw it.** Margins, width, grid placement and order are fine. A component that needs to look different everywhere changes in `ui.css`.
- **What stays here, and why:**
  - *One screen's own:* the top bar, Home's grid and tiles, the first run, Hewn's tools, Info, a version's pages, Settings' rows, sign-in, Try it, the drawer's placement; on the build page `.look-shots` (its screenshots side by side), `.look-play` (its Try it tile), `.spec-step` (the agreed spec, opening in place); on the review, `.finding-title`; in the sign-in sheet, `.code-input` (the code, big and spaced).
  - *The loader's, on more than one screen:* `.wait-center` (its place where it stands alone: the middle of the window while Hewn opens, the middle of a tool's screen while its frame loads) and `.wait-status` (a waiting button's words for a screen reader, out of sight, one per sheet or page).
  - *A `ui.css` component drawn differently in the web client*, where only its own classes say so: the typing dots (`.bubble.typing > i`), `.dialog` as a column with its actions at the end, `.actions.between`, the top bar's links and buttons (`.glass-bar > a`, `> button`: their font, hover and `[aria-pressed]`), `.notice > span` (a notice's text wraps anywhere) and `.new-tool-note > span .cap-ref` (the tool a change needs, named in its note's sentence, is inline text, so its name sits on the line and a long one wraps with the words around it), `.blocks.warn i.on` (amber blocks), `.app-icon .icon-mask.logo` (a brand mark's size on its tile), the Inbox's `a.inbox-row`, `.inbox-row.link` and `.inbox-btn svg.glyph`, a `.list` row's chevron (`.list.activity > li::after`, and turning on `[aria-expanded="true"]`), and `.list > li.soon`, `.list-more`, `.with-command`. Their home is `ui.css`, as a component that looks different everywhere changes there; but `ui.css` is at the builders' cap and every tool reads it, and in `parts.css` they would make a page with both sheets draw `ui.css`'s own components differently from a page with `ui.css` alone. Which way is the maintainer's call.

## Index
- `packages/ui/src/ui.css`: the shippable stylesheet (tokens + components)
- `packages/ui/src/parts.css`: the web client's parts another screen can use, served at `/_platform/parts.css`, loaded after `ui.css` ([Parts from the web client](#parts-from-the-web-client))
- `packages/ui/src/chart.js`: `barChart` (v1 API), `lineChart` and `barAxis`
- `packages/ui/src/ascii.js`: the ASCII field (`hewnAscii`)
- `packages/host-workerd/web/app.css`: the web client's layout and its own screens' parts, on top of ui.css ([its rules](#the-web-clients-own-classes-appcss))
- `packages/host-workerd/web/logos/`: agent and provider marks + `SOURCES.md`
- `design/hewn/gallery.html`: every card in one page, dark and light, at a desktop or a phone width (serve the repo root over HTTP). `test/design-system.test.ts` checks that every class in `ui.css` and `parts.css` is named in this doc and shown on a card, that `parts.css` takes its values from the tokens, that the layout file `app.css` has no raw colours, radii or font sizes or families; its lists of today's gaps only shrink.
- `design/hewn/cards/guidelines/*.card.html`: foundation specimens
- `design/hewn/cards/components/*/`: component specimens (CSS-class components; no React, by product constraint). The cards load the repo's own `ui.css` and `parts.css`, and `app.css` only where a class they show lives there (the cards of `parts.css` don't, so they show it stands alone). Serve the repo root over HTTP to open them: the charts card loads `chart.js` as a module.
- `design/hewn/glyphs/examples/`: example tool glyphs; `design/hewn/glyphs/hewn/`: Hewn's own glyphs, as `packages/host-workerd/web/app/glyphs.js` draws them
- `design/hewn/skill/`: the design skill (`SKILL.md`) and what it adds (`readme.md`)
- `design/hewn/steward/SKILL.md`: the design system steward's skill: the fit check on a plan, and the check of a change from its own screenshots
- `test/e2e/design-shots.ts`: the steward's screenshots of the web client, light and dark, desktop and phone, with empty data and with long names
- `design/hewn/handoff-v3/reference/ui_kits/web/`: reference markup for AppIcon (pixel-glyph tile), CapRef (icon + tool name), TopBar, HomeBoard

## Patterns
- **Capability references** always render as icon + name (`.cap-ref`), never bare text.
- **Building** capabilities are not openable: the tile desaturates and the glyph lights up pixel by pixel; the label reads the milestone (*Writing code*, *Testing 4/6*). No percentage, no progress bars: milestones only. A tap opens the build screen.
- **Change is a core action**: Info leads with a "Change it" composer; opened capabilities show a Change… button in their bar; no-UI capabilities show a quiet "Just forms for now · Get a custom screen for it ›" at the foot of the Run view.
- **Command palette** (⌘K, "/"): `.palette-btn` in the top bar; `dialog.palette` searches tools (Open; Change… and Info when you type), connections, actions (Do) and places (Go to). Actions and places carry Hewn's own glyphs on 24px grey tiles.
- **Sample data only in screenshots.** Screenshots never show a real person's data.

## Additions after the handoff (implemented in `packages/ui/src/ui.css`)
Added while building the web client, for things the drop-in didn't cover. Tokens only.
- `.app-icon .icon-img` (owner image filling the tile), `.app-icon .icon-mask` (the builder's `ui/icon.svg` as a CSS mask, so it takes the glyph colour). (`.app-icon .icon-emoji` was removed in pass 2.)
- Building fill: `.app-icon svg rect.unlit` (22% glyph colour) and `.app-icon .faded` (opacity .35 for mask and monogram icons).
- `.side-list`: vertical list of selectable rows (`button[aria-pressed]`), with `.side-foot` at the bottom. Used for operations in the Run view.
- `.composer-card`: the prominent "Change it" composer (accent-soft border and 4px ring), with `.eyebrow.accent` and `input.bare`.
- `.quote`: a quoted note on `--surface-2` (agent requests in the grants sheet).
- `.chip.plain`: a chip without an icon (filters). `.chip` also resets button styles so it works on `<button>`.
- `.glyph-editor`: 5×5 grid of `button[aria-pressed]` toggles for drawing a glyph (Set icon). `input[type=range].hue-range` for the tile hue.
- `.app-icon svg.glyph`: a glyph drawn by the web client as separate pixels (cell 0.8, gap 0.2 of the pitch, `viewBox="0 0 4.8 4.8"`), 60% of the tile. Builder files stay whole-unit rects; the gap is added when drawing.
- `::selection` is stronger than the drop-in's (`--accent-ink` at 35%), and inverted on accent fills, so selected text is visible everywhere. `.cap-ref > .app-icon` stays a centred grid (the drop-in's `.cap-ref > *` made it flex, pulling glyphs left).

## Pass 2 (`design/hewn/handoff-v2/`, built 2026-10-18)
A delta over pass 1 for the flows added since (widgets, building several tools, connections, models, schedules, remote access), plus two dogfood fixes. The frames (F–P) are in the handoff's `Hewn Screens v2.dc.html` and `UX Flows.dc.html` (turn 2).

### Attention: the Inbox, and one banner
- **One place for "needs you":** `button.inbox-btn` (a 5×5 bell glyph, `..#../.###./.###./#####/..#..`) right of the nav, with `.inbox-count` (amber, `.danger` when anything is red). It opens `.inbox-panel`: a `.segmented` Needs you · N / Activity, "All activity ›", then `.inbox-row`s (status dot, 36px tool icon, title + sub-line, one button), Building rows, and Recent. Esc and outside clicks close it; `i` toggles it.
- Needs you holds: pending grants, unresolved failed builds, agents' changes waiting for review, agents waiting for approval, agents' destructive calls, schedule proposals, retired pinned models, model spend at 80% and caps that refuse calls, connections whose health isn't ok. Data: `GET /api/inbox` (`?recent=1` adds the last Activity rows).
- Gone: the builds chip, the dot on Agents, notices above Home's grid, the 15 s schedule toast. Tile badges stay.
- **The one exception:** an agent's destructive call blocks that agent, so `.toast.blocking-banner` ("Codex is waiting for you · Review") shows on every page while one is pending.

### Four dialog patterns (kit.js)
Same `<dialog class="dialog">`, widths 440 or 520, primary bottom-right.
- **Request** (`requestSheet`): 44–48px icon + "X wants to…" + `.small.faint` "Requested by …", an optional `.quote`, a `.list` of rows with a kind pill, then decline / accept. Grants, a new agent, an agent's destructive call (`danger solid` "Allow once"), a schedule proposal, a model grant.
- **Picker** (`pickerSheet`): one of a list of radio rows. Builder, intake, a tool's model, a tier, the icon.
- **Form** (`formSheet`, `sheetSteps` for `.sheet-steps` pills): cap, schedules, connection settings, sign-in, a key, a connection.
- **Confirm** (`confirmDialog`): title, one line, Cancel + action. Delete forever keeps type-the-name.

### Tools by name, and their icons
- Every tool name in the UI has its icon (`capRef` inline, `chip` for filters and "used by"), toasts excepted.
- Icon proportions: the glyph centred at about 56% of the tile at every size; pixels are square under 56px (no `rx`); on 20–28px icons the pixels don't touch the edge. The widget corner icon (`.jw-mark`) is 20px, 10px from the top and right, `line-height: 0`.
- **No emoji icons.** Set icon is Draw (5×5 `.glyph-editor`) or Image, a hue, Use default. The manifest's `icon` field is still accepted but not shown.

### Home
- **First run** is one moment screen (F1): "Make your own tools.", agents on this machine, who works for Hewn (chosen by the owner, never automatically), then Make something (disabled until a builder is chosen). It shows until a tool exists.
- **Edit Home** (F4): right-click empty space, `e`, or the tile menu. `.home-grid.editing` wiggles (±0.6°, 0.34 s; a dashed outline with reduced motion), `.edit-x` hides a tool from Home (it stays in search) or removes a widget, `.size-tag` cycles a widget's sizes. "+ Add widget" opens a Form that only adds (F5). Widget menus have no size items.
- Stale widgets show `.jw-stale-note` ("2 h ago", amber dot) instead of a "!".

### Change while you use it: the drawer
Every Change… opens the tool with `.with-drawer > .drawer-main + .drawer` (400px; a bottom sheet under 860px): `.drawer-head` (eyebrow "Change" + the tool), `.drawer-body` with the intake, then the build (steps and log), then `.notice.ok` "vN is ready" with Reload and Undo. A tool without a UI gets the Run view on the left. Routes: `#/app/:id?change=1`, `#/run/:id?change=1`; `#/change/:id` and `#/widgets/:id` redirect there.

### Proposals and builds
- One `proposalCard` for every reply that proposes something (a tool, a change, ideas, widgets, a schedule, a connection): eyebrow "Proposal · N tools", a row per item (tick box when several, 40px icon, name, purpose, summary pills), ▸ for details on `--surface-2`. A revised proposal collapses the earlier one to one line.
- **No progress bars, milestones only:** `.milestones` pills `spec ✓` `code ✓` `tests 4/6` `you`, or `waiting`. Builds live in Activity (`#/activity?view=builds`).
- **The log stays:** collapsed under "Show log" when a build succeeds, open when it fails.

### Settings sections
`.settings-layout` with a left `.side-list`: General (appearance, time zone, sandbox) · AI (the three jobs, Models) · Remote access · Data (warns when backups share a disk with the data) · About (version, data format, ABI, upgrade).

### Agents, jobs and models
| Job (owner-facing) | Internal | Runs on | Paid by |
|---|---|---|---|
| Writes the spec | intake | an agent CLI on this machine | your subscription |
| Builds tools | builder | an agent CLI on this machine | your subscription |
| Thinks inside tools | model port | provider API | your API key, metered |

Agents (inbound MCP) show one row per identity with `.role-chips` ("uses your tools" accent; "builds tools", "writes the spec" link to Settings › AI). "Add…" offers the three ways in. A model is a grant row with a tier select; with no provider, the key goes in the same sheet.

### New classes (`packages/ui/src/ui.css`, from `ui-additions.css`)
`.inbox-btn`, `.inbox-count(.danger)`, `.inbox-panel`, `.inbox-row`, `.blocking-banner`, `.with-drawer`, `.drawer(-main|-head|-body)`, `.home-grid.editing`, `.edit-x`, `.size-tag`, `.jw-mark` (20px corner), `.jw-stale-note`, `.settings-layout`, `.role-chips`, `.milestones`, `.sheet-steps`, `.command-block` (a command or address to copy, on the log surface).

### After the first review (2026-10-18)
- **Command palette:** `.palette-btn` in the top bar (⌘K, "/"), a `dialog.palette` with one search over tools (Open; Change… and Info when you type), connections, actions and places. It replaces Home's search, and finds tools hidden from Home.
- **Logos for agents and providers:** brand marks as `.icon-mask.logo` on the tile (from `packages/host-workerd/web/logos/`, Simple Icons and LobeHub; see its `SOURCES.md`); the monogram when there's none.
- **Motion means work:** only something in progress pulses (a build, the Inbox's `.inbox-building` pixel). "Thinking" in a chat is three bouncing dots (`.bubble.typing > i`), each the accent green (`--accent-ink`) at the top of its bounce and grey (`--text-3`) as it falls.
- Dialogs open with no field focused (and ringed) unless one asks for it.

## Pass 3: Home and widgets (ruled 2026-12, hewn #250)
The maintainer's answers to the design pass on Home and widgets. They are rulings: the work items that build them (hewn #263 to #273) come after, and until each lands the web client shows the older Home described above. Also on the track: #265 (the check draws a tool's own widgets), #267 (a tool's own widget in an agent's chat) and #268 (what a builder is told). The parts are in `parts.css`. Their cards: [Home: sizes](cards/components/home/home-sizes.card.html), [Home: Edit Home](cards/components/home/edit-home.card.html), [Home: folders](cards/components/home/folders.card.html).

### Cells and sizes (#263)
- **One cell on every screen:** 68 × 60 px, with 22 px between columns and 38 px between rows. A tool's icon is 60 px. Columns: 4 on a phone, 8 in a window under 1280 px wide, 12 from 1280, 16 from 1720. Home stays about as wide as it was, and from 8 columns up the count is a multiple of 4, so a widget 4 wide fills a whole part of Home. A window too narrow for 8 columns (they need 698 px inside Home's padding) has as many as fit, never fewer than 4.
- **Four boxes, the same on a phone and a desktop:** 2 × 1 (158 × 60, a one-line strip), 2 × 2 (158 × 158), 4 × 2 (338 × 158), 4 × 4 (338 × 354). A widget its tool draws comes in the ones the tool offers. Nothing is narrower than two cells.
- **A card widget:** `.jw-small` is 2 × 2, `.jw-medium` 4 × 2, `.jw-large` 4 × 4. No card is a strip. A list holds five rows at most and shows the ones that fit its box (`.jw-more` counts the rest), so a large list is not full.
- **A size is shown as its shape, never as a word:** `.size-shape`, a filled box of `--c` by `--r` cells in a field of 4 × 4 (`.lg` is the bigger one, for a row of choices). The words Strip, Small, Medium and Large are for a builder's instructions and for a screen reader (the `aria-label`: "Small, 2 by 2").

### A widget its tool draws (#264, #266)
- **Hewn's tile around the tool's drawing:** `.jw-own`, cut to the tile's corners, with the tile's border and shadow; the frame fills it. The tool's icon sits in its top right corner as on a card widget (`.jw-mark`, 20 px), and the tool keeps that corner free. Ruled, and not built yet: Hewn's check holds a widget that draws anything under the icon, and text, pictures, SVG shapes and small boxes with their own border or background all count. No name.
- **Its background is the tool's to decide.** A tool that paints none sits on Hewn's surface: for that the frame's document declares `color-scheme: light dark`, and with none a dark Home paints the frame's canvas white. Card widgets stay on Hewn's surface.
- **States:** `.jw-own(.loading|.busy|.stale)`. `.loading` shows the tool's icon until the first drawing arrives. On a tap the tapped row dims at once and further taps wait; `.busy` is a line along the top edge, when the tap has run for over half a second. `.stale` dims the drawing after a failed redraw, and `.tile-mark` under the tile says when it last drew (the warn dot and "12 min ago"); its tooltip, a `.tip`, says why, under the pointer and on keyboard focus. On a phone, where nothing hovers, a tap on the mark opens the widget's menu with the same words as its top line, above Refresh and Ask builder to fix this…. A widget that can't be drawn at all is Hewn's own card (`.jw`) in the tile, with a way to act.
- **Refresh stays** in a widget's menu.

### Edit Home (#269, #270, #272)
- **The way in:** `.home-edit`, Hewn's edit glyph in a 36 px button pinned to the window's bottom right corner, faint until the pointer or the keyboard's focus is on it, where its `.tip` names it ("Edit Home · E"). Every older way in stays: right-click on Home, press and hold on a phone, a tile's menu, the palette and `e`.
  - *Its glyph* is a pencil drawing a stroke (`...##`, `..###`, `.###.`, `##...`, `#.###`): the pencil, and to the right of its tip the line it has just drawn. The maintainer picked the shape on 2026-12-18, after asking for an icon that reads as "edit" and for space between its pixels; the picks and what they were picked from are recorded with #383. In the button the pixels stand apart, 3 px each with 1 px between, 19 px in all: an `svg` with `viewBox="0 0 4.75 4.75"` and one `rect` 0.75 wide and high per pixel, at its cell. The palette's Edit Home row draws the same shape, as it draws its other glyphs.
  - *Its strength at rest* is `--text-3` at `opacity: .7`, and that is an exception to the 3:1 that WCAG AA asks of a control's icon, by the maintainer's ruling that the way in is faded (2026-12-18: "opacity .7", shown .7, .8 and .9 where the icon sits, each with what it measures; recorded with #383). At rest it is 2.57:1 on the light ground and 3.15:1 on the dark. Over the soft spot the wallpaper puts in that corner, which Home has from three tools up, it measures down to about 2.3:1 in light mode and 2.8:1 in dark. Why it holds: the icon is at full strength under the pointer and on keyboard focus, `e` opens Edit Home from the keyboard, and every older way in stays. No other control takes this exception.
- **Resizing:** drag `.resize-grip` at the widget's bottom right corner. `.size-tag` holds the widget's `.size-shape`; a tap on it opens `.glass-bar.size-shapes`, a row of the shapes the widget comes in, the one in use pressed. The same `.size-shapes` row is in the widget's `.menu`, above Remove widget; there its buttons are `menuitemradio`s and the one in use is `aria-checked`. The grip is hidden from a screen reader, since the row of shapes is how a keyboard resizes. This replaces the tag that cycled S, M and L.
- **Adding:** the sheet shows every size the widget comes in side by side in a `.size-strip`, with nothing written under them. Each size is a `.size-pick`: its `.size-preview` draws the widget at its real box (`--w` by `--h`) at half size and is `inert` (no taps, no focus, nothing for a screen reader), and the `button` over it is what is pressed; a press shows on the preview, which shrinks a little about its middle. The pressed one is ringed and is what **Add to Home** adds; keyboard focus is the system's ring inside that ring. Where the strip is too narrow it scrolls sideways.
- **The order:** two choices in a `.glass-bar` on Edit Home's bar, **My order** and **A–Z**, the one in use pressed. With A–Z on, widgets stay where they are and the tools sort around them: the tools' icons don't drag, a drag moves a widget, and the bar's hint says so ("Tools are in A–Z order · drag a widget to move it"). A new tool lands in its place in the alphabet. Back on **My order**, the order stays as it is at that moment and the icons drag again. **Changed on 2026-12-18:** with A–Z on, a tool's icon can still be dragged onto a tool or a folder (see Folders).
- **Moving on a phone:** a drag. The tile under the finger is `.tile-lifted`, and `.tile-gap` marks where it will land. Neither takes Edit Home's wiggle, or the dashed outline it has under reduced motion.

### Folders (#271)
The drag, the ways out, the menu's line, A–Z and the badge below are the maintainer's answers of 2026-12-18 to five questions, each put with drawn options; the questions and the answers are recorded with #380.

- A folder holds tools only, and no folder. It is glass: `.app-icon.folder-tile` on Home (an icon's size, its first four tools small, its name under it) and `dialog.folder` when open, a glass panel over Home with the folder's name and its tools on Home's own tiles. It is the same on a phone, where the panel is nearly as wide as the screen. A tap outside the panel, or Esc, closes it, and Home doesn't move.
- In search a folder's name lists its tools, and a tool's row says its folder at the end. The folder itself is not a row.
- **By a drag, in Edit Home:** a tool let go on another tool makes a folder, and one let go on a folder goes into it. The tile under it takes hold only when the dragged tile has been still over its middle for about a quarter of a second. Crossing a tile does nothing, and over a tile's left or right edge, or between tiles, the others make room as for any move. While it holds, a tool shows a folder forming around it and a folder grows a little, each ringed. The new folder sits where the tool was, named "Folder", with its name ready to type.
- **Taking a tool out:** drag it past the open panel's edge (the panel closes, the others make room, and it lands where it is let go), or pick **Move out of folder** in its menu, which puts it on Home after the folder. **This changes the pass:** a folder opens in Edit Home too, since that is where tiles are dragged (the maintainer, 2026-12-18: "A and B", to the drag and the menu).
- **Move to folder…** stays one line in a tool's menu and opens the picker: the folders, then New folder. The menu doesn't list the folders itself (the maintainer: "The context menu is already very long.").
- **With A–Z on,** a tool's icon can still be dragged onto a tool or a folder. **This changes the pass,** which had the tools' icons not drag there (the maintainer, 2026-12-18: "Still draggable"). What follows from A–Z having one order, and is not ruled: that drag only makes or fills a folder. Nothing makes room for the tile, and let go anywhere else it goes back to its place in the alphabet. A folder made there sorts by its name; that is proposed too, and not ruled.
- **A tool that needs the owner:** its folder's tile carries one badge, the most urgent of its tools', the same badge a tool has. In the open folder the tool carries its own, and the Inbox counts it either way.

### The redraw offer (#273)
- A card widget's menu has one more line, under Change…: "Redraw in {tool}'s own look…", with the tool's name. A widget its tool already draws doesn't have the line. It opens the Change drawer with the request in the box: "Redraw the "{widget}" widget in {tool}'s own look: the tool draws it itself, in place of Hewn's card. Keep what it shows, what its buttons do and the sizes it comes in." The owner can change the words, and nothing is sent until the owner presses Send.

**The two tooltips** are one part, `.tip` ([Tooltip](cards/components/tooltip/tooltip.card.html), under [Parts from the web client](#parts-from-the-web-client)): glass, the look the maintainer picked on 2026-12-18 from two drawn light and dark (the pick is recorded with #380). The mark's (#264) sits under the mark and says why the redraw failed; the way in's (#269) sits over the button and names it. Each shows under the pointer and on keyboard focus, and is its control's description for a screen reader, so the control has no `title`. Both are in the web client: the way in's since #269, the mark's since #376.

**Proposed with the rulings and not yet confirmed by the maintainer:** the corner a tool keeps free is 36 × 36 px; Home behind an open folder is dimmed a little and not blurred (the folder's own glass does the blurring), which is what `dialog.folder`'s backdrop draws; the grip shows only on a widget with more than one size, and its spot to touch is at least 36 px; `.home-edit` hides while Edit Home is open; on a phone a tile lifts after a short hold, so a swipe that starts on a tile still scrolls Home; Move earlier and Move later in a tile's menu; in a chat a widget is 4 × 2 unless the agent names a size; with A–Z on, a drag only makes or fills a folder, and a folder made there sorts by its name; the ring on the tile a dragged tool would join is 2 px of `--accent-ink`, 3 px off the icon; a tooltip's details past its glass (12 px text, the small radius, no arrow, 6 px from its control, 280 px wide at most, a 400 ms wait under the pointer, Escape puts it away).

## More classes in `ui.css`
The classes not named above, by part. With the rest of this doc, every class selector in `ui.css` is named here.
- **Page and rows:** `.page` (the 960px column), `.stack` (vertical rhythm), `.row`, `.row.between`, `.grid` (auto-fill cards), `.spacer` (pushes what follows to the end), `.with-icon` (an inline icon beside its text), `.ico` (that icon).
- **Text:** `.mono`, `.muted`, `.error`, `.label` and `.value` (a stat's), `.title` and `.sub` (a row's two lines), `.meta` and `.detail` (a step's).
- **Buttons and fields:** `.btn` (a link that looks like a button), `.primary`, `.field-label`, `.field-hint`, `form.tried` (shows invalid fields after a first try), `textarea.code`/`input.code` (mono input).
- **Data:** `.table-wrap` (a scrolling table on a surface), `td.num`/`th.num`, `dl.kv` (key and value pairs), `.stats` and `.stat` (a row of stat tiles), `.pill.bad` (as `.pill.danger`).
- **Lists:** `.grow` (the part of a `.list` row that takes the width), `.chip .caret` (a chip that opens a menu), `.chip .x` (a chip that removes), `.chip.selected` (as `aria-pressed`).
- **Creation:** `.log .t` (a log line's time), `.log .err` (a failed line), `.wallpaper.dim` (the wallpaper behind a page, quieter).
- **Charts:** `.chart .axis` and `.chart .legend`.
- **App icons:** `.app-icon.brand.mini` (the mark without its glow), `.app-icon.building.waiting` (the builder is at work between milestones: the glyph breathes), `.range-mark.no-mark`.
- **Overlays:** `.toast-region` (where toasts stack).
- **The code browser:** `.code-browser` (files left, the file right), `.code-files` with `.add-n` and `.del-n` (a file's added and removed line counts), `.code-pane`, `.code-head`, `.code-body` (`.code-body.source` for a whole file), `.code-line` (`.del`, `.hunk`, `.hl` for the highlighted line) with `.no` (its number) and `.mark` (its + or −), `.code-empty`.
- **Syntax colours** (the `--code-*` tokens): `.tk-com`, `.tk-str`, `.tk-kw`, `.tk-lit`, `.tk-num`, `.tk-fn`, `.tk-type`, `.tk-prop`, `.tk-attr`, `.tk-tag`.
- **Widgets** (`/_platform/widgets.js` draws them from a view model): `.jw` (the card), `.jw-small`, `.jw-medium`, `.jw-large` (its size), `.jw-t-stat` and `.jw-t-progress` (its template), `.jw-marked` (it has the corner icon), `.jw-has-buttons`, `.jw-title`, `.jw-body`, `.jw-value` (`.jw-value-sm` for a long one), `.jw-unit`, `.jw-caption`, `.jw-empty`, `.jw-text`, `.jw-list`, `.jw-item` with `.jw-item-text`, `.jw-item-title`, `.jw-item-detail` and `.jw-item-value`, `.jw-bar` and `.jw-fill` (progress), `.jw-chart`, `.jw-button` and `.jw-buttons`, `.jw-reveal` (an answer shown in place).
- **Inbox, drawer, Home and Settings:** `.inbox-head` (the panel's top line), `.drawer-grip` (the drawer's edge, which drags; `body.resizing` while it does), `.drawer .spec-card`, `.tile` and `.tile-widget` (Home's cells, which wiggle in `.home-grid.editing`), `.settings-main` (the part beside `.settings-layout`'s list).

## Parts from the web client
`packages/ui/src/parts.css`, served at `/_platform/parts.css` and loaded after `ui.css` (same tokens, same cascade layer). Moved from `app.css` (2026-12) so another screen or product can use them, each looking as it did. Tools don't load it, and their builders never see it. It stands alone on top of `ui.css`: its cards load the two and nothing else. Every selector in it needs one of its own classes, so a page with both sheets draws `ui.css`'s own components as `ui.css` alone does. It is not in `ui.css` because a builder reads `ui.css` whole: its workspace copy (`PLATFORM_UI.css`, without comments) stays under 48 KB, as OpenCode reads 51,200 bytes of a file, and was at 48,023 bytes; these parts would take it to 63,175. Their cards: [Composer](cards/components/composer/composer.card.html), [Choices and rows](cards/components/choices/choices.card.html), [Small parts](cards/components/parts/parts.card.html), [Inbox and side list](cards/components/inbox/inbox.card.html), [Layout helpers](cards/guidelines/layout-helpers.card.html), [Home: sizes](cards/components/home/home-sizes.card.html), [Home: Edit Home](cards/components/home/edit-home.card.html), [Home: folders](cards/components/home/folders.card.html), [Tooltip](cards/components/tooltip/tooltip.card.html), [Build progress](cards/components/steps/steps.card.html) (the numbered steps) and the [Command palette](cards/components/palette/palette.card.html).
- **Helpers:** `.col` (a column, 2px apart), `.grow` (the part of a row that takes the width), `.strong`, `.lead` (a larger first line), `.flush` and `label.field.flush` (no margin), `.actions.flush` (actions with no space above), `.clip` (three lines at most), `.time` (a row's time, right-aligned in 44px), `.wide` (full width), `.center` (text centred), `.pretty` (lines balanced), `.pointer` (where to go or what to type, on amber).
- **Text and layout helpers:** `.row.tight` (a smaller gap), `.row.wrap`, `.row.end` (to the end), `.row.nowrap`, `.row.baseline`; a column with a gap between its parts: `.stack-xs` 4px, `.stack-sm` 8px, `.stack-lg` 12px, `.stack-md` 16px (the names are older than the sizes; the web client uses them all, so they stay); `.self-start`, `.self-center`; `.title-xl` and `.title-lg` (a page's and a section's big title); `.big-figure` (one number); `.clip-1` (one line, cut with …), `.clamp-2` (two lines at most), `.pre-line` (keeps the text's line breaks); `.danger-text`, `.warn-text`.
- **Numbered steps:** `.numbered-steps`, an `ol` of things to do in order, each `li` with its number in a round badge and a `div` holding a short title (`.strong`) and what goes with it: a link, a `.command-block`, a line of what happens. About's card for a bigger update uses it.
- **Sheets:** `.sheet-head` (icon, title and sub-line at a dialog's top, on one line), `.sheet-title`, `.dialog-body` (a dialog's text).
- **A reading:** `.look`, a panel on `--surface-2` with a `.look-head` (glyph tile, `.look-title`, byline, status); `.look.warn` and `.look.ok` mark its verdict on its left edge; `.look.folds` folds it to its head, with `.look-toggle` (Show/Hide) at the head's end.
- **Small parts:** `.btn-glyph` (a pixel glyph inside a button), `.drop-zone` (`.over` while a file is dragged over it), `.code-edit` (code to edit, on the log surface), `.user-code` (a one-time code to type somewhere else), `.chip-divider`, `.inset-block` (a block set in on `--surface-2`), `dialog.lightbox` with `.lightbox-img` (an image, big), `.signed-in` with `.check-mark` (the green tick).
- **Choices:** `fieldset.job`, radio rows `.job-option` (`.unavailable` when it can't be picked); `.model-list` of `.model-row`s (`.current` marks the one in use, `.model-meta` its figures on the right).
- **An opened row:** `.row-detail` under a `.list` row's line, one `.row-detail-item` per thing it holds, each with a `.row-detail-head` (`.detail-failed` when it failed) and a `.row-detail-error`.
- **Side list:** `.side-item` (a page link, `aria-current="page"` for the one shown) and `.side-back` (a way back, at the top).
- **Inbox:** `.inbox-eyebrow`, `.inbox-recent` (its Recent rows, on one line each), `.inbox-building` (the pulsing pixel on the button).
- **Command palette:** `.palette-input`, `.palette-list`, `.palette-group`, `.palette-item` (`.active` for the one Enter opens), `.palette-tail` (a hint at a row's end), `.palette-dot` (a row's grey tile with no icon), `.palette-empty`.
- **Composer:** `.composer` (box and Send in a row), `.composer.boxed` (the message on top, then `.composer-tools` inside the same box: a right-aligned row whose controls go on to a second line where they don't fit on one, each whole and inside the box), `textarea.composer-input`, `.composer.drop` (while a file is dragged over it), `.stop-btn` with `.stop-square`; `.model-chip` (the model: its `.model-name`, ending in … only when the name alone is wider than the row, then the effort in `.faint`; its `.caret` opening `.model-menu`: `.mm-title`, `.mm-row`s with `.model-tick`, `.mm-effort` with `.effort-slider`, `.mm-other`); `.attachments`, each `.attachment` an image or a `.file-chip`, and in the box a 64px `.attachment.tile` (`.attachment-open`, `.attachment-ext`, `.attachment-name`, × to drop it).
- **Tooltip:** `.tip`, a control's words under the pointer and on keyboard focus. It is the element right after its control, with `role="tooltip"` and an `id` that the control's `aria-describedby` names, so a screen reader reads the words as the control's description; the control has no `title`. Glass as a menu (`--surface-overlay`, `--blur-strong`), `--fs-xs`, no arrow, 280 px wide at most and never wider than the window. Under the pointer it shows after 400 ms, on keyboard focus (`:focus-visible`) at once; it stays while the pointer is on the tooltip itself and goes when the pointer and the focus have left. Escape puts it away: the client sets `hidden` on it until both have left. Where it sits is its place's rule: over `.home-edit`, ending at the button's right edge, so it stays inside the window's corner; 6 px under `.tile-mark`, starting at the mark's left edge, or with `.tip.end` ending at the tile's right edge. `.end` is for any tooltip that would otherwise pass the window's right edge, which the client measures: a hidden tooltip keeps its box (it is only `visibility: hidden`), so one that reaches past the edge lets the page scroll sideways with nothing to see. In a narrow window a mark in the middle of Home has room neither way: its tooltip ends at the tile's right edge and the client pulls it back in, to `--s4` from the window's left edge. On keyboard focus the page scrolls the tooltip into view. In a window 640 px wide or narrower the way in's tooltip moves with its button. The pointer's rule holds only where a pointer hovers (`@media (hover: hover)`), so a phone has no tooltip; a touch screen would otherwise keep one open on the last thing tapped. The keyboard's focus shows it everywhere.
- **Disclosure:** `.caret-btn` (turns when `aria-expanded`), `.expandable` (text with its caret).
- **A strip of facts:** `.build-meta`, one `.meta-cell` per fact: `.meta-label`, `.meta-value` (a `.meter` of 5 bars, `.on` up to the level), `.meta-sub`.
- **The loader:** `.loader`, Hewn's glyph moving, for a wait that shows nothing else. A `span` with `role="status"` and `aria-label="Loading"` around two things: an `svg` (`aria-hidden`, `viewBox="-0.2 -0.2 5.2 5.2"`) and `.loader-word` ("Loading…"). The `svg` holds the H's thirteen pixels as `rect`s 0.8 wide and high (`rx` 0.08), in the order a pen draws the H, which is the order the light takes: (0,0) (1,0) (1,1) (1,2) (1,3) (1,4) (2,2) (3,2) (4,0) (4,1) (4,2) (4,3) (4,4). The part reads a pixel's place from its position among the `rect`s, so the order belongs to the markup. `--size` sets the square, 44 px when nothing sets it. The accent green (`--accent-ink`), the glyph alone; a small glow in dark mode (`--glow-tint`), none in light. The pixels keep that rounding at every size, as the drawing the maintainer picked had it: under 1 px below 56 px, where an app icon's pixels are square.
  - *The word* is what a screen reader hears: a status is read by its text, not by its name. It is in every loader that stands alone, out of sight while the H moves. A status that arrives with its text already in it is often not read out, so a place that adds a loader to the page puts the status in empty and sets the word after it, or puts the word into a status that is already there.
  - *The motion* is "the light, then the run", one loop of 3.2 s: the H stands at 30 % while a light steps through its pixels, 70 ms apart, each falling back over 350 ms; the whole H rises to full strength; the pixels run to the middle cell and are one pixel, which grows to two and a half times its size, makes a quarter turn and shrinks; they part; the H dims again. The moves ease in and out, the changes of strength are linear.
  - *One layer of pixels.* The H's strength and a pixel's own flash are two animations that add up (`animation-composition: add`). A browser without that property keeps the H at full strength and only runs it together.
  - *Reduced motion:* the H stands still at full strength. That is its resting state: the dimming belongs to the animation, because the system's general rule only cuts an animation short. The word then shows under the H from 44 px up; in a smaller loader it stays out of sight.
  - *In a button* it is 16 px, takes the button's text colour and has no glow. A button's children are not read as parts of their own, so there the loader is `aria-hidden` with no role, name or word, and the button says that it waits: `aria-busy="true"` and its own words ("Reading the code…"). Neither is read out when it changes, so the place also puts the waiting words into a status that is already on the page, out of sight if it likes, and empties it when the wait ends.
  - *Where it shows:* where nothing else says "wait". The maintainer picked the places on 2026-12-18; #373 records the pick and builds them. Opening Hewn before Home is drawn, 80 px; a tool's screen while its frame loads, 44 px; a button that waits. Skeletons, a building tile and its progress blocks, the live dot, the typing dots, a loading widget's faded icon and the panels that dim say more than a loader does, and stay. So do the bar on top while a page changes and the large mark behind the first-run and build screens.
- **Home's widgets and Edit Home** ([Pass 3](#pass-3-home-and-widgets-ruled-2026-12-hewn-250)): `.size-shape` (`.lg`), `.size-shapes`, `.size-strip`, `.size-pick`, `.size-preview`, `.resize-grip`, `.home-edit`, `.tile-lifted`, `.tile-gap`, `.jw-own(.loading|.busy|.stale)`, `.tile-mark`, `.app-icon.folder-tile`, `dialog.folder`.
- **Raw values they keep** (no token matches them; tokens took the rest; the drift test's `PARTS_DRIFT` list, which only shrinks): radii 14px (`.look`, `.inset-block`), 22px (`.composer.boxed`), 10px (`.palette-item`), 7px (`.palette-dot`), 6px (`.palette-btn kbd`, `.attachment img`, the tile's ×), 4px (`.attachment-name`), 1px (`.inbox-building`, the meter's bars), 50% (the ×); font sizes 20px (`.check-mark`), 16px (the palette button's ⌕ on a phone), 13px (the ×, `.attachment-ext`), 12.5px (`.code-edit`), 10px (`.meta-label`), 9px (`.attachment-name`); the family `ui-monospace, monospace` (`.user-code`, `.pointer`).
