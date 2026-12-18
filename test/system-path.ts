// SPDX-License-Identifier: AGPL-3.0-or-later
// The PATH of a command a test runs in a sandbox: the system's folders, the same wherever the tests run. The test
// process's own PATH can name another program first (Claude Code puts a stand-in for `rm` there for the shell commands
// it runs). A sandbox that doesn't start it makes `sh` answer 126, and a "must fail" assert then passes for the wrong
// reason. /usr/local/bin is last, for a bwrap installed there: the system's own programs are found before it.
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin";

/** This process's environment as it is now, with that PATH. */
export const withSystemPath = (): NodeJS.ProcessEnv => ({ ...process.env, PATH: SYSTEM_PATH });
