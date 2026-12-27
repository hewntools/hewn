### New

- **Dates in your language.** Settings › General has a **Dates** row next to Time zone. It shows how a date looks, and **Change…** picks the language apps write dates and times in. Until you pick one, it follows the browser you first opened Hewn in. See [Using Hewn](docs/using-hewn.md).
- **Apps know your time zone and language.** An app's operations get `ctx.timeZone` and `ctx.locale` (ABI 2.9), so "today" is your day, not the server's. A widget writes a date as a `<time>` that Hewn writes out in the reader's language. See [Dates in a widget](spec/tools.md#dates-in-a-widget-since-29).

### Changes

- **Official apps count your day.** Habits, Gift Ideas, Kid Quotes, Plant Log, Reading List, Running Log, Todoist Today, Garmin Trend, Notion Backlog and Daily Brief count today in your time zone. Before, some of them counted it by the clock of the computer Hewn runs on.
- **Widgets write dates your way.** The Habits, Gift Ideas, Kid Quotes and Todoist Today widgets show their dates and times in your language, and Daily Brief writes its day that way too.
