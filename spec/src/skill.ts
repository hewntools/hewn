// SPDX-License-Identifier: Apache-2.0
// The Agent Skill "build a Hewn app": the builder brief (spec/builder-brief.md) for a client that
// writes an app itself, with the three calls (apps_pack, apps_check,
// apps_submit) where Hewn's builder has its workspace. One source: skills/build-a-hewn-app/
// SKILL.md is skillText(the brief), checked in (a test fails when it's stale), and a Hewn serves the
// same at SKILL_URL and through hewn_docs. Hewn's builder reads the brief as BRIEF.md; they never differ.
// Here in the spec, under its licence, as the brief is: SKILL.md (Apache-2.0, like spec/) is made of
// nothing else.
import { ABI } from "./abi.ts";

export const SKILL_NAME = "build-a-hewn-app";
/** The Skill's earlier names (build-a-hewn-tool until 0.5.0): a folder of one that Hewn wrote is Hewn's to remove. */
export const OLD_SKILL_NAMES = ["build-a-hewn-tool"];
/** Where it is in the repo (in the npm package, under `dist/`), and its name as a hewn_docs page. */
export const SKILL_PATH = `skills/${SKILL_NAME}/SKILL.md`;
/** Where a Hewn serves it (public, like the design system). */
export const SKILL_URL = `/_platform/${SKILL_PATH}`;
/** The old names' page and address, still served through 0.5.x (as a renamed thing keeps its old name working): the same Skill. REMOVED IN 0.6.0. */
export const OLD_SKILL_PATHS = OLD_SKILL_NAMES.map((name) => `skills/${name}/SKILL.md`);
export const OLD_SKILL_URLS = OLD_SKILL_PATHS.map((path) => `/_platform/${path}`);
/** Whether `pathname` is where a Hewn serves the Skill, under its name or an old one. */
export const isSkillUrl = (pathname: string) => pathname === SKILL_URL || OLD_SKILL_URLS.includes(pathname);

const HEAD = `---
name: ${SKILL_NAME}
description: Build or change an app (a capability) in the user's Hewn yourself, in a workspace of your own, then hand it to Hewn, which checks it and goes live or holds it for the owner. Use when the user asks you to write a Hewn app instead of asking Hewn's builder. Needs Hewn's MCP tools apps_pack, apps_check and apps_submit.
license: Apache-2.0
---

# Build a Hewn app

Hewn holds the user's apps: durable capabilities with their own state, typed operations and an optional screen. You can write one yourself and hand it to Hewn, which validates it exactly as it validates its own builder's work (the contracts, the tests, the migrations on a copy of the owner's data, the screen) and decides what goes live. You never promote anything.

Apps were called tools, or capabilities, before Hewn 0.5.0. What you or the user remember as a Hewn tool or capability is an app. This Skill was \`build-a-hewn-tool\`, an app's manifest was \`capability.json\` (now \`app.json\`), and the MCP tools \`capabilities_*\` are \`apps_*\`, which say \`appId\` where they said \`capabilityId\`.

1. **Fetch the pack:** \`apps_pack\` with \`kind: "create"\`, or \`kind: "modify"\` and the app's \`appId\`. The pack is what Hewn's builder finds in its workspace besides the request: the owner's instructions (\`owner-instructions/\`, if they have any), the owner's other apps' contracts (\`CONTRACTS.md\`, and \`.hewn-contracts/<id>.md\` with each one in full), their looks (\`OTHER_APPS.md\`) and the design system (\`PLATFORM_UI.css\`); for a change, the app's current files too. With a shell, download the pack (\`download.url\`) and unzip it into your workspace, the folder you write the app in: \`curl -fsSL -o pack.zip '<download.url>'\`, then unzip it there. The link works once, for 10 minutes: fetch it once, yourself; if it answers 404, call \`apps_pack\` again for a new one. Without a shell, page the pack: \`files\` is a page, \`more\` lists the rest, and \`apps_pack\` with \`paths\` fetches them a page at a time. Read its reference files there and write only the app's own files into your workspace. A paged pack leaves out \`.hewn-contracts/\`: \`apps_get\` has an app's contract. A change's pack also has \`schedules\`, the owner's schedules on the app, each \`{ operation, cadence, status }\` with \`operation\` as \`name@version\`: a schedule runs exactly that operation version, so keep each one in \`app.json\`, whatever its \`status\` (Hewn's checks fail a version without one). For a contract the pack didn't carry, \`apps_get\`.
2. **Write the app** by the contract below. What to build comes from the person you're talking to.
3. **Check it** with \`apps_check\` while you work, until it passes (the end of this file says how).
4. **Submit it** with \`apps_submit\`: the app's own files only, a \`request\` saying what it is or what the change does, and for a change \`appId\` and the pack's \`baseVersion\`. Not the pack's files, \`screenshots/\`, dotfiles or a builder's instructions (\`CLAUDE.md\` and the like): Hewn refuses them, naming the rule. At most 5 MB of files, in a request of at most 8 MB: send text files as UTF-8, since base64 makes a file about a third bigger. Follow the build with \`builds_wait\`. Once it passes, a new app or a change goes live or waits for the owner's approval (status \`review\`) by the mode the owner chose for you: on Checking required it waits; in Auto Mode it goes live once the automated checks pass, unless it asks for new access or a new setting, it's a connection (a new one too), the app has a HITL operation or can use one of another app (a change that first gives it one may wait for a review of all of it), or the app was rolled back, changed or deleted while the build ran. Tell them either way. What a new app needs from the owner, a host or a secret, they approve in Hewn too.
5. **See it run.** Once it's live, call it (\`apps_invoke\`) and read what its code printed with \`apps_logs\`: its last calls, newest first, each with its outcome and what its \`console\` wrote (\`log\`, \`info\` and \`debug\` lines start \`| \`, \`warn\` and \`error\` lines \`! \`; \`operation\` narrows it to one operation). A line you log while you test shows there without waiting for a failure. The secrets the owner stored for the app show as \`[secret]\`, and the owner sees your reads in Activity.

`;

