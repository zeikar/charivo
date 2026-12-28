# @charivo/render-live2d

## 0.9.9

### Patch Changes

- Updated dependencies [9182371]
  - @charivo/core@0.48.0
  - @charivo/render@0.14.6

## 0.9.8

### Patch Changes

- Updated dependencies [895414b]
  - @charivo/core@0.47.0
  - @charivo/render@0.14.5

## 0.9.7

### Patch Changes

- Updated dependencies [8e0b822]
  - @charivo/core@0.46.0
  - @charivo/render@0.14.4

## 0.9.6

### Patch Changes

- Updated dependencies [1a8d8f8]
  - @charivo/core@0.45.0
  - @charivo/render@0.14.3

## 0.9.5

### Patch Changes

- Updated dependencies [36aebe5]
- Updated dependencies [12aa53b]
  - @charivo/core@0.44.0
  - @charivo/render@0.14.2

## 0.9.4

### Patch Changes

- Updated dependencies [4241f3c]
  - @charivo/core@0.43.0
  - @charivo/render@0.14.1

## 0.9.3

### Patch Changes

- Updated dependencies [4e245ba]
  - @charivo/core@0.42.0
  - @charivo/render@0.14.0

## 0.9.2

### Patch Changes

- Updated dependencies [c85279f]
  - @charivo/core@0.41.0
  - @charivo/render@0.13.2

## 0.9.1

### Patch Changes

- f21917b: Lip sync no longer holds the mouth wide open for the whole utterance.
  - `@charivo/core`: `tts:lipsync:update`'s `rms` now means the final 0..1 mouth opening, which renderers apply as-is with no gain of their own. A custom renderer that amplified it, as the built-in ones did, should stop. The shared lip-sync analyzer now:
    - measures the signal's time-domain RMS instead of averaging dB-scaled frequency bins
    - normalizes it against a slowly decaying recent peak
    - treats anything below about -50 dBFS as silence
    - smooths it with a fast attack and a quicker release, so the mouth closes between syllables
  - `@charivo/render-iki`, `@charivo/render-live2d`: the extra ×1.8 gain on the lip-sync value is gone, so both renderers share one scale.
  - Visible effect on Web Speech: the simulator's values (0.3–1.0 per word) are unchanged, but without the renderer gain its mouth now spans that range instead of staying pinned near fully open.

- Updated dependencies [f21917b]
  - @charivo/core@0.40.0
  - @charivo/render@0.13.1

## 0.9.0

### Minor Changes

- 94938cb: Avatar control is now arbitrated per channel. Several writers, such as an app reflex, an LLM tool call and the text-driven avatar director, no longer overwrite each other, and a hold now follows the speech it belongs to.
  - `@charivo/core`:
    - `avatar:expression` and `avatar:gaze` take optional claim fields: `source` (default `"app"`), `priority` (`"reflex" | "explicit" | "inferred" | "ambient"`, default `"explicit"`) and `hold` (`{ ms }`, `"until-release"` or `{ performance }`).
    - `avatar:motion` takes an optional `priority`.
    - New events:
      - `avatar:release { source, channel? }`
      - `performance:start { performanceId, origin, voiced }`
      - `performance:end { performanceId, origin, status }`
    - `Renderer.playMotionByGroup` takes `priority?: MotionPriority` and may return `false` when it declines the motion (returning nothing still means accepted), and `Renderer` gains an optional `clearGaze()`.
  - `@charivo/render`:
    - **Arbitration rules:** `RenderManager` keeps a claim stack for expression and for gaze. The highest live priority wins, and a tie goes to the newest. A source replaces its own claim. When a claim ends, the channel falls back to the next live claim, then to the base face or gaze.
    - **Default holds:** an expression with no hold lasts for the speech it is bound to. Before any speech starts, it gets an 8 s pre-speech window. A gaze claim defaults to 1,200 ms, and `clearGaze()` runs when the last gaze claim ends.
    - **Performance spans:** a voiced performance replaces the anonymous `tts:audio:*` span. A claim tied to a performance that has already ended is ignored.
    - **Motions:**
      - Priority maps to the renderer as reflex → force, explicit and inferred → normal, and ambient → idle.
      - Reflex motions skip the 1 s same-motion debounce.
      - Ambient motions do not start the debounce.
    - **Model loads:** a load releases held claims, and avatar events are ignored while the latest `loadModel()` is pending.
    - **Behaviour changes:**
      - A repeated expression or gaze target refreshes its hold instead of replaying.
      - An unrelated `tts:audio:end` no longer releases a claim with its own hold.
      - AI gaze is a claim instead of a fixed mouse-suspend window.
  - `@charivo/render-live2d`: motion priority maps onto Cubism's force, normal and idle priorities, and the model's own reservation decides admission. `clearGaze()` recentres the gaze.
  - `@charivo/render-iki`:
    - **Engine:** requires `@ikijs/engine` ^0.13.0 and `@ikijs/format` ^0.12.0.
    - **Motion priority:** a lower-priority motion is declined while the clip the adapter started is still running, as reported by `IkiMotion.activeMotion()`.
    - **Loads:** a newer `loadModel()` cancels an older load still being adopted, through `IkiPlayer.cancelLoad()`.
    - **Gaze:** `clearGaze()` calls `clearGazeTarget()`. Under a declared `Idle` group the engine now drives the eyes itself, so the adapter no longer writes `EyeballX` or `EyeballY`.
  - `@charivo/avatar`:
    - Tool projections are tagged `source: "tool"`, `priority: "explicit"`.
    - The text-driven avatar director is tagged `source: "avatar-director"`, `priority: "inferred"`, so an explicit expression outranks the director's expression.

