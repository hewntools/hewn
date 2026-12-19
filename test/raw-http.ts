// SPDX-License-Identifier: AGPL-3.0-or-later
// A request written on a socket as it is, for a server's answer to what a client library wouldn't send: an address
// that isn't one, a body that stops halfway, a connection dropped before the answer.
import { once } from "node:events";
import { connect, type Socket } from "node:net";

/** Where a server listens: a loopback port, or a unix socket's path. */
export type At = number | string;

export const dial = (at: At): Socket => (typeof at === "number" ? connect({ host: "127.0.0.1", port: at }) : connect(at));

/** The first line of the answer to `text` ("HTTP/1.1 400 Bad Request"); "closed" when the connection ends without one. */
export const firstLine = (at: At, text: string, waitMs = 5000) =>
  new Promise<string>((done) => {
    const c = dial(at);
    let got = "";
    const end = () => (c.destroy(), done(got.split("\r\n")[0] || "closed"));
    c.on("data", (d) => ((got += d), got.includes("\r\n") && end()));
    c.on("close", end);
    c.on("error", end);
    c.setTimeout(waitMs, end);
    c.write(text);
  });

/** GET `target`, written as given. */
export const ask = (at: At, target: string) => firstLine(at, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);

/** Write `text`, then drop the connection at once (a reset where the socket can send one), before any answer. */
export async function sendAndDrop(at: At, text: string, afterMs = 0) {
  const c = dial(at);
  c.on("error", () => {});
  await once(c, "connect");
  c.write(text);
  if (afterMs) await new Promise((r) => setTimeout(r, afterMs));
  // A unix socket has no reset: closing it with the answer unread does the same to the server's write.
  if (typeof at === "number") c.resetAndDestroy();
  else c.destroy();
}
