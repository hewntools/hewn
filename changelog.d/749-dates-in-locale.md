### New

- **Dates in your language.** Settings › General has a **Dates** row next to Time zone. The row shows how a date looks, and **Change…** picks the language apps write dates and times in. Until you pick one, dates are written in English as the region of your browser writes them (day and month order, 12 or 24 hours). See [Using Hewn](docs/using-hewn.md).
- **Apps know your time zone and language.** An app's operations get `ctx.timeZone` and `ctx.locale` (ABI 2.9), so "today" is your day, not the server's. A widget writes a date as a `<time>`, and Hewn writes it out in the language set under Dates. A page gets them as `hewn.locale` and `hewn.timeZone`. See [Dates in a widget](spec/tools.md#dates-in-a-widget-since-29).

### Changes

- **Official apps count your day.** Habits, Gift Ideas, Kid Quotes, Plant Log, Reading List, Running Log, Todoist Today, Garmin Trend, Notion Backlog and Daily Brief count today in your time zone, on their pages too. Before, some of them counted it by the clock of the computer Hewn runs on.
- **Widgets write dates your way.** The Habits, Gift Ideas, Kid Quotes and Todoist Today widgets show their dates and times in your language, and the day at the top of Daily Brief is written that way too, on Home and in an agent's chat.
- **Pages of the official apps write dates your way.** They write dates in the language set under Dates, as Home does, not in the language of the browser.
