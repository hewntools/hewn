### Fixes

- An agent that names an app that isn't there, or one it may not see, is now told "no app", not "no capability".
- Apps are now called apps in the intake's prompt, where it said capability and tool.
- An agent that hands over an app with `apps_submit` is now told that it is checked and, when code reading is on, its code is read, usually in under a minute, not that a builder works on it for 2–10 minutes.
- An agent is now told in `apps_list`, `apps_invoke` and `apps_create` that it calls a connection's operations as it calls an app's, under the same rules.
- Builders are now told in the Skill for building an app that code which tests the kind of `ctx.caller` must accept both `"capability"` and `"app"`. It showed only `"capability"` before, which another app's call stops sending in 0.6.0.
- The two sections of the builder's brief are now found with `hewn_docs` by their anchors from before 0.5.0, `capability.json` and "Calling other capabilities (composition)". They were answered with "No section" before.
