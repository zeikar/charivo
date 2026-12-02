---
"@charivo/core": minor
"@charivo/llm": minor
---

Report LLM token usage. The OpenAI and Gemini providers and their dev clients
take an `onUsage` listener, called once for each request the API answered with
usage, with the new `LLMUsage` type from `@charivo/core`:
`{ model, inputTokens, outputTokens, cachedInputTokens? }`. `outputTokens`
includes reasoning and thinking tokens.
