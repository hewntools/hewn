### Fixes

- **Ghost Deck shows the post published last.** After an older post was edited, Ghost Deck showed that one as the last post. The Ghost connection's `list_posts` takes an optional `order`, and Ghost Deck asks for the newest published first. See [Ghost](docs/connections.md#hewns-ghost-connection).
