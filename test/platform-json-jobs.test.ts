// SPDX-License-Identifier: AGPL-3.0-or-later
// hewn serve keeps who builds tools in its own settings (Settings › AI): a "builder" or "intake" in platform.json
// is never read, so it says so at start (#312).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unreadJobsLine } from "@hewntools/cli/config.ts";
import { openHome } from "@hewntools/cli/home.ts";

test("platform.json's builder and intake: named at start, alone or together; nothing when neither is there, or when hosted", () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-jobs-"));
  try {
    const home = openHome(root);
    const file = join(root, "platform.json");
    const line = (json: unknown, hosted?: boolean) => (writeFileSync(file, JSON.stringify(json)), unreadJobsLine(home, { hosted }));

    assert.equal(unreadJobsLine(home), undefined, "no platform.json");
    assert.equal(line({ backupDir: join(root, "b"), publicListen: "0.0.0.0" }), undefined, "other settings only");
    assert.equal(
      line({ builder: "claude" }),
      `platform.json has "builder", which hewn serve doesn't read: who builds tools is chosen in Settings › AI (hewn open). Remove it from ${file} to stop this line.`,
    );
    assert.match(line({ intake: "codex" })!, /^platform\.json has "intake", which hewn serve doesn't read: .* Remove it from /);
    assert.match(line({ builder: "codex", intake: "codex" })!, /^platform\.json has "builder" and "intake", which hewn serve doesn't read: .* Remove them from /);
    assert.equal(line({ builder: "claude", intake: "claude" }, true), undefined, "hosted: the host builds, and the owner has no terminal");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
