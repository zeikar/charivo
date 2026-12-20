---
"@charivo/render-iki": minor
---

Add `setLoop(name)` to the Iki renderer: it switches the model's loop (a `"Listening"` or `"Thinking"` its `loops` declare, or back to `"Idle"`) through the engine's crossfading `IkiMotion.setLoop`, returns `false` before a model is loaded or for a loop the model lacks, and keeps the name across loads.
