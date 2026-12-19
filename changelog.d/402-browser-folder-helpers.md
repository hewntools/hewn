### Fixes

- The browser Hewn uses to check a tool's screen and widgets no longer leaves its folder in the temp folder when it closes. The browser's helper processes could still write to that folder for a moment after Hewn removed it, which made it again. Hewn now removes it once they are gone.
