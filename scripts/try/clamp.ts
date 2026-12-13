// SPDX-License-Identifier: AGPL-3.0-or-later
/** Keeps a number inside a range: returns `n` limited to `lo` at the least and `hi` at the most. */
export function clamp(n: number, lo: number, hi: number): number {
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
