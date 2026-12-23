### Fixes

- **A widget's check gives the same answer whichever day it runs.** A widget that shows a date is also checked with each part of the date at the widest of its own form (Wednesday 10 September, Wed 10 May written short), so a version that fits on the day it is built also fits on every other day. A size that doesn't fit then fails, and the build's log quotes the text and says what to change. Only dates in English words are found. See [Widgets](docs/capabilities.md#widgets).
