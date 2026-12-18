---
"@charivo/llm": minor
---

The OpenAI LLM provider takes `baseURL`, to reach any OpenAI-compatible server such as a local model (Ollama, LM Studio, mlx-lm, llama.cpp), and `timeoutMs` (default 30 s, also given to the SDK so its own 10-minute limit can't cut a longer one short). `temperature: 0` is now sent as 0 instead of falling back to 0.7. `createRemoteLLMClient` takes `timeoutMs` too, so a browser can wait as long as a slow route does. Both refuse a `timeoutMs` that `setTimeout` can't honor (not positive, not finite, or over 2^31-1 ms). A timed-out request now always rejects with `CharivoTimeoutError`, even when the SDK's own abort error settles first.
