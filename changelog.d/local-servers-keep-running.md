### Safety and limits

- **Hewn keeps running when one of its own local servers is sent something it can't read.** Hewn runs a few small servers on your machine for its own parts: one between its processes, one that a tool's screens are checked on, and the builders' way out to the internet. A request or an answer that one of them couldn't read stopped that server, and Hewn with it. Each now refuses what it can't read and goes on.
