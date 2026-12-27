### Changes

- **Every secret is called a secret.** Settings › AI › Models says "Secret saved" or "No secret". A provider that refuses a secret says "refused that secret", Share… says "one of your secrets", and the Inbox does too when one turns up in a build. A box for a model secret is named for its provider ("Anthropic secret"). Two lines that explained secrets go from the Allow sheet and the review of a build. A service's own word (token, API key) is kept for the steps. The review of a change waiting for a secret names it ("Allow waits until the Tally secret is filled in"), and the secret to fill in is headed "Tally secret", what it is for under it. When a secret turns up in an agent's work, the Inbox says which ("Your Tally secret turned up in work by Claude Code, so change it, and Claude Code waits until you look"), and Look… says what to do in one sentence. Get started asks for "a read-only secret". A card in Official Apps puts what an app uses and works with each on a line of its own. See [Setup](docs/models.md#setup).

### Fixes

- **One full stop.** A line that ends with an error's own words, as on a suspended app, ends with one full stop, not two. A review whose read didn't finish says only that, with Read it again. A held change says in one line that "it passed its checks and goes live only if you allow it".
