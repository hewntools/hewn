### Fixes

- **Hewn on your public address opens after many reloads.** Through a tunnel or a proxy, every visitor counts as one, and each page load fetched dozens of files under the limit for requests. A few devices reloading in the same minute could leave the page on its loader. The files of the web client now have a limit of their own, which fits more than a hundred loads a minute. See [Using Hewn from anywhere](docs/remote-access.md).
