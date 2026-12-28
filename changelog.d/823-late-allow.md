### Changes

- **A HITL call you allow after the agent stopped waiting runs then.** An agent waits for you about 25 seconds. When you press **Allow once** after that, the call runs once, with what you saw, and a toast says it ran. The agent gets the result when it calls again with the same input. A destructive call it makes on the way that isn't HITL waits for you too. Allow that one within about 25 seconds, or the call stops there and the agent asks again. It doesn't run if the app changed after the agent asked. See [agents](docs/agents.md#what-agents-can-do).
