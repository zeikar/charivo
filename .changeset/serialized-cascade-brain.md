---
"@charivo/llm": minor
"@charivo/core": minor
---

The cascade brain does one thing at a time. A call made from a listener of its events takes effect in call order, once the call in progress is done: a nested `submit()` still returns its turn at once, but its `message:sent` and history write come after, and a retired turn's `turn:cancelled` comes before the nested turn's `message:sent`. A prepared turn takes its held reply before a `clearHistory()` or `setCharacter()` made from its own `message:sent` listener. Whether an `auto` input responds is decided at the call, so right after a nested `interrupt()` it is `silent`, since the floor still holds the line being cut.

A prepared reply is compared with history itself, so writes made on the manager directly count too. The comparison is by message object: a custom `LLMManager` has to return the stored messages themselves from `getHistory()`, not copies, for `prepare()` to be of use. An outdated reply is still never performed. A finished one is requested again when history changes; one still being generated is now left to finish and requested again when the brain is next called or its live turn moves on (with several preparations, a finished one waits for another's outdated request too), and a `review` that writes to history while it runs no longer causes requests without end.

- `dispose()` also lets go of the body and clears history at once: attach the brain again to use it further.
- `review` is handed copies of the messages.
- An `AbortSignal` aborts only while its request, including `review`, is under way, no longer after the reply is there.
- `createCascadeBrain()` returns `Required<ConversationBrain>`, so `brain.prepare(...)` needs no `!`. Testing `if (brain.prepare)` on that type can be a TypeScript error.
