---
"@charivo/core": minor
"@charivo/tts": minor
"@charivo/server": minor
---

Local TTS and speaking styles. `@charivo/tts/mlx-audio`, re-exported by
`@charivo/server/mlx-audio`, adds `createMlxAudioTTSProvider` for a local
mlx-audio server on Apple Silicon (Qwen3-TTS by default, streaming, no key).
`TTSOptions.instructions` and `Character.voice.instructions` say how a line is
spoken: the mlx-audio provider and OpenAI's `gpt-4o-mini-tts` use it, the remote
player posts it to your route, and the Gemini and Web Speech players ignore it.
