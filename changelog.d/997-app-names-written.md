### Changes

- **Apps move to the manifest's new names when they change.** A new app's manifest is `app.json`, with the apps it calls under `requires.apps`. An app on the old names moves over the next time it's changed, and nothing else about it changes. A file you share always has `app.json`, so Hewn 0.4.x says it's from a newer Hewn. See [Writing an app](spec/tools.md#the-manifest).