### Patch Changes

- Updated dependencies [94938cb]
  - @charivo/core@0.39.0
  - @charivo/render@0.13.0

## 0.8.1

### Patch Changes

- b4bc9f3: Describe each package on npm by what it does for Live2D and Iki AI characters and which providers it supports, instead of only naming it as part of Charivo.
- Updated dependencies [b4bc9f3]
  - @charivo/core@0.38.1
  - @charivo/render@0.12.2

## 0.8.0

### Minor Changes

- 9b354de: Members that were always present are now required in the types, so calling them needs no `?.`: `loadModel`, `setLocalGaze` and `setMessageCallback` on `RenderManager`, and `loadModel` on `Live2DRenderer` and `IkiRenderer`. Nothing changes at runtime: the manager from `createRenderManager` and both renderers always had these methods, and the manager still resolves `loadModel` without loading anything when its renderer has none. Existing `?.` calls keep compiling, and `Renderer.loadModel` stays optional for a renderer of your own.

  What breaks is code that produces one of the three types itself: a hand-written `RenderManager` must now declare `loadModel`, `setLocalGaze` and `setMessageCallback`, and a class or test double typed as `Live2DRenderer` or `IkiRenderer` must declare `loadModel`. Upgrade the `@charivo/*` packages together: an older `@charivo/render` beside this `@charivo/core` keeps its own copy of the core types, and the manager it returns no longer type-checks against `createCharivo({ renderer })` or `attachRenderer`.

### Patch Changes

- Updated dependencies [9b354de]
- Updated dependencies [9b354de]
  - @charivo/core@0.38.0
  - @charivo/render@0.12.1

## 0.7.0

### Minor Changes

- 2f522f7: Add `setGazeOrigin(origin?)`: the point of the model the cursor-follow gaze is measured from. Until now a pointer was read against the canvas's centre, which on a full-body model is the waist, so a pointer on the face counted as above it and the character looked up. `@charivo/render` declares it as an optional `MouseTrackable` method with the `GazeOrigin` type — fractions of the model's own canvas, `(0, 0)` its top-left corner and `(1, 1)` its bottom-right, the same for any renderer — and `@charivo/render-live2d` implements it. Unset, the gaze is measured from the centre as before; taps and `lookAt` are unaffected; a renderer that does not implement it keeps working.

### Patch Changes

- 2f522f7: `loadModel()` keeps the model of the latest call. Loads that overlapped used to finish in whatever order their files arrived, so switching models twice in quick succession could leave the first pick's model on screen, and the one it replaced was never released. A load that a later call overtook now releases its model and resolves without showing it; so does one that lands after `destroy()` or after a WebGL context restore rebuilt the host.
- Updated dependencies [2f522f7]
  - @charivo/render@0.12.0

