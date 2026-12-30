# Writing and modifying apps

Usually an agent writes your apps ([Building apps](building-tools.md)). This page is what it produces, for when you want to read one, change it, or write one yourself. In the manifest and the ABI, an app is a *capability*.

**The full contract is [`spec/builder-brief.md`](../spec/builder-brief.md).** It's exactly what the builder reads. An agent that writes an app itself works from the Skill [build a Hewn app](building-tools.md#the-skill) ([on GitHub](https://github.com/hewntools/hewn/tree/main/skills/build-a-hewn-app)). In short:

## Layout

```
app.json             the manifest: id, name, purpose, hue, operations, requires, ui
src/index.ts         the implementation (bundled with its npm dependencies)
package.json         optional: npm dependencies (registry versions only; must run in a Workers-like isolate)
migrations/NNN_*.sql the database schema (SQLite), append-only
tests/cases.json     test cases Hewn runs before promoting a version
ui/icon.svg          a 5×5 pixel glyph for Home
ui/index.html        optional: the tool's own UI
ui/look.json         with a UI: its look (palette, type, layout), as the builder recorded it
ui/widgets/NAME.html optional: the layout of a widget the tool draws itself
```

## Operations

```ts
export const operations = {
  "record_run@1": (input: { distanceKm: number }, ctx) => {
    ctx.db.prepare("INSERT INTO runs (distance_km) VALUES (?)").run(input.distanceKm);
    return { ok: true };
  },
};
```

