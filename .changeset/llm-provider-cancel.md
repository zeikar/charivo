---
"@charivo/core": minor
"@charivo/llm": minor
---

`LLMProvider.generateResponse` and `generateResponseWithTools` take an optional `LLMCallOptions`, whose `signal` cancels the request: the OpenAI, Gemini and OpenClaw providers abort the SDK request and reject with the signal's reason, and their browser clients pass `LLMCallOptions` through, so an interrupted cascade turn stops a browser-side request too. A route can pass its own request's signal, so a turn the user cut off in the browser stops the model's work too (a local model server that runs one request at a time is freed for the next line).