## 0.6.6

### Patch Changes

- Updated dependencies [62832d6]
  - @charivo/core@0.37.0
  - @charivo/render@0.11.6

## 0.6.5

### Patch Changes

- Updated dependencies [0758343]
  - @charivo/core@0.36.0
  - @charivo/render@0.11.5

## 0.6.4

### Patch Changes

- Updated dependencies [26a0818]
  - @charivo/core@0.35.0
  - @charivo/render@0.11.4

## 0.6.3

### Patch Changes

- Updated dependencies [cc9f3b9]
  - @charivo/core@0.34.0
  - @charivo/render@0.11.3

## 0.6.2

### Patch Changes

- Updated dependencies [8266797]
  - @charivo/core@0.33.0
  - @charivo/render@0.11.2

## 0.6.1

### Patch Changes

- Updated dependencies [e5ea6b7]
  - @charivo/core@0.32.0
  - @charivo/render@0.11.1

## 0.6.0

### Minor Changes

- 21d19b3: Give motions descriptions, and stop tool-triggered motions from playing their baked-in audio

  Motions reached the model as a bare list of group names, so it chose between
  `Idle` and `TapBody` knowing nothing about either. `AvatarControlCatalog` now
  takes an optional `motionDescriptions`, keyed by group with a positional array
  per motion — `playMotion` takes a group and an index, and the index is where a
  wrong pick actually happens. The meanings ride along in the `playMotion` tool
  schema and the avatar instructions, exactly as expression descriptions do.

  Separately, Cubism sample motions can carry a prerecorded voice clip, and the
  renderer played it into the speakers — a stranger's voice over the character's
  own, and while it played its RMS drove the mouth whenever realtime lip sync was
  off. `avatar:motion` and `playMotionByGroup` now take an optional `muteSound`,
  which `@charivo/avatar`'s result projector sets on tool-call motions. A muted
  start refuses the clip, silences one already playing, and invalidates a load
  still in flight.

  Nothing changes for existing code: absent descriptions leave the tool schema
  and instructions byte-identical, and an unflagged motion stays audible, so a
  human-triggered motion keeps its sound.

### Patch Changes

- 9d9ba15: Give the remaining packages npm keywords

  Only `@charivo/tts` and `@charivo/stt` carried `keywords`, so the other seven
  published packages were reachable on npm by name alone — including `core` and
  `render-live2d`, the two anyone looking for this project would search for
  first. Each now lists five, in the shape the existing two set: `charivo`, then
  what that package actually does.

  Manifest metadata only. No code, exports, or types change.

- Updated dependencies [21d19b3]
- Updated dependencies [9d9ba15]
  - @charivo/core@0.31.0
  - @charivo/render@0.11.0

## 0.5.4

### Patch Changes

- Updated dependencies [03d3d46]
  - @charivo/core@0.30.0
  - @charivo/render@0.10.8

## 0.5.3

### Patch Changes

- Updated dependencies [7884f77]
  - @charivo/core@0.29.0
  - @charivo/render@0.10.7

## 0.5.2

### Patch Changes

- Updated dependencies [13c3c3b]
  - @charivo/core@0.28.0
  - @charivo/render@0.10.6

## 0.5.1

### Patch Changes

- Updated dependencies [f2ddcbe]
- Updated dependencies [8dbacf9]
- Updated dependencies [8dbacf9]
  - @charivo/core@0.27.0
  - @charivo/render@0.10.5

## 0.5.0

### Minor Changes

