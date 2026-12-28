// SPDX-License-Identifier: AGPL-3.0-or-later
// A license on a shared tool (ABI 2.7): chosen on Share…, remembered per tool, written into the bundle when it's packed.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { USER } from "@hewntools/core/auth.ts";
import { packBundle, unpackBundle } from "@hewntools/core/bundle.ts";
import { bytes, text } from "@hewntools/core/files.ts";
import { KEPT_LICENSE, LICENSE_CHOICES, licenseAuthor, licenseFile, licenseIdOf } from "@hewntools/core/licenses.ts";
import { ABI_FEATURES, validateManifest } from "@hewntools/core/manifest.ts";
import { editJson, installFrom, SEED, setup } from "./helpers.ts";

const SAMPLE = JSON.stringify([{ operation: "record_run", input: { distanceKm: 5.2, durationSeconds: 1700, date: "2026-10-01" } }]);
const year = new Date().getUTCFullYear();
const manifestOf = (bundle: Uint8Array) => JSON.parse(text(unpackBundle(bundle).files["capability.json"]));
/** MIT's text with this copyright line, as licenseFile writes it. */
const TEXT_MIT = (line: string) => licenseFile("MIT", { year: 2025, toolName: "x", holder: "Grace Hopper" })!.replace(/^Copyright .*$/m, line);
const licenseOf = (bundle: Uint8Array) => {
  const f = unpackBundle(bundle).files.LICENSE;
  return f ? text(f) : undefined;
};

