### Changes

- **The page of an app runs its own hitl calls.** A press on the page of an app is yours, so its hitl call runs at once, and the page asks you first in its own words. Hewn Feedback asks on its page before **Post**, and no sheet from Hewn comes up over it. See [agents](docs/agents.md#what-agents-can-do).
- **Deletes from an agent wait for you each time.** Deleting a person, a kid, a plant, a habit or an idea, and **Forget chat** on Telegram, are hitl. An agent's call to one waits for you every time, and the sheet says what it deletes. **Allow all** doesn't cover them.
- **Apps built on an earlier 0.5.0 candidate may need a change.** The builder was told then that Hewn asks before a hitl call from a page. A page built that way now runs the call on a tap with no question, so ask its builder to make the page ask first.

### Safety and limits

- **A page changed in Auto Mode is trusted as yours.** An agent on Auto Mode can change the page of an app that has a hitl operation without your review. A call from that page then runs with no yes. Until [#869](https://github.com/hewntools/hewn/issues/869) closes this in 0.5.1, keep agents that change such apps on **Checking required**. See [Auto Mode](docs/building-tools.md#your-approval).
- **The older version of each delete is still there.** An agent can still call the first version of these deletes. It waits for you as any delete does, but **Allow all** covers it, until that version goes.