- 7f7525b: Correct the published license declaration and carry the Live2D notices into the
  package.

  The manifest declared `MIT`, but the published bundle is a composite work: it
  contains Live2D Cubism Core under the Live2D Proprietary Software License and
  Cubism Framework / sample-derived code under the Live2D Open Software License.
  Both are bundled as those licenses permit — `live2dcubismcore.min.js` is listed
  as Redistributable Code in `Core/RedistributableFiles.txt` — but a consumer
  reading `MIT` on npm was not seeing what they actually installed. The field is
  now `SEE LICENSE IN LICENSE.md`, and a new package-level `LICENSE.md` states the
  per-layer terms.

  The bundle also lost its copyright notices at build time. The Open Software
  License forbids removing or modifying license indications and copyright notices
  (§5.1, §5.7), and the per-file headers in `src/cubism/` and `Framework/src/`
  carry no `@license` or `@preserve` marker, so esbuild stripped them while
  bundling. A `/*!`-marked banner now reaches `dist/renderer.js` and survives
  downstream re-bundling; it reproduces the notices verbatim rather than
  paraphrasing them, since a paraphrase would itself be a modification. Cubism
  Core was already unaffected: it is loaded through the `.min.js` text loader, so
  its banner travels inside a string literal.

  In the same pass, two sample-derived sources under `src/cubism/` were restored
  to the upstream notice: `lappdefine.ts` had lost its Live2D notice entirely and
  `lappmodel.ts` carried a reworded one. Every sample-derived file in that
  directory now reproduces the upstream notice verbatim.

  The vendored license and notice files (`LICENSE.md`, `NOTICE.md`,
  `Core/LICENSE.md`, `Core/RedistributableFiles.txt`, `Framework/LICENSE.md`) now
  ship with the package rather than being excluded by `files: ["dist"]`, so the
  terms reach distributors and end users as Proprietary §5.2.2 requires.

  Marked `minor` rather than `patch`: the declared license string changes, which
  downstream license scanners treat as a contract change.

  No runtime behavior changes.

### Patch Changes

- Updated dependencies [1cb4c27]
- Updated dependencies [22a8f65]
  - @charivo/core@0.26.0
  - @charivo/render@0.10.4

## 0.4.4

### Patch Changes

- 8349b74: Fix realtime lip sync being overpowered by expressions that move the mouth.

  An expression re-applies its parameter values every frame, so one that pins a
  mouth parameter fights lip sync for the same parameter — Haru's "big laugh"
  holds `ParamMouthOpenY`, which is also its lip-sync parameter. The realtime
  override that exists to win that fight only ran while the analyzed level was
  above zero, so every gap between syllables let the expression snap the mouth
  back open. The mouth ended up moving opposite to the voice, reading as lip sync
  simply not working whenever such an expression was active.

  The override now runs for the whole utterance, including at zero level, so
  silence drives the mouth closed instead of surrendering it to the expression.
  Outside an utterance realtime lip sync is off, so expressions keep full control
  of the mouth as before. The WAV-driven path used by motion files is unchanged
  and still blends additively.

- Updated dependencies [04e8550]
  - @charivo/render@0.10.3

## 0.4.3

### Patch Changes

- Updated dependencies [7198359]
  - @charivo/core@0.25.0
  - @charivo/render@0.10.2

## 0.4.2

### Patch Changes

- Updated dependencies [e1257cf]
  - @charivo/core@0.24.0
  - @charivo/render@0.10.1

## 0.4.1

### Patch Changes

- Updated dependencies [f7caf22]
- Updated dependencies [f66cc8f]
  - @charivo/core@0.23.0
  - @charivo/render@0.10.0

## 0.4.0

### Minor Changes

- 0727621: Expressions set via `avatar:expression` are now released automatically
  about 8 seconds after they are applied: the model fades back to its base
  face over the expression's `FadeOutTime` (1 second when the `.exp3.json`
  does not specify one) while idle motion, eye blink, and breath keep
  running. Parameters using the `Add` or `Multiply` blend fade smoothly when
  their release duration is positive (an authored `FadeOutTime: 0` releases
  instantly); parameters using `Overwrite` snap to their base value (the SDK
  rebases overwrite values every frame). A release requested before the
  expression has finished fading in waits for the fade-in to complete before
  fading out, so an expression can remain visible beyond the nominal
  8-second hold. This is on by default when using `@charivo/render` with
  `@charivo/render-live2d`; previously an expression persisted until
  something else replaced it. The hold is a fixed internal duration — there
  is no configuration option for it yet.

  The `Renderer` interface in `@charivo/core` gains an optional
  `stopExpression()` method for releasing the active expression. If you
  implement a custom renderer, add `stopExpression()` to opt into automatic
  release; omitting it simply disables the release for that renderer.

### Patch Changes

