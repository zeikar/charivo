# @charivo/core

## 0.48.0

### Minor Changes

- 9182371: The cascade brain does one thing at a time. A call made from a listener of its events takes effect in call order, once the call in progress is done: a nested `submit()` still returns its turn at once, but its `message:sent` and history write come after, and a retired turn's `turn:cancelled` comes before the nested turn's `message:sent`. A prepared turn takes its held reply before a `clearHistory()` or `setCharacter()` made from its own `message:sent` listener. Whether an `auto` input responds is decided at the call, so right after a nested `interrupt()` it is `silent`, since the floor still holds the line being cut.

  A prepared reply is compared with history itself, so writes made on the manager directly count too. The comparison is by message object: a custom `LLMManager` has to return the stored messages themselves from `getHistory()`, not copies, for `prepare()` to be of use. An outdated reply is still never performed. A finished one is requested again when history changes; one still being generated is now left to finish and requested again when the brain is next called or its live turn moves on (with several preparations, a finished one waits for another's outdated request too), and a `review` that writes to history while it runs no longer causes requests without end.
  - `dispose()` also lets go of the body and clears history at once: attach the brain again to use it further.
  - `review` is handed copies of the messages.
  - An `AbortSignal` aborts only while its request, including `review`, is under way, no longer after the reply is there.
  - `createCascadeBrain()` returns `Required<ConversationBrain>`, so `brain.prepare(...)` needs no `!`. Testing `if (brain.prepare)` on that type can be a TypeScript error.

## 0.47.0

### Minor Changes

- 895414b: `ConversationBrain.prepare?(input)` generates and reviews the next reply while the live line is spoken, without retiring the live turn, and returns a `BrainPreparation { id, submit(), discard() }`. The cascade brain implements it: it builds the request once no live turn can still commit a reply and builds it again whenever it changes history, so a held reply always answers history as it stands. Nothing is prepared while tools are registered or for an input with a `replaceKey`; `submit()` then runs an ordinary turn.

  `review` is now also handed `input`, the `Message` the reply answers. Code that builds a `CascadeReviewInput` by hand has to add it.

## 0.46.0

### Minor Changes

- 8e0b822: `LLMCallOptions` gains `input: { id, type }`, the message a request answers. `LLMManager` sets it on every request, tool rounds included, so for a brain turn `id` is the `BrainTurn.id` that `submit()` returned. `createRemoteLLMClient` sends it in the body as `input`, so a server can tell a user line from a direction or an event, and tie its reply to the turn that settles in the browser. Only an input that gets its own request carries it, and the browser sets it, so it is a label, not proof. Providers ignore it.

## 0.45.0

### Minor Changes

- 1a8d8f8: `LLMProvider.generateResponse` and `generateResponseWithTools` take an optional `LLMCallOptions`, whose `signal` cancels the request: the OpenAI, Gemini and OpenClaw providers abort the SDK request and reject with the signal's reason, and their browser clients pass `LLMCallOptions` through, so an interrupted cascade turn stops a browser-side request too. A route can pass its own request's signal, so a turn the user cut off in the browser stops the model's work too (a local model server that runs one request at a time is freed for the next line).

## 0.44.0

### Minor Changes

- 36aebe5: A line can have its own speaking style. `perform()` takes `instructions`, which
  replaces the character's `voice.instructions` for that performance, and a
  cascade brain's `review` can return `instructions` with the reply.
- 12aa53b: Local TTS and speaking styles. `@charivo/tts/mlx-audio`, re-exported by
  `@charivo/server/mlx-audio`, adds `createMlxAudioTTSProvider` for a local
  mlx-audio server on Apple Silicon (Qwen3-TTS by default, streaming, no key).
  `TTSOptions.instructions` and `Character.voice.instructions` say how a line is
  spoken: the mlx-audio provider and OpenAI's `gpt-4o-mini-tts` use it, the remote
  player posts it to your route, and the Gemini and Web Speech players ignore it.

## 0.43.0

### Minor Changes

- 4241f3c: Report LLM token usage. The OpenAI and Gemini providers and their dev clients
  take an `onUsage` listener, called once for each request the API answered with
  usage, with the new `LLMUsage` type from `@charivo/core`:
  `{ model, inputTokens, outputTokens, cachedInputTokens? }`. `outputTokens`
  includes reasoning and thinking tokens.

## 0.42.0

### Minor Changes

- 4e245ba: Charivo is now the body and the conversation brain is an adapter. See `docs/history/brain-body-migration.md` for the before/after of every change below.

  **Body API on `Charivo`** (`@charivo/core`): `perform({ text, origin?, whenBusy?, affect? })` speaks a string or a text stream on one floor and returns a `PerformanceHandle` (`started`, `done` with `heardText`, `result`, `cancel()`). Streams are cut at sentence ends, and each segment is announced with the new `performance:segment` event. `react()` shows a non-verbal reaction without taking the floor; its handle releases only its own claims, and `critical` (reflex only) also cancels the line on the floor. `getFloor()` and the new `floor:changed` event report `idle`, `speaking` or `realtime`, and `setAffectMap()` maps semantic affect labels to the model's expressions and motions. `performance:start` gains `text` and `affectResolved`; `performance:end` gains `heardText` and `error`. A failed TTS stop is remembered: no other voice starts until that manager confirms a stop.

  **Brain port**: `ConversationBrain`, `BrainTurn` and `BrainTurnResult`, with `attachBrain()`, `detachBrain()`, `getBrain()` and the `brain` option on `createCharivo`.

  **Cascade brain** (`@charivo/llm`): `createCascadeBrain(llm, { review? })` runs the LLM turn on top of the body: latest-wins submission, history in call order, rollback of replies nobody heard, the `respond` (`must` / `auto` / `silent`) and `history` (`keep` / `ephemeral` / `replaceKey`) policies of typed inputs, a `review` hook between the reply and speech, and tool-chosen expressions shown with the line. `LLMManager` gains `GenerateResponseOptions.interceptProjection` and `standalone` history entries, which pruning never treats as replies that lost their prompt.

  **Avatar** (`@charivo/avatar`): `connectAvatarDirectorToPerformances(bus, director)` drives the text-driven avatar director from performance events, and `director.say(text, { performanceId })` ties the inferred expression to that performance.

  **Render** (`@charivo/render`): claims and `avatar:release` may carry a `claimId`; a release that names one ends only the claim accepted with that id.

  **Breaking changes**
  - `userSay()`, `attachLLM()`, `detachLLM()`, `getLLMManager()`, `clearHistory()`, `getHistory()` and the `llm` option are removed from `Charivo`. Use `createCharivo({ brain: createCascadeBrain(llm) })` and `charivo.getBrain()`.
  - The `character:speak`, `tts:start`, `tts:end` and `tts:error` events are removed. Use `performance:start` / `performance:end`.
  - `turn:cancelled` now carries `{ turnId }` instead of `{ userMessageId }`.
  - `charivo.interrupt()` now stops speech only; cancel a turn that is still generating with `turn.cancel()` or `brain.interrupt()`.
  - User messages are no longer rendered; read them from `message:sent`.
  - `connectAvatarDirectorToCascade` is removed; use `connectAvatarDirectorToPerformances`.
  - `attachRealtime()` throws while a performance holds the floor or cancelled speech has not been confirmed stopped, and `perform()` throws while realtime is attached.
  - `dispose()` now rejects with a `CharivoDisposeError` (`CHARIVO_DISPOSE_ERROR`) for every failure, with the original error as `cause`; a typed `CharivoError` no longer passes through with its own code.
  - `perform()` and `attachRealtime()` throw `CharivoStateError` from a `dispose()` call until its teardown is done, and overlapping `dispose()` calls share one promise.

## 0.41.0

### Minor Changes

- c85279f: Typed brain input. `Message.type` gains `direction` (a private stage cue from the app) and `event` (data from outside the app, with a required `Message.source`); `Message.source` also names a user turn's speaker. `BrainInput`, `BrainRespond` and `BrainHistoryPolicy` describe an input with its reply and history policies, and `resolveBrainInput()` in `@charivo/llm` maps one to its `Message` with per-kind defaults.

  The LLM converter now sends `system` history entries as `system` (they were sent as `assistant`), directions as `system` or, with `LLMManagerOptions.directionRole: "user"` (needed for Gemini), as prefixed `user` turns, and events as escaped, length-capped `user` data. A user turn that would open with either reserved marker is escaped. `addToHistory(message, { replaceKey })` replaces the entry stored under a key, `GenerateResponseOptions.ephemeral` shows a message for one request without storing it, and a reply that opens the history is no longer dropped from the prompt unless the history window cut it off. A pinned OpenClaw session no longer resends mid-history `system` messages every turn.

## 0.40.0

### Minor Changes

- f21917b: Lip sync no longer holds the mouth wide open for the whole utterance.
  - `@charivo/core`: `tts:lipsync:update`'s `rms` now means the final 0..1 mouth opening, which renderers apply as-is with no gain of their own. A custom renderer that amplified it, as the built-in ones did, should stop. The shared lip-sync analyzer now:
    - measures the signal's time-domain RMS instead of averaging dB-scaled frequency bins
    - normalizes it against a slowly decaying recent peak
    - treats anything below about -50 dBFS as silence
    - smooths it with a fast attack and a quicker release, so the mouth closes between syllables
  - `@charivo/render-iki`, `@charivo/render-live2d`: the extra ×1.8 gain on the lip-sync value is gone, so both renderers share one scale.
  - Visible effect on Web Speech: the simulator's values (0.3–1.0 per word) are unchanged, but without the renderer gain its mouth now spans that range instead of staying pinned near fully open.

## 0.39.0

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

## 0.38.1

### Patch Changes

- b4bc9f3: Describe each package on npm by what it does for Live2D and Iki AI characters and which providers it supports, instead of only naming it as part of Charivo.

## 0.38.0

### Minor Changes

- 9b354de: Members that were always present are now required in the types, so calling them needs no `?.`: `loadModel`, `setLocalGaze` and `setMessageCallback` on `RenderManager`, and `loadModel` on `Live2DRenderer` and `IkiRenderer`. Nothing changes at runtime: the manager from `createRenderManager` and both renderers always had these methods, and the manager still resolves `loadModel` without loading anything when its renderer has none. Existing `?.` calls keep compiling, and `Renderer.loadModel` stays optional for a renderer of your own.

  What breaks is code that produces one of the three types itself: a hand-written `RenderManager` must now declare `loadModel`, `setLocalGaze` and `setMessageCallback`, and a class or test double typed as `Live2DRenderer` or `IkiRenderer` must declare `loadModel`. Upgrade the `@charivo/*` packages together: an older `@charivo/render` beside this `@charivo/core` keeps its own copy of the core types, and the manager it returns no longer type-checks against `createCharivo({ renderer })` or `attachRenderer`.

## 0.37.0

### Minor Changes

- 62832d6: Add the optional `Renderer.getAvatarControlCatalog()`: the renderer hands the app the loaded model's whole `AvatarControlCatalog` — expression ids, motion group counts and, where the model carries them, their descriptions — so an app no longer assembles it from `getAvailableExpressions` / `getAvailableMotionGroups` plus hand-written descriptions. Existing renderers are unaffected; the method is optional.

## 0.36.0

### Minor Changes

- 0758343: `LLMClient.call` and `LLMProvider.generateResponse` now take the same
  `LLMMessage[]` as their tool-calling siblings, so for typed callers TypeScript
  rejects unknown roles, `tool` turns without `toolCallId`, and `toolCalls` on
  user turns on either path — runtime input still needs a boundary parser, as
  `examples/web/src/app/api/chat-request.ts` shows. The built-in manager already
  produced that shape, so nothing changes at runtime for `createLLMManager`
  users; the shipped providers' `generateResponse` (also reachable via
  `@charivo/server`'s re-exports) now forwards assistant `toolCalls` / `tool`
  turns with their wire fields instead of dropping them.

  An implementer written against the old `Array<{ role: string; content: string
}>` parameter still compiles because that parameter is broader, while a caller
  passing a value of that type does not — validate into `LLMMessage[]` at the
  boundary or type the roles as literals.

## 0.35.0

### Minor Changes

- 26a0818: Add an optional streaming path alongside buffered TTS. `@charivo/core` adds
  `TTSPcmStream` (a `ReadableStream<Uint8Array>` body plus a `pcm-s16le` format)
  and optional `generateAudioStream` / `generateSpeechStream` methods to
  `TTSPlayer` and `TTSProvider`; a player implementing `generateAudioStream`
  still satisfies `"audio"` playback mode. `@charivo/tts`'s manager prefers the
  streamed method when a player has it, scheduling PCM into Web Audio as it
  arrives instead of waiting for one finished buffer, with the same lip-sync
  analysis, `stop()`, and `tts:audio:start`/`tts:audio:end` lifecycle as the
  buffered path; a player without `generateAudioStream` is unaffected and keeps
  using `generateAudio`. Both shipped players that can stream gate it behind
  their own opt-in `streaming` option, so neither changes for an existing
  caller: `createRemoteTTSPlayer({ streaming: true })` requests `audio/pcm` and
  rejects any answer that is not mono PCM, with the underlying fetch enforcing
  a connect-and-headers deadline and a 10s inactivity deadline, deliberately
  with no total deadline so a long reply is never cut for being long;
  `createGeminiTTSPlayer({ streaming: true })` routes to the provider's new
  `generateSpeechStream` instead. `GeminiTTSProvider` (from `@charivo/tts/gemini`,
  re-exported by `@charivo/server/gemini`) adds `generateSpeechStream` over
  Gemini's `streamGenerateContent` endpoint, delivering first audio in roughly
  1.1-1.4s regardless of text length; `generateSpeech` is unchanged. OpenAI's
  provider stays buffered this release.

  One type-level narrowing: `GeminiTTSPlayerConfig` no longer accepts
  `dangerouslyAllowBrowser`. The player has always forced it on, so behaviour is
  unchanged and passing it never did anything — but code that passed it now fails
  to compile, and the fix is to delete the field.

## 0.34.0

### Minor Changes

- cc9f3b9: Surface the reason a remote route rejected a request. The STT and TTS remote
  clients reported only the HTTP status line, so a provider rate limit or outage
  reached the caller as "Internal Server Error" with the route's own explanation
  discarded. All three remote clients now read the error body through a new
  `readResponseErrorMessage` helper in `@charivo/core`, which prefers a route's
  `details` field, falls back to `error`, then to the status line — and still
  propagates an abort or timeout that lands mid-body instead of flattening it
  into a message. This replaces the one-off copy that lived in the LLM client.

## 0.33.0

### Minor Changes

- 8266797: Add Gemini Live as a second realtime provider.

  `@charivo/server/gemini` mints constrained ephemeral tokens: the API key stays
  in a request header, and the token carries a full `bidiGenerateContentSetup`
  plus model and voice allow-lists, so a token cannot be repointed at another
  model. `@charivo/realtime/gemini` is the matching browser WebSocket transport —
  16 kHz capture, a 24 kHz playback scheduler with a lip-sync tap, barge-in, tool
  calls, and transcription mapping; for local development
  `createGeminiLiveClient({ apiKey })` mints the same token in the browser, the
  dev/testing escape hatch the OpenAI Agents transport already has.
  `@charivo/core` gains the `GEMINI_LIVE_ADAPTER` constant, and the remote client
  resolves it for `provider: "gemini"` with `transport: "websocket"`.

  Session resumption, `goAway` handover, connection rotation, context-window
  compression, and `updateSession()` are not implemented yet; the transport
  rejects `updateSession()` explicitly rather than pretending to apply it.

## 0.32.0

### Minor Changes

- e5ea6b7: Have the manager factories return the members they always provide

  `createRealtimeManager`, `createTTSManager`, and `createSTTManager` returned the
  core interfaces, where `setEventEmitter`, `prepareAudio`, and `dispose` are
  optional — correctly so, since a third-party manager may omit them. But the
  built-in managers always implement them, and the factory's return type said
  otherwise, so every caller had to narrow a method that could not be missing.

  They now return `BuiltInRealtimeManager`, `BuiltInTTSManager`, and
  `BuiltInSTTManager`: the same interfaces with those members required. This is
  the shape `createLLMManager` has used since it started returning
  `LLMManagerWithTools`.

  Nothing is removed or renamed, and the core interfaces are untouched, so an
  implementation or a variable typed as `TTSManager` keeps working exactly as
  before.

## 0.31.0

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

## 0.30.0

### Minor Changes

- 03d3d46: Expose whether a reply is still expected on `RealtimeState`.

  `sendMessage` refuses while a turn is in flight, but nothing in the state said
  so. `response.status` looked like the answer and is not: it misses the stretch
  between a message going out and its reply starting to stream, so a caller that
  checked it still hit `Response already in progress` — as an exception, after the
  fact, with no way to have known.

  `RealtimeState.awaitingResponse` reports that condition. It is derived on read
  from the send lock and the response status rather than stored, the refusal reads
  the same expression, and every transition publishes through `realtime:state`, so
  the field cannot drift from the behaviour it advertises.

  It covers the response-in-progress refusal only; an inactive or reconnecting
  session is rejected on its own terms, which `session.status` and `connection`
  already report.

## 0.29.0

### Minor Changes

- 7884f77: Expose whether the character's audio is still playing on `RealtimeState`.

  `response.status` answers "is the provider still generating", and consumers kept
  reaching for it to answer "is the character still talking" — the only question
  the state object appeared to offer. Those are different questions for the entire
  tail of every turn: a response completes when the provider finishes SENDING
  audio, and playback runs on past that. Anything built on the response status is
  wrong for that whole window, and looks correct until someone barges in near the
  end of a reply.

  `RealtimeState.audioPlaying` reports the playback segment the manager already
  tracks: true from `audio.output.started` until `audio.output.ended`, and cleared
  when a session stops, fails, or reconnects. Those are the normalized transport
  events every adapter emits, so it carries no provider-specific meaning. Changes
  publish through `realtime:state` like the rest of the state.

  Consumers that reconstructed this by subscribing to `tts:audio:start` /
  `tts:audio:end` can drop that bookkeeping and read the field.

## 0.28.0

### Minor Changes

- 13c3c3b: Send the realtime output cap under its GA name, and drop the session
  `temperature` the GA API no longer accepts.

  Setting `maxTokens` on a realtime session made the session unmintable: every
  path sent it as `max_response_output_tokens`, the Realtime beta's name for it,
  and the GA API rejects that outright with
  `Unknown parameter: 'session.max_response_output_tokens'`. Nothing in the repo
  set `maxTokens` until the demos began pinning an output cap server-side, so the
  wrong name sat unexercised.

  **@charivo/core (minor)**
  - `RealtimeSessionConfig.temperature` is removed. The GA session schema has no
    `temperature` — it rejects the parameter the same way, so the field could
    only ever break a session that set it.

  **@charivo/realtime (minor)**
  - `buildRealtimeSessionConfig(...)` no longer projects `temperature`.
  - The OpenAI client's `session.update` and the dev bootstrap's client-secret
    request send `max_output_tokens`.
  - The agents adapter carries the cap through `providerData` instead of a
    `maxResponseOutputTokens` field. The SDK rebuilds `session.update` from an
    allowlist of fields it maps, so a key it does not know is dropped before it
    reaches the wire; `providerData` is spread raw into the session payload.

  **@charivo/server (patch)**
  - The OpenAI realtime provider sends `max_output_tokens` on both the WebRTC and
    the agents (client-secret) path, so a session pinning `maxTokens` mints again.

## 0.27.0

### Minor Changes

- f2ddcbe: Real request cancellation for the cascade path, and a public `charivo.interrupt()`.

  **@charivo/core (minor)**
  - `LLMClient.call` and `callWithTools` take an optional trailing
    `LLMCallOptions { signal?: AbortSignal }`. Existing implementations keep
    working unchanged — a `call(messages)` implementation still satisfies the
    contract, and a client may ignore the signal.
  - `GenerateResponseOptions.signal` carries that signal through a manager;
    `isCancelled` still only gates new work between steps.
  - Latest-wins supersession now aborts the superseded turn's in-flight LLM
    request through a per-turn `AbortController`. A client that honors the
    signal stops waiting on the provider; one that ignores it settles late and
    the stale check swallows the settlement. The superseded `userSay` still
    resolves.
  - New `charivo.interrupt()`: the cascade counterpart of
    `RealtimeManager.interrupt()`. Cuts off the in-progress turn (LLM request
    aborted, `turn:cancelled` emitted) and stops the exact TTS manager the turn
    is speaking on — mid-turn `attachTTS()` is accounted for. No precondition:
    when idle it still stops the attached TTS manager, resolves, and emits
    nothing. It does not delegate in realtime mode; use
    `getRealtimeManager()?.interrupt()` there. `turn:cancelled` now has two
    causes (supersession or `interrupt()`); its payload is unchanged.
  - New export `fetchWithTimeout` (with `DEFAULT_FETCH_TIMEOUT_MS` and
    `FetchWithTimeoutOptions`): the shared fetch wrapper with an internal
    timeout, optional external `AbortSignal` (first-wins abort-source
    classification — an external abort is rethrown as-is, never misreported as
    a timeout), and a `mapError` hook.

  **@charivo/llm (minor)**
  - `LLMManager.generateResponse` forwards `options.signal` to the client, and
    the tool loop passes the same signal to every `callWithTools` round.
  - The remote client threads the signal into its fetch, so aborting cancels
    the underlying HTTP request; the rejection is the abort reason, not a
    timeout error.

  **@charivo/tts (patch)**
  - `stop()` now also cancels a `speak()` still starting up (the pre-speech
    stop, or audio synthesis): that call resolves silently and never begins
    playback, whether or not it had already opened an audio session. A newer
    `speak()` cancels a still-starting older one the same way, and in-flight
    player stops are serialized so a late-settling stop can never tear down
    newer playback. Previously a stop landing in the startup window found
    nothing to stop and the pending `speak()` went on to start audio.

  **@charivo/stt, @charivo/realtime, @charivo/server (patch)**
  - Internal refactor: the per-package fetch-timeout helpers were replaced by
    core's shared `fetchWithTimeout`. No behavior change — messages, timeout
    values, and error mapping are preserved.

- 8dbacf9: Make `EventMap` an interface so third parties can extend it.

  `EventMap` was a closed type alias, so a package adding its own renderer or
  manager had no way to carry custom events through the Charivo event bus without
  a core change. As an interface it supports declaration merging:

  ```ts
  import "@charivo/core";

  declare module "@charivo/core" {
    interface EventMap {
      "vrm:blendshape": { name: string; weight: number };
    }
  }
  ```

  The `import` line is load-bearing: it makes the declaring file a module so the
  block augments the package. Without it, in a standalone `.d.ts`, the same block
  shadows `@charivo/core` and every other export disappears.

  Every existing usage (`keyof EventMap`, indexed access, the
  `CharivoEventBus`/`CharivoEventEmitter` signatures) compiles unchanged. The one
  observable difference: an interface has no implicit index signature, so code
  that assigned `EventMap` to `Record<string, ...>` would now need `keyof`-based
  typing — nothing in this repo did.

### Patch Changes

- 8dbacf9: `EventBus.emit()` now iterates a snapshot of the listener list.

  It used to iterate the live array, so a listener that called `off()` during
  dispatch spliced the array and shifted the next listener out of that emit.
  `RenderManager.disconnect()` removes six listeners at once and runs on the
  `attachRenderer()` replacement path, which is exactly this shape. Listeners
  removed mid-emit still fire for that emit; the removal applies from the next
  one.

## 0.26.0

### Minor Changes

- 1cb4c27: Add `Charivo.getTTSManager()` and `Charivo.getLLMManager()`.

  `getRenderManager()`, `getSTTManager()`, and `getRealtimeManager()` already
  existed, so reading back the TTS or LLM manager was the one gap — apps had to
  keep their own reference to a manager Charivo was already holding. All five
  modalities now have a getter, each returning `undefined` when nothing is
  attached.

- 22a8f65: Add `createCharivo(options)`, and remove three unimplemented public types.

  `createCharivo` builds a `Charivo` with its managers already attached, so the
  quick-start path is one declarative call instead of `new Charivo()` followed by
  several `attach*` calls and `setCharacter()`. It brings the top-level
  orchestrator in line with the `create*` factories every other component already
  uses — `Charivo` was the only public type you instantiated with `new`.

  ```ts
  const charivo = createCharivo({
    renderer: renderManager,
    llm: createLLMManager(createOpenAILLMClient({ apiKey })),
    tts: createTTSManager(createOpenAITTSPlayer({ apiKey })),
    character,
  });
  ```

  Every option is optional, and each accepts `null` as well as `undefined`, so a
  manager held as nullable state can be passed straight through. The character is
  applied after the managers are attached, so it reaches every character-aware
  one — LLM, renderer, and realtime — without depending on call order.

  The `Charivo` class is still exported and `attach*` is unchanged, so existing
  code keeps working. The factory returns an ordinary instance, so you can supply
  what you have up front and still attach the rest later.

  **Breaking for anyone importing them:** the `Conversation`, `Plugin`, and
  `CharivoConfig` types are removed. All three were declared but never
  implemented or referenced anywhere in the codebase — `Plugin` described a
  plugin architecture that does not exist, and `CharivoConfig` described a
  provider-by-name configuration shape incompatible with the current layering.
  `CharivoOptions` is the new configuration type and is not a replacement for
  `CharivoConfig`'s shape.

## 0.25.0

### Minor Changes

- 7198359: `AvatarControlCatalog` gains an optional `expressionDescriptions?: Record<string, string>`
  so a consumer can attach a human-readable meaning to each expression ID. Previously the
  `setExpression` tool exposed expression IDs to the model as a bare `enum` with a generic
  property description, so a model whose expression IDs are opaque — the Cubism sample
  models ship IDs like `F01`..`F08` — had nothing to choose on.

  When descriptions are supplied, `@charivo/avatar` appends the meanings to the
  `setExpression` `expressionId` parameter description and to `buildAvatarControlInstructions`
  output. Keys are intersected with `catalog.expressions` and emitted in that array's order,
  so unknown or stale keys are ignored and producers can pass a config through unfiltered;
  the intersection is enforced in one place rather than at each call site. The formatter
  itself stays internal — no new exports.

  Fully backward compatible: with the field absent, or present but with no key matching an
  available expression, both the tool schema and the instruction text are byte-identical to
  before, and a model that ships no expressions still omits everything expression-related.

## 0.24.0

### Minor Changes

- e1257cf: `userSay()` is now latest-wins: calling it again while a turn is still in
  flight supersedes that turn instead of racing it. The superseded call's
  promise still resolves — it just stops short of any further turn-scoped
  effect or event, except that a tool handler already running finishes and
  still reports its `tool:result`/`tool:error` — and a new
  `turn:cancelled { userMessageId }` event fires for it exactly once,
  supersession being its only cause. Its user message is retained and lands in
  history ahead of the superseding turn's own message, regardless of which
  phase the supersession landed in; from there it is subject to the usual
  `maxHistoryTurns` eviction like any other message. Any reply the superseded
  turn was generating is dropped — a reply now only commits to history at the
  presentation boundary, after its character render and before playback, so a
  superseded turn never gets that far.
  `message:sent` also moved earlier, into the turn's entry block ahead of the
  pre-turn TTS stop, and message ids are now collision-free within an
  instance. Message validation and empty-assistant-reply handling are
  unchanged.

  Making this safe required two additions to the `LLMManager` contract:
  synchronous `addToHistory(message): HistoryRollback`, and a
  `GenerateResponseOptions` second argument to `generateResponse` with
  `callerOwnsHistory` (the manager performs no history writes for that call)
  and `isCancelled` (stops new tool work and gates every projected emission
  once it starts returning `true`). `addToHistory` is presence-idempotent by
  reference identity, rejects invalid messages with a typed `CharivoStateError`,
  and returns a handle that removes what it appended and restores what that
  call evicted, as long as nothing else has written since.

  Both are now **required** members of `LLMManager`, which only matters if you
  implement that interface yourself — the public API is factory-only
  (`createLLMManager`), so most consumers are unaffected. A custom manager
  needs to add `addToHistory` and accept the new `generateResponse` options to
  keep satisfying the interface.

  `@charivo/llm`'s built-in manager implements both. Its `addToHistory` prunes
  to the bound orphan-safely — scoped to what a given write actually evicted,
  rather than trimming blindly. Direct `generateResponse(...)` use keeps the
  append-and-prune behavior it already had, with one fix: it now rolls back by
  reference identity instead of a positional `removeLast()`, so overlapping
  direct calls no longer roll back each other's messages.

## 0.23.0

### Minor Changes

- f7caf22: `userSay()` now stops any active TTS playback at the start of a turn, before
  the LLM can project a new expression via a tool call. Previously, when a new
  turn started while the prior turn's speech was still playing, the TTS
  manager's own internal stop (inside `speak()`) would emit `tts:audio:end` for
  the OLD utterance after the new expression had already been applied, causing
  consumers that release-on-audio-end (like `@charivo/render`) to clear the new
  expression before its own speech even started. The stop is a no-op when no
  TTS manager is attached, and a failure to stop stale audio no longer aborts
  the turn — it's surfaced via the existing `tts:error` event instead.

## 0.22.0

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

## 0.21.0

### Minor Changes

- 75174a1: Pre-1.0 surface cleanup. Two breaking changes to the event surface, plus an additive hardening of error identification.

  **Breaking — the `EventBus` class is no longer exported.** It was never meant to be constructed by consumers; subscribe via `charivo.on(...)` / `charivo.off(...)`, or type against the `CharivoEventBus` interface if you need the shape.

  **Breaking — `character:speak` now carries its text under `text` instead of `message`** — `{ character, text }`. This resolves the naming collision with `message:sent` / `message:received`, which carry a `Message` object under `message`. Update any `character:speak` listener that reads `event.message` to read `event.text`. Note that a loosely-typed listener will not fail to compile — it will silently read `undefined` at runtime — so check every `character:speak` subscription, not just the ones the compiler flags.

  **Additive — `CharivoError` instances now carry a `Symbol.for("@charivo/core/CharivoError")` brand, and `isCharivoError` recognizes branded errors from a duplicated `@charivo/core` install** (verifying `code` is one of the known error codes and `message` is a string). Existing `instanceof CharivoError` checks keep working unchanged within a single installed copy, so no migration is required. If your app can end up with more than one copy of `@charivo/core` — a monorepo, or dependents pinned to different versions — prefer `isCharivoError(error)`, which `instanceof` cannot answer correctly across copies. The symbol brand does not survive `JSON.stringify` or structured clone (symbols are never serialized). `error.code` survives `JSON.stringify` as a plain enumerable property, but `structuredClone` and worker `postMessage` drop custom `Error` properties entirely — send an explicit `{ code, message }` envelope across those boundaries instead of relying on `error.code`.

## 0.20.0

### Minor Changes

- 666a7d4: Clean up the event contract ahead of 1.0. Four breaking changes, no back-compat aliases.
  - The unnamespaced `error` event is now `llm:error`, consistent with `tts:error`
    / `stt:error` / `realtime:error`. It still has a single emitter: the
    `LLMManager` result-projector failure path. Payload is unchanged.
  - `realtime:tool:call|result|error` are renamed to modality-neutral
    `tool:call|result|error`, and the `LLMManager` tool loop now emits them too —
    previously only realtime did, leaving the LLM tool path observably silent.
    Payloads are unchanged. `tool:result` from the LLM path carries the JSON
    snapshot of the handler result (the same value the model's tool turn
    receives), matching what realtime already emits, so the event means the same
    thing from both modalities. Note a deliberate divergence that this change does
    NOT close: LLM `resultProjectors` still receive the original validated handler
    result (so `Date`, `undefined`, and getter properties survive), while realtime
    projectors receive the snapshot. Projectors that must behave identically
    across both modalities should read only plain JSON values.
  - `stt:partial` and `stt:stop` carry their transcript under `text` instead of
    `transcription`, aligning them with `tts:start` and the realtime transcript
    and delta events. The remote STT HTTP wire shape is a separate contract and
    still uses `{ transcription }`; `STTTranscriber.onPartial`'s callback
    parameter name is also unchanged.
  - `realtime:text:delta` is removed. It was emitted back-to-back with
    `realtime:assistant:delta` carrying an identical `{ text }` payload; use
    `realtime:assistant:delta`.

- 03559a9: Give tool-result projectors the same value on every modality, and share one
  snapshot implementation between the tool runners.

  `ToolResultProjectorContext.output` now always carries the JSON snapshot of the
  handler result — the same value `tool:result` publishes and the same value the
  model's tool turn receives. `@charivo/realtime` projectors already received the
  snapshot; `@charivo/llm` projectors previously received the live handler object,
  so a `Date` survived as a `Date` there and as an ISO string on the realtime
  path. That divergence is gone: `output` means "the tool result as JSON",
  whichever modality executed the tool.

  Breaking for LLM projectors that read a value JSON cannot represent — a `Date`
  now arrives as its ISO string and an `undefined` property is absent. Such values
  were never part of what the model saw, so a projector depending on them was
  reading a side channel that only existed on one path. Projectors that read plain
  JSON values are unaffected.

  `@charivo/core` gains `snapshotToolResult(result, toolName, toolLabel?)`
  returning `{ serialized, snapshot }`, plus its `ToolResultSnapshot` type. Both
  tool runners now call it instead of each maintaining their own
  serialize/parse/re-assert sequence, so the two paths cannot drift apart again.

  `serializeToolResult` is no longer exported. It became package-internal to
  `snapshotToolResult`, which is now its only caller — callers always need the
  parsed snapshot alongside the string, so exporting the string-only half offered
  no supported use. Its behavior is unchanged; if you were calling it directly,
  use `snapshotToolResult(...).serialized`.

## 0.19.0

### Minor Changes

- 370dfdc: Share one tool-execution implementation across modalities and harden event dispatch.
  - `@charivo/core` gains the execution helpers that `@charivo/llm` and
    `@charivo/realtime` previously duplicated: `createToolRegistry()` (returning
    the new `ToolRegistry` interface), `withToolTimeout`, `serializeToolResult`,
    and `createToolFailureOutput`. Like the existing validators, each takes an
    optional `toolLabel` so thrown messages still distinguish `LLM tool` from
    `Realtime tool`; existing message strings are unchanged.
  - Realtime tool results are now serialized once inside the runner's failure
    boundary, and the parsed JSON snapshot is what reaches the transport, the
    `realtime:tool:result` event, and result projectors. A handler result that
    cannot be represented as JSON — notably one whose `toJSON()` returns
    `undefined`, which `JSON.stringify` reports without throwing — becomes a
    `{ success: false, error }` output and a `realtime:tool:error` event instead
    of reaching the transport with its `output` field silently dropped. Because
    the snapshot is taken before the transport serializes, a stateful `toJSON()`
    or getter can no longer return one value to the check and another to the
    wire. Handler results that were already plain JSON data are unaffected.
  - `EventBus.emit(...)` isolates each listener. A listener that throws is
    reported via `console.error` and no longer prevents the listeners queued
    behind it from running, so a single bad subscriber can't skip downstream
    cleanup.

## 0.18.0

### Minor Changes

- 5d949a9: Remove the deprecated `Realtime*` tool type aliases (`RealtimeTool`, `RealtimeToolContext`, `RealtimeToolHandler`, `RealtimeToolRegistration`, `RealtimeToolResultProjector`, `RealtimeToolResultProjectorContext`). Use the neutral `Tool*` contracts from `@charivo/core` instead (`ToolDefinition`, `ToolContext`, `ToolHandler`, `ToolRegistration`, `ToolResultProjector`, `ToolResultProjectorContext`); imports of the old names map 1:1 to the neutral ones. The `@charivo/realtime-avatar` package is also removed from the repo — its already-published versions keep working and continue to re-export `@charivo/avatar`.

## 0.17.0

### Minor Changes

- 87ac34f: Bring tool-based avatar control (expression / motion / gaze) to the text LLM path, sharing one tool architecture with realtime sessions.
  - New `@charivo/avatar` package: catalog-constrained avatar tool builders (`createAvatarControlTools`, `buildAvatarControlInstructions`, `createAvatarResultProjector`) depending only on `@charivo/core`, usable by both realtime and LLM sessions.
  - `@charivo/realtime-avatar` is deprecated and now re-exports `@charivo/avatar`; migrate imports (`RealtimeToolResultProjector` → core `ToolResultProjector`).
  - LLM contracts gain optional tool calling: `LLMClient.callWithTools` / `LLMProvider.generateResponseWithTools`, role-discriminated `LLMMessage`, `LLMToolCall`, `LLMToolResponse`. `LLMManager` gains a tool registry (`tools`, `resultProjectors`, `toolInstructions`, `defaultToolTimeoutMs` options plus `registerTool`/`unregisterTool`/`getRegisteredTools`/`setToolInstructions`/`setEventEmitter`) with a validated 3-round execution loop, `avatar:*` event projection, and `Charivo.attachLLM` emitter wiring. Tool turns are not persisted to history; tool-less usage is unchanged.
  - OpenAI/OpenClaw providers and the remote client implement tool calling with validated wire DTOs; the remote `/api/chat` protocol gains `tools` in the request and `toolCalls` in the response.
  - Core tool contracts generalized to neutral names (`ToolDefinition`/`ToolContext`/`ToolHandler`/`ToolRegistration`/`ToolResultProjector`) with shared `validateToolArguments`/`assertToolResultObject`; `Realtime*` tool names remain as deprecated interfaces/aliases.
  - Breaking (pre-1.0 minor): the `realtime:expression|motion|gaze` events are renamed to `avatar:expression|motion|gaze`; avatar helpers should be imported from `@charivo/avatar`.

## 0.16.0

### Minor Changes

- f54cf31: Unify lip-sync audio analysis behind one shared analyzer in `@charivo/core`.

  `createLipSyncAnalyzer` (speech-band RMS, `min(rms * 1.7, 1)`) is now the single
  implementation used by every lip-sync producer: the TTS manager analyzes the
  `<audio>` element it plays for `"audio"` playback mode, and both realtime
  clients analyze their incoming `MediaStream`. All producers emit
  `tts:lipsync:update`; `RenderManager` stays a pure consumer that toggles
  `setRealtimeLipSync` and feeds `updateRealtimeLipSyncRms` from that event — it
  no longer analyzes audio itself.

  Breaking changes:
  - `tts:audio:start` no longer carries `audioElement`; the payload is now
    `{ characterId? }`.
  - `RenderManager.prepareAudio` is removed. Use `TTSManager.prepareAudio?.()`
    and/or `RealtimeManager.prepareAudio?.()` instead, from the same
    user-gesture handler that previously called
    `renderManager.prepareAudio?.()`. With `@charivo/realtime/remote`,
    `RealtimeManager.prepareAudio?.()` needs the same `RealtimeSessionConfig`
    you pass to `startSession()` to resolve which adapter to prepare — build
    one config and pass it to both:
    `await manager.prepareAudio?.(sessionConfig);` then
    `await manager.startSession(sessionConfig);`.
  - `"audio"` playback mode now requires the `TTSPlayer` to implement
    `generateAudio()`. `createTTSManager(player)` throws an explicit error for
    an `"audio"`-mode player that lacks it, instead of silently playing without
    lip-sync. Players that only implement `speak()` (e.g. the Web Speech API)
    must use `"web-speech"` mode, whose lip-sync comes from a text-driven
    simulation.

  Also adds `TTSManager.dispose?.()` to release lip-sync audio resources for
  apps that tear a `TTSManager` down outside `Charivo.dispose()` (which already
  calls it automatically).

## 0.15.0

### Minor Changes

- 2a4656a: Add live (as-you-speak) streaming transcription to `@charivo/stt`.
  - core: an optional `STTTranscriber.onPartial` hook and a new `stt:partial`
    event (cumulative draft snapshot). Fully additive.
  - stt: a new `@charivo/stt/openai-realtime` subpath with an OpenAI Realtime
    transcription (WebRTC, `gpt-realtime-whisper`) streaming transcriber that takes
    an app-injected bootstrap. Transcript deltas stream live via `stt:partial` as
    you speak; `stopRecording()` disables the mic, sends a single commit, and
    returns the authoritative final transcript. Mid-session failures surface
    through the existing `stt:error` path. Batch transcribers are unchanged.

## 0.14.0

### Minor Changes

- f82ba6f: Add `RenderManager.setLocalGaze(coords)` — a public local-presence gaze entry point (e.g. webcam face tracking) that drives the avatar's gaze as a peer of mouse-tracking. Returns `false` while AI gaze owns the avatar or when the renderer has no `lookAt`; it suspends mouse cursor tracking (not taps) through a separate window so a local-presence driver beats the cursor while still yielding to AI gaze.

## 0.13.0

### Minor Changes

- 5a86dee: The `RenderManager` interface gains `disconnect()`, and `Charivo.detachRenderer()`/`attachRenderer()` now disconnect the (previous) manager's bus listeners.

## 0.12.0

### Minor Changes

- 8f7d277: Expose inputAudioTranscription on RealtimeSessionConfig (model + enabled)

  `RealtimeSessionConfig` now accepts an optional `inputAudioTranscription` field for controlling user-microphone transcription on the provider:
  - `inputAudioTranscription: { model: "gpt-4o-mini-transcribe" }` selects a cheaper transcription model.
  - `inputAudioTranscription: { model: "gpt-4o-transcribe" }` selects the higher-quality option.
  - `inputAudioTranscription: { enabled: false }` disables transcription entirely (useful when the UI never displays the user transcript).

  Default behavior is unchanged when the field is unset — providers continue with their existing server-side defaults. The wire shape lands under `audio.input.transcription` per the OpenAI Realtime GA contract, and applies consistently across the legacy OpenAI WebRTC client, the OpenAI Agents SDK transport, and the server provider. Model strings are pass-through; unknown values surface as upstream errors from OpenAI rather than being validated locally. Example known values: `whisper-1`, `gpt-4o-mini-transcribe`, `gpt-4o-transcribe`.

## 0.11.0

### Minor Changes

- 8826f2b: Make `@charivo/realtime` session-aware and drop library-owned OpenAI defaults.

  Breaking changes:
  - `buildRealtimeSessionConfig()` no longer fills `provider` or `model`. Pass
    them explicitly on `startSession(...)` or rely on your transport client's
    local defaults.
  - `RealtimeState.session.config.provider` / `.model` may now be `undefined`
    if the caller did not specify them.

  Additive:
  - new `sessionId` threaded through `RealtimeLogger` context and `realtime:usage`
    payloads. Same id persists across `updateSession(...)` and reconnects within
    the same session.
  - logger contexts now include the active `sessionId`. If your logger already
    sets a `sessionId` field, the manager overrides it.

## 0.10.0

### Minor Changes

- 79df4cc: Make `@charivo/realtime` renderer-neutral by moving avatar-specific realtime
  tools into the new optional `@charivo/realtime-avatar` package.

  Add `RealtimeManager` result projectors and structured logger hooks, and emit
  the new `realtime:usage` core event when transport usage metadata is available.

  Breaking changes:
  - avatar tool helpers are no longer exported from `@charivo/realtime`
  - apps should import avatar realtime helpers from `@charivo/realtime-avatar`
  - avatar expression/motion/gaze events now come from configured result
    projectors rather than hardcoded tool-name handling inside `RealtimeManager`

## 0.9.0

### Minor Changes

- 7d6608f: Freeze the top-level Charivo API by adding symmetric `detachLLM()` /
  `detachRenderer()` coverage plus `dispose()`, and normalize public failures to
  typed `CharivoError` subclasses.

  Breaking change: public throws now use typed errors from `@charivo/core`
  instead of relying on generic `Error` strings. Consumers should switch from
  `error.message.includes(...)` checks to `instanceof CharivoError` or
  `error.code`.

## 0.8.0

### Minor Changes

- 3aa84ad: Improve mobile realtime resilience by adding reconnect orchestration, reconnect
  observability events, direct microphone ownership with safer browser
  constraints, and iOS-friendly audio preparation hooks.

  `@charivo/render-live2d` now handles WebGL context loss by rebuilding the host
  and reloading the last model after restore. `@charivo/stt` now requests
  browser-safe microphone constraints by default.

## 0.7.0

### Minor Changes

- c2e1cb8: Add canonical avatar control support with expression, motion, and gaze events/tools, and remove the legacy emotion-based avatar control surface.

## 0.6.0

### Minor Changes

- ec19d59: Add an OpenAI Agents SDK based realtime client, switch the default remote
  OpenAI WebRTC adapter to the new agents path, and extend realtime session
  bootstrap contracts to support ephemeral client secrets alongside legacy SDP
  bootstraps.

## 0.5.0

### Minor Changes

- 18fd6e4: Add explicit realtime session refresh support through `updateSession(...)`,
  including reconnect-based config updates, refresh reasons on session lifecycle
  events, and manager reuse across refresh and recovery flows.

## 0.4.0

### Minor Changes

- ba07abf: Add a manager-owned realtime tool registry with normalized tool handler types,
  tool timeout and failure handling, manager-side built-in `setEmotion`
  post-processing, and transport-level `sendToolResult(...)` support for
  provider-specific realtime clients.

## 0.3.0

### Minor Changes

- d773cca: Introduce a provider-agnostic realtime foundation with normalized core types,
  stateful realtime manager APIs, an adapter-dispatched
  `realtime-client-remote` package, and a new
  `realtime-provider-openai` server package.

## 0.2.0

### Minor Changes

- ca98036: Add explicit TTS player playback capabilities so `tts-core` can prefer
  `playbackMode` and `audioMimeType` over implicit detection. This also removes
  the old constructor-name and mime helper exports from `@charivo/tts-core`, so
  player implementations should declare their playback behavior explicitly.

## 0.1.0

### Minor Changes

- 0f9a342: Tighten the public core contracts around the event bus, render manager integration,
  and realtime session configuration. This release also republishes the affected
  public packages with corrected exports, type entrypoints, and package metadata so
  the published artifacts match the validated workspace builds.

  Additional fixes include end-to-end STT `language` forwarding for the remote flow,
  cleanup and lifecycle fixes in the web demo wiring, lower log noise in several
  packages, and improved Live2D package compatibility for bundled app builds.
