// SPDX-License-Identifier: AGPL-3.0-or-later
// The data limits' old names (host-workerd/src/surface/old-names.ts, hewn #996): read as the new until 0.6.0, and a
// setting under both names with different values resolved by a stated rule or refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { KEPT, newSettingNames, oldNamesOf, withOldSettingNames } from "@hewntools/host-workerd/surface/old-names.ts";

test("an old name is read as the new one, and is gone from the result", () => {
  assert.deepEqual(newSettingNames({ toolDataLimitMB: 250, toolDataLimitsMB: { a: 1 }, sandbox: true }, "The change"), { appDataLimitMB: 250, appDataLimitsMB: { a: 1 }, sandbox: true });
  assert.deepEqual(newSettingNames({ appDataLimitMB: 250 }, "The change"), { appDataLimitMB: 250 });
  assert.deepEqual(newSettingNames({ appDataLimitMB: 250, toolDataLimitMB: 250 }, "The change"), { appDataLimitMB: 250 }, "both, the same");
  assert.deepEqual(newSettingNames({ appDataLimitsMB: { a: 1, b: 2 }, toolDataLimitsMB: { b: 2, a: 1 } }, "The change"), { appDataLimitsMB: { a: 1, b: 2 } }, "the same limits in another order");
});

test("both names with different values: refused, naming both, unless one is the setting as it is", () => {
  assert.throws(() => newSettingNames({ appDataLimitMB: 300, toolDataLimitMB: 400 }, "The change"), /^Error: The change has both appDataLimitMB and toolDataLimitMB, its old name, with different values\. Keep appDataLimitMB: toolDataLimitMB is removed in 0\.6\.0\.$/);
  assert.throws(() => newSettingNames({ appDataLimitMB: 300, toolDataLimitMB: 400 }, "The change", { appDataLimitMB: 100 }), /has both appDataLimitMB and toolDataLimitMB/);
  // A script read the settings (both names), changed one, and sent them all back: the one it changed is taken.
  assert.deepEqual(newSettingNames({ appDataLimitMB: 100, toolDataLimitMB: 400 }, "The change", { appDataLimitMB: 100 }), { appDataLimitMB: 400 });
  assert.deepEqual(newSettingNames({ appDataLimitMB: 300, toolDataLimitMB: 100 }, "The change", { appDataLimitMB: 100 }), { appDataLimitMB: 300 });
  // What Hewn stored under both (only a downgrade leaves that, the old name written last): the old name's, never a refusal.
  assert.deepEqual(newSettingNames({ appDataLimitMB: 300, toolDataLimitMB: 400 }, KEPT), { appDataLimitMB: 400 });
});

test("answers carry both names; a write under the new name names the old one to drop", () => {
  assert.deepEqual(withOldSettingNames({ appDataLimitMB: 100, appDataLimitsMB: { a: 1 }, sandbox: true }), { appDataLimitMB: 100, appDataLimitsMB: { a: 1 }, sandbox: true, toolDataLimitMB: 100, toolDataLimitsMB: { a: 1 } });
  assert.deepEqual(withOldSettingNames({ appDataLimitMB: 100 }), { appDataLimitMB: 100, toolDataLimitMB: 100 });
  assert.deepEqual(oldNamesOf(["appDataLimitMB", "sandbox"]), ["toolDataLimitMB"]);
});
