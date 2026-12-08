// SPDX-License-Identifier: AGPL-3.0-or-later
// A stand-in for `security` in tests: Claude Code's keychain on this Hewn and its password, kept in memory (the keychain
// file made on disk, empty). Never the real Keychain: a test that reached it could put a password prompt on your screen.
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { SecurityRun } from "@hewntools/cli/builders/sign-in.ts";

/** The words of one `security -i` line, quoted ones unquoted. */
const words = (line: string) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]));
const opt = (w: string[], name: string) => w[w.indexOf(name) + 1];

export function fakeKeychain() {
  /** Passwords in your login keychain, by "service|account". */
  const items = new Map<string, string>();
  /** Keychains made, by file: their password. */
  const keychains = new Map<string, string>();
  const calls: { args: string[]; input?: string; keychainOf?: string }[] = [];
  const answer = (status: number, stdout = "", stderr = "") => ({ status, stdout, stderr });
  // Its password is in your login keychain, named by its path in every call on it: never whichever is on the search list.
  const yours = join(userInfo().homedir, "Library", "Keychains", "login.keychain-db");
  const command = (w: string[]) => {
    if (/-generic-password$/.test(w[0]) && w.at(-1) !== yours) return answer(1, "", `fake security: ${w[0]} without your login keychain named (${w.at(-1)})`);
    switch (w[0]) {
      case "find-generic-password": {
        const v = items.get(`${opt(w, "-s")}|${opt(w, "-a")}`);
        return v === undefined ? answer(44, "", "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.") : answer(0, `${v}\n`);
      }
      case "add-generic-password":
        items.set(`${opt(w, "-s")}|${opt(w, "-a")}`, opt(w, "-w"));
        return answer(0);
      case "delete-generic-password":
        return items.delete(`${opt(w, "-s")}|${opt(w, "-a")}`) ? answer(0) : answer(44, "", "could not be found");
      case "create-keychain":
        keychains.set(w.at(-1)!, opt(w, "-p"));
        writeFileSync(w.at(-1)!, "");
        return answer(0);
      case "unlock-keychain":
        return keychains.get(w.at(-1)!) === opt(w, "-p") ? answer(0) : answer(0, "", "security: SecKeychainUnlock: The user name or passphrase you entered is not correct.\nunlock-keychain: returned -25293");
      case "set-keychain-settings":
        return answer(0);
      default:
        return answer(1, "", `fake security: no ${w[0]}`);
    }
  };
  const run: SecurityRun = async (args, o = {}) => {
    calls.push({ args, ...(o.input ? { input: o.input } : {}), ...(o.keychainOf ? { keychainOf: o.keychainOf } : {}) });
    if (args[0] === "-i") return command(words((o.input ?? "").trim()));
    return command(args);
  };
  return { run, calls, items, keychains };
}