describe("a license on a shared tool", () => {
  let t: ReturnType<typeof setup>;
  let other: ReturnType<typeof setup> | undefined;
  let seed: string;
  before(() => {
    seed = mkdtempSync(join(tmpdir(), "hewn-seed-"));
    cpSync(SEED, seed, { recursive: true });
    rmSync(join(seed, "sample"), { recursive: true });
  });
  after(() => rmSync(seed, { recursive: true, force: true }));
  beforeEach(async () => {
    t = setup();
    await installFrom(t.platform, seed);
    const b = await t.platform.settle((await t.platform.setSample(USER, "running-log", SAMPLE)).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
  });
  afterEach(() => (t.cleanup(), other?.cleanup(), (other = undefined)));

  test("a tool built here goes as MIT by default: the manifest's license (ABI 2.7) and a LICENSE file with the default copyright line", async () => {
    const check = await t.platform.shareCheck(USER, "running-log");
    assert.equal(check.license.id, "MIT");
    assert.equal(check.license.why, "built-here");
    assert.deepEqual(check.license.choices.map((c) => c.id), ["MIT", "Apache-2.0", "GPL-3.0-or-later", "CC0-1.0", "none"]);
    assert.ok(check.license.choices.every((c) => c.line.length > 20), "each with a line in plain words");
    assert.equal(check.license.copyright, `Copyright (c) ${year} the Running Log authors`);
    const versions = t.platform.registry.versions("running-log").length;
    const { bundle } = await t.platform.shareBundle(USER, "running-log");
    const m = manifestOf(bundle);
    assert.equal(m.license, "MIT");
    assert.equal(m.abi, "2.7", "the field needs ABI 2.7");
    const file = licenseOf(bundle)!;
    assert.match(file, /^MIT License\n\nCopyright \(c\) \d{4} the Running Log authors\n\nPermission is hereby granted/);
    assert.equal(t.platform.registry.versions("running-log").length, versions, "choosing a license never makes a version");
    assert.ok(t.platform.registry.lifecycleEvents().some((e) => e.action === "share" && /as a download, under MIT$/.test(e.detail)));
    // On another Hewn: the install sheet shows it, the tool keeps it, and its next share offers it.
    other = setup();
    const preview = await other.platform.stageBundle(USER, bundle);
    assert.equal(preview.license, "MIT");
    const done = await other.platform.settle((await other.platform.installBundle(USER, preview.token, { name: "Running Log", sample: true })).buildId);
    assert.equal(done.status, "promoted", done.log.join("\n"));
    assert.equal(other.platform.activeManifest("running-log").license, "MIT");
    const again = await other.platform.shareCheck(USER, "running-log");
    assert.deepEqual([again.license.id, again.license.why], ["MIT", "manifest"]);
  });

  test("all rights reserved writes neither the field nor a LICENSE file; the choice and the name are remembered, and a tool from elsewhere without one starts there", async () => {
    // Apache with the owner's own name, then all rights reserved.
    let l = await t.platform.setShareLicense(USER, "running-log", { license: "Apache-2.0", holder: "  Ada Lovelace " });
    assert.deepEqual([l.id, l.why, l.holder, l.copyright], ["Apache-2.0", "chosen", "Ada Lovelace", `Copyright (c) ${year} Ada Lovelace`]);
    let bundle = (await t.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(bundle).license, "Apache-2.0");
    assert.match(licenseOf(bundle)!, /^Copyright \(c\) \d{4} Ada Lovelace\n\n {33}Apache License\n/);
    l = await t.platform.setShareLicense(USER, "running-log", { license: "none", holder: "" });
    assert.deepEqual([l.id, l.holder], ["none", null]);
    bundle = (await t.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(bundle).license, undefined);
    assert.equal(licenseOf(bundle), undefined);
    assert.equal((await t.platform.shareCheck(USER, "running-log")).license.id, "none", "remembered: the sheet doesn't offer MIT again");
    await assert.rejects(t.platform.setShareLicense(USER, "running-log", { license: "WTFPL" }), /license must be one of MIT, Apache-2.0, GPL-3.0-or-later, CC0-1.0, none/);
    await assert.rejects(t.platform.setShareLicense(USER, "running-log", { holder: "two\nlines" }), /one line/);
    await assert.rejects(t.platform.setShareLicense(t.claude, "running-log", { license: "MIT" }), /owner/);
    // Shared as all rights reserved, it arrives without a license: another Hewn's sheet starts at all rights reserved, and says why.
    other = setup();
    const preview = await other.platform.stageBundle(USER, bundle);
    assert.equal(preview.license, null);
    await other.platform.settle((await other.platform.installBundle(USER, preview.token, { name: "Running Log", sample: true })).buildId);
    assert.deepEqual(((x) => [x.id, x.why])((await other.platform.shareCheck(USER, "running-log")).license), ["none", "arrived-without"]);
    // A purge forgets the choice.
    t.platform.registry.purgeCapability("running-log");
    assert.equal(t.platform.registry.getKv("share:license:running-log"), undefined);
  });

  test("a choice is no new version: the active version and its hash stay, and the choice outlives a new version; all rights reserved keeps the tool's ABI", async () => {
    const before = t.platform.registry.getCapability("running-log")!.activeVersion!;
    const hash = t.platform.registry.getVersion("running-log", before)!.contentHash;
    await t.platform.setShareLicense(USER, "running-log", { license: "none" });
    let bundle = (await t.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(t.platform.registry.getCapability("running-log")!.activeVersion, before);
    assert.equal(t.platform.registry.getVersion("running-log", before)!.contentHash, hash);
    assert.equal(manifestOf(bundle).abi, "2.0", "no license, no ABI 2.7");
    // A new version (its sample data again): the choice stays.
    const b = await t.platform.settle((await t.platform.setSample(USER, "running-log", SAMPLE)).buildId);
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.deepEqual(((x) => [x.id, x.why])((await t.platform.shareCheck(USER, "running-log")).license), ["none", "chosen"]);
    bundle = (await t.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(bundle).license, undefined);
  });

  test("someone else's work: the LICENSE it came with travels on, never replaced, and the owner's name never goes on it", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const mit = (await t.platform.shareBundle(USER, "running-log")).bundle;
    const original = licenseOf(mit)!;
    other = setup();
    await other.platform.setShareLicense(USER, (await (async () => {
      const p = await other!.platform.stageBundle(USER, mit);
      await other!.platform.settle((await other!.platform.installBundle(USER, p.token, { name: "Running Log", sample: true })).buildId);
      return "running-log";
    })()), { holder: "Ada Lovelace" });
    const check = (await other.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([check.id, check.why, check.elsewhere, check.copyright], ["MIT", "manifest", true, `Copyright (c) ${year} the Running Log authors`], "not Ada's");
    // Under the same license: as it came.
    assert.equal(licenseOf((await other.platform.shareBundle(USER, "running-log")).bundle), original);
    // Under another: the new one first, the original after it, as it was.
    await other.platform.setShareLicense(USER, "running-log", { license: "Apache-2.0" });
    const apache = licenseOf((await other.platform.shareBundle(USER, "running-log")).bundle)!;
    assert.match(apache, new RegExp(`^Copyright \\(c\\) ${year} the Running Log authors\n\n {33}Apache License\n`));
    assert.ok(apache.endsWith(`${KEPT_LICENSE}\n\n${original}`));
    assert.doesNotMatch(apache, /Ada/);
    // All rights reserved writes nothing, and drops nothing: the notice it came with stays.
    await other.platform.setShareLicense(USER, "running-log", { license: "none" });
    const none = (await other.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(none).license, undefined);
    assert.equal(licenseOf(none), original);
  });

  test("a manifest's other id is offered as it is, and its own LICENSE goes as it came", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const m = JSON.parse(text(files["capability.json"]));
    const theirs = "BSD 3-Clause License\n\nCopyright (c) 2025, Grace Hopper\n";
    const bsd = packBundle({ ...files, "capability.json": bytes(JSON.stringify({ ...m, license: "BSD-3-Clause" }, null, 2)), LICENSE: bytes(theirs) }, sidecar);
    other = setup();
    const p = await other.platform.stageBundle(USER, bsd);
    assert.equal(p.license, "BSD-3-Clause");
    await other.platform.settle((await other.platform.installBundle(USER, p.token, { name: "Running Log", sample: true })).buildId);
    const l = (await other.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why], ["BSD-3-Clause", "manifest"]);
    assert.ok(l.choices.some((c) => c.id === "BSD-3-Clause"));
    const shared = (await other.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(shared).license, "BSD-3-Clause");
    assert.equal(licenseOf(shared), theirs);
  });

  test("one of the Official Tools without a license in its manifest (installed before it said so) starts at Apache-2.0", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "none" });
    const bare = (await t.platform.shareBundle(USER, "running-log")).bundle;
    other = setup();
    const p = await other.platform.stageBundle(USER, bare, { from: "hub" });
    await other.platform.settle((await other.platform.installBundle(USER, p.token, { name: "Running Log", sample: true })).buildId);
    const l = (await other.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why, l.elsewhere], ["Apache-2.0", "hewn", true]);
  });

  /** `bundle` installed on another Hewn (from Official Apps with `hub`), then changed there by its owner: a fork, its v1 (#731). */
  const forked = async (bundle: Uint8Array, hub = false, edit?: (ws: string) => void) => {
    other = setup();
    const p = await other.platform.stageBundle(USER, bundle, hub ? { from: "hub" } : undefined);
    await other.platform.settle((await other.platform.installBundle(USER, p.token, { name: "Running Log", sample: true })).buildId);
    const b = await other.build(
      () => other!.platform.modify(USER, { capabilityId: "running-log", request: "a change of mine" }),
      (ws) => (editJson(join(ws, "capability.json"), (m) => (m.purpose = `${m.purpose} Mine now.`)), edit?.(ws)),
    );
    assert.equal(b.status, "promoted", b.log.join("\n"));
    assert.equal(other.platform.versionLabels("running-log")!.get(2)!.forked, true);
    await other.platform.setShareLicense(USER, "running-log", { holder: "Ada Lovelace" });
    return other;
  };

  test("a fork of an Official App keeps its license, locked, and its notice names both authors: the original's line above the owner's copyright line (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "none" });
    const o = await forked((await t.platform.shareBundle(USER, "running-log")).bundle, true);
    const l = (await o.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why, l.elsewhere, l.copyright, l.fork], ["Apache-2.0", "fork", false, `Copyright (c) ${year} Ada Lovelace`, { app: "Running Log", by: "Hewn", line: "Forked from Running Log by Hewn" }], "the owner's changes are theirs");
    await assert.rejects(o.platform.setShareLicense(USER, "running-log", { license: "MIT" }), /a fork keeps the license of Running Log: Apache-2\.0/);
    assert.equal((await o.platform.setShareLicense(USER, "running-log", { license: "Apache-2.0" })).id, "Apache-2.0", "its own license is no change");
    const shared = (await o.platform.shareBundle(USER, "running-log")).bundle;
    assert.equal(manifestOf(shared).license, "Apache-2.0");
    assert.match(licenseOf(shared)!, new RegExp(`^Forked from Running Log by Hewn\nCopyright \\(c\\) ${year} Ada Lovelace\n\n {33}Apache License\n`));
    // The install itself, shared as it came, is someone else's work: not locked, and not Ada's.
    const install = (await o.platform.shareCheck(USER, "running-log", 1)).license;
    assert.deepEqual([install.id, install.elsewhere, install.fork, install.copyright], ["Apache-2.0", true, null, `Copyright (c) ${year} the Running Log authors`]);
    // Its license is picked on its own sheet (the version on it), though the fork is live.
    assert.equal((await o.platform.setShareLicense(USER, "running-log", { license: "MIT", version: 1 })).id, "MIT");
    assert.equal((await o.platform.shareCheck(USER, "running-log")).license.id, "Apache-2.0", "the fork stays locked");
    // Sharing the fork, by download or link, leaves the license picked for the install as it was.
    await o.platform.shareBundle(USER, "running-log");
    assert.equal((await o.platform.shareCheck(USER, "running-log", 1)).license.id, "MIT", "a download of the fork kept the install's pick");
    const { token } = await o.platform.createShareLink(USER, "running-log", {});
    assert.equal(manifestOf((await o.platform.sharedBundle(token)).bundle).license, "Apache-2.0");
    assert.equal((await o.platform.shareCheck(USER, "running-log", 1)).license.id, "MIT", "a link to the fork kept the install's pick");
    await assert.rejects(o.platform.setShareLicense(USER, "running-log", { license: "MIT", version: 9 }), /no version 9/);
  });

  test("a fork of an app from a file keeps the license it came with, names the author its LICENSE names, and keeps that LICENSE under its own (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const theirs = TEXT_MIT("Copyright (c) 2025 Grace Hopper");
    const o = await forked(packBundle({ ...files, LICENSE: bytes(theirs) }, sidecar));
    const l = (await o.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why, l.fork?.line], ["MIT", "fork", "Forked from Running Log by Grace Hopper"]);
    const license = licenseOf((await o.platform.shareBundle(USER, "running-log")).bundle)!;
    assert.ok(license.startsWith("MIT License\n\nForked from Running Log by Grace Hopper\nCopyright (c) "), license.slice(0, 120));
    assert.ok(license.endsWith(`${KEPT_LICENSE}\n\n${theirs}`), "the notice it came with stays, as it was");
  });

  test("a fork of an app under a license Hewn has no text for writes its two lines above the LICENSE it came with (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const theirs = "BSD 3-Clause License\n\nCopyright (c) 2025, Grace Hopper\n\nRedistribution and use in source and binary forms are permitted.\n";
    const manifest = JSON.parse(new TextDecoder().decode(files["capability.json"]));
    const o = await forked(packBundle({ ...files, "capability.json": bytes(JSON.stringify({ ...manifest, license: "BSD-3-Clause" })), LICENSE: bytes(theirs) }, sidecar));
    const license = licenseOf((await o.platform.shareBundle(USER, "running-log")).bundle)!;
    assert.equal(license, `Forked from Running Log by Grace Hopper\nCopyright (c) ${year} Ada Lovelace\n\n${KEPT_LICENSE}\n\n${theirs}`);
  });

  test("a fork shares the LICENSE its original came with, whatever its own change did to that file (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const theirs = TEXT_MIT("Copyright (c) 2025 Grace Hopper");
    const o = await forked(packBundle({ ...files, LICENSE: bytes(theirs) }, sidecar), false, (ws) => writeFileSync(join(ws, "LICENSE"), "Copyright (c) 2026 Someone Else\n\nAll mine now.\n"));
    const license = licenseOf((await o.platform.shareBundle(USER, "running-log")).bundle)!;
    assert.ok(license.endsWith(`${KEPT_LICENSE}\n\n${theirs}`), license.slice(-300));
    assert.ok(!license.includes("Someone Else"), "the fork's edit to the LICENSE it came with isn't the notice that travels on");
  });

  test("a fork of an app whose manifest names no license keeps the license its LICENSE file is (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const { license: _, ...manifest } = JSON.parse(new TextDecoder().decode(files["capability.json"]));
    const o = await forked(packBundle({ ...files, "capability.json": bytes(JSON.stringify(manifest)), LICENSE: bytes(TEXT_MIT("Copyright (c) 2025 Grace Hopper")) }, sidecar));
    const l = (await o.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why, l.arrivedWithout], ["MIT", "fork", false]);
  });

  test("a fork whose original can't be read shares its own LICENSE as it is (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const theirs = TEXT_MIT("Copyright (c) 2025 Grace Hopper");
    const o = await forked(packBundle({ ...files, LICENSE: bytes(theirs) }, sidecar));
    // The stored files of the version it came from, gone.
    const sharing = (o.platform as any).d.sharing;
    const load = sharing.loadVersion.bind(sharing);
    sharing.loadVersion = (id: string, version: number, opts?: unknown) => (version === 1 ? Promise.reject(new Error("v1 of running-log is missing from storage")) : load(id, version, opts));
    const license = licenseOf((await o.platform.shareBundle(USER, "running-log")).bundle)!;
    assert.ok(license.includes("Grace Hopper"), "the notice of the original author stays");
    assert.ok(license.endsWith(theirs), license.slice(-200));
  });

  test("a fork whose original can't be read, from an app whose manifest names no license, is credited and licensed by its own LICENSE (#825)", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "MIT" });
    const { files, sidecar } = unpackBundle((await t.platform.shareBundle(USER, "running-log")).bundle);
    const { license: _, ...manifest } = JSON.parse(new TextDecoder().decode(files["capability.json"]));
    const o = await forked(packBundle({ ...files, "capability.json": bytes(JSON.stringify(manifest)), LICENSE: bytes(TEXT_MIT("Copyright (c) 2025 Grace Hopper")) }, sidecar));
    const sharing = (o.platform as any).d.sharing;
    const load = sharing.loadVersion.bind(sharing);
    sharing.loadVersion = (id: string, version: number, opts?: unknown) => (version === 1 ? Promise.reject(new Error("v1 of running-log is missing from storage")) : load(id, version, opts));
    const l = (await o.platform.shareCheck(USER, "running-log")).license;
    assert.deepEqual([l.id, l.why, l.fork?.by], ["MIT", "fork", "Grace Hopper"]);
  });

  test("a license's author is the name on its first copyright line", () => {
    assert.equal(licenseAuthor("MIT License\n\nCopyright (c) 2025 Grace Hopper\n"), "Grace Hopper");
    assert.equal(licenseAuthor("BSD 3-Clause License\n\nCopyright (c) 2025, Grace Hopper\n"), "Grace Hopper");
    assert.equal(licenseAuthor("Copyright © 2019-2025 Plant Care contributors"), "Plant Care contributors");
    // The stand-in Hewn writes with no name given, and the line of a license text itself, name no author.
    assert.equal(licenseAuthor("Copyright © 2019-2025 the Plant Care authors"), null);
    assert.equal(licenseAuthor("                    GNU GENERAL PUBLIC LICENSE\n\n Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>\n"), null);
    assert.equal(licenseAuthor("No notice here."), null);
    assert.equal(licenseAuthor("Copyright 2025 Grace Hopper"), "Grace Hopper", "a bare year");
    assert.equal(licenseAuthor("Copyright (c) 2025 Grace Hopper. All rights reserved."), "Grace Hopper");
    assert.equal(licenseAuthor(undefined), null);
  });

  test("a link serves the bundle under the license chosen for the tool", async () => {
    await t.platform.setShareLicense(USER, "running-log", { license: "GPL-3.0-or-later" });
    const { token } = await t.platform.createShareLink(USER, "running-log", {});
    const { bundle } = await t.platform.sharedBundle(token);
    assert.equal(manifestOf(bundle).license, "GPL-3.0-or-later");
    assert.match(licenseOf(bundle)!, /^Copyright \(c\) \d{4} the Running Log authors\n\nThis program is free software: [^\n]*any later version\.\n\n {20}GNU GENERAL PUBLIC LICENSE\n/);
  });
});

