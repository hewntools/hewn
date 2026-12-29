// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn setup` with nothing named: the three steps only a terminal does, then Home, where Get started is (setup/first.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { type FirstSetup, runFirstSetup } from "@hewntools/cli/setup/first.ts";

/** A first setup whose steps only record what was done; `answers` are typed in order, and running out is a failure. */
function fake(o: { answers?: string[]; terminal?: boolean; background?: boolean; blocked?: string; builder?: boolean; running?: boolean[]; ok?: boolean } = {}) {
  const asked: string[] = [];
  const printed: string[] = [];
  const did: string[] = [];
  const answers = [...(o.answers ?? [])];
  const running = [...(o.running ?? [true])];
  const setup: FirstSetup = {
    io: {
      ask: async (q) => {
        asked.push(q);
        const a = answers.shift();
        if (a === undefined) throw new Error(`asked once too often: ${q}`);
        return a;
      },
      print: (l) => printed.push(l),
    },
    terminal: o.terminal ?? true,
    background: { done: () => o.background ?? false, blocked: async () => o.blocked, run: async () => (did.push("background"), o.ok ?? true) },
    agents: { run: async () => (did.push("agents"), o.ok ?? true) },
    builder: { done: () => o.builder ?? false, run: async () => (did.push("builder"), o.ok ?? true) },
    running: async () => (running.length > 1 ? running.shift()! : running[0]),
    open: async () => void did.push("open"),
  };
  return { setup, asked, printed, did };
}

test("with a terminal: Hewn in the background, the agents, the builder's sign-in, in that order, then Home", async () => {
  const f = fake({ answers: ["", "y", ""] });
  assert.deepEqual(await runFirstSetup(f.setup), { skipped: [] });
  assert.deepEqual(f.did, ["background", "agents", "builder", "open"]);
  assert.equal(f.asked.length, 3);
  assert.match(f.asked[0], /^Run Hewn in the background\?.*\[Y\/n\] $/);
  assert.match(f.asked[1], /^Sign Claude Code in for builds\?/);
  assert.match(f.asked[2], /^Open Home in your browser, where Get started is\?/);
});

test("what's done already isn't asked: Hewn running as a service, Claude Code signed in or not here", async () => {
  const f = fake({ background: true, builder: true, answers: [""] });
  await runFirstSetup(f.setup);
  assert.deepEqual(f.did, ["agents", "open"]);
  assert.deepEqual(f.asked.map((q) => q.split("?")[0]), ["Open Home in your browser, where Get started is"]);
  assert.ok(f.printed.includes("✔ Hewn runs in the background"));
});

test("a no skips that step and the rest go on; the skipped ones are named with their command, for Get started too", async () => {
  const f = fake({ answers: ["n", "no", "n"] });
  assert.deepEqual(await runFirstSetup(f.setup), { skipped: ["background", "builder"] });
  assert.deepEqual(f.did, ["agents"]);
  assert.ok(f.printed.some((l) => l.startsWith("Skipped: hewn service install, hewn builder sign-in claude. Run hewn setup again")));
  assert.ok(f.printed.includes("Later: hewn open"));
});

test("a step that doesn't work is skipped, and the rest go on", async () => {
  const f = fake({ answers: ["", "", ""], ok: false });
  assert.deepEqual((await runFirstSetup(f.setup)).skipped, ["background", "agents", "builder"]);
  assert.deepEqual(f.did, ["background", "agents", "builder", "open"]);
});

test("Hewn not answering (no to the background, nothing else running): no agent is set up, and Get started isn't offered", async () => {
  const f = fake({ answers: ["n", "n"], running: [false] });
  assert.deepEqual((await runFirstSetup(f.setup)).skipped, ["background", "agents", "builder"]);
  assert.deepEqual(f.did, []);
  assert.ok(f.printed.some((l) => l.startsWith("Hewn isn't running")));
  assert.ok(!f.asked.some((q) => q.startsWith("Open Home")));
});

test("without a terminal nothing is asked: the commands are printed", async () => {
  const f = fake({ terminal: false });
  assert.deepEqual((await runFirstSetup(f.setup)).skipped, ["background", "agents", "builder"]);
  assert.deepEqual(f.asked, []);
  assert.deepEqual(f.did, []);
  const out = f.printed.join("\n");
  for (const c of ["hewn service install", "hewn setup", "hewn open"]) assert.ok(out.includes(c), c);
});

test("a Hewn running in a terminal: the background step says why before anything is asked, and is skipped; the rest goes on", async () => {
  const why = "Hewn is running for /home/me/.hewn (pid 42), but not as a service. Stop it first (Ctrl-C in its terminal), then run hewn setup again.";
  const f = fake({ answers: ["", ""], blocked: why });
  assert.deepEqual((await runFirstSetup(f.setup)).skipped, ["background"]);
  assert.ok(f.printed.includes(`✖ ${why}`));
  assert.ok(!f.asked.some((q) => q.startsWith("Run Hewn in the background?")), "not asked");
  assert.deepEqual(f.did, ["agents", "builder", "open"]);
});
