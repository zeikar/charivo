---
"@charivo/core": minor
"@charivo/llm": minor
---

`LLMCallOptions` gains `input: { id, type }`, the message a request answers. `LLMManager` sets it on every request, tool rounds included, so for a brain turn `id` is the `BrainTurn.id` that `submit()` returned. `createRemoteLLMClient` sends it in the body as `input`, so a server can tell a user line from a direction or an event, and tie its reply to the turn that settles in the browser. Only an input that gets its own request carries it, and the browser sets it, so it is a label, not proof. Providers ignore it.
