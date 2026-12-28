### New

- **A hitl call from the page of an app runs at once.** A press on that page is yours, so the call runs with no sheet from Hewn. On Hewn Feedback, you confirm **Post** on the page first, with the subject and the text. See [agents](docs/agents.md#what-agents-can-do).
- **Deletes from an agent wait for you each time.** Deleting a person, a kid, a plant, a habit or an idea, and `forget_chat` on Telegram, are hitl. A call to one from an agent waits for you every time, and you allow each by itself, as **Allow all** isn't offered for them. See [agents](docs/agents.md#what-agents-can-do).

### Changes

- **Apps built on an earlier 0.5.0 candidate may need a change.** Builders were told then not to ask before a hitl call from a page. A tap on such a page now runs the call with no question, so ask for a change that asks first on the page.

### Safety and limits

- **A page changed in Auto Mode is trusted as yours.** In Auto Mode, an agent can change the page of an app with a hitl operation, and the change goes live without your review. A call from that page then runs with no yes. Until 0.5.1 fixes this ([#869](https://github.com/hewntools/hewn/issues/869)), keep agents that change such apps on **Checking required**. See [Auto Mode](docs/building-tools.md#your-approval).
- **The first version of each of these deletes is still there.** An agent can still call it. It waits for you as any delete does, but **Allow all** covers it.
