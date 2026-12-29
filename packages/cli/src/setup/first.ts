// SPDX-License-Identifier: AGPL-3.0-or-later
// `hewn setup` with nothing named: the three things only a terminal does, then Home in the browser, where Get started is.
import type { WizardIO } from "./wizard.ts";

/** One of the three steps: whether it's done, and doing it (false: it didn't work, and said why). */
export interface FirstStep {
  done(): boolean | Promise<boolean>;
  run(): Promise<boolean>;
}

export interface FirstSetup {
  io: WizardIO;
  /** A terminal to ask in. Without one, nothing is asked: the commands are printed. */
  terminal: boolean;
  /**
   * Hewn in the background: its service, which starts it at login. `blocked`: why the service can't start now (a Hewn
   * running in a terminal holds the port), said before anything is asked; undefined when it can.
   */
  background: FirstStep & { blocked?(): Promise<string | undefined> };
  /** Hewn registered with the agents on this machine, and signed in to each (the agents wizard). */
  agents: { run(): Promise<boolean> };
  /** Claude Code signed in for Hewn's builds: `done` is true when it isn't on this machine either (nothing to do). */
  builder: FirstStep;
  /** Hewn answers: the agents' sign-in is approved through it. */
  running(): Promise<boolean>;
  /** Hewn opened in the browser, signed in: Home, where a new Hewn has Get started. */
  open(): Promise<void>;
}

/** The commands, for an install without a terminal and for a step that was skipped. */
export const FIRST_COMMANDS = {
  background: "hewn service install",
  agents: "hewn setup",
  builder: "hewn builder sign-in claude",
  open: "hewn open",
} as const;

async function confirm(io: WizardIO, question: string): Promise<boolean> {
  const a = (await io.ask(`${question} [Y/n] `)).trim().toLowerCase();
  return a === "" || a.startsWith("y");
}

/**
 * Run Hewn in the background, register it with the agents here, sign the builder in when it needs it, then offer to
 * open Home, where Get started lists what's left, with the command for a step only a terminal does. It asks nothing else,
 * and nothing at all without a terminal.
 */
export async function runFirstSetup(o: FirstSetup): Promise<{ skipped: string[] }> {
  const { io } = o;
  if (!o.terminal) {
    io.print("Not a terminal: nothing asked. To set Hewn up, run these in a terminal:");
    io.print(`  ${FIRST_COMMANDS.background}    run Hewn in the background (starts at login, restarts if it stops)`);
    io.print(`  hewn setup              register Hewn with the agents on this machine`);
    io.print(`  ${FIRST_COMMANDS.open}               open Hewn in your browser, where Get started is on Home`);
    return { skipped: ["background", "agents", "builder"] };
  }
  const skipped: string[] = [];

  // 1. In the background first: the agents' sign-in is approved through the running Hewn.
  // A Hewn running in a terminal is said first: the service couldn't start beside it, so nothing is asked.
  const background = await o.background.done();
  const blocked = background ? undefined : await o.background.blocked?.();
  if (background) io.print("✔ Hewn runs in the background");
  else if (blocked) {
    io.print(`✖ ${blocked}`);
    skipped.push("background");
  } else if (await confirm(io, "Run Hewn in the background? It starts at login and restarts if it stops.")) {
    if (!(await o.background.run())) skipped.push("background");
  } else skipped.push("background");

  // 2. The agents on this machine, once Hewn answers.
  io.print("");
  if (await o.running()) {
    if (!(await o.agents.run())) skipped.push("agents");
  } else {
    io.print(`Hewn isn't running, so no agent can sign in to it yet. Start it (${FIRST_COMMANDS.background}), then: hewn setup`);
    skipped.push("agents");
  }

  // 3. Claude Code's sign-in for Hewn's builds, when it's here and not signed in. Codex and OpenCode use their own.
  if (!(await o.builder.done())) {
    io.print("");
    if (await confirm(io, "Sign Claude Code in for builds? It's signed in once, for this Hewn. Your own Claude Code stays as it is.")) {
      if (!(await o.builder.run())) skipped.push("builder");
    } else skipped.push("builder");
  }

  // Then Home, where Get started's list of what's left has the command for any skipped.
  io.print("");
  if (skipped.length) io.print(`Skipped: ${skipped.map((s) => FIRST_COMMANDS[s as keyof typeof FIRST_COMMANDS]).join(", ")}. Run hewn setup again when you're ready: it skips what's done. Get started on Home lists what's open too.`);
  if (await o.running()) {
    if (await confirm(io, "Open Home in your browser, where Get started is?")) await o.open();
    else io.print(`Later: ${FIRST_COMMANDS.open}`);
  }
  return { skipped };
}
