// SPDX-License-Identifier: AGPL-3.0-or-later
// The web client's reading of a host the owner types (web/app/hosts.js) gives the server's answers: the host a value
// gives (core hostOf) and whether it's on the owner's own network (core privateHost).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { privateHost } from "@hewntools/core/hosts.ts";
import { hostOf } from "@hewntools/core/platform/grants.ts";

const web = (await import(join(import.meta.dirname, "../packages/host-workerd/web/app/hosts.js"))) as { hostOf: (v: string) => string; privateHost: (h: string) => boolean };

test("the web client reads a typed value's host as the server does: a scheme only at the start, a user and password left out", () => {
  const values = ["https://feeds.example.com/rss", "feeds.example.com", " FEEDS.Example.com ", "http://user:pw@10.0.0.5:8080/admin", "user@nas.local", "x.com/?u=http://y.org", "ftp://files.example.org", "http://[::1]/", "localhost", "intranet", "not a host!", "", "https://", "192.168.1.20:8123", "https://a.b.example.co.uk:443/x?y#z", "javascript:alert(1)", "//example.com"];
  for (const v of values) assert.equal(web.hostOf(v), hostOf(v) ?? "", v);
  assert.equal(web.hostOf("http://user:pw@10.0.0.5:8080/admin"), "10.0.0.5");
  assert.equal(web.hostOf("x.com/?u=http://y.org"), "x.com");
});

test("the web client says a host is on the owner's own network when the server would", () => {
  for (const h of ["localhost", "a.localhost", "printer.local", "app.internal", "app.flycast", "APP.FLYCAST.", "box.home.arpa", "intranet", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.20", "169.254.169.254", "100.64.0.1", "127.0.0.1", "0.0.0.0", "224.0.0.1", "[::1]", "[::]", "[fd00::1]", "[fc00::1]", "[fe80::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:a00:1]", "198.18.0.1", "198.19.255.255", "[::7f00:1]", "[::127.0.0.1]", "[64:ff9b::7f00:1]", "[64:ff9b::a9fe:a9fe]", "[64:ff9b:1::1]", "[2002:7f00:1::]", "[2002:c0a8:101::1]", "[fec0::1]", "[ff02::1]", "[::ffff:0:7f00:1]", "[::ffff:0:a00:1]", "[2001:0:4136:e378:8000:63bf:3fff:fdd2]", "[1:2:3:4:5:6:7:8:9]", "[::g]"]) assert.equal(web.privateHost(h), privateHost(h), h);
  for (const h of ["example.com", "hewn.example.com", "flycast.example.com", "internal.example.org", "8.8.8.8", "172.32.0.1", "100.128.0.1", "[2606:4700:4700::1111]", "[::ffff:808:808]", "198.20.0.1", "[64:ff9b::808:808]", "[2002:808:808::1]", "[2001:db8:1::ffff:7f00:1]", "[::ffff:0:808:808]", "[2001:4860:4860::8888]"]) assert.equal(web.privateHost(h), privateHost(h), h);
  for (const h of ["nas.local", "10.0.0.5", "8.8.8.8", "api.open-meteo.com"]) assert.equal(web.privateHost(h), privateHost(h), h);
});
