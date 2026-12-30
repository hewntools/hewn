### Changes

- **The manifest's new names.** An app's manifest can be named `app.json`, and it lists the apps it calls under `requires.apps`. The old names, `capability.json` and `requires.capabilities`, still work through 0.5.x and go in 0.6.0. A folder with both files, or a manifest with both fields, is refused. See [Writing an app](spec/tools.md#the-manifest).
