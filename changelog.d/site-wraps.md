### Fixes

- **A site is shown whole.** On a phone, a site under Allowed to on a connection page wraps after a dot, never cut short.
- **What an app asks for reads as a sentence.** An Inbox line starts with a capital ("Wants to reach login.example.com"), and a secret is named as on the app page ("Needs the Tally secret"), never by its key. A model secret about to expire, a spend cap reached, and Claude Code not signed in each say what happens and what to do, in one sentence. See [Using Hewn](docs/using-hewn.md#the-inbox).
- **The reason, behind Why.** When a service can't be reached as a secret is saved, the reason is behind **Why**, under the one line that says the secret is saved.
