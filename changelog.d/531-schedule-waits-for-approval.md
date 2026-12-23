### Fixes

- **A schedule waits while its tool waits for you.** A tool's schedule that comes due before you've authorized what the tool reaches (a tool just installed with a suggested schedule, or after an update that asks for more) is skipped: it no longer shows as a failed run on the tool's page, and it no longer counts toward pausing the schedule after three. It runs at its next time once you've authorized the tool, and until then **Info › Schedules** says it waits for your approval, with **View** to allow what it reaches. See [Schedules](docs/using-hewn.md#schedules).
