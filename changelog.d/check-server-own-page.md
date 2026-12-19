### Safety and limits

- **The check's own server answers only the tool's page it checks.** Another program on the machine could call the checked tool's operations while a check ran. Each check now gives its page a key of its own. The browser's requests that go nowhere now go to a port the check holds, not to one another program could take.
