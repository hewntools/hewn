### Fixes

- **Install from Get started opens the build page at once**, as an install from anywhere else does. The sheet no longer waits with a spinner on the button until the build ends.
- **A schedule written in cron reads in words**, such as "weekdays at 7:00 AM" or "every 15 minutes". One that reads as none of the usual kinds stays as written.
- **Info lists each operation with its kind**, and its HITL tag, as the Operations page does.
- **A cron schedule with Sunday written as 7 runs as it reads**: `0-7` runs every day and `5-7` Friday to Sunday. Before, `0-7` ran on Sundays only and `5-7` was refused.
