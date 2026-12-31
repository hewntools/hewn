// SPDX-License-Identifier: AGPL-3.0-or-later
// What the screen in a tool's frame is, for Get started's asks (#627). Each way in says what its screen will be (the
// version it opens at, whether it's Get started as shipped, its load); the frame's first load is the way in's own page,
// its second the tool's. What the screen is (`opened`) changes only on that second load: until then the screen that was
// there stays what it was. A way in that failed has no second load and changes nothing.
// No DOM here: tool.js tells it each way in and each load.

/**
 * @param {number} waitMs how long a screen that isn't there yet is waited for
 */
export function screenGate(waitMs) {
  let opened = null;
  let pending = null;
  let loads = 0;
  let committed = () => {};
  let next = new Promise((r) => (committed = r));
  const waitNext = () => Promise.race([next, new Promise((r) => setTimeout(() => r(null), waitMs))]);
  return {
    /** The screen that is there: null before the first is. */
    get opened() {
      return opened;
    },
    /** A way in, about to be loaded into the frame: what its screen will be. */
    way(screen) {
      pending = screen;
      loads = 0;
    },
    /** The frame loaded a page. */
    load() {
      if (!pending || ++loads !== 2) return;
      opened = pending;
      pending = null;
      const done = committed;
      next = new Promise((r) => (committed = r));
      done(opened);
    },
    /**
     * The screen an ask that opens something (a sheet, Allow) is answered as: the one that is there, never one on its
     * way (an ask from the screen being left mustn't be answered as the next one's). The first screen is waited for.
     */
    async now() {
      return opened ?? (await waitNext());
    },
    /**
     * The screen a read (setup: only yes or no) is answered as: when a way in is under way, the screen it brings,
     * once it's there (its page asks as it starts, before its load is counted). Waited for at most `waitMs`; a way in
     * that failed leaves the screen that was there.
     */
    async settled() {
      if (!pending) return opened ?? (await waitNext());
      return (await waitNext()) ?? opened;
    },
  };
}
