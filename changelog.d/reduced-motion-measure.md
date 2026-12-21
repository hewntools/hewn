### Fixes

- **With Reduce Motion on, a page no longer measures where things were a moment ago.** Hewn's stylesheet, which a tool's screen can use too, gave every change of style a very short transition there, so a page that moved something and measured it at once got its old place. See [Writing a tool](spec/tools.md#tool-uis).
