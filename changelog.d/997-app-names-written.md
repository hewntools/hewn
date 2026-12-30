### Changes

- **Apps move to the manifest's new names as you use them.** A new app's manifest is `app.json`, with the apps it calls under `requires.apps`. An app on the old names moves over the next time it's changed or shared, and nothing else about it changes. A shared file from Hewn 0.5.0 can't be installed on 0.4.x. See [Writing an app](spec/tools.md#the-manifest).
