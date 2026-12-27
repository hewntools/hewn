// SPDX-License-Identifier: Apache-2.0
// Widgets: a tool's data snapshot plus a layout, drawn by the host on Home and in agent chats. A widget names a
// read operation. The manifest side is `WidgetManifest`. Two kinds:
// - A widget the tool draws itself (ABI 2.8, the manifest's `layout`): the operation returns data (`WidgetData`), and
//   the host fills the tool's layout file with it. Only the host's script runs where it's shown.
// - A card widget (ABI 2.3): the operation returns a view model for one of the five templates below, and the host
//   draws the card. Tool code never returns widget HTML.

export const WIDGET_TEMPLATES = ["stat", "list", "chart", "progress", "text"] as const;
export type WidgetTemplate = (typeof WIDGET_TEMPLATES)[number];

/**
 * A button on a widget: runs one of the tool's own operations (writes included) when pressed,
 * then the widget refreshes. Drawing a widget never writes; pressing a button is an action, with
 * the same rules as any call by whoever pressed it (the owner on Home, the agent in a chat).
 */
export interface WidgetButton {
  label: string;
  operation: string;
  input?: Record<string, unknown>;
}

/** Shared by every template: up to three buttons. */
interface Actions {
  buttons?: WidgetButton[];
}

export type WidgetView =
  | ({ template: "stat"; value: string | number; unit?: string; caption?: string; reveal?: string } & Actions)
  | ({ template: "list"; items: { title: string; detail?: string; value?: string | number }[]; empty?: string; reveal?: string } & Actions)
  | ({ template: "chart"; kind?: "bar" | "line"; labels: string[]; series: { name: string; values: number[] }[]; unit?: string; caption?: string } & Actions)
  | ({ template: "progress"; value: number; max: number; label?: string; caption?: string } & Actions)
  | ({ template: "text"; text: string; caption?: string; reveal?: string } & Actions);

/** What a card widget's operation returns: one view for every size, or a view per size (e.g. a list when large). */
export type WidgetOutput = WidgetView | Partial<Record<"small" | "medium" | "large", WidgetView>>;

/**
 * What the operation of a widget the tool draws itself returns (ABI 2.8): the data its layout file is filled with.
 * `text` is the widget in plain words, for an agent's model and for an app that can't show the widget.
 *
 * The layout file (`ui/widgets/<name>.html`) holds a `<style>` and a `<template data-size="strip|small|medium|large">`
 * for each size the widget offers. The host fills each template with the data, in a cut-down Mustache:
 * - `{{name}}` is the value as text (a dotted path reaches into an object; `{{.}}` is the current item);
 * - `{{#name}}…{{/name}}` repeats for each item of a list, or shows once for a value that's set;
 * - `{{^name}}…{{/name}}` shows for a value that's empty, false or missing.
 * Every value is escaped: data never becomes markup. There's no unescaped form, no partial and no code. A `{{…}}` may
 * stand as text or inside a quoted attribute value, never in the CSS or as a tag or an attribute's name.
 *
 * Taps (ABI 2.8): an element of a template takes a tap when the layout marks it with `data-run="name@version"` (one of
 * the tool's own operations, its input a JSON object in `data-input`, each `{{value}}` there filled in as JSON),
 * `data-open="ui"` or `"ui#place"` (the tool's screen), or `data-show="id"` (a hidden part of the widget). What a tap
 * does is the layout's own words: `data-run` takes no `{{…}}`.
 *
 * Dates (ABI 2.9): a date or a time is a `<time datetime="{{when}}" data-format="day-month"></time>`, its value a plain
 * date ("2026-12-27") or an instant ("2026-12-27T17:00:00Z"). The host writes it out, in the owner's language and time
 * zone (`ctx.locale`, `ctx.timeZone`), where it fills the template; where the widget is drawn, Hewn writes it again: on
 * Home in the language set under Dates, in an agent's chat in the reader's browser language. Its words are the host's: whatever the template puts inside the element is replaced. A plain
 * date has no zone; an instant is written in the owner's. `data-format` is one of {@link DATE_FORMATS}.
 */
export type WidgetData = Record<string, unknown> & { text?: string };

/**
 * The ways a widget's `<time>` is written out (ABI 2.9), as `Intl.DateTimeFormat` options; "en-US" and "en-GB" shown.
 * The hour is 2-digit on a 24-hour clock ("07:05"), as the clock reads one.
 */
export const DATE_FORMATS = {
  /** "Sunday" */
  weekday: { weekday: "long" },
  /** "Sun" */
  "weekday-short": { weekday: "short" },
  /** "S" */
  "weekday-narrow": { weekday: "narrow" },
  /** "Dec 27" / "27 Dec" */
  "day-month": { day: "numeric", month: "short" },
  /** "December 27" / "27 December" */
  "day-month-long": { day: "numeric", month: "long" },
  /** "Sun, Dec 27" / "Sun 27 Dec" */
  "weekday-day-month": { weekday: "short", day: "numeric", month: "short" },
  /** "Dec 2026" / "Dec 2026" */
  "month-year": { month: "short", year: "numeric" },
  /** "Dec 27, 2026" / "27 Dec 2026" */
  date: { day: "numeric", month: "short", year: "numeric" },
  /** "6:00 PM" / "18:00" */
  time: { hour: "numeric", minute: "2-digit" },
  /** "Dec 27, 6:00 PM" / "27 Dec, 18:00" */
  "date-time": { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
export type DateFormat = keyof typeof DATE_FORMATS;
