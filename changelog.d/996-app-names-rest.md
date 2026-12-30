### Changes

- **App names in the terminal, settings, metrics and links.** The names a script, a dashboard or a bookmark reads say "app" now. Each old name below keeps working through 0.5.x and is removed in 0.6.0.
- `hewn status --json` has `apps`, `supervisor.appsPid` and `supervisor.appsRestarts`, and `hewn feedback --json` has `appId`. The old keys are still there, with the same values. See [Building apps](docs/building-tools.md#from-the-terminal).
- A file from `hewn export` names its app as `app`, and as `capability` too. See [Your data](docs/data.md).
- The data limit settings are `appDataLimitMB` and `appDataLimitsMB`. The old names `toolDataLimitMB` and `toolDataLimitsMB` work too. A change with both names and different values takes the one that changes the limit, and is refused if both would. A `platform.json` with both is read by the old name, and `hewn doctor` says which line to delete. See [Your data](docs/data.md#size-limit).
- The metrics `hewn_apps` and `hewn_apps_used` are sent, and `hewn_tools` and `hewn_tools_used` too, with the same values. See [Remote access](docs/remote-access.md#metrics-hewn_metrics_port).
- The usage counts, sent only after your yes, call the number of apps `apps`. See [What Hewn sends](docs/what-hewn-sends.md).
- A shared app's file says which app it is under `app`, and under `tool` too, so a Hewn before 0.5.0 still installs it. A file from before 0.5.0 installs here too. See [Sharing apps](docs/sharing.md).
- The web client's links are `#/new/apps/<id>` and `#/activity?app=<id>`. A bookmark or an Inbox row with an old link (`#/new/tools/<id>`, `#/activity?capability=<id>`) still opens the same page.
- The terminal's tables head the app column "app".
- For hosts ([remote builder](docs/internal/remote-builder.md)): a build request and an app's model call carry `appId` beside `capabilityId`, the same value. Both are sent until 0.6.0, then `appId` alone.
