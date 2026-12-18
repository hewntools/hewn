// SPDX-License-Identifier: AGPL-3.0-or-later
// The supervisor's own server on this machine's loopback (the platform's calls to it, and the CLI's): what it is sent
// never ends Hewn.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ask, firstLine } from "./raw-http.ts";
import { startTestHost, type TestHost } from "./workerd-helpers.ts";

describe("the supervisor's own server (workerd host)", () => {
  let h: TestHost;
  before(async () => {
    h = await startTestHost();
  });
  after(() => h?.stop());

  const status = async () => (await fetch(`${h.sv.control.url}/control/status`, { method: "POST", headers: { "x-hewn-control": h.sv.control.token } })).status;

  test("a request it can't read is answered 400, and Hewn keeps running", async () => {
    const port = Number(new URL(h.sv.control.url).port);
    assert.equal(await status(), 200);
    // An address that isn't one, with no token and with one.
    for (const target of ["//", "http://[", "//[/control/status"]) assert.equal(await ask(port, target), "HTTP/1.1 400 Bad Request", target);
    assert.equal(await firstLine(port, `POST // HTTP/1.1\r\nHost: x\r\nx-hewn-control: ${h.sv.control.token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`), "HTTP/1.1 400 Bad Request");
    // The same server, still: no token, no answer; the CLI's token, its answer; and the platform behind it.
    assert.equal(await ask(port, "/x"), "HTTP/1.1 401 Unauthorized");
    assert.equal(await status(), 200);
    assert.equal((await fetch(`${h.sv.url}/health`)).status, 200);
  });
});
