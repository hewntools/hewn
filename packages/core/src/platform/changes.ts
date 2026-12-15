// SPDX-License-Identifier: AGPL-3.0-or-later
// Changes: one number Hewn bumps on any change to a tool's data or to the tool list, so an open Home can ask every
// few seconds what changed and redraw only that (web client, home.js). Asking reads no rows and starts no isolate:
// it's kept in memory, and a restart starts it again under a new `boot`, which tells a page to redraw everything.
import { randomToken } from "../sha256.ts";

/** What changed since a page last asked. */
export interface ChangesView {
  /** Where this answer leaves off: the page sends it back as `since` next time. */
  at: string;
  /** The tool list changed (a tool added, built, renamed, waiting for the owner…). */
  list: boolean;
  /** Each tool whose data changed, with its change's number; null: since when isn't known here (a restart), so all. */
  tools: Record<string, number> | null;
}

export class Changes {
  private readonly boot = randomToken(6);
  private seq = 0;
  private listAt = 0;
  private readonly tools = new Map<string, number>();

  /** A tool's data changed: a call that writes, an import, a restore, a new version's migrations. */
  data(capabilityId: string) {
    this.tools.set(capabilityId, ++this.seq);
  }

  /** The tool list changed. */
  list() {
    this.listAt = ++this.seq;
  }

  /** The number of a tool's last data change since Hewn started (0: none). */
  dataAt(capabilityId: string): number {
    return this.tools.get(capabilityId) ?? 0;
  }

  /** The number now: a widget's run that starts here shows every change up to it. */
  now(): number {
    return this.seq;
  }

  /** What changed after `since` (an earlier answer's `at`); anything else (none, another boot's) is everything. */
  since(since: string | null | undefined): ChangesView {
    const at = `${this.boot}.${this.seq}`;
    const [boot, n] = (since ?? "").split(".");
    const from = Number(n);
    if (boot !== this.boot || !Number.isInteger(from) || from < 0 || from > this.seq) return { at, list: true, tools: null };
    const tools: Record<string, number> = {};
    for (const [id, seq] of this.tools) if (seq > from) tools[id] = seq;
    return { at, list: this.listAt > from, tools };
  }
}