- `ctx.db` is the app's own SQLite database. It's synchronous. Use `ctx.db.transaction(fn)` to group writes.
- `ctx.secrets`, `ctx.call(id, "op@1", input)` (another capability) and `fetch` are available, but only for what the manifest declares under `requires` and you've granted.
- An app isn't ready until every other app it names is installed and allowed. One it names as `"optional": true` (ABI 2.9) it works with but doesn't need: it's ready without it, its calls to it fail until you install and allow it, and you're asked for that once you install it. See [An app it can do without](../spec/tools.md#a-tool-it-can-do-without-since-29).
- Input and output are validated against each operation's JSON Schemas.

## Widgets

A widget shows the app's data on Home and in agents' chats. The manifest declares it, with a read operation behind it. There are two kinds:

- **A widget the app draws** (ABI 2.8), what a builder makes unless you ask for a plain card: the manifest names a layout, `ui/widgets/NAME.html`, with the widget's CSS and a `<template data-size="…">` for each size it offers. It's filled with what the operation returns (`{{title}}`, `{{#books}}…{{/books}}`) and shows on Home in the app's own look. A part of it can take a tap: run one of the app's operations (`data-run`), open the app's page at a place (`data-open`), or show a hidden part (`data-show`). [Taps](../spec/tools.md#a-widget-the-tool-draws-since-28) has the three kinds.
- **A card widget**, for a plain card: the operation returns a view for one of five templates (a number, a list, a chart, progress, text), and the card is drawn from it.

No script an app wrote runs in a widget. An app's drawing shows in a frame where only Hewn's own script runs: values from the data go in as text, and a script, a handler, a link, or an image, font or style sheet from an outside address is left out. Since 2.9, a picture the app stored can show, as a `data:` image in an `<img>` (PNG, JPEG, WebP, GIF or SVG, up to 96 KB a size). [Writing an app](../spec/tools.md#widgets-since-23) has the rules.

Before a version with a widget the app draws goes live, the widget is drawn at every size it offers, in light and in dark, with the app's sample data. The version fails, and the build's log says what to fix, when:

- the layout holds something Hewn leaves out
- content is cut off at a size
- something sits in the top right corner, where the app's icon goes
- a value from the data could become markup
- a tap runs an operation the app lacks, or sends an input the operation doesn't take
- a tap opens the page of an app that has none
- a size holds more than 24 tap targets, a tap opens a place that isn't one, or a tap shows a part whose id the data left empty
- a tap target shows under 36 × 36 px of itself, or has no words
- a tap shows a part the widget doesn't have
- a part of the widget would scroll

A part that a tap shows is drawn too, and held to the same list with it shown.

The picture of these drawings fits the widgets with a little room around them. It shows on the build's page when the build is ready, when it fails, and when it waits for your approval. Each widget in it is captioned with its title and its size, for example "Today, small".

A widget that shows a date is drawn a second time with each date at its widest, so a version that passes today still fits on every other day. Each part of the date becomes the widest of its own form: Wednesday 10 September (22nd with an ordinal ending), or Wed 10 May when written short. A size that doesn't fit then fails, and the log quotes the text. Only dates in English words are found, and a day of the month the widget gets on its own, under a `day` key.

Whether content is cut off or scrolls, whether a tap target is big enough, and whether the corner is free depend on where text ends. They're measured in Arial's widths. On a machine with none of the fonts cut to them, these aren't checked, and the build's log says so ([Troubleshooting](troubleshooting.md#building)).

Drawing a widget takes a Chromium-based browser on the machine Hewn runs on. Where there's none, the build's log says the widget check was skipped, and only four of these are checked: a value from the data that could become markup, a tap's operation and input, a tap that opens the page of an app that has none, and the tap targets that would take no tap (more than 24 at a size, a place that isn't one, or a part whose id the data left empty). The frame on Home still leaves out what Hewn leaves out.

[What validation holds it to](../spec/tools.md#a-widget-the-tool-draws-since-28) has each of these, and what the check can't see.

<a id="rules-hewn-enforces"></a>

## Rules

- **Contracts don't break.** A published `name@version` keeps its inputs, outputs and side effect. A breaking change is a new `name@2`, next to the old one.
- **Migrations are append-only**, and never destroy data: no `DROP`, `DELETE FROM` or `TRUNCATE`. A migration that a live version has stays as it was, comments included: an update that changes one is refused. Before a version is promoted, the migrations are dry-run on a copy of your live data. As it goes live, the live data is copied first, and the data goes back to that copy if the version fails to go live after its migrations ran.
- **Tests pass before promotion.** The UI is rendered headlessly, on a desktop screen and a phone's, in light and dark, and must load without errors on both.

<a id="changing-one"></a>

## Changes

Ask for a change ([Changing an app](building-tools.md#changing-a-tool)). The same checks apply. If it breaks something, restore the version before (**Restore…** on its page under **All N versions**, or `hewn rollback <id>`).

<a id="installing-one-you-wrote"></a>

## Installing your own

```sh
hewn install path/to/my-capability
```

It goes through the same validation as a built one.

## Examples

Official Apps (under **New** › **Install** in the web client) are in the repo's [`seeds/`](../seeds) to be read and copied (Apache-2.0). Three to start with:

- [Running Log](../seeds/running-log): operations, a migration, test cases, sample data and a page
- [Reading List](../seeds/reading-list): a widget the app draws itself, an operation marked `destructive`, and a page
- [Habits](../seeds/habits): a widget the app draws itself, whose tick runs a write operation (`data-run`), and a page. None of the Official Apps has a card widget now: for one, with buttons, see [Views](../spec/tools.md#views)

From a checkout of the repo: `hewn install seeds/habits`.

**Sample data** (`sample/calls.json`) is the app in use: calls to its operations that fill an empty app with made-up entries. It's replayed when someone installs the app with sample data, and before every version goes live. It's needed to share the app, and for a new app with a page to go live (its builder's second look is on screenshots filled with it). See [the app spec](../spec/tools.md#sample-data-since-25).

## Reference

The manifest and the ABI (the module, `ctx`, environment, versions) are described in full in [capability-model.md](../spec/capability-model.md#capability-manifest). Hewn implements ABI 2.9. A capability declares the lowest version it needs in `"abi"`. Minor versions only add, so a capability built for 2.0 keeps running.