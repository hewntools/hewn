// SPDX-License-Identifier: Apache-2.0
// The idea sheet's two parts that hold state, without the page, so they can be tested on their own:
// a field that saves when it's left, and the tags typed into one box.
import { LIMITS, splitTags, checkTag } from "./validate.js";

/**
 * A field that saves when it's left (#666). `run()` reads the field, and saves only what changed since the last good
 * save. Saves go one after another, through `queue` (shared by every field of a sheet). `show` draws the outcome:
 * `clear()`, `fail(message, retry)` (retry is null when trying again can't help) and, when the sheet is gone by the
 * time a save fails (`gone()`), `lost()` instead of `fail`.
 * Resolves to "same", "invalid", "saved" or "failed".
 */
export function leaveSaver({ read, save, queue, show }) {
  let saved = JSON.stringify(read());
  const fail = (message, retry) => (show.gone?.() ? show.lost?.() : show.fail(message, retry));
  async function run() {
    let value;
    try {
      value = read();
    } catch (err) {
      fail(err.message, null);
      return "invalid";
    }
    if (JSON.stringify(value) === saved) {
      show.clear();
      return "same";
    }
    show.clear();
    const done = queue.tail.then(() => save(value));
    queue.tail = done.catch(() => {});
    let res;
    try {
      res = await done;
    } catch (err) {
      res = { error: err };
    }
    if (res?.error) {
      fail("Couldn't save.", run);
      return "failed";
    }
    saved = JSON.stringify(value);
    return "saved";
  }
  return run;
}

/**
 * The tags in one box. `add(text)` adds every tag typed (a comma separates them) or none: it returns the first
 * error, and then the list stays as it was.
 */
export function tagList(initial) {
  let tags = [...initial];
  return {
    get tags() {
      return [...tags];
    },
    add(text) {
      const next = [...tags];
      for (const t of splitTags(text)) {
        if (next.includes(t)) continue;
        const err = checkTag(t) || (next.length >= LIMITS.tags ? `Up to ${LIMITS.tags} tags per idea.` : null);
        if (err) return err;
        next.push(t);
      }
      tags = next;
      return null;
    },
    remove(tag) {
      tags = tags.filter((t) => t !== tag);
    },
    pop() {
      tags.pop();
    },
    reset(list) {
      tags = [...list];
    },
  };
}