test("a LICENSE is read by its head, so a huge one with a long padded line answers at once", () => {
  const padded = `Copyright (c) 2025 ${" ".repeat(5_000_000)}x`;
  const huge = `${"x".repeat(4000)}\n${"Copyright (c) 2025 a  ".repeat(250_000)}`;
  const started = performance.now();
  assert.equal(licenseAuthor(padded), null, "a line past its cap names no one");
  licenseAuthor(huge);
  assert.equal(licenseIdOf(huge), undefined);
  assert.ok(performance.now() - started < 200, `${Math.round(performance.now() - started)} ms`);
});

test("a LICENSE file is MIT, Apache 2.0, BSD or ISC by its fixed text, and GPL is none of them", () => {
  const bsd = "BSD 3-Clause License\n\nCopyright (c) 2025, Grace Hopper\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted provided that the following conditions are met:\n\n1. Redistributions of source code must retain the above copyright notice.\n\n2. Redistributions in binary form must reproduce the above copyright notice.\n";
  assert.equal(licenseIdOf(TEXT_MIT("Copyright (c) 2025 Grace Hopper")), "MIT");
  assert.equal(licenseIdOf(bsd), "BSD-2-Clause");
  assert.equal(licenseIdOf(`${bsd}\n3. Neither the name of the copyright holder nor the names of its contributors may be used.\n`), "BSD-3-Clause");
  assert.equal(licenseIdOf(`${bsd}\n3. All advertising materials mentioning features or use of this software must display an acknowledgement.\n`), undefined, "4-clause");
  assert.equal(licenseIdOf("ISC License\n\nCopyright (c) 2025 Grace Hopper\n\nPermission to use, copy, modify, and/or distribute this software for any\npurpose with or without fee is hereby granted.\n"), "ISC");
  assert.equal(licenseIdOf("Copyright (c) 2025 Grace Hopper\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n"), "ISC");
  assert.equal(licenseIdOf("Copyright (c) 2025 Grace Hopper\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted.\n"), undefined, "0BSD: the grant without the notice");
  assert.equal(licenseIdOf("                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007\n"), undefined);
});

