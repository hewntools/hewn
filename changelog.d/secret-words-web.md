### Changes

- **Every secret is called a secret.** Settings › AI › Models says "Secret saved" or "No secret", and its box is named for the provider ("Anthropic secret"). A provider that refuses a new one says why, and that the one you had stays. A service's own word (token, API key) stays in the steps. See [Setup](docs/models.md#setup).
- **Share… names your secrets.** A secret found in an app reads "your Tally secret", and an app's two or more are numbered ("your Tally secret 2"), as Allowed to lists them. See [Sharing an app](docs/sharing.md#sharing-an-app).
- **A secret that turns up in an agent's work.** The Inbox says which secret it was and which agent, by the name the agent had if you've since disconnected it. **Look…** says in one sentence to change it where you got it, or to disconnect the agent on Agents. See [Apps an agent writes itself](docs/building-tools.md#submission-limits).
- **A change waiting for a secret.** Its review says "Allow waits until the Tally secret is filled in", and `hewn review` says it in one sentence too. The box to fill in is headed "Tally secret" ("Tally secret 1" and "Tally secret 2" when there are two), with what it's for under it. Two lines that explained secrets and access go from the review. See [Your approval](docs/building-tools.md#your-approval).

### Fixes

- **One full stop.** A line that ends with an error's own words, as on a suspended app, ends with one full stop, not two. A review whose read didn't finish says only that, with **Read it again**. See [What the code does](docs/building-tools.md#what-the-code-does).
