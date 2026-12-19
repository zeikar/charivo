---
"@charivo/llm": patch
---

The character system prompt puts a full stop after a description that ends in a letter or digit, so it no longer runs into the personality as one sentence ("…that she is alive A girl with…"). A description ending any other way (a stop, a closing quote, an emoji) and the personality are left as written, and an empty description or personality no longer leaves a double space.
