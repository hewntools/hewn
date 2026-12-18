// SPDX-License-Identifier: AGPL-3.0-or-later
// hewn doctor's probe of the processes Hewn wrote down (#334): gone, there (someone's), or not a pid at all.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deadPid, leftoverWorkerd, staleSupervisor, startMark } from "@hewntools/cli/pids.ts";
import { isLeftover } from "@hewntools/cli/supervisor/group.ts";

// Until the child has exec'd, its command line is still the forked runner's.
async function until(ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("deadPid: a process that has exited is gone; this one, and another user's (EPERM), are there; no pid is no answer", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  assert.equal(deadPid(gone), gone);
  assert.equal(deadPid(process.pid), undefined);
  // pid 1 is root's: kill 0 is refused (EPERM) for a user, so it counts as there.
  if (process.getuid?.() !== 0) assert.equal(deadPid(1), undefined);
  for (const none of [undefined, null, 0, -1, "12", 1.5]) assert.equal(deadPid(none), undefined, String(none));
});

test("staleSupervisor: the pid in supervisor.json counts as gone when it's gone, or has another start mark than the file recorded (used again)", async () => {
  // macOS's lstart counts whole seconds: start the other one in a later second than this process, as a reused pid is.
  await new Promise((r) => setTimeout(r, 1100));
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: "ignore" });
  try {
    await until(() => startMark(other.pid!) !== undefined);
    const mine = startMark(process.pid)!;
    assert.equal(staleSupervisor(process.pid, mine), undefined, "the same process: may be the one");
    assert.equal(staleSupervisor(other.pid, mine), other.pid, "a pid now held by a process that started otherwise");
    assert.equal(staleSupervisor(process.pid, undefined), undefined, "an older Hewn's file, with no mark");
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
    assert.equal(staleSupervisor(gone, mine), gone);
    // A mark is the system's own record of the start, not a time read now: it reads the same each time.
    assert.equal(startMark(process.pid), mine);
    // Nor does it move with the reader's time zone (the supervisor and doctor may run under different ones).
    const tz = process.env.TZ;
    try {
      process.env.TZ = "Asia/Tokyo";
      const tokyo = startMark(process.pid);
      process.env.TZ = "America/New_York";
      assert.equal(startMark(process.pid), tokyo);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  } finally {
    other.kill("SIGKILL");
  }
});

test("isLeftover: a live pid counts as this home's workerd only when it runs this home's config (a reused pid doesn't)", async () => {
  const config = join(tmpdir(), "hewn-pids-home", "workerd", "config.capnp");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", config], { detached: true, stdio: "ignore" });
  try {
    await until(() => isLeftover(child.pid!, config));
    assert.equal(isLeftover(child.pid!, join(tmpdir(), "another-home", "workerd", "config.capnp")), false, "another home's config");
    assert.equal(isLeftover(process.pid, config), false, "a live process that isn't a workerd of this home");
  } finally {
    child.kill("SIGKILL");
  }
});

test("leftoverWorkerd: from a real home, the recorded pid when it runs that home's config; nothing for no folder or someone else's pid", async () => {
  const root = mkdtempSync(join(tmpdir(), "hewn-pids-home-"));
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", join(realpathSync(root), "workerd", "config.capnp")], { detached: true, stdio: "ignore" });
  try {
    assert.equal(leftoverWorkerd(root), undefined, "no workerd folder");
    mkdirSync(join(root, "workerd"));
    writeFileSync(join(root, "workerd", "workerd.pid"), String(child.pid));
    await until(() => leftoverWorkerd(root) === child.pid);
    writeFileSync(join(root, "workerd", "workerd.pid"), String(process.pid));
    assert.equal(leftoverWorkerd(root), undefined, "a pid that isn't this home's workerd");
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});

// The CLI's own wiring (cli.ts): supervisor.json's pid and start mark go to staleSupervisor, the home's folder to
// leftoverWorkerd. Doctor's words are tested with both stubbed (service.test.ts), the two probes on their own above.
test("hewn doctor, run on a real home: a supervisor.json whose pid has exited, or is another process's by now, is left from a Hewn that stopped, and this home's workerd of that run is named; what answers on its port is asked only for its health", async () => {
  const home = mkdtempSync(join(tmpdir(), "hewn-doctor-left-"));
  // What answers on the port supervisor.json names (another Hewn, or this home's workerd of the run that died).
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${new URL(req.url ?? "/", "http://x").pathname}${req.headers["x-hewn-admin"] || req.headers["x-hewn-control"] ? " with a token" : ""}`);
    if (req.url === "/health") return void res.end("ok");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ proof: "0".repeat(64) }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  const left = (pid: number, start: string) => writeFileSync(join(home, "supervisor.json"), JSON.stringify({ url, adminToken: "t", control: { url, token: "t" }, pid, start }));
  const cli = fileURLToPath(new URL("../packages/cli/src/cli.ts", import.meta.url));
  /** What `hewn doctor` prints for this home, and what it asked of the port meanwhile (each request once). */
  const doctor = async () => {
    asked.length = 0;
    const out = await new Promise<string>((done) => execFile(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "doctor"], { env: { ...process.env, HEWN_HOME: home } }, (_e, stdout) => done(stdout)));
    return { out, asked: [...new Set(asked)].sort() };
  };
  const stopped = (pid: number) => `something answers on port ${port}, but not as this home's Hewn: ${home}'s supervisor.json is left from a Hewn that stopped (pid ${pid})`;
  const workerd = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", join(realpathSync(home), "workerd", "config.capnp")], { detached: true, stdio: "ignore" });
  try {
    const mine = startMark(process.pid)!;
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;

    // The pid has exited: the file is left over, and what answers is asked for nothing but its health.
    left(gone, mine);
    const exited = await doctor();
    assert.ok(exited.out.includes(stopped(gone)), exited.out);
    assert.deepEqual(exited.asked, ["GET /health"]);

    // A live pid with another start than the file recorded (used again since): left over just the same.
    left(process.pid, "a start that isn't this process's");
    const reused = await doctor();
    assert.ok(reused.out.includes(stopped(process.pid)), reused.out);
    assert.deepEqual(reused.asked, ["GET /health"]);

    // That pid with the start the file recorded may be this home's supervisor: asked to show it is, sent no token.
    left(process.pid, mine);
    const maybe = await doctor();
    assert.ok(!maybe.out.includes("is left from a Hewn that stopped"), maybe.out);
    assert.deepEqual(maybe.asked, ["GET /_admin/proof", "GET /control/proof", "GET /health"]);

    // The supervisor gone, its workerd of that run not: the pid in this home's workerd folder, running this home's config.
    left(gone, mine);
    mkdirSync(join(home, "workerd"), { recursive: true });
    writeFileSync(join(home, "workerd", "workerd.pid"), String(workerd.pid));
    await until(() => leftoverWorkerd(home) === workerd.pid);
    const leftover = await doctor();
    assert.ok(leftover.out.includes(`this home's Hewn stopped (pid ${gone}), but its workerd from that run (pid ${workerd.pid}) still answers on port ${port}`), leftover.out);
    assert.deepEqual(leftover.asked, ["GET /health"]);
  } finally {
    workerd.kill("SIGKILL");
    await new Promise((done) => server.close(done));
    rmSync(home, { recursive: true, force: true });
  }
});
