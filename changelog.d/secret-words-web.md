### Changes

- **Every secret is called a secret.** Settings › AI › Models says "Secret saved" or "No secret". A provider that refuses a secret says "refused that secret", Share… says "one of your secrets", and the Inbox does too when one turns up in a build. A box for a model secret is named for its provider ("Anthropic secret"). Two lines that explained secrets go from the Allow sheet and the review of a build. A service's own word (token, API key) is kept for the steps. The review of a change waiting for a secret names it as its row does ("Allow waits until the Webhook token is filled in"). A card in Official Apps puts what an app uses and works with each on a line of its own. See [Setup](docs/models.md#setup).

### Fixes

- **One full stop.** A line built from an error that ends in a full stop no longer gets a second one ("The read didn't finish: No intake in this step."), on the review of a build and on a suspended app.
