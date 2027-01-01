### Changes

- **The review of a change names each operation it takes `HITL` off.** Until now, the review of an agent's change said only that the app has `HITL` operations, even when the change took `HITL` off one of them. Approving works as before. See [Building apps](docs/building-apps.md#your-approval).

### Fixes

- On a hosted Hewn, Activity now shows the cost of a model call in the host's unit. Until now it read "model $0".
- An Official App deleted permanently is now named by its name in Activity and the Inbox, not by its id, where another app's row mentions it.
