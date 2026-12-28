### Fixes

- **An app you deleted is named and brought back as itself.** An app that needs it, such as Daily Brief needing Telegram, shows the deleted one with its glyph and name, and **Restore it** brings back the copy you deleted last. What you allowed for it still counts once it's back, so nothing is asked again, and its row says what it does there ("Write to Telegram"), not "Use". See [Deleting an app](docs/building-tools.md#deleting-an-app).
- **Every grant can be revoked.** Model access and a secret have **Revoke** under **Allowed to** on Info, beside the tier choice or **Replace**. A secret revoked is kept until you allow it again. See [Info](docs/using-hewn.md#a-tools-page).
- **Deleted apps show their glyph.** Settings › Data lists each deleted app as Home did, and **Delete forever…** asks for its id typed, as **Start over** does. See [Deleting an app](docs/building-tools.md#deleting-an-app).