- Updated dependencies [0727621]
  - @charivo/core@0.22.0
  - @charivo/render@0.9.0

## 0.3.7

### Patch Changes

- 75174a1: Internal `@charivo/*` dependencies now publish as caret ranges (`workspace:^`) instead of exact pins (`workspace:*`), so a fresh install can dedupe this package against another compatible release of its `@charivo/*` dependencies instead of always nesting its own copy. While the workspace is on `0.x`, a caret range only spans patch releases of the same minor, so the full benefit lands once the affected packages reach `1.0.0` — installs mixing different `0.x` minors still nest separate copies today.

  Published tarballs also no longer include the `dist/metafile-*.json` build artifacts (esbuild bundle metadata used for internal build verification); they were never meant to ship to consumers.

- Updated dependencies [75174a1]
- Updated dependencies [75174a1]
  - @charivo/core@0.21.0
  - @charivo/render@0.8.4

## 0.3.6

### Patch Changes

- Updated dependencies [666a7d4]
- Updated dependencies [03559a9]
  - @charivo/core@0.20.0
  - @charivo/render@0.8.3

## 0.3.5

### Patch Changes

- Updated dependencies [370dfdc]
  - @charivo/core@0.19.0
  - @charivo/render@0.8.2

## 0.3.4

### Patch Changes

- Updated dependencies [5d949a9]
  - @charivo/core@0.18.0
  - @charivo/render@0.8.1

## 0.3.3

### Patch Changes

- Updated dependencies [87ac34f]
  - @charivo/core@0.17.0
  - @charivo/render@0.8.0

## 0.3.2

### Patch Changes

- Updated dependencies [f54cf31]
  - @charivo/core@0.16.0
  - @charivo/render@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [2a4656a]
  - @charivo/core@0.15.0
  - @charivo/render@0.6.1

## 0.3.0

### Minor Changes

- f018bed: Lock the public API surface to factory-only ahead of 1.0.

  Browser clients, players, transcribers, managers, and renderers are no longer
  exported as concrete classes — create them via their `create*` factory, which
  now returns the public interface (`LLMClient`, `TTSPlayer`, `STTTranscriber`,
  `RealtimeTransportClient`, `Renderer`, and a new public `Live2DRenderer`
  interface) rather than the implementation class.
  - `@charivo/llm`: root is factory-only (`createLLMManager` + `LLMManagerOptions`); the internal builder helpers (`CharacterPromptBuilder`, `MessageConverter`, `ResponseMessageBuilder`, `LLMValidators`, `MessageHistoryManager`) and the direct client classes are no longer exported.
  - `@charivo/tts` / `@charivo/stt`: roots are factory-only; player/transcriber classes, `STTManagerImpl`, and internal helpers (`MediaRecorderHelper`, `WebSpeechLipSyncSimulator`, tts-utils) are no longer exported.
  - `@charivo/realtime`: `RealtimeManagerImpl` and the transport client classes (`RemoteRealtimeClient`, `OpenAIRealtimeClient`, `OpenAIRealtimeAgentsClient`) are no longer exported.
  - `@charivo/render`: `RenderManager` and `RealTimeLipSync` are no longer exported; `@charivo/render/stub` adds a `createConsoleRenderer()` factory and hides `ConsoleRenderer`.
  - `@charivo/render-live2d`: the concrete renderer class is hidden behind a new public `Live2DRenderer` interface; construct via `createLive2DRenderer()`.

  Migration: replace any `new <Class>(...)` / direct class import from these packages with the corresponding `create*` factory. Factory and config/options type names are unchanged. The one capability that did not move to an instance method — the Web Speech support check previously reachable via `new WebSTTTranscriber().isSupportedBrowser()` — is now the standalone, SSR-safe `isWebSTTSupported()` export from `@charivo/stt/web`.

### Patch Changes

- Updated dependencies [f018bed]
  - @charivo/render@0.6.0

## 0.2.9

### Patch Changes

- Updated dependencies [f82ba6f]
  - @charivo/core@0.14.0
  - @charivo/render@0.5.0

## 0.2.8

### Patch Changes

- Updated dependencies [5a86dee]
- Updated dependencies [5a86dee]
  - @charivo/core@0.13.0
  - @charivo/render@0.4.0

