// SPDX-License-Identifier: AGPL-3.0-or-later
// Aurora Watch finds a place by its name: Open-Meteo's geocoding gives its coordinates and time zone, ready for set_place (#690).
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { foundPlaces } from "../seeds/aurora-watch/src/index.ts";
import { installFrom, setup } from "./helpers.ts";

/** What Open-Meteo answered for "Tromsø" (cut to two), plus one without a time zone and one Hewn's runtime doesn't know. */
const TROMSO = {
  results: [
    { id: 3133895, name: "Tromsø", latitude: 69.6489, longitude: 18.95508, country_code: "NO", timezone: "Europe/Oslo", country: "Norway", admin1: "Troms", admin2: "Tromsø" },
    { id: 2728134, name: "Tromsøya", latitude: 78.33333, longitude: 12.83333, country_code: "SJ", timezone: "Arctic/Longyearbyen" },
    { id: 1, name: "Nowhere", latitude: 1, longitude: 2 },
    { id: 2, name: "Elsewhere", latitude: 1, longitude: 2, timezone: "Mars/Olympus_Mons" },
  ],
};

describe("Aurora Watch: a place found by its name (#690)", () => {
  let t: ReturnType<typeof setup>;
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  let answer: () => Response = () => new Response(JSON.stringify(TROMSO), { headers: { "content-type": "application/json" } });
  const invoke = (operation: string, input: Record<string, unknown>) => t.platform.invoke(USER, { capabilityId: "aurora-watch", operation, input });

  before(async () => {
    t = setup();
    await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "aurora-watch"));
    t.platform.approveGrants(USER, "aurora-watch");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://geocoding-api.open-meteo.com/")) return realFetch(input, init);
      asked.push(url);
      return answer();
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    t.cleanup();
  });

  test("a name goes out, and places come back with region, coordinates and time zone; ones without a known zone are left out", async () => {
    const { result } = (await invoke("search_places", { query: " Tromsø ", language: "sv" })) as any;
    assert.deepEqual(asked, ["https://geocoding-api.open-meteo.com/v1/search?name=Troms%C3%B8&count=6&language=sv&format=json"]);
    assert.deepEqual(result.places, [
      { name: "Tromsø", region: "Troms, Norway", country_code: "NO", latitude: 69.6489, longitude: 18.95508, timezone: "Europe/Oslo" },
      { name: "Tromsøya", region: null, country_code: "SJ", latitude: 78.33333, longitude: 12.83333, timezone: "Arctic/Longyearbyen" },
    ]);
    // What comes back is what set_place takes.
    const p = result.places[0];
    const placed = (await invoke("set_place", { name: p.name, latitude: p.latitude, longitude: p.longitude, timezone: p.timezone })) as any;
    assert.equal(placed.result.timezone, "Europe/Oslo");
  });

  test("no match is an empty list; an odd language falls back to English", async () => {
    answer = () => new Response(JSON.stringify({ generationtime_ms: 0.06 }), { headers: { "content-type": "application/json" } });
    asked.length = 0;
    const { result } = (await invoke("search_places", { query: "zzqx", count: 10, language: "Swedish" })) as any;
    assert.deepEqual(result, { places: [] });
    assert.match(asked[0], /count=10&language=en&/);
  });

  test("Open-Meteo failing says so plainly", async () => {
    answer = () => new Response("busy", { status: 503 });
    await assert.rejects(invoke("search_places", { query: "Kiruna" }), /Couldn't search for places\. Open-Meteo answered HTTP 503\./);
  });

  test("foundPlaces keeps a region from what's there, and never repeats the name", () => {
    assert.deepEqual(foundPlaces({ results: [{ name: "Fairbanks", latitude: 64.8, longitude: -147.7, timezone: "America/Anchorage", admin1: "Alaska", country: "United States" }] })[0].region, "Alaska, United States");
    assert.deepEqual(foundPlaces({ results: [{ name: "Iceland", latitude: 65, longitude: -18, timezone: "Atlantic/Reykjavik", country: "Iceland" }] })[0].region, null);
    assert.deepEqual(foundPlaces(null), []);
  });
});
