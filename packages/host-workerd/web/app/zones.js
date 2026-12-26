// SPDX-License-Identifier: AGPL-3.0-or-later
// Time zones in words (no DOM here: the tests read it).
/**
 * A time zone in words: its city and its name in the browser's language, "Stockholm (Central European Time)",
 * not its id "Europe/Stockholm". One without a city (UTC, Etc/GMT+5) is its name alone.
 */
export const zoneWords = (id, locale) => {
  if (!id) return "";
  const name = (style) => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZone: id, timeZoneName: style }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
    } catch {
      return undefined;
    }
  };
  const city = id.includes("/") && !id.startsWith("Etc/") ? id.split("/").at(-1).replaceAll("_", " ") : "";
  const words = name("longGeneric") ?? name("long");
  if (!words) return city || id;
  return city ? `${city} (${words})` : words;
};
