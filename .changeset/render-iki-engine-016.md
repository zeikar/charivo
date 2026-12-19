---
"@charivo/render-iki": minor
---

Moves to `@ikijs/engine` 0.16 and `@ikijs/format` 0.15. A model's idle can now be a declared loop, `loops.Idle`: its clips own the head axes they animate, the engine's drift and gaze follow keep the rest, and on an eye axis it animates the host's gaze target wins while set. A declared `Idle` used to still all of them. A model that declares `motions.Idle`, which earlier releases accepted and looped, is now refused with an `Invalid .iki model` error: move it under `loops.Idle`, and give every clip of the loop the same parameters (a one-key constant curve where one lacked it), since a loop whose clips key different ones is refused too. On a model that declares arm parameters the idle now keeps the arms gently alive.
