---
"@charivo/core": minor
"@charivo/llm": minor
---

`ConversationBrain.prepare?(input)` generates and reviews the next reply while the live line is spoken, without retiring the live turn, and returns a `BrainPreparation { id, submit(), discard() }`. The cascade brain implements it: it builds the request once no live turn can still commit a reply and builds it again whenever it changes history, so a held reply always answers history as it stands. Nothing is prepared while tools are registered or for an input with a `replaceKey`; `submit()` then runs an ordinary turn.

`review` is now also handed `input`, the `Message` the reply answers. Code that builds a `CascadeReviewInput` by hand has to add it.
