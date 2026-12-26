### Fixes

- **A schedule waits while its app waits for you.** A schedule that comes due before you've allowed what its app reaches, such as just after an install or an update that asks for more, is skipped. It no longer shows as a failed run or counts toward pausing the schedule after three. Until you allow the app, **Info › Schedules** says it waits for your approval, with **View** to allow what it reaches, and it runs at its next time after that. See [Schedules](docs/using-hewn.md#schedules).
