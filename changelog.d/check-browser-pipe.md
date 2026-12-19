### Safety and limits

- **The browser that checks a tool's screens takes orders from Hewn alone.** While a check ran, the browser listened on a local port, and another program on the machine could connect to it. It now speaks to Hewn over a private pipe and listens on no port. It also refuses downloads: with a full Chrome as the check's browser, a tool's page could leave a file in your Downloads.
