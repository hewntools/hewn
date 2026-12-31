// SPDX-License-Identifier: AGPL-3.0-or-later
// Plant Log keeps the photo a plant was identified from as its picture, and deletes it with the plant (#687).
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { installFrom, setup } from "./helpers.ts";

/** A 1×1 PNG, as the page's small copy would be. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("Plant Log: a plant's picture (#687)", () => {
  let t: ReturnType<typeof setup>;
  const call = async (operation: string, input: Record<string, unknown>) => (await t.platform.invoke(USER, { capabilityId: "plant-log", operation, input })).result as any;
  const photos = async () => (await t.platform.dataSummary(USER, "plant-log")).tables.photos;

  before(async () => {
    t = setup({ modelFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }) });
    // Plant Log needs a model to be ready (it identifies plants); nothing here calls one.
    await t.platform.setModelKey(USER, "anthropic", "sk-ant-test-key");
    t.platform.setModelSettings(USER, { provider: "anthropic", tiers: { anthropic: { light: "test-light" } }, prices: { "anthropic/test-light": { input: 1, output: 5 } } });
    await installFrom(t.platform, join(import.meta.dirname, "..", "seeds", "plant-log"));
    t.platform.approveGrants(USER, "plant-log");
  });
  after(() => t.cleanup());

  test("a plant added with its photo has a picture; one without has none", async () => {
    const fern = await call("add_plant", { name: "Fern", photo: { image: PNG, media_type: "image/png" } });
    assert.equal(fern.has_photo, true);
    assert.deepEqual((await call("get_photo", { id: fern.id })).photo, { media_type: "image/png", image: PNG });
    const basil = await call("add_plant", { name: "Basil" });
    assert.equal(basil.has_photo, false);
    assert.equal((await call("get_photo", { id: basil.id })).photo, null);
    const list = await call("list_plants", {});
    assert.deepEqual(Object.fromEntries(list.plants.map((p: any) => [p.name, p.has_photo])), { Fern: true, Basil: false });
  });

  test("identified later, a plant gets its picture; a new one replaces it", async () => {
    const { plants } = await call("list_plants", {});
    const basil = plants.find((p: any) => p.name === "Basil");
    assert.equal((await call("update_plant", { id: basil.id, species: "Ocimum basilicum", photo: { image: PNG, media_type: "image/png" } })).has_photo, true);
    assert.equal(await photos(), 2);
    await call("update_plant", { id: basil.id, photo: { image: PNG, media_type: "image/png" } });
    assert.equal(await photos(), 2);
  });

  test("a photo that isn't the image it says, or is too large to keep, is refused and nothing is added", async () => {
    await assert.rejects(call("add_plant", { name: "Ivy", photo: { image: PNG, media_type: "image/jpeg" } }), /not the format it was labelled with/);
    const big = "/9j/" + "A".repeat(Math.ceil((1.1 * 1024 * 1024 * 4) / 3));
    await assert.rejects(call("add_plant", { name: "Ivy", photo: { image: big, media_type: "image/jpeg" } }), /That photo is over 1 MB, so try a smaller one\./);
    assert.equal((await call("list_plants", {})).plants.some((p: any) => p.name === "Ivy"), false);
  });

  test("the photo is deleted with the plant", async () => {
    const { plants } = await call("list_plants", {});
    const fern = plants.find((p: any) => p.name === "Fern");
    assert.equal(await photos(), 2);
    await call("delete_plant", { id: fern.id });
    assert.equal(await photos(), 1);
    assert.equal((await call("get_plant", { id: plants.find((p: any) => p.name === "Basil").id })).has_photo, true);
    await assert.rejects(call("get_photo", { id: fern.id }), /That plant isn't there anymore/);
  });
});
