### New

- **Hand Hewn its secrets key at start.** Hewn can now take the key that encrypts your stored secrets from a file you give it each time it starts, as a container does with its secrets. It keeps the key in memory and never writes it to its data. `hewn secrets-key new <file>` makes one. A key that isn't the home's doesn't start: `hewn secrets-key new --yes` makes it the home's new one. See [Your data](docs/data.md#the-secrets-key).

### Safety and limits

- **No new secrets key over secrets.** Hewn no longer makes a new key for a home that holds secrets whose key it can't find, which made them unreadable without a word. It doesn't start, and says how to bring the key back. See [Troubleshooting](docs/troubleshooting.md#install-and-start).