// The texts as SPDX and choosealicense.com give them, wrapped as they come.
const SPDX_BSD3 = `BSD 3-Clause License

Copyright (c) 2025, Grace Hopper

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED.
`;
const SPDX_ISC = `Copyright (c) 2025 Grace Hopper

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS.
`;

test("the SPDX texts of BSD and ISC read as what they are: numbered or bulleted clauses, wrapped at any width, with or without a heading", () => {
  assert.equal(licenseIdOf(SPDX_BSD3), "BSD-3-Clause");
  assert.equal(licenseIdOf(SPDX_BSD3.replace(/^(\d)\. /gm, "* ")), "BSD-3-Clause", "bullets for numbers");
  assert.equal(licenseIdOf(SPDX_BSD3.replace(/^(\d)\. /gm, "  - ")), "BSD-3-Clause", "dashes, indented");
  assert.equal(licenseIdOf(SPDX_BSD3.replace(/\n3\. Neither[\s\S]*?permission\.\n/, "")), "BSD-2-Clause");
  assert.equal(licenseIdOf(SPDX_BSD3.replace("with or without\nmodification", "with or\nwithout modification")), "BSD-3-Clause", "wrapped elsewhere");
  assert.equal(licenseIdOf(SPDX_ISC), "ISC", "the standard wrapped text, no heading");
  assert.equal(licenseIdOf(`The ISC License\n\n${SPDX_ISC}`), "ISC");
  assert.equal(licenseIdOf(`ISC License (ISC)\n\n${SPDX_ISC}`), "ISC");
  assert.equal(licenseIdOf(`The MIT License\n\nCopyright (c) 2025 Grace Hopper\n`), "MIT");
  assert.equal(licenseIdOf(SPDX_ISC.replace("copyright notice and this permission notice appear in all copies.", "").replace("granted, provided that the above", "granted.")), undefined, "0BSD, wrapped");
  assert.equal(licenseIdOf(SPDX_BSD3.replace(/^3\. Neither the name of the copyright holder nor the names of its/m, "* All advertising materials mentioning features or use of this").replace(/^\d\. /gm, "* ")), undefined, "4-clause, bulleted");
  assert.equal(licenseIdOf(SPDX_BSD3.replace("3. Neither the name of", "3. Neither the\n   name of")), "BSD-3-Clause", "a clause wrapped in its first words");
  assert.equal(licenseIdOf(TEXT_MIT("Copyright (c) 2025 Grace Hopper").toLowerCase()), "MIT", "any case");
});

