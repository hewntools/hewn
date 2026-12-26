### New

- **The secrets key, handed in at start.** The key that encrypts your stored secrets can come from a file you hand in each time Hewn starts, as a container does with its secrets. It's kept in memory and never written to your data. `hewn secrets-key new <file>` makes one. With a key that isn't the home's, Hewn doesn't start, and `hewn secrets-key new --yes` makes it the home's new one. See [Your data](docs/data.md#the-secrets-key).

### Safety and limits

- **No new secrets key over secrets.** A home that holds secrets whose key is missing no longer gets a new key, which made them unreadable without a word. Hewn doesn't start, and says how to bring the key back. See [Troubleshooting](docs/troubleshooting.md#install-and-start).
