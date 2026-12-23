### Fixes

- **A backup folder chosen in Settings is kept.** On a Hewn running on this machine, **Save** under Settings › Data › Folder said the folder was saved, but backups still went to the default folder. Now they go where you chose, and Settings shows it. A folder typed as `~/…` is in the home folder of the account Hewn runs as, as in a terminal, and a folder that can't be used is refused in plain words, such as a disk that isn't connected or a folder macOS keeps private. See [Your data](docs/data.md).
