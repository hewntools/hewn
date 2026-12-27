// SPDX-License-Identifier: AGPL-3.0-or-later

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * The secrets as the owner knows them, from their labels (sharing.ts ownValues): "your Tally secret" and "your GitHub
 * secret" make "Tally and GitHub secrets". One of an app's two or more keeps its number, as its rows show it: "Tally
 * secret 2", and two of one app "Tally secrets 1 and 2" (`numbered`: said without "the"). A label of another shape, or
 * none, makes no name (null: "one of your secrets"). The Inbox, its Recent row and Look… all say it this way.
 */
export function secretsWords(labels: string[] = []): { words: string; numbered: boolean } | null {
  const parts = labels.map((l) => /^your (.+?) secret(?: (\d+))?$/.exec(l));
  if (!labels.length || parts.some((p) => !p)) return null;
  const ms = parts as RegExpExecArray[];
  if (ms.every((m) => !m[2])) return { words: `${andList([...new Set(ms.map((m) => m[1]))])} ${labels.length > 1 ? "secrets" : "secret"}`, numbered: false };
  const apps = [...new Set(ms.map((m) => m[1]))];
  const each = apps.map((app) => {
    const nums = [...new Set(ms.filter((m) => m[1] === app).map((m) => m[2]).filter(Boolean))].sort((x, y) => Number(x) - Number(y));
    return nums.length > 1 ? `${app} secrets ${andList(nums)}` : nums.length ? `${app} secret ${nums[0]}` : `the ${app} secret`;
  });
  return { words: andList(each), numbered: true };
}
