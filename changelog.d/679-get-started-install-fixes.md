### Fixes

- **Open on Get started's first step** opens an installed app while another app installs. Before, it said the app wasn't installed now.
- **A slow install from Get started** keeps showing Installing until it's done, while you can still open your apps and set things up. Leave Get started and come back, and Install waits for the same install. Before, Install came back after a minute, and a tap started the install again.
- **An install that didn't go live** says so in a message with **See why** and a close button. Before, See why was the only way to close it.
- **Not now on what a new app can do without** opens the app with its back button to Get started, when the install began there. Before, its back button went to Home.
- **The background step in Get started** says to stop Hewn with Ctrl-C first, then run `hewn service install` in that terminal. `hewn service install` and `hewn setup` now stop and say why while a Hewn runs in a terminal or something else answers on its port, instead of installing a service that can't start. See [Troubleshooting](docs/troubleshooting.md).
- **An app named in Get started** when it isn't installed, or can't take a change from there, shows the app glyph beside the name, as everywhere else in Hewn.
