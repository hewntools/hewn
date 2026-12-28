### Fixes

- **A build waits before its next try while the sign-in for Claude Code is being renewed.** The wait is 90 seconds, or 10 seconds when the Keychain doesn't answer. Before, the next try started at once and failed the same way. The build log says how long it waits.
