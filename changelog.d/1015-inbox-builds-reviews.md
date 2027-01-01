### Safety and limits

- **The review of a change names each operation it takes `HITL` off.** Until now, the review of an agent's change said only that the app has `HITL` operations, even when the change took `HITL` off one of them. See [Building apps](docs/building-apps.md#your-approval).

### Fixes

- On a hosted Hewn, Activity now shows the cost of a model call in the host's unit, and a call made before the Hewn was hosted keeps its cost in dollars. Until now it read "model $0". See [Using Hewn](docs/using-hewn.md#activity).
- An Official App deleted for good is now shown by its name in Activity and the Inbox, not by its id.
