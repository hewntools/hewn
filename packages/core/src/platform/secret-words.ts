// SPDX-License-Identifier: AGPL-3.0-or-later

const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * A secret with a name of its own (ABI 2.9 `label`), named as every other secret is (the owner's ruling, "Tally secret
 * (Webhook token)"): the app's secret, then the label. One that starts "Secret" reads on ("Secret for posting" of
 * GitHub: "GitHub secret for posting"), any other goes in brackets ("Tally secret (Webhook token)"). Without an app, the
 * label as it is.
 */
export const labelledSecret = (app: string, label: string): string => (!app ? label : /^secret\s/i.test(label) ? `${app} secret ${label.slice(7)}` : `${app} secret (${label})`);

/**
 * The secrets as the owner knows them, from their labels (sharing.ts ownValues): "your Tally secret" and "your GitHub
 * secret" make "Tally and GitHub secrets". One of an app's two or more says which, from its key in words ("your Tally
 * secret (Webhook token)"), and then each is named in full ("Tally secret (Webhook token) and Tally secret (API
 * token)"); one with a name of its own reads "GitHub secret for posting". A label of another shape, or none, makes no
 * name (null: "one of your secrets"). The Inbox, its Recent row and Look… all say it this way.
 */
export function secretsWords(labels: string[] = []): string | null {
  // The rest after "secret" as labelledSecret writes it: in brackets, or words that don't say "secret" again (an app
  // named "Vault secret store" is "your Vault secret store secret", plain).
  const parts = labels.map((l) => /^your (.+) secret(?: \((.+)\)| ((?:(?! secret\b).)+))?$/.exec(l) ?? /^your (.+?) secret(?: \((.+)\)| (.+))?$/.exec(l));
  if (!labels.length || parts.some((p) => !p)) return null;
  const ms = parts as RegExpExecArray[];
  if (ms.every((m) => !m[2] && !m[3])) return `${andList([...new Set(ms.map((m) => m[1]))])} ${labels.length > 1 ? "secrets" : "secret"}`;
  return andList([...new Set(ms.map((m) => `${m[1]} secret${m[2] ? ` (${m[2]})` : m[3] ? ` ${m[3]}` : ""}`))]);
}
