### Fixes

- **A call with input that can't run fails at once.** Before, an agent's call that waits for you was put in the Inbox even when its input was wrong, and it failed only after you allowed it. Now it fails right away, and nothing waits for you.