## 0.2.7

### Patch Changes

- b32f93d: Ease parameters back to their default rest pose when a motion finishes and the model has no `Idle` motion group to take over. Previously a model without an `Idle` group froze on the last frame of a finished one-shot motion (e.g. an arm left raised after a wave), because the load/save parameter cycle baked in the pose. Models that ship an `Idle` group are unaffected.

## 0.2.6

### Patch Changes

- Updated dependencies [8f7d277]
  - @charivo/core@0.12.0
  - @charivo/render@0.3.4

## 0.2.5

### Patch Changes

- Updated dependencies [8826f2b]
  - @charivo/core@0.11.0
  - @charivo/render@0.3.3

## 0.2.4

### Patch Changes

- Updated dependencies [79df4cc]
  - @charivo/core@0.10.0
  - @charivo/render@0.3.2

## 0.2.3

### Patch Changes

- Updated dependencies [7d6608f]
  - @charivo/core@0.9.0
  - @charivo/render@0.3.1

## 0.2.2

### Patch Changes

- 42ea16b: Fix packaging regression where the declaration build emitted `renderer.d.ts`
  under `dist/render-live2d/src/` instead of the `dist/src/` path declared in
  `package.json`, breaking `pack:check` and leaving published type entries
  unresolved.
- 3aa84ad: Improve mobile realtime resilience by adding reconnect orchestration, reconnect
  observability events, direct microphone ownership with safer browser
  constraints, and iOS-friendly audio preparation hooks.

  `@charivo/render-live2d` now handles WebGL context loss by rebuilding the host
  and reloading the last model after restore. `@charivo/stt` now requests
  browser-safe microphone constraints by default.

- Updated dependencies [3aa84ad]
  - @charivo/core@0.8.0
  - @charivo/render@0.3.0

## 0.2.1

### Patch Changes

- defca13: Consolidate the public package surface into coarse modality packages and a subpath-only server package.

  This release removes the old fine-grained package names in favor of:
  - `@charivo/llm`
  - `@charivo/tts`
  - `@charivo/stt`
  - `@charivo/realtime`
  - `@charivo/render`
  - `@charivo/server`

  It also moves adapter/provider entrypoints to subpaths, keeps `@charivo/render-live2d` separate, and documents that consumers need `moduleResolution: "bundler" | "node16" | "nodenext"` for package subpath exports.

- Updated dependencies [defca13]
  - @charivo/render@0.2.0

## 0.2.0

### Minor Changes

- c2e1cb8: Add canonical avatar control support with expression, motion, and gaze events/tools, and remove the legacy emotion-based avatar control surface.

### Patch Changes

- Updated dependencies [c2e1cb8]
  - @charivo/core@0.7.0
  - @charivo/render-core@0.2.0

## 0.1.6

### Patch Changes

- Updated dependencies [ec19d59]
  - @charivo/core@0.6.0
  - @charivo/render-core@0.1.5

## 0.1.5

### Patch Changes

- Updated dependencies [18fd6e4]
  - @charivo/core@0.5.0
  - @charivo/render-core@0.1.4

## 0.1.4

### Patch Changes

- Updated dependencies [ba07abf]
  - @charivo/core@0.4.0
  - @charivo/render-core@0.1.3

## 0.1.3

### Patch Changes

- Updated dependencies [d773cca]
  - @charivo/core@0.3.0
  - @charivo/render-core@0.1.2

## 0.1.2

### Patch Changes

- Updated dependencies [ca98036]
  - @charivo/core@0.2.0
  - @charivo/render-core@0.1.1

## 0.1.1

### Patch Changes

- 0f9a342: Tighten the public core contracts around the event bus, render manager integration,
  and realtime session configuration. This release also republishes the affected
  public packages with corrected exports, type entrypoints, and package metadata so
  the published artifacts match the validated workspace builds.

  Additional fixes include end-to-end STT `language` forwarding for the remote flow,
  cleanup and lifecycle fixes in the web demo wiring, lower log noise in several
  packages, and improved Live2D package compatibility for bundled app builds.

- Updated dependencies [0f9a342]
  - @charivo/core@0.1.0
  - @charivo/render-core@0.1.0
