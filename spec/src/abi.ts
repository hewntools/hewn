// SPDX-License-Identifier: Apache-2.0
// The Hewn ABI: one version for the whole contract (the manifest format, `ctx` and grant kinds).
// An app declares the lowest version it needs in its manifest's `abi`; a host implements one major
// and runs every minor up to its own. Minor versions only add; anything else is a new major.

/** The ABI this spec describes. */
export const ABI = "2.9";

/** What a manifest without `abi` needs. */
export const DEFAULT_ABI = "2.0";

/** What each minor version added. An app may use an addition only if its manifest declares at least that version. */
export const ABI_HISTORY: { version: string; added: string[] }[] = [
  { version: "2.0", added: ["the module (`operations`), `ctx.db`, `ctx.secrets`, `ctx.updateSecret`, `ctx.call`, `ctx.caller`, the manifest's operations, `requires` (`hosts`, `apps`, which was `capabilities` before 2.9), `ui`, tests/cases.json"] },
  { version: "2.1", added: ['manifest `kind` ("connection"), and `requires.secrets` (connections only: the only kind that holds credentials)', "deprecated operations", "manifest `config`, `ctx.config`, `config:NAME` hosts"] },
  { version: "2.2", added: ["manifest `requires.model`", "`ctx.model.generate`"] },
  { version: "2.3", added: ["manifest `widgets`, and the widget view models their operations return"] },
  { version: "2.4", added: ["manifest `saturation`"] },
  {
    version: "2.5",
    added: [
      "manifest `source`: where an installed app came from (written by the host, never by a builder)",
      "`requires.apps[]` (`requires.capabilities[]` before 2.9) `hub` and `minVersion`: another app this one builds on, from the hub (written by the host when it's published)",
      "sample/calls.json: sample data, replayed when the owner installs the app with it",
    ],
  },
  { version: "2.6", added: ["manifest `config[].suggested`: the value a setting's field opens with in the setup form; the owner confirms it by saving"] },
  { version: "2.7", added: ["manifest `license`: the SPDX id a shared app carries, with a LICENSE file (written by the host when the owner shares it)"] },
  {
    version: "2.8",
    added: [
      "widget `layout`: a widget the app draws itself, in a file of its own (`ui/widgets/<name>.html`) that Hewn fills with what the widget's operation returns",
      'the widget size "strip" (a one-line strip), for a widget with a `layout`',
      "taps in a widget's layout: `data-run` with `data-input` (run one of the operations of the app), `data-open` (open the screen of the app, at a place) and `data-show` (show a hidden part of the widget)",
    ],
  },
  {
    version: "2.9",
    added: [
      "`requires.apps[]` (`requires.capabilities[]` before 2.9) `optional`: another app this one works with but doesn't need; it is ready without it, and a call to it fails, naming it, until it is installed and allowed",
      "the `code` of that failure (`OptionalCallCode`): `not_allowed` until it is installed and allowed, `not_installed` once it was allowed and has gone",
      "sample data's calls to other apps fail with `code` `not_allowed`, optional or not",
      "`requires.secrets[]` `steps`: how to get a connection's secret, as numbered steps the setup sheets show above the paste box, each with an optional `link` and `suggest` (`bot_username`)",
      "`requires.secrets[]` `afterSave`: one sentence under the paste box, for what's left once the secret is saved",
      "`link`: the service's own site (an https address), shown under a connection's name on its page",
      "`sampleData`: the operations that count (`{ rows }`, a read) and remove (`{ removed }`, destructive) the rows its sample data wrote, for Remove sample data on its Info",
      "`ctx.sample`: true on the calls a sample replay makes, so the app marks what they write",
      "`ctx.timeZone` and `ctx.locale`: the owner's time zone and language, on every call",
      'a `<time datetime="…" data-format="…">` in a widget\'s layout: a date or a time the host writes out, in the owner\'s language and zone, then again where the widget is drawn, in the language set under Dates',
      "`requires.secrets[]` `optional`: a secret the connection is ready without, which nothing asks for until the owner adds it",
      "`requires.secrets[]` `operations`: the only operations of the connection (with its sign-in step) that are given the secret and may update it",
      "`requires.secrets[]` `signIn`: a secret the connection's sign-in step fills, through the sign-in dialog, never pasted; `label`: its name on the connection's page",
      "`suggest` `sign_in_code` on a secret's step: the code the sign-in step returned; and the sign-in step's `needs_input` `code` and `link`",
      'an operation\'s `hitl` flag, on a write or destructive operation: one that acts in the owner\'s name (publishing, posting, messaging other people, deleting what they keep). Only the owner\'s own start runs it at once (Run in Hewn, the CLI or the page of the app as the first call of the chain, and the hitl calls inside it). Any other call waits for the owner\'s yes, each time',
      "an operation's `confirm`, for an operation with `hitl` only: the title and summary line the owner is asked in Hewn when a call of it waits, and an action word for a question the app asks on its page, with `{name}` or `{name|words}` for an input property",
      "an image in a widget layout's `<img>` `src` (a `data:` image the frame shows, filled from the data): it counts against 96 KB of images a size, apart from the 24 KB of markup",
      "app names: the manifest's file is `app.json` (`capability.json` before), `requires.apps` lists the apps it calls (`requires.capabilities` before), and `kind` takes \"app\" (the default; \"capability\" before). They are names, not features: a manifest uses them whatever `abi` it declares (a host before 2.9 reads neither). Hewn reads the old names through 0.5.x, refuses a folder or a manifest with both, and ABI 3.0 removes them",
    ],
  },
];