const SUBMIT =
  "When the app is complete, check it with `apps_check` until it passes, then submit it with `apps_submit` (above). Hewn validates it again; if that fails, the build says why: fix it and submit again.";

const CHECK = `### Check your work: \`apps_check\`

Before you submit, call \`apps_check\` with the app's files (and \`appId\` for a change). It runs Hewn's pre-promotion checks (manifest, bundling, contracts, migrations on empty tables, \`tests/cases.json\`, \`sample/calls.json\`, widgets) and renders your UI headless, empty and with sample data, at 1280 and 390 px, light and dark. It answers PASS or FAIL with every failure and warning, UI measurements (overflow past the phone edge, cut text, page errors, buttons that break the page) and four screenshots as images, the top of a long page. The text names a long page's further parts; \`screenshots: "all"\` sends them too, after the four, so ask for them when the page goes on below the screen. \`structuredContent.screenshots\` names the images sent, in order. With \`screenshots: false\` no images come back; the UI is still rendered and measured.

Fix failures and measured defects, and what you can of the warnings (they don't fail it, but the owner sees each one on the build), then look at every screenshot and fix what looks broken, cramped, cut off or unreadable; check again until it passes. PASS can still come with visual defects: answer the UI checklist's questions before your last check. You have 30 checks an hour. Checks never promote: \`apps_submit\` validates exactly the files you send, and runs your migrations on a copy of the owner's data too. Don't save the screenshots into the app: \`screenshots/\` is never part of one.
`;

/** What changes from the brief, each found exactly once (a brief edit that moves one fails the build of the Skill, and its test). */
const SWAPS: [string, string][] = [
  ["Write a **candidate** in this workspace; the platform owns validation and promotion.", "Write a **candidate** in your workspace; Hewn owns validation and promotion."],
  ["{{SUBMIT}} If you have a `check` tool, you must run it before you stop (see the end): what you leave is validated the same way; a failure costs an attempt.", SUBMIT],
  // The Skill's client submits creates and changes, never a widgets build.
  ["whenever a build changes `widgets` or a layout", "whenever you change `widgets` or a layout"],
  ["Keep `id` equal to the app id in `BUILDER.md`.", 'Keep `id` equal to the app\'s id: for a change, the `appId` you packed; for a new app, its name in lowercase letters, digits and dashes ("Plant Care" → `plant-care`).'],
  ["after reading `BUILDER.md`, this brief, and any `OWNERS_WORDS.md` and `OTHER_APPS.md`,", "after reading this brief and the pack's `OTHER_APPS.md`,"],
  ["The owner's other apps are named at the end of `BUILDER.md`; `CONTRACTS.md` lists their operations,", "The owner's other apps are in the pack's `CONTRACTS.md`, which lists their operations,"],
  [" A widgets build's narrower scope in `BUILDER.md` wins.", ""],
  ["when your workspace has `owner-instructions/`", "when the pack has `owner-instructions/`"],
  // Hewn's Home draws a build's icon while its builder works; nothing shows a client's work until it's handed in.
  ["your first implementation changes: Home shows them while you build.", "part of the app from the start: the owner's review card and Home show them."],
];

/** The brief's own section on the builder's `check` tool, to its end: the Skill's says `apps_check`. */
const CHECK_SECTION = /### Check your work: the `check` tool\n[^]*?(?=\n#{1,3} |$)/;

/** SKILL.md, from the brief (spec/builder-brief.md). Throws when the brief no longer has what it swaps. */
export function skillText(brief: string): string {
  let text = brief;
  for (const [from, to] of SWAPS) {
    const n = text.split(from).length - 1;
    if (n !== 1) throw new Error(`the builder brief has ${n} of "${from.slice(0, 60)}…" (the Skill swaps exactly one): update SWAPS in spec/src/skill.ts`);
    text = text.replace(from, to);
  }
  if (!CHECK_SECTION.test(text)) throw new Error("the builder brief has no \"Check your work: the `check` tool\" section: update CHECK_SECTION in spec/src/skill.ts");
  text = text.replace(CHECK_SECTION, CHECK).replaceAll("{{ABI}}", ABI);
  return `${HEAD}${text.trimEnd()}\n`;
}