describe("the license texts and the field", () => {
  test("each of the four licenses has its text; CC0 its waiver; GPL its or-later notice; all rights reserved none", () => {
    const o = { year: 2026, toolName: "Plant Care" };
    assert.match(licenseFile("MIT", o)!, /Copyright \(c\) 2026 the Plant Care authors/);
    assert.match(licenseFile("MIT", { ...o, holder: "A $& B" })!, /Copyright \(c\) 2026 A \$& B\n/, "a name is written as it is");
    assert.match(licenseFile("GPL-3.0-or-later", o)!, /^Copyright \(c\) 2026 the Plant Care authors\n\nThis program is free software: .*either version 3 of the License, or \(at your option\) any later version\.\n\n {20}GNU GENERAL PUBLIC LICENSE/);
    assert.doesNotMatch(licenseFile("MIT", o)!, /\[year\]|\[fullname\]/);
    assert.match(licenseFile("CC0-1.0", o)!, /^To the extent possible under law, the Plant Care authors have waived all copyright and related or neighboring rights to Plant Care\.\n\nCreative Commons Legal Code/);
    assert.match(licenseFile("CC0-1.0", { ...o, holder: "Ada" })!, /^To the extent possible under law, Ada has waived/);
    assert.match(licenseFile("GPL-3.0-or-later", o)!, /TERMS AND CONDITIONS/);
    assert.equal(licenseFile("none", o), undefined);
    assert.equal(licenseFile("BSD-3-Clause", o), undefined, "an id Hewn has no text for: none written");
    assert.equal(LICENSE_CHOICES.length, 5);
  });

  test("a manifest's license needs ABI 2.7, and is an SPDX id or expression", () => {
    const f = ABI_FEATURES.find((x) => x.name === '"license"')!;
    assert.equal(f.since, "2.7");
    assert.ok(f.used({ license: "MIT" } as never));
    const m = JSON.parse(readFileSync(join(resolve(import.meta.dirname, "fixtures/running-log"), "capability.json"), "utf8"));
    assert.ok(validateManifest({ ...m, abi: "2.6", license: "MIT" }, m.id).some((e) => /"license".*2\.7/.test(e)), "refused below 2.7");
    assert.deepEqual(validateManifest({ ...m, abi: "2.7", license: "(MIT AND BSD-2-Clause) OR GPL-3.0-or-later" }, m.id), []);
    assert.ok(validateManifest({ ...m, abi: "2.7", license: "MIT; rm -rf" }, m.id).length > 0);
  });

  test("Official Tools say Apache-2.0, as seeds/LICENSE does", () => {
    const seeds = resolve(import.meta.dirname, "../seeds");
    assert.match(readFileSync(join(seeds, "LICENSE"), "utf8"), /Apache License\s+Version 2\.0/);
    for (const id of readdirSync(seeds, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
      const m = JSON.parse(readFileSync(join(seeds, id, "capability.json"), "utf8"));
      assert.equal(m.license, "Apache-2.0", id);
      assert.match(m.abi, /^2\.([7-9]|\d\d)$/, `${id}: \`license\` needs ABI 2.7 or later`);
    }
  });
});
