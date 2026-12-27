### Changes

- **Times follow your browser and your computer**: clocks are 12 or 24 hours as your locale writes them, a schedule reads "Daily at 6:00 PM" or "Daily at 18:00", and a time zone is named in words, "Stockholm (Central European Time)". `hewn doctor`, `hewn agents` and `hewn models` show local times instead of UTC. See [Schedules](docs/using-hewn.md#schedules).
- **Words instead of ids and raw errors**: Activity names a schedule by when it runs and says what an agent may do in a sentence. An app's Info says what each operation it was allowed does, not its name. A widget that can't show, a failed call and a CLI command that fails say so in one plain line, and the CLI puts the raw detail on the line under it.
